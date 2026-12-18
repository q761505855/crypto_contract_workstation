import type { LocalArchiveMarket } from '../local-archive-market'
import { BYBIT_DAY_MS as DAY, bybitDay, bybitDayStart } from '../bybit/trades'
import { reserveWorker, workerCapacity } from '../worker-capacity'
import { cmeTradingBounds, cmeTradingDay, nearestContract, previousCmeTradingDay } from './trading-day'
import { readArchive, type ArchiveRead, type ArchiveResult, type ArchiveTask } from './archive-data'
import type { ArchiveWorkerMessage, ArchiveWorkerReply } from './archive.worker'
import { DatabentoFiles, type DatabentoArchive } from './files'
import type { ArchiveBarPeriod, BarResult } from '../futures-bars'
import { FuturesHistory, cached, fileKey } from '../futures-history'
import { DATABENTO_PRICE_PRECISION, type MarketSymbol } from '../models'

type Summary = Extract<ArchiveResult, { kind: 'summary' }>['summary']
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

export class DatabentoMarket extends FuturesHistory<DatabentoArchive> implements LocalArchiveMarket {
  readonly source = 'databento-cme'
  readonly archiveDay = bybitDay
  readonly archiveDayStart = bybitDayStart
  private readonly selected = new Map<string, Set<string>>()
  private readonly listeners = new Set<() => void>()
  private readonly summaries = new Map<string, Promise<Summary>>()
  private readonly leaders = new Map<string, Promise<string | undefined>>()
  private readonly candles = new Map<string, Promise<BarResult>>()
  private selectionRevision = 0

  constructor(readonly files: DatabentoFiles) {
    super()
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

  subscribe(): () => void { return () => undefined }

  protected async archives(symbol: string, signal?: AbortSignal) {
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

  protected bars(file: DatabentoArchive, all: DatabentoArchive[], effortPeriod?: ArchiveBarPeriod): Promise<BarResult> {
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

  protected async readIndex(file: DatabentoArchive, all: DatabentoArchive[], signal: AbortSignal) {
    const contracts = await this.contracts(file, all, signal)
    const result = await this.read(file, { kind: 'trades', contracts }, signal)
    if (result.kind !== 'trades') throw new Error('未生成 Databento 逐笔索引')
    return result.index
  }
}
