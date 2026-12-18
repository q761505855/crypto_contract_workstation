import { openDB, type DBSchema } from 'idb'
import { nextOpenTime } from '../market-data/intervals'
import type { CombinedBybitSource, TradeRange } from '../market-data/bybit/combined-source'
import { BYBIT_DAY_MS, BYBIT_HOUR_MS, type BybitTrade } from '../market-data/bybit/trades'
import type { OkxTradePage } from '../market-data/okx/live'
import type { BigTradeMode } from './order-flow'
import { cashRanges } from './new-york-cash'
import type { RangeCandle } from '../market-data/range-bars'

export interface TradeBubble { trade: BybitTrade; count?: number; sweep?: true }

interface BubbleRange {
  points: readonly TradeBubble[]
  from: number
  until: number
}

export interface TradeBar {
  cursor: number
  volume: number
  firstPrice?: number
  firstBybitPrice?: number
  pointRanges: BubbleRange[]
  complete: boolean
}

const rangeSlices = new WeakMap<TradeBar, { key: string; bar: TradeBar }>()

export function sliceRangeTradeBar(raw: TradeBar, range: RangeCandle['range']): TradeBar {
  const { startUs, startId, endUs, endId } = range
  const key = `${startUs}:${startId}:${endUs}:${endId}`
  const cached = rangeSlices.get(raw)
  if (cached?.key === key) return cached.bar
  const bar: TradeBar = { cursor: raw.cursor, pointRanges: [], volume: 0, complete: raw.complete }
  for (const { points, from, until } of raw.pointRanges) {
    let start = from
    let end = until
    while (start < end) {
      const trade = points[start].trade
      if (trade.timeUs > startUs || trade.timeUs === startUs && Number(trade.id) >= startId) break
      start++
    }
    while (end > start) {
      const trade = points[end - 1].trade
      if (trade.timeUs < endUs || trade.timeUs === endUs && endId !== undefined && Number(trade.id) < endId) break
      end--
    }
    if (start === end) continue
    bar.firstPrice ??= points[start].trade.price
    for (let index = start; index < end; index++) bar.volume += points[index].trade.size
    bar.pointRanges.push({ points, from: start, until: end })
  }
  rangeSlices.set(raw, { key, bar })
  return bar
}

export function* tradeBubbles(bar: TradeBar, fromUs = -Infinity, untilUs = Infinity): Iterable<TradeBubble> {
  for (const { points, from, until } of bar.pointRanges) {
    if (from >= until || points[until - 1].trade.timeUs < fromUs || points[from].trade.timeUs >= untilUs) continue
    const start = points[from].trade.timeUs >= fromUs ? from
      : from + lowerBound(until - from, fromUs, index => points[from + index].trade.timeUs)
    const end = points[until - 1].trade.timeUs < untilUs ? until
      : start + lowerBound(until - start, untilUs, index => points[start + index].trade.timeUs)
    for (let index = start; index < end; index++) yield points[index]
  }
}

export function tradeBubblePrice(trade: BybitTrade, bar: TradeBar, open: number, project?: boolean): number {
  return project && !trade.venue && bar.firstBybitPrice ? trade.price * open / bar.firstBybitPrice : trade.price
}

const aggregatedBubbles = new WeakMap<TradeBar, { minimum: number; points: TradeBubble[] }>()

export function displayedTradeBubbles(bar: TradeBar, mode: BigTradeMode, minimum: number): Iterable<TradeBubble> {
  if (mode === 'volume') return tradesAboveMinimum(bar, minimum)
  const cached = aggregatedBubbles.get(bar)
  if (cached?.minimum === minimum) return cached.points
  const points = [...aggregateTradeBubbles(tradeBubbles(bar), minimum)]
  aggregatedBubbles.set(bar, { minimum, points })
  return points
}

export const TRADE_BUBBLE_MAX_GAP_US = 10_000
const TRADE_BUBBLE_MAX_SPAN_US = 50_000
const CME_SWEEP_MAX_EVENT_GAP_NS = 1_000_000n
const CME_SWEEP_MAX_EVENT_SPAN_NS = 2_000_000n

type BubbleRun = { point: TradeBubble; firstPrice: number; lastTimeUs: number }
type MatchingRun = BubbleRun & { flatTrades?: BubbleRun[] }
type CmeRun = BubbleRun & { firstEventTimeNs: bigint; lastEventTimeNs: bigint }

function withinBubbleWindow(run: BubbleRun, timeUs: number): boolean {
  return timeUs - run.lastTimeUs <= TRADE_BUBBLE_MAX_GAP_US &&
    timeUs - run.point.trade.timeUs <= TRADE_BUBBLE_MAX_SPAN_US
}

function appendBubbleRun(run: BubbleRun, next: BubbleRun, price: number): void {
  const { point } = run
  if (point.count === undefined) point.trade = { ...point.trade }
  point.trade.size += next.point.trade.size
  point.trade.price = price
  point.count = (point.count ?? 1) + (next.point.count ?? 1)
  run.lastTimeUs = next.lastTimeUs
}

function* matchingEventRuns(trades: Iterable<TradeBubble>): Iterable<MatchingRun> {
  let event: BubbleRun | undefined
  let samePrice: BubbleRun[] = []
  function* flushEvent() {
    if (event) yield event.point.sweep ? event : { ...event, flatTrades: samePrice }
    samePrice = []
  }
  for (const { trade } of trades) {
    const next = { point: { trade }, firstPrice: trade.price, lastTimeUs: trade.timeUs }
    const eventTime = trade.venue === 'CME' ? trade.eventTimeNs : undefined
    if (event && eventTime !== undefined && event.point.trade.eventTimeNs === eventTime &&
        event.point.trade.side === trade.side && withinBubbleWindow(event, trade.timeUs)) {
      const previousPrice = event.point.trade.price
      const price = trade.side === 'buy' ? Math.max(previousPrice, trade.price) : Math.min(previousPrice, trade.price)
      if (trade.price !== previousPrice) event.point.sweep = true
      appendBubbleRun(event, next, price)
      if (event.point.sweep) samePrice.length = 0
      else samePrice.push(next)
      continue
    }
    if (event) yield* flushEvent()
    event = undefined
    if (eventTime === undefined) yield next
    else {
      event = { ...next, point: { trade } }
      samePrice.push(next)
    }
  }
  if (event) yield* flushEvent()
}

function extendsCmeRun(previous: CmeRun, next: BubbleRun, nextEventTimeNs: bigint): boolean {
  const first = previous.point.trade
  const second = next.point.trade
  if (first.side !== second.side || !withinBubbleWindow(previous, second.timeUs) ||
      next.lastTimeUs - first.timeUs > TRADE_BUBBLE_MAX_SPAN_US) return false
  const eventGap = nextEventTimeNs - previous.lastEventTimeNs
  return eventGap > 0n && eventGap <= CME_SWEEP_MAX_EVENT_GAP_NS &&
    nextEventTimeNs - previous.firstEventTimeNs <= CME_SWEEP_MAX_EVENT_SPAN_NS &&
    (second.side === 'buy' ? next.firstPrice >= first.price : next.firstPrice <= first.price)
}

function* tradeBubbleRuns(trades: Iterable<TradeBubble>): Iterable<BubbleRun> {
  let cme: CmeRun | undefined
  const flatTrades: BubbleRun[][] = []
  function* flush() {
    if (cme?.point.sweep) yield cme
    else for (const rows of flatTrades) yield* rows
    flatTrades.length = 0
  }
  for (const run of matchingEventRuns(trades)) {
    const { venue, eventTimeNs } = run.point.trade
    if (venue !== 'CME' || eventTimeNs === undefined) {
      if (cme) yield* flush()
      cme = undefined
      yield run
      continue
    }
    if (cme && extendsCmeRun(cme, run, eventTimeNs)) {
      appendBubbleRun(cme, run, run.point.trade.price)
      if (run.point.sweep) cme.point.sweep = true
      cme.lastEventTimeNs = eventTimeNs
    } else {
      if (cme) yield* flush()
      cme = { point: run.point, firstPrice: run.firstPrice, lastTimeUs: run.lastTimeUs,
        firstEventTimeNs: eventTimeNs, lastEventTimeNs: eventTimeNs }
    }
    // Keep ordinary prints available to the same-price aggregator until a cross-price match is present.
    if (cme.point.sweep) flatTrades.length = 0
    else if (run.flatTrades) flatTrades.push(run.flatTrades)
  }
  if (cme) yield* flush()
}

export function* aggregateTradeBubbles(trades: Iterable<TradeBubble>, minimum: number): Iterable<TradeBubble> {
  type Group = BubbleRun & { key: string }
  const active = new Map<string, Group>()
  // Preserve first-trade order for equal-size ranking and worker row lookups.
  const pending = new Set<Group>()
  const passesMinimum = ({ trade }: TradeBubble) => minimum === 0 || trade.price * trade.size >= minimum
  // The input is ordered and already clipped at the replay cursor.
  for (const run of tradeBubbleRuns(trades)) {
    const { trade } = run.point
    for (const group of pending) {
      if (withinBubbleWindow(group, trade.timeUs)) break
      pending.delete(group)
      if (active.get(group.key) === group) active.delete(group.key)
      if (passesMinimum(group.point)) yield group.point
    }
    const key = `${trade.venue ?? 'Bybit'}:${trade.side}:${trade.price}`
    const group = run.point.sweep ? undefined : active.get(key)
    if (group && withinBubbleWindow(group, trade.timeUs)) {
      appendBubbleRun(group, run, trade.price)
    } else {
      const next = { ...run, key }
      pending.add(next)
      if (!run.point.sweep) active.set(key, next)
    }
  }
  for (const { point } of pending) if (passesMinimum(point)) yield point
}

function* tradesAboveMinimum(bar: TradeBar, minimum: number): Iterable<TradeBubble> {
  for (const point of tradeBubbles(bar)) {
    if (minimum === 0 || point.trade.price * point.trade.size >= minimum) yield point
  }
}

export interface HourSamples {
  times: ArrayLike<number>
  volume: ArrayLike<number>
  firstPrices: ArrayLike<number>
  bybitTimes?: ArrayLike<number>
  bybitPrices?: ArrayLike<number>
  points: TradeBubble[]
}

export class AccumulatedHour implements HourSamples {
  readonly times: number[] = []
  readonly volume: number[] = [0]
  readonly firstPrices: number[] = []
  readonly bybitTimes: number[] = []
  readonly bybitPrices: number[] = []
  readonly points: TradeBubble[] = []

  add(trade: BybitTrade, hour: number, minimum: number): void {
    const offset = Math.floor(trade.timeUs / 1000) - hour
    this.addSample(offset, trade.size, trade.price)
    if (!trade.venue && this.bybitTimes.at(-1) !== offset) {
      this.bybitTimes.push(offset)
      this.bybitPrices.push(trade.price)
    }
    if (minimum === 0 || trade.price * trade.size >= minimum) this.points.push({ trade })
  }

  append(other: HourSamples): void {
    const previousTotal = this.volume[this.times.length]
    for (let index = 0; index < other.times.length; index++) {
      const offset = other.times[index]
      if (offset !== this.times.at(-1)) {
        this.times.push(offset)
        this.firstPrices.push(other.firstPrices[index])
      }
      this.volume[this.times.length] = previousTotal + other.volume[index + 1]
    }
    for (let index = 0; index < (other.bybitTimes?.length ?? 0); index++) {
      const offset = other.bybitTimes![index]
      if (this.bybitTimes.at(-1) !== offset) {
        this.bybitTimes.push(offset)
        this.bybitPrices.push(other.bybitPrices![index])
      }
    }
    for (const point of other.points) this.points.push(point)
  }

  pack(): HourSamples {
    return { times: Uint32Array.from(this.times), volume: Float64Array.from(this.volume),
      firstPrices: Float64Array.from(this.firstPrices), bybitTimes: Uint32Array.from(this.bybitTimes),
      bybitPrices: Float64Array.from(this.bybitPrices), points: this.points }
  }

  private addSample(offset: number, size: number, price: number): void {
    const total = this.volume[this.times.length] + size
    if (offset !== this.times.at(-1)) {
      this.times.push(offset)
      this.firstPrices.push(price)
    }
    this.volume[this.times.length] = total
  }
}

function lowerBound(length: number, time: number, at: (index: number) => number): number {
  let lo = 0
  let hi = length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (at(mid) < time) lo = mid + 1
    else hi = mid
  }
  return lo
}

export function includeHour(bar: TradeBar, section: HourSamples, hour: number, fromUs: number, untilUs: number): void {
  const lo = lowerBound(section.times.length, fromUs / 1000 - hour, index => section.times[index])
  const hi = lowerBound(section.times.length, untilUs / 1000 - hour, index => section.times[index])
  if (lo < hi) {
    bar.volume += section.volume[hi] - section.volume[lo]
    bar.firstPrice ??= section.firstPrices[lo]
    const times = section.bybitTimes ?? section.times
    const prices = section.bybitPrices ?? section.firstPrices
    const index = lowerBound(times.length, fromUs / 1000 - hour, item => times[item])
    if (times[index] < untilUs / 1000 - hour) bar.firstBybitPrice ??= prices[index]
  }
  const points = section.points
  const from = lowerBound(points.length, fromUs, index => points[index].trade.timeUs)
  const until = lowerBound(points.length, untilUs, index => points[index].trade.timeUs)
  if (from < until) bar.pointRanges.push({ points, from, until })
}

export function orderTradeHours(hours: Iterable<number>, anchorUs?: number): number[] {
  return [...hours].sort((a, b) => {
    if (anchorUs === undefined) return a - b
    const aPast = a * 1000 < anchorUs
    const bPast = b * 1000 < anchorUs
    if (aPast !== bPast) return aPast ? -1 : 1
    return aPast ? b - a : a - b
  })
}

export function archiveLookahead(hours: readonly number[], source: Partial<Pick<CombinedBybitSource, 'prefetchArchivedHour'>>,
  signal: AbortSignal): (index: number) => void {
  const ahead = 3
  let next = 0
  return index => {
    if (signal.aborted) return
    while (next < Math.min(hours.length, index + ahead + 1)) {
      const hour = hours[next++]
      void source.prefetchArchivedHour?.(hour).catch(() => undefined)
    }
  }
}

export class HistoryPageSamples {
  private readonly samples = new WeakMap<OkxTradePage, HourSamples>()

  constructor(private readonly minimum: number) {}

  private prepare(page: OkxTradePage, hour: number): HourSamples {
    const cached = this.samples.get(page)
    if (cached) return cached
    const samples = new AccumulatedHour()
    for (const row of page.rows) samples.add(row, hour, this.minimum)
    this.samples.set(page, samples)
    return samples
  }

  accept(range: TradeRange, source: Pick<CombinedBybitSource, 'historyPages'>): void {
    for (let hour = hourOf(range.fromUs / 1000); hour * 1000 < range.untilUs; hour += BYBIT_HOUR_MS) {
      const pages = source.historyPages(hour)
      const first = lowerBound(pages.length, range.fromUs + 1, index => pages[index].untilUs)
      for (let index = first; index < pages.length && pages[index].fromUs < range.untilUs; index++) this.prepare(pages[index], hour)
    }
  }

  include(bar: TradeBar, pages: readonly OkxTradePage[], socket: HourSamples | undefined, hour: number, fromUs: number, untilUs: number): void {
    let cursor = fromUs
    const first = lowerBound(pages.length, fromUs + 1, index => pages[index].untilUs)
    for (let index = first; index < pages.length && pages[index].fromUs < untilUs; index++) {
      const page = pages[index]
      if (socket && page.fromUs > cursor) includeHour(bar, socket, hour, cursor, page.fromUs)
      const stop = Math.min(untilUs, page.untilUs)
      if (page.rows.length) includeHour(bar, this.prepare(page, hour), hour, Math.max(cursor, page.fromUs), stop)
      cursor = stop
    }
    if (socket && cursor < untilUs) includeHour(bar, socket, hour, cursor, untilUs)
  }
}

interface FlowHour {
  cursor: number
  samples: HourSamples
  complete: boolean
  archived: boolean
  fallbackArchive?: boolean
}

interface HourCache extends DBSchema {
  hours: { key: [string, number]; value: FlowHour & { hour: number } }
}

let cache: ReturnType<typeof openDB<HourCache>> | undefined
function database() {
  return cache ??= openDB<HourCache>('workstation-bybit-computed-hours', 1, {
    upgrade: db => db.createObjectStore('hours'),
  })
}

interface HourScan extends TradeRange {
  hour: number
  samples: AccumulatedHour
  complete: boolean
  archived: boolean
  fallbackArchive: boolean
}

const hourOf = (time: number) => Math.floor(time / BYBIT_HOUR_MS) * BYBIT_HOUR_MS

export class OrderFlowBars {
  private readonly hours = new Map<number, FlowHour>()
  private readonly checked = new Set<number>()
  private readonly bars = new Map<number, TradeBar>()
  private readonly history: HistoryPageSamples

  constructor(readonly key: string, private readonly minimum: number) {
    this.history = new HistoryPageSamples(minimum)
  }

  read(start: number, untilUs: number, source: CombinedBybitSource): TradeBar {
    const cached = this.bars.get(start)
    if (cached?.cursor === untilUs) return cached
    const bar: TradeBar = { cursor: untilUs, volume: 0, pointRanges: [], complete: true }
    for (let hour = hourOf(start); hour * 1000 < untilUs; hour += BYBIT_HOUR_MS) {
      const rangeEnd = Math.min((hour + BYBIT_HOUR_MS) * 1000, untilUs)
      const begin = Math.max(start, hour) * 1000
      const section = this.hours.get(hour)
      if (section?.archived) includeHour(bar, section.samples, hour, begin, Math.min(section.cursor, rangeEnd))
      else this.history.include(bar, source.historyPages(hour), section?.samples, hour, begin, rangeEnd)
      bar.complete &&= section?.archived ? section.complete && section.cursor >= rangeEnd : source.hasCapturedCoverage(begin, rangeEnd)
    }
    this.bars.set(start, bar)
    return bar
  }

  acceptHistory(range: TradeRange, source: CombinedBybitSource): void {
    this.history.accept(range, source)
    this.invalidateBars(range)
  }

  invalidate(range: TradeRange): void {
    if (range.replaceArchive) {
      for (const hour of this.checked) {
        if (hour * 1000 < range.untilUs && (hour + BYBIT_HOUR_MS) * 1000 > range.fromUs) this.checked.delete(hour)
      }
      this.invalidateBars(range)
    }
    for (const [hour, section] of this.hours) {
      if ((!section.archived || section.fallbackArchive || range.replaceArchive) &&
          hour * 1000 < range.untilUs && (hour + BYBIT_HOUR_MS) * 1000 > range.fromUs) {
        this.hours.delete(hour)
        this.invalidateBars({ fromUs: hour * 1000, untilUs: (hour + BYBIT_HOUR_MS) * 1000 })
      }
    }
  }

  private invalidateBars({ fromUs, untilUs }: TradeRange): void {
    for (const [start, bar] of this.bars) {
      if (start * 1000 < untilUs && bar.cursor > fromUs) this.bars.delete(start)
    }
  }

  async load(starts: readonly number[], timeframe: string, cursor: number, source: CombinedBybitSource, signal: AbortSignal,
    onUpdate: (range?: TradeRange) => void, cashOnly = false, endAt?: (start: number) => number): Promise<void> {
    const requested = new Set<number>()
    for (const start of starts) {
      if (start * 1000 >= cursor) break
      const end = Math.min(cursor, endAt?.(start) ?? nextOpenTime(start, timeframe) * 1000)
      const ranges = cashOnly ? cashRanges(start, end / 1000) : [[start, end / 1000]]
      for (const [from, until] of ranges) {
        for (let hour = hourOf(from); hour < until; hour += BYBIT_HOUR_MS) {
          if (source.shouldScanTradeHour(hour)) requested.add(hour)
        }
      }
    }
    for (const day of source.downloadedDays) {
      for (let hour = day; hour < day + BYBIT_DAY_MS; hour += BYBIT_HOUR_MS) requested.add(hour)
    }
    // NT8 keeps compact day data for revisits. Discard expanded prints outside the current scan.
    if (source.nt8) {
      for (const hour of this.hours.keys()) {
        if (requested.has(hour)) continue
        this.hours.delete(hour)
        this.invalidateBars({ fromUs: hour * 1000, untilUs: (hour + BYBIT_HOUR_MS) * 1000 })
      }
    }
    const pending = [...requested].filter(hour => source.isArchiveRequested(hour) && !this.checked.has(hour)).sort((a, b) => a - b)
    if (pending.length) {
      await this.restore(pending, source, signal)
      onUpdate()
    }
    const groups: HourScan[][] = []
    for (const hour of orderTradeHours(requested, source.downloadAnchorUs)) {
      const section = this.hours.get(hour)
      const fromUs = section?.cursor ?? hour * 1000
      const untilUs = Math.min((hour + BYBIT_HOUR_MS) * 1000, cursor)
      if (untilUs <= fromUs) continue
      const scan = { hour, fromUs, untilUs, samples: new AccumulatedHour(), complete: true, archived: true, fallbackArchive: false }
      const group = groups.at(-1)
      if (group && group.length < (source.localArchive ? 24 : 6) && group.at(-1)?.untilUs === fromUs &&
          !source.isArchiveRequested(hour) && !source.isArchiveRequested(group[0].hour)) group.push(scan)
      else groups.push([scan])
    }
    const prefetch = archiveLookahead(groups.map(group => group[0].hour), source, signal)
    for (let index = 0; index < groups.length; index++) {
      signal.throwIfAborted()
      prefetch(index)
      const group = groups[index]
      const range = { fromUs: group[0].fromUs, untilUs: group.at(-1)!.untilUs }
      onUpdate(range)
      await this.scan(group, range, source, signal)
      onUpdate()
    }
  }

  private async restore(hours: readonly number[], source: CombinedBybitSource, signal: AbortSignal): Promise<void> {
    try {
      const db = await database()
      const range = IDBKeyRange.bound([this.key, hours[0]], [this.key, hours.at(-1)!])
      const restored = await db.getAll('hours', range)
      const requested = new Set(hours)
      signal.throwIfAborted()
      for (const { hour, ...section } of restored) {
        if (!requested.has(hour)) continue
        if (section.fallbackArchive && await source.isOkxArchiveCachedAt(hour)) continue
        signal.throwIfAborted()
        this.hours.set(hour, section)
        this.checked.add(hour)
        this.invalidateBars({ fromUs: hour * 1000, untilUs: section.cursor })
      }
    } catch {
      signal.throwIfAborted()
    }
    for (const hour of hours) this.checked.add(hour)
  }

  private async scan(group: HourScan[], range: TradeRange, source: CombinedBybitSource, signal: AbortSignal): Promise<void> {
    let tradeIndex = 0
    let coverageIndex = 0
    let scannedUntil = range.fromUs
    await source.visitTrades(range, trade => {
      while (trade.timeUs >= group[tradeIndex].untilUs) tradeIndex++
      const { samples, hour } = group[tradeIndex]
      samples.add(trade, hour, this.minimum)
    }, signal, coverage => {
      scannedUntil = coverage.untilUs
      while (coverageIndex < group.length && group[coverageIndex].untilUs <= coverage.fromUs) coverageIndex++
      for (let index = coverageIndex; index < group.length && group[index].fromUs < coverage.untilUs; index++) {
        group[index].complete &&= coverage.complete
        group[index].archived &&= coverage.archived
        group[index].fallbackArchive ||= !!coverage.fallbackArchive
      }
    }, false)
    signal.throwIfAborted()
    const persist: (FlowHour & { hour: number })[] = []
    for (const scan of group) {
      if (scannedUntil <= scan.fromUs) break
      const { hour } = scan
      const previous = this.hours.get(hour)
      const cursor = Math.min(scan.untilUs, scannedUntil)
      const samples = previous?.samples instanceof AccumulatedHour ? previous.samples : scan.samples
      if (samples !== scan.samples) samples.append(scan.samples)
      const complete = (previous?.complete ?? true) && scan.complete
      const archived = (previous?.archived ?? true) && scan.archived
      const sealed = archived && cursor === (hour + BYBIT_HOUR_MS) * 1000
      const fallbackArchive = (previous?.fallbackArchive ?? false) || scan.fallbackArchive
      const section = { cursor, samples: sealed ? samples.pack() : samples, complete, archived, fallbackArchive }
      this.hours.set(hour, section)
      if (sealed && !source.localArchive) persist.push({ ...section, hour })
    }
    this.invalidateBars({ fromUs: range.fromUs, untilUs: scannedUntil })
    if (persist.length) void this.save(persist)
  }

  private async save(hours: (FlowHour & { hour: number })[]): Promise<void> {
    try {
      const db = await database()
      const tx = db.transaction('hours', 'readwrite')
      await Promise.all([...hours.map(section => tx.store.put(section, [this.key, section.hour])), tx.done])
    } catch {
      // Computed data remains available in memory if storage is unavailable.
    }
  }
}
