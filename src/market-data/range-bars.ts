import type { CashCandlePrices, MarketCandle } from './models'
import { EffortLevels, isNqEffortSymbol } from './candle-effort'

export const RANGE_PERIODS = { '40r': 40, '80r': 80 } as const
export type RangePeriod = keyof typeof RANGE_PERIODS

export function isRangePeriod(period: string): period is RangePeriod {
  return period === '40r' || period === '80r'
}

export function cmeRangeTickSize(symbol: string): number | undefined {
  if (/^(?:MNQ|NQ|MES|ES)(?:\.FUT|[FGHJKMNQUVXZ]\d{1,4}| \d{2}-\d{2})?$/i.test(symbol)) return 0.25
}

export interface RangeCandle extends MarketCandle {
  range: { startUs: number; endUs: number; startId: number; endId?: number; cash?: CashCandlePrices }
}

export interface RangeHistoryQuery {
  from: number
  until: number
  limit?: number
  forward?: boolean
  cursor?: { until: number; tickIndex?: number }
  signal?: AbortSignal
}

export interface RangeHistoryMarket {
  loadRangeCandles?(symbol: string, period: RangePeriod, query: RangeHistoryQuery):
    Promise<{ candles: RangeCandle[]; hasMore: boolean }>
}

export interface RangeTrade {
  timeUs: number
  id: number
  price: number
  size: number
  side?: 'buy' | 'sell'
}

interface PendingBar {
  first: RangeTrade
  last: RangeTrade
  openTime: number
  highTick: number
  lowTick: number
  volume: number
  turnover: number
  count: number
  cash?: CashCandlePrices
  levels?: EffortLevels
}

export class RangeBarBuilder {
  private bar?: PendingBar
  private readonly collectEffort: boolean

  constructor(private readonly symbol: string, private readonly period: RangePeriod, private readonly tickSize: number,
    private readonly cashWindow?: { open: number; close: number }, private readonly source: MarketCandle['source'] = 'databento-cme') {
    this.collectEffort = isNqEffortSymbol(symbol)
  }

  push(trade: RangeTrade): RangeCandle | undefined {
    const tick = Math.round(trade.price / this.tickSize)
    const bar = this.bar
    if (!bar || Math.max(bar.highTick, tick) - Math.min(bar.lowTick, tick) > RANGE_PERIODS[this.period]) {
      const closed = this.candle(trade.timeUs, trade.id)
      // KLineCharts keys data by timestamp. Preserve separate trades even when
      // more than one Range bar opens within the same capture microsecond.
      const openTime = Math.max(trade.timeUs / 1000, (bar?.openTime ?? 0) + 1 / 4096)
      this.bar = { first: trade, last: trade, openTime, highTick: tick, lowTick: tick,
        volume: trade.size, turnover: trade.price * trade.size, count: 1,
        ...(this.collectEffort && { levels: new EffortLevels() }) }
      this.includeCash(this.bar, trade)
      this.bar.levels?.add(trade.price, trade.size, trade.side)
      return closed
    }
    bar.last = trade
    bar.highTick = Math.max(bar.highTick, tick)
    bar.lowTick = Math.min(bar.lowTick, tick)
    bar.volume += trade.size
    bar.turnover += trade.price * trade.size
    bar.count++
    this.includeCash(bar, trade)
    bar.levels?.add(trade.price, trade.size, trade.side)
  }

  private includeCash(bar: PendingBar, { timeUs, price, size }: RangeTrade) {
    if (!this.cashWindow || timeUs < this.cashWindow.open * 1000 || timeUs >= this.cashWindow.close * 1000) return
    const cash = bar.cash
    if (!cash) {
      bar.cash = { open: price, high: price, low: price, close: price, volume: size, turnover: price * size }
      return
    }
    cash.high = Math.max(cash.high, price)
    cash.low = Math.min(cash.low, price)
    cash.close = price
    cash.volume += size
    cash.turnover += price * size
  }

  candle(endUs?: number, endId?: number): RangeCandle | undefined {
    const bar = this.bar
    if (!bar) return
    const low = bar.lowTick * this.tickSize
    const high = bar.highTick * this.tickSize
    const effort = endUs === undefined ? undefined : bar.levels?.summarize(low, high)
    return { symbol: this.symbol, timeframe: this.period, source: this.source, openTime: bar.openTime,
      closeTime: bar.last.timeUs / 1000, isClosed: endUs !== undefined, open: String(bar.first.price),
      high: String(high), low: String(low), close: String(bar.last.price),
      volume: String(bar.volume), quoteVolume: String(bar.turnover), tradeCount: bar.count,
      ...(effort && { effort }),
      range: { startUs: bar.first.timeUs, startId: bar.first.id, endUs: endUs ?? bar.last.timeUs + 1, endId,
        ...(bar.cash && { cash: { ...bar.cash } }) } }
  }
}
