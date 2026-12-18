import type { Datafeed, Period, SymbolInfo } from '@klinecharts/pro'
import type { VisibleRange } from 'klinecharts'
import { toChartCandle, type RangeChartCandle } from '../market-data/chart-candle'
import { readIndicatorHistory } from '../market-data/indicator-history'
import { nextOpenTime } from '../market-data/intervals'
import type { Nt8Market } from '../market-data/nt8/market'
import { calculateIvb, ivbSession, ivbStep, type IvbMinutes, type IvbPoint, type IvbRule } from './ivb'
import { newYorkCashWindows, type MarketSessionWindow } from './market-session-times'

const minute = 60_000
const oneMinute: Period = { text: '1m', multiplier: 1, timespan: 'minute' }

export function ivbBarEnd(bar: RangeChartCandle) {
  // The trade that breaks a Range bar belongs to the following bar.
  return bar.range ? bar.range.endUs / 1000 : nextOpenTime(bar.timestamp, bar.nqTimeframe!)
}

interface Session {
  open: number
  close: number
  requested: number
  points: (IvbPoint | undefined)[]
  advance: ReturnType<typeof ivbSession>
}

/** Keep minute history separate from the displayed candles and their live subscription. */
export class IvbHistory {
  private readonly sessions = new Map<number, Session>()
  private request?: AbortController
  private key = ''

  constructor(private readonly feed: Datafeed, private readonly context: () => {
    symbol: SymbolInfo; timeframe: string; until: number; sessionId?: string
  }, private readonly nt8?: Nt8Market) {}

  get until() { return this.context().until }

  reset() {
    this.request?.abort()
    this.request = undefined
    this.sessions.clear()
    this.key = ''
  }

  private selection(minutes: IvbMinutes, rule: IvbRule) {
    const context = this.context()
    const key = JSON.stringify([context.symbol.ticker, context.timeframe, context.sessionId, minutes, rule])
    if (this.key !== key) {
      this.reset()
      this.key = key
    }
    return context
  }

  private missing(candles: readonly RangeChartCandle[], range: Pick<VisibleRange, 'from' | 'to'>, until: number, minutes: IvbMinutes) {
    const first = candles[0]
    const native = ivbStep(first)
    if (native && ![...newYorkCashWindows(first.timestamp, first.timestamp + 1)].some(w => w.open < first.timestamp)) return
    const seen = new Set<number>()
    for (let i = Math.min(range.to, candles.length) - 1; i >= Math.max(0, range.from); i--) {
      const bar = candles[i]
      if (!bar.nqTimeframe) continue
      const end = Math.min(ivbBarEnd(bar), until)
      const windows = [...newYorkCashWindows(bar.timestamp, end)]
      // Week/month bars display the latest available session within the bar.
      for (const window of windows.reverse()) {
        const { open, close } = window
        if (native && first.timestamp <= open) continue
        if (seen.has(open)) break
        seen.add(open)
        const through = Math.floor(Math.min(end, close) / minute) * minute
        if (through < open + Number(minutes) * minute) continue
        const cached = this.sessions.get(open)
        if (!cached || cached.requested < through) return { window, through }
        if (cached.points[(through - open) / minute - 1]) break
      }
    }
  }

  // Read one visible session at a time, newest first. A full cash day is at
  // most 390 minutes, within both the NT8 and local archive page limits.
  async load(candles: readonly RangeChartCandle[], range: Pick<VisibleRange, 'from' | 'to'>, minutes: IvbMinutes, rule: IvbRule) {
    const { symbol, until, timeframe, sessionId } = this.selection(minutes, rule)
    if (this.request || !candles.length || candles[0].nqTimeframe !== timeframe) return false
    const missing = this.missing(candles, range, until, minutes)
    if (!missing) return false
    const { window, through } = missing
    const session = this.sessions.get(window.open) ?? this.createSession(window, minutes, rule)
    const from = session.open + session.points.length * minute
    const request = this.request = new AbortController()
    try {
      let rows: RangeChartCandle[] = await readIndicatorHistory(this.feed, symbol, oneMinute, from, through - 1, request.signal)
      // A ticks-only NT8 gateway can draw Range charts without a BarsRequest
      // endpoint. Only use fully covered local history, never live data in replay.
      if (sessionId === undefined && this.nt8 && rows.length < (through - from) / minute &&
          this.nt8.ticks(symbol.ticker)?.covers(from * 1000, through * 1000)) {
        rows = (await this.nt8.replay.loadCandles('trade', symbol.ticker, '1m', from, through - 1, { signal: request.signal })).map(toChartCandle)
      }
      if (request.signal.aborted) return false
      for (const row of rows) {
        if (row.timestamp !== session.open + session.points.length * minute || row.timestamp + minute > through ||
            row.nqTimeframe !== '1m' || !row.databentoClosed) break
        session.points.push(session.advance(row))
      }
    } catch {
      if (request.signal.aborted) return false
      // Missing history must not initiate another request on every tick.
    } finally {
      if (this.request === request) this.request = undefined
    }
    session.requested = through
    this.sessions.set(session.open, session)
    return true
  }

  private createSession({ open, close }: MarketSessionWindow, minutes: IvbMinutes, rule: IvbRule): Session {
    return { open, close, requested: open, points: [], advance: ivbSession(open, close, minute, minutes, rule) }
  }

  calculate(candles: readonly RangeChartCandle[], minutes: IvbMinutes, rule: IvbRule): Partial<IvbPoint>[] {
    const { until, timeframe } = this.selection(minutes, rule)
    const native = ivbStep(candles[0])
    const result: Partial<IvbPoint>[] = native ? calculateIvb(candles, minutes, rule) : candles.map(() => ({}))
    if (!this.sessions.size || candles[0]?.nqTimeframe !== timeframe) return result
    const sessions = [...this.sessions.values()].sort((a, b) => a.open - b.open)
    let start = 0
    for (const [index, bar] of candles.entries()) {
      if (bar.nqTimeframe !== timeframe || result[index].ready) continue
      while (start < sessions.length && sessions[start].close <= bar.timestamp) start++
      const end = Math.min(ivbBarEnd(bar), until)
      for (let j = start; j < sessions.length && sessions[j].open < end; j++) {
        const { open, close, points, requested } = sessions[j]
        if (native && candles[0].timestamp <= open) continue
        // Keep the latest confirmed state on a forming bar during a minute
        // rollover. A completed read with a gap still leaves that minute blank.
        const through = index === candles.length - 1 ? Math.min(end, requested) : end
        const count = Math.floor((Math.min(through, close) - open) / minute)
        const point = points[count - 1]
        if (point) result[index] = point
      }
    }
    return result
  }
}
