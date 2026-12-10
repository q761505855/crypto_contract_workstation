import type { LocalArchiveMarket } from '../local-archive-market'
import type { CTraderTick } from '../ctrader-market'
import { DATABENTO_PRICE_PRECISION, type MarketCandle, type MarketSymbol } from '../models'
import { BYBIT_DAY_MS as DAY, bybitDay, bybitDayStart, type BybitTrade } from '../bybit/trades'
import { alignOpenTime, isWorkstationTimeframe, nextOpenTime, shiftOpenTime } from '../intervals'
import { aggregateLocalBars, type LocalBar } from '../local-bars'
import { EffortLevels, isNqEffortSymbol } from '../candle-effort'
import { appendIndexedReplayTicks, localTradeIndexBytes, visitIndexedPriceSizes, visitIndexedRangeTrades, visitIndexedTrades, type LocalTradeIndex } from '../okx/local-trade-index'
import { cmeRangeTickSize, isRangePeriod, RangeBarBuilder, type RangeCandle, type RangeHistoryQuery, type RangePeriod } from '../range-bars'
import { reserveWorker, workerCapacity } from '../worker-capacity'
import { cmeTradingBounds, cmeTradingDay, nearestContract, previousCmeTradingDay } from './trading-day'
import { readArchive, type ArchiveBarPeriod, type ArchiveRead, type ArchiveResult, type ArchiveTask } from './archive-data'
import type { ArchiveWorkerMessage, ArchiveWorkerReply } from './archive.worker'
import { DatabentoFiles, type DatabentoArchive } from './files'
import { newYorkCashWindows } from '../../chart/market-session-times'

type BarResult = Extract<ArchiveResult, { kind: 'bars' }>
type Summary = Extract<ArchiveResult, { kind: 'summary' }>['summary']
const INDEX_BUDGET = 96 * 1024 * 1024
const dateStart = (time: number) => Math.floor(time / DAY) * DAY
const fileKey = (file: DatabentoArchive) => `${file.symbol}:${file.day}`
const basePeriod = (timeframe: string) => timeframe === '15s' ? '15s'
  : timeframe.endsWith('m') ? '1m' : timeframe.endsWith('h') ? '1h' : '1d'

function mergeEffort(target: Map<number, EffortLevels>, source: ReadonlyMap<number, Float64Array>, timeframe: string,
  from: number, until: number): void {
  for (const [time, rows] of source) {
    if (time < from || time >= until) continue
    const open = alignOpenTime(time, timeframe, 'floor')
    let levels = target.get(open)
    if (!levels) target.set(open, levels = new EffortLevels())
    levels.merge(rows)
  }
}

async function decode(task: ArchiveTask, request: ArchiveRead, signal: AbortSignal): Promise<ArchiveResult> {
  if (!workerCapacity) return readArchive(task, request, signal)
  const release = await reserveWorker(signal)
  try {
    signal.throwIfAborted()
    let worker: Worker
    try { worker = new Worker(new URL('./archive.worker.ts', import.meta.url), { type: 'module' }) }
    catch { return await readArchive(task, request, signal) }
    try {
      return await new Promise<ArchiveResult>((resolve, reject) => {
        const abort = () => reject(signal.reason)
        signal.addEventListener('abort', abort, { once: true })
        worker.onmessage = ({ data }: MessageEvent<ArchiveWorkerReply>) => {
          signal.removeEventListener('abort', abort)
          if ('error' in data) reject(new Error(data.error))
          else resolve(data.result)
        }
        worker.onerror = event => {
          signal.removeEventListener('abort', abort)
          reject(new Error(event.message || '无法读取 Databento 日档'))
        }
        try { worker.postMessage({ task, request } satisfies ArchiveWorkerMessage) }
        catch (error) { signal.removeEventListener('abort', abort); reject(error) }
      })
    } finally { worker.terminate() }
  } finally { release() }
}

function cached<T>(entries: Map<string, Promise<T>>, key: string, read: () => Promise<T>): Promise<T> {
  let result = entries.get(key)
  if (!result) {
    result = read().catch(error => {
      if (entries.get(key) === result) entries.delete(key)
      throw error
    })
    entries.set(key, result)
  }
  return result
}

export class DatabentoMarket implements LocalArchiveMarket {
  readonly source = 'databento-cme'
  readonly tickWindowMs = 60_000
  readonly archiveDay = bybitDay
  readonly archiveDayStart = bybitDayStart
  private readonly selected = new Map<string, Set<string>>()
  private readonly listeners = new Set<() => void>()
  private readonly summaries = new Map<string, Promise<Summary>>()
  private readonly leaders = new Map<string, Promise<string | undefined>>()
  private readonly candles = new Map<string, Promise<BarResult>>()
  private readonly rangeSessions = new Map<string, Promise<RangeCandle[]>>()
  private readonly indexes = new Map<string, { data: LocalTradeIndex; bytes: number }>()
  private readonly pendingIndexes = new Map<string, Promise<LocalTradeIndex>>()
  private indexBytes = 0
  private selectionRevision = 0
  private cancelled = new AbortController()

  constructor(readonly files: DatabentoFiles) {
    files.subscribe(() => {
      this.cancelled.abort()
      this.cancelled = new AbortController()
      this.summaries.clear()
      this.leaders.clear()
      this.candles.clear()
      this.rangeSessions.clear()
      this.clearIndexes()
      this.notify()
    })
  }

  get historyRevision(): number { return this.files.revision + this.selectionRevision }

  subscribeArchives(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private notify() { for (const listener of this.listeners) listener() }

  private clearIndexes() {
    this.indexes.clear()
    this.pendingIndexes.clear()
    this.indexBytes = 0
  }

  activeDays(symbol: string) { return [...(this.selected.get(symbol) ?? [])].sort() }

  async availableArchiveDays(symbol: string, signal?: AbortSignal): Promise<readonly string[]> {
    const all = (await this.files.list(true)).get(symbol) ?? []
    signal?.throwIfAborted()
    if (!this.files.ready) throw new Error('请先在本地数据管理中选择 Databento-CME 文件夹或允许读取')
    return all.map(file => file.day)
  }

  setActiveDays(symbol: string, days: readonly string[], append = false): boolean {
    const previous = this.selected.get(symbol)
    const next = new Set(append ? [...(previous ?? []), ...days] : days)
    if (next.size === (previous?.size ?? 0) && [...next].every(day => previous?.has(day))) return false
    if (next.size) this.selected.set(symbol, next)
    else this.selected.delete(symbol)
    this.selectionRevision++
    this.rangeSessions.clear()
    this.notify()
    return true
  }

  clearActiveDays(): void {
    if (!this.selected.size) return
    this.selected.clear()
    this.selectionRevision++
    this.rangeSessions.clear()
    this.notify()
  }

  async getSymbols({ forceRefresh = false, signal }: { forceRefresh?: boolean; signal?: AbortSignal } = {}): Promise<MarketSymbol[]> {
    const products = await this.files.list(forceRefresh)
    signal?.throwIfAborted()
    return [...products].map(([symbol, archives]) => ({
      exchange: 'CME', symbol, baseAsset: symbol, quoteAsset: '', contractType: 'FUTURES',
      status: 'TRADING', onboardDate: archives[0]?.start ?? 0, pricePrecision: DATABENTO_PRICE_PRECISION, quantityPrecision: 0,
    }))
  }

  async getReplayTradingTerms(): Promise<undefined> { return undefined }
  subscribe(): () => void { return () => undefined }

  historyPageSize(timeframe: string): number {
    switch (basePeriod(timeframe)) {
      case '15s':
      case '1m': return 499
      case '1h': return 100
      default: return timeframe === '1d' ? 30 : timeframe === '1w' ? 4 : 1
    }
  }

  private async archives(symbol: string, signal?: AbortSignal) {
    const all = (await this.files.list()).get(symbol) ?? []
    signal?.throwIfAborted()
    const selected = this.selected.get(symbol)
    return { all, active: selected ? all.filter(file => selected.has(file.day)) : [] }
  }

  async historyBounds(symbol: string, signal?: AbortSignal) {
    const { active } = await this.archives(symbol, signal)
    if (active.length) return { from: active[0].start, to: active.at(-1)!.start + DAY - 1 }
  }

  private async read(file: DatabentoArchive, request: ArchiveRead, signal: AbortSignal) {
    try {
      const source = await file.handle.getFile()
      signal.throwIfAborted()
      return await decode({ file: source, product: file.symbol, day: file.day }, request, signal)
    } catch (error) {
      signal.throwIfAborted()
      throw new Error(`${file.filename}：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  private summary(file: DatabentoArchive, signal: AbortSignal): Promise<Summary> {
    return cached(this.summaries, fileKey(file), async () => {
      const result = await this.read(file, { kind: 'summary' }, signal)
      if (result.kind !== 'summary') throw new Error('未生成 Databento 成交量统计')
      return result.summary
    })
  }

  private leader(symbol: string, day: string, all: DatabentoArchive[], signal: AbortSignal) {
    if (!symbol.endsWith('.FUT')) return Promise.resolve(symbol)
    return cached(this.leaders, `${symbol}:${day}`, async () => {
      const { from, to } = cmeTradingBounds(day)
      const current = all.filter(file => file.start < to && file.start + DAY > from)
      if (!current.length) return
      const contracts = new Set((await this.summary(current[0], signal)).contracts)
      // Look back across closures and missing archives. Two UTC files cover one Chicago session.
      let prior = day
      for (let lookback = 0; lookback < 5; lookback++) {
        prior = previousCmeTradingDay(prior)
        const midnight = Date.parse(prior)
        const preceding = all.find(file => file.start === midnight - DAY)
        const daytime = all.find(file => file.start === midnight)
        if (!preceding || !daytime) continue
        const [eveningStats, dayStats] = await Promise.all([this.summary(preceding, signal), this.summary(daytime, signal)])
        let largest = 0
        let leading: string[] = []
        for (const contract of contracts) {
          const size = (eveningStats.volumes[1].get(contract) ?? 0) + (dayStats.volumes[0].get(contract) ?? 0)
          if (size === 0 || size < largest) continue
          if (size > largest) { largest = size; leading = [] }
          leading.push(contract)
        }
        if (leading.length) return nearestContract(leading, day) ?? leading.sort()[0]
      }
      return nearestContract(contracts, day)
    })
  }

  async contractAt(symbol: string, timestamp: number, signal?: AbortSignal): Promise<string | undefined> {
    const { all } = await this.archives(symbol, signal)
    if (!all.length) return
    const contract = await this.leader(symbol, cmeTradingDay(timestamp), all, this.cancelled.signal)
    signal?.throwIfAborted()
    return contract
  }

  private async contracts(file: DatabentoArchive, all: DatabentoArchive[], signal: AbortSignal) {
    const day = file.day
    const next = bybitDay(file.start + DAY)
    const pair: [string | undefined, string | undefined] = await Promise.all([
      this.leader(file.symbol, day, all, signal), this.leader(file.symbol, next, all, signal),
    ])
    return pair
  }

  private bars(file: DatabentoArchive, all: DatabentoArchive[], effortPeriod?: ArchiveBarPeriod) {
    const signal = this.cancelled.signal
    const key = effortPeriod ? `${fileKey(file)}:${effortPeriod}` : fileKey(file)
    return cached(this.candles, key, async () => {
      const contracts = await this.contracts(file, all, signal)
      const result = await this.read(file, { kind: 'bars', contracts, effortPeriod }, signal)
      if (result.kind !== 'bars') throw new Error('未生成 Databento K 线')
      if (this.candles.size > 40) this.candles.delete(this.candles.keys().next().value!)
      return result
    })
  }

  async loadCandles(_kind: 'trade', symbol: string, timeframe: string, from: number, to: number,
    { signal }: { signal?: AbortSignal } = {}): Promise<MarketCandle[]> {
    if (isRangePeriod(timeframe)) return (await this.loadRangeCandles(symbol, timeframe, { from, until: to + 1, signal })).candles
    if (from > to || !isWorkstationTimeframe(timeframe)) return []
    const start = alignOpenTime(from, timeframe, 'ceil')
    const end = nextOpenTime(alignOpenTime(to, timeframe, 'floor'), timeframe)
    const { active, all } = await this.archives(symbol, signal)
    const selected = active.filter(file => file.start < end && file.start + DAY > start)
    return this.candlesFromFiles(selected, all, symbol, timeframe, start, end, signal)
  }

  async loadRangeCandles(symbol: string, period: RangePeriod, { from, until, limit = Infinity, forward = false,
    cursor, signal }: RangeHistoryQuery): Promise<{ candles: RangeCandle[]; hasMore: boolean }> {
    const tickSize = cmeRangeTickSize(symbol)
    if (tickSize === undefined || from >= until) return { candles: [], hasMore: false }
    const revision = this.historyRevision
    const scanSignal = signal ? AbortSignal.any([signal, this.cancelled.signal]) : this.cancelled.signal
    const { active } = await this.archives(symbol, scanSignal)
    const sessions = [...new Set(active.flatMap(file => [file.day, bybitDay(file.start + DAY)]))].sort()
    if (!forward) sessions.reverse()
    const visibleUntil = cursor?.until ?? Infinity
    let cutUs = visibleUntil * 1000
    let cutId = -Infinity
    if (cursor?.tickIndex !== undefined) {
      const millisecond = (visibleUntil - 1) * 1000
      let index = 0
      await this.visitRangeTrades(symbol, millisecond, cutUs, trade => {
        if (index++ === cursor.tickIndex! + 1) { cutUs = trade.timeUs; cutId = trade.id }
      }, scanSignal)
    }
    const visible = (timeUs: number, id: number) => timeUs < cutUs || timeUs === cutUs && id < cutId
    const pages: RangeCandle[][] = []
    let remaining = limit
    for (const day of sessions) {
      scanSignal.throwIfAborted()
      const bounds = cmeTradingBounds(day)
      if (bounds.to <= from || bounds.from >= Math.min(until, visibleUntil)) continue
      const cash = [...newYorkCashWindows(bounds.from, bounds.to)][0]
      const key = `${revision}:${symbol}:${period}:${day}`
      const bars = await cached(this.rangeSessions, key, async () => {
        const builder = new RangeBarBuilder(symbol, period, tickSize, cash)
        const closed: RangeCandle[] = []
        await this.visitRangeTrades(symbol, bounds.from * 1000, bounds.to * 1000, trade => {
          const candle = builder.push(trade)
          if (candle) closed.push(candle)
        }, this.cancelled.signal)
        const last = builder.candle()
        if (last) closed.push(last)
        return closed
      })
      scanSignal.throwIfAborted()
      if (revision !== this.historyRevision) return { candles: [], hasMore: true }
      if (this.rangeSessions.size > 48) this.rangeSessions.delete(this.rangeSessions.keys().next().value!)
      const page = bars.filter(bar => bar.openTime >= from && bar.openTime < until && visible(bar.range.startUs, bar.range.startId))
      const tail = page.at(-1)
      if (tail && cursor && !visible(tail.range.endUs, tail.range.endId ?? -Infinity)) {
        const builder = new RangeBarBuilder(symbol, period, tickSize, cash)
        await this.visitRangeTrades(symbol, tail.range.startUs, Math.min(cutUs + 1, tail.range.endUs + 1), trade => {
          if ((trade.timeUs > tail.range.startUs || trade.id >= tail.range.startId) && visible(trade.timeUs, trade.id)) builder.push(trade)
        }, scanSignal)
        const partial = builder.candle(cutUs, Number.isFinite(cutId) ? cutId : undefined)
        if (partial) page[page.length - 1] = { ...partial, openTime: tail.openTime, isClosed: false, effort: undefined }
      }
      if (page.length > remaining) {
        pages.push(forward ? page.slice(0, remaining) : remaining ? page.slice(-remaining) : [])
        return { candles: (forward ? pages : pages.reverse()).flat(), hasMore: true }
      }
      remaining -= page.length
      pages.push(page)
    }
    scanSignal.throwIfAborted()
    if (revision !== this.historyRevision) return { candles: [], hasMore: true }
    return { candles: (forward ? pages : pages.reverse()).flat(), hasMore: false }
  }

  private visitRangeTrades(symbol: string, fromUs: number, untilUs: number, accept: Parameters<typeof visitIndexedRangeTrades>[3], signal: AbortSignal) {
    return this.visitDays(symbol, fromUs, untilUs,
      (index, begin, end) => visitIndexedRangeTrades(index, begin, end, accept, signal), signal)
  }

  async loadArchiveMinutes(symbol: string, days: readonly string[]): Promise<MarketCandle[]> {
    const signal = this.cancelled.signal
    const { all } = await this.archives(symbol, signal)
    const selected = all.filter(file => days.includes(file.day))
    if (!selected.length) return []
    return this.candlesFromFiles(selected, all, symbol, '1m', selected[0].start, selected.at(-1)!.start + DAY, signal)
  }

  private async candlesFromFiles(files: DatabentoArchive[], all: DatabentoArchive[], symbol: string, timeframe: string,
    start: number, end: number, signal?: AbortSignal): Promise<MarketCandle[]> {
    const rows: LocalBar[] = []
    const cashRows: LocalBar[] = []
    const levels = new Map<number, EffortLevels>()
    const base = basePeriod(timeframe)
    const effortPeriod = isNqEffortSymbol(symbol) ? base : undefined
    const covered = new Set(files.map(file => file.start))
    const available = new Set(all.map(file => file.start))
    for (const file of files) {
      signal?.throwIfAborted()
      const { bars, effort } = await this.bars(file, all, effortPeriod)
      rows.push(...bars[base].filter(bar => bar.openTime >= start && bar.openTime < end))
      if (effort) {
        cashRows.push(...effort.cashBars.filter(bar => bar.openTime >= start && bar.openTime < end))
        mergeEffort(levels, effort.levels, timeframe, start, end)
      }
    }
    signal?.throwIfAborted()
    const cashBars = new Map(aggregateLocalBars(cashRows, timeframe).map(bar => [bar.openTime, bar]))
    return aggregateLocalBars(rows, timeframe).map(bar => {
      const closeTime = nextOpenTime(bar.openTime, timeframe) - 1
      let isClosed = closeTime < Date.now()
      for (let day = dateStart(bar.openTime); isClosed && day <= closeTime; day += DAY) {
        const weekday = new Date(day).getUTCDay()
        if (!covered.has(day) && (available.has(day) || (weekday !== 0 && weekday !== 6))) isClosed = false
      }
      const effort = isClosed ? levels.get(bar.openTime)?.summarize(bar.low, bar.high) : undefined
      const cash = isClosed ? cashBars.get(bar.openTime) : undefined
      return { ...bar, symbol, source: this.source, timeframe, closeTime, isClosed,
        ...(effort && { effort }),
        ...(effortPeriod && isClosed && { cashPrices: cash ? { open: cash.open, high: cash.high, low: cash.low, close: cash.close,
          volume: cash.volume, turnover: cash.quoteVolume } : null }),
        open: String(bar.open), high: String(bar.high), low: String(bar.low), close: String(bar.close),
        volume: String(bar.volume), quoteVolume: String(Number(bar.quoteVolume.toPrecision(14))) }
    })
  }

  async loadRecentCandles(symbol: string, timeframe: string, to: number, { signal }: { signal?: AbortSignal }) {
    if (!isWorkstationTimeframe(timeframe)) return []
    const { all, active } = await this.archives(symbol, signal)
    const latest = active.filter(file => file.start <= to).at(-1)
    if (!latest) return []
    const from = alignOpenTime(latest.start, timeframe, 'floor')
    const end = nextOpenTime(alignOpenTime(to, timeframe, 'floor'), timeframe)
    const selected = active.filter(file => file.start < end && file.start + DAY > from)
    return this.candlesFromFiles(selected, all, symbol, timeframe, from, end, signal)
  }

  async loadRecentCandlesPage(symbol: string, timeframe: string, to: number, { signal }: { signal?: AbortSignal }) {
    if (!isWorkstationTimeframe(timeframe)) return { candles: [], nextTo: -1 }
    const { all, active } = await this.archives(symbol, signal)
    const end = nextOpenTime(alignOpenTime(to, timeframe, 'floor'), timeframe)
    const base = basePeriod(timeframe)
    const effortPeriod = isNqEffortSymbol(symbol) ? base : undefined
    for (let index = active.length - 1; index >= 0; index--) {
      signal?.throwIfAborted()
      const file = active[index]
      if (file.start >= end) continue
      const last = (await this.bars(file, all, effortPeriod)).bars[base].filter(bar => bar.openTime < end).at(-1)
      if (!last) continue
      const latest = alignOpenTime(last.openTime, timeframe, 'floor')
      const earliest = shiftOpenTime(latest, timeframe, 1 - this.historyPageSize(timeframe))
      const candles = await this.loadCandles('trade', symbol, timeframe, earliest, latest, { signal })
      return { candles, nextTo: active[0].start < earliest ? earliest - 1 : -1 }
    }
    return { candles: [], nextTo: -1 }
  }

  async tradeDays(symbol: string) {
    return new Set((await this.archives(symbol)).active.map(file => file.day))
  }

  async loadTicks(symbol: string, from: number, to: number, signal = new AbortController().signal): Promise<CTraderTick[]> {
    const ticks: CTraderTick[] = []
    await this.visitDays(symbol, from * 1000, (to + 1) * 1000, async (index, begin, end) => {
      appendIndexedReplayTicks(index, begin, end, 1, ticks)
    }, signal)
    return ticks
  }

  visitTrades(symbol: string, from: number, to: number, accept: (trade: BybitTrade) => unknown,
    signal: AbortSignal, onCoverage?: (from: number, to: number, found: boolean) => void) {
    return this.visitDays(symbol, from, to,
      (index, begin, end) => visitIndexedTrades(index, begin, end, 1, accept, signal, 'CME'), signal, onCoverage)
  }

  visitPriceSizes(symbol: string, from: number, to: number, accept: (batch: Float64Array<ArrayBuffer>) => Promise<void>, signal: AbortSignal) {
    return this.visitDays(symbol, from, to,
      (index, begin, end) => visitIndexedPriceSizes(index, begin, end, 1, accept, signal), signal)
  }

  private async visitDays(symbol: string, from: number, to: number,
    visit: (index: LocalTradeIndex, from: number, to: number) => Promise<void>, signal: AbortSignal,
    coverage?: (from: number, to: number, found: boolean) => void) {
    if (from >= to) return true
    const { all, active } = await this.archives(symbol, signal)
    const files = new Map(active.map(file => [file.start, file]))
    const scanSignal = AbortSignal.any([signal, this.cancelled.signal])
    let complete = true
    for (let day = dateStart(from / 1000); day * 1000 < to; day += DAY) {
      scanSignal.throwIfAborted()
      const begin = Math.max(from, day * 1000)
      const end = Math.min(to, (day + DAY) * 1000)
      const file = files.get(day)
      if (file) await visit(await this.index(file, all), begin, end)
      else complete = false
      scanSignal.throwIfAborted()
      coverage?.(begin, end, !!file)
    }
    return complete
  }

  private index(file: DatabentoArchive, all: DatabentoArchive[]): Promise<LocalTradeIndex> {
    const key = fileKey(file)
    const index = this.indexes.get(key)
    if (index) {
      this.indexes.delete(key)
      this.indexes.set(key, index)
      return Promise.resolve(index.data)
    }
    const signal = this.cancelled.signal
    return cached(this.pendingIndexes, key, async () => {
      const contracts = await this.contracts(file, all, signal)
      const result = await this.read(file, { kind: 'trades', contracts }, signal)
      if (result.kind !== 'trades') throw new Error('未生成 Databento 逐笔索引')
      signal.throwIfAborted()
      this.pendingIndexes.delete(key)
      const bytes = localTradeIndexBytes(result.index)
      // Keep one oversized index rather than decode the same day for every window.
      while (this.indexes.size > 0 && this.indexBytes + bytes > INDEX_BUDGET) {
        const [first, item] = this.indexes.entries().next().value!
        this.indexes.delete(first)
        this.indexBytes -= item.bytes
      }
      this.indexes.set(key, { data: result.index, bytes })
      this.indexBytes += bytes
      return result.index
    })
  }
}
