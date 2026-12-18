import type { BybitTrade } from '../bybit/trades'
import { alignOpenTime, nextOpenTime } from '../intervals'
import type { MarketCandle } from '../models'

type Common = { timeUs: number; seq: number; capturedUs: number; bid: number | null; ask: number | null }
type Quote = Common & { type: 'quote'; bidSize: number; askSize: number }
type Trade = Common & { type: 'trade'; price: number; size: number; side: 'buy' | 'sell' | null; sideSource: 'quote' | 'unknown' }
export interface Batch {
  v: 1
  type: 'status'
  symbol: string
  streamId: string
  mode: 'nt8' | 'synthetic'
  upstream: 'waiting' | 'connected' | 'disconnected' | 'unavailable'
  subscribed: boolean
  gap: boolean
  recovery?: 'delay' | 'duplicate' | 'silent' | null
  rawLagMs?: number
  failed?: boolean
  events: (Quote | Trade)[]
}

function validEvent(e: Quote | Trade): boolean {
  if (!e || !Number.isSafeInteger(e.seq) || e.seq <= 0 || !Number.isSafeInteger(e.timeUs) || e.timeUs <= 0 ||
    !Number.isSafeInteger(e.capturedUs) || e.capturedUs <= 0 ||
    !(e.bid === null || Number.isFinite(e.bid)) || !(e.ask === null || Number.isFinite(e.ask))) return false
  if (e.type === 'quote') return Number.isSafeInteger(e.bidSize) && Number.isSafeInteger(e.askSize)
  return e.type === 'trade' && Number.isFinite(e.price) && Number.isSafeInteger(e.size) && e.size > 0 &&
    (e.side === null ? e.sideSource === 'unknown' : e.sideSource === 'quote' && e.bid !== null && e.ask !== null &&
      e.bid < e.ask && ((e.side === 'buy' && e.price >= e.ask) || (e.side === 'sell' && e.price <= e.bid)))
}

export function parseBatch(raw: string, symbol: string): Batch {
  const b: Batch = JSON.parse(raw)
  if (b?.v !== 1 || b.type !== 'status' || b.symbol !== symbol || typeof b.streamId !== 'string' || !b.streamId ||
      !['nt8', 'synthetic'].includes(b.mode) || typeof b.subscribed !== 'boolean' || typeof b.gap !== 'boolean' ||
      (b.recovery != null && (!['delay', 'duplicate', 'silent'].includes(b.recovery) || !Number.isSafeInteger(b.rawLagMs))) ||
      (b.failed !== undefined && typeof b.failed !== 'boolean') ||
      !['waiting', 'connected', 'disconnected', 'unavailable'].includes(b.upstream) ||
      !Array.isArray(b.events) || b.events.length > 512 || !b.events.every(validEvent) ||
      (b.events.length && (!b.subscribed || b.upstream !== 'connected'))) throw new Error('NT8 行情格式错误')
  return b
}

function append(bars: MarketCandle[], symbol: string, timeframe: string, trade: Trade): void {
  const time = Math.floor(trade.timeUs / 1000)
  const last = bars.at(-1)
  const { price, size } = trade
  if (!last || time > last.closeTime) {
    const openTime = alignOpenTime(time, timeframe, 'floor')
    if (last) last.isClosed = true
    bars.push({ source: 'nt8', symbol, timeframe, openTime, closeTime: nextOpenTime(openTime, timeframe) - 1,
      open: String(price), high: String(price), low: String(price), close: String(price),
      volume: String(size), quoteVolume: String(price * size), tradeCount: 1, isClosed: false })
  } else {
    last.high = String(Math.max(Number(last.high), price))
    last.low = String(Math.min(Number(last.low), price))
    last.close = String(price)
    last.volume = String(Number(last.volume) + size)
    last.quoteVolume = String(Number(last.quoteVolume) + price * size)
    last.tradeCount++
  }
}

interface Snapshot {
  candle: MarketCandle
  streamId: string
  resume: number
  through: number
  coveredUntil: number
  before?: number
}

export class Nt8Stream {
  revision = 0
  streamId = ''
  captureStartUs = Date.now() * 1000
  seq = 0
  incomplete = false
  quote?: Quote
  last?: Trade | Quote
  trades: Trade[] = []
  unknown = 0
  private readonly snapshots = new Map<string, Snapshot>()
  private readonly series = new Map<string, MarketCandle[]>()

  constructor(readonly symbol: string, readonly venue: 'CME' | 'NT8' = 'CME') {}

  seed(snapshot: Snapshot) {
    const { timeframe } = snapshot.candle
    const previous = this.snapshots.get(timeframe)
    if ((this.streamId && snapshot.streamId !== this.streamId) ||
      (previous && previous.streamId === snapshot.streamId && previous.through > snapshot.through)) return
    // Start at request time so trades in a new bucket during the HTTP read survive.
    if (!this.streamId) {
      this.streamId = snapshot.streamId
      this.seq = snapshot.resume
    }
    this.snapshots.set(timeframe, snapshot)
    this.series.delete(timeframe)
  }

  private coveredBySnapshot(timeframe: string, trade: Trade) {
    const base = this.snapshots.get(timeframe)
    if (!base) return false
    const ms = Math.floor(trade.timeUs / 1000)
    // Recovered ticks are sequenced when read, potentially seconds after
    // their exchange time. Only the explicit half-open cutoff owns that seam.
    if (base.before !== undefined) return ms < base.before
    return ms < base.candle.openTime || (ms < base.coveredUntil && trade.seq <= base.through)
  }

  // Delayed prints still count for order flow, but cannot change a newer historical snapshot.
  firstCandleChange(timeframe: string, batch: Batch, after: number) {
    let first = Infinity
    for (const e of batch.events) {
      if (e.type === 'trade' && e.seq > after && !this.coveredBySnapshot(timeframe, e)) first = Math.min(first, e.timeUs)
    }
    return first
  }

  private appendTrade(bars: MarketCandle[], timeframe: string, trade: Trade) {
    if (!this.coveredBySnapshot(timeframe, trade)) append(bars, this.symbol, timeframe, trade)
  }

  bars(timeframe: string): MarketCandle[] {
    let rows = this.series.get(timeframe)
    if (!rows) {
      const base = this.snapshots.get(timeframe)
      rows = base ? [{ ...base.candle }] : []
      for (const trade of this.trades) this.appendTrade(rows, timeframe, trade)
      this.series.set(timeframe, rows)
    }
    return rows
  }

  accept(batch: Batch) {
    if (batch.symbol !== this.symbol) throw new Error('NT8 行情品种不匹配')
    const reset = batch.gap || (!!this.streamId && this.streamId !== batch.streamId)
    // Check continuity before mutating any aggregates. A hole requests a replay from the last committed cursor.
    let next = reset ? (batch.events[0]?.seq ?? 1) - 1 : this.seq
    for (const e of batch.events) {
      if (e.seq <= next) continue
      if (e.seq !== next + 1) throw new Error('NT8 序号不连续')
      next = e.seq
    }
    if (reset) {
      this.incomplete = true
      this.captureStartUs = Date.now() * 1000
      this.seq = (batch.events[0]?.seq ?? 1) - 1
      this.trades = []
      this.unknown = 0
      this.quote = this.last = undefined
      this.snapshots.clear()
      this.series.clear()
    }
    this.streamId = batch.streamId
    const previousEnd = this.trades.at(-1)?.timeUs ?? -Infinity
    let earliest = Infinity
    let rebuild = reset
    for (const e of batch.events) {
      if (e.seq <= this.seq) continue
      this.seq = e.seq
      this.last = e
      if (e.type === 'quote') { this.quote = e; continue }
      earliest = Math.min(earliest, e.timeUs)
      if (e.side === null) this.unknown++
      if (e.timeUs < (this.trades.at(-1)?.timeUs ?? 0)) rebuild = true
      this.trades.push(e)
      if (!rebuild) for (const [period, bars] of this.series) this.appendTrade(bars, period, e)
    }
    if (rebuild) this.trades.sort((a, b) => a.timeUs - b.timeUs || a.seq - b.seq)
    // The scan cursor is exclusive. Only tied/late prints can change data
    // already delivered, regardless of the feed's delay against wall time.
    let invalidateFrom = earliest <= previousEnd ? earliest : Infinity
    if (this.trades.length > 150_000) {
      invalidateFrom = this.trades[0].timeUs
      for (const t of this.trades.splice(0, 15_000)) if (!t.side) this.unknown--
      this.captureStartUs = this.trades[0].timeUs
      this.incomplete = rebuild = true
    }
    if (reset) this.revision++
    if (rebuild) this.series.clear()
    return { earliest, previousEnd, rebuild, reset, invalidateFrom }
  }

  read(fromUs: number, untilUs: number, numericId = false): BybitTrade[] {
    let lo = 0
    let hi = this.trades.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (this.trades[mid].timeUs < fromUs) lo = mid + 1
      else hi = mid
    }
    const rows: BybitTrade[] = []
    for (let i = lo; i < this.trades.length && this.trades[i].timeUs < untilUs; i++) {
      const { timeUs, price, size, side, seq } = this.trades[i]
      if (side) rows.push({ venue: this.venue, timeUs, price, size, side, id: numericId ? String(seq) : this.streamId + '-' + seq })
    }
    return rows
  }
}
