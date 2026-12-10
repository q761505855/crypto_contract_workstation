import type { MarketCandle } from './models'

export const RANGE_PERIODS = { '40r': 40, '80r': 80 } as const
export type RangePeriod = keyof typeof RANGE_PERIODS

export function isRangePeriod(period: string): period is RangePeriod {
  return period === '40r' || period === '80r'
}

export function cmeRangeTickSize(symbol: string): number | undefined {
  if (/^(?:MNQ|NQ|MES|ES)(?:\.FUT|[FGHJKMNQUVXZ]\d{1,4})?$/i.test(symbol)) return 0.25
}

export interface RangeCandle extends MarketCandle {
  range: { startUs: number; endUs: number; startId: number; endId?: number; cash?: RangeCashPrices }
  effort?: RangeEffort
  flow?: RangeTouchFlow
}

interface RangeCashPrices { open: number; high: number; low: number; close: number; volume: number; turnover: number }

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
  eventTimeNs?: bigint
}

interface RangeEffortSide { volume: number; poc: number }

export interface RangeEffort {
  buy: RangeEffortSide
  sell: RangeEffortSide
  highDelta: number
  lowDelta: number
  highBuyPoc: number
  lowSellPoc: number
}

export interface RangeTouchFlow {
  effort: RangeEffort
  largestBuy: number
  largestSell: number
  sweepBuy: number
  sweepSell: number
  // By tick from the bar low: first trade offset in microseconds, first and last sequence.
  trace?: Float64Array
}

type RangeMatch = { time: bigint; side: 'buy' | 'sell'; tick: number; size: number; crossed: boolean }
type PriceVisit = { firstTime: number; firstSequence: number; lastSequence: number }

interface PendingBar {
  first: RangeTrade
  last: RangeTrade
  openTime: number
  highTick: number
  lowTick: number
  volume: number
  turnover: number
  count: number
  cash?: RangeCashPrices
  levels?: Map<number, { buy: number; sell: number }>
  largestBuy: number
  largestSell: number
  sweepBuy: number
  sweepSell: number
  match?: RangeMatch
  visits?: Map<number, PriceVisit>
}

export class RangeBarBuilder {
  private bar?: PendingBar
  private readonly collectEffort: boolean

  constructor(private readonly symbol: string, private readonly period: RangePeriod, private readonly tickSize: number,
    private readonly cashWindow?: { open: number; close: number }) {
    this.collectEffort = period === '40r' && /^NQ(?:\.FUT|[FGHJKMNQUVXZ]\d{1,4})?$/i.test(symbol)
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
        largestBuy: 0, largestSell: 0, sweepBuy: 0, sweepSell: 0,
        ...(this.collectEffort && { levels: new Map(), ...(!this.cashWindow ||
          trade.timeUs >= this.cashWindow.open * 1000 && trade.timeUs < this.cashWindow.close * 1000 ? { visits: new Map() } : {}) }) }
      this.includeCash(this.bar, trade)
      this.includeSide(this.bar, tick, trade)
      return closed
    }
    bar.last = trade
    bar.highTick = Math.max(bar.highTick, tick)
    bar.lowTick = Math.min(bar.lowTick, tick)
    bar.volume += trade.size
    bar.turnover += trade.price * trade.size
    bar.count++
    this.includeCash(bar, trade)
    this.includeSide(bar, tick, trade)
  }

  private includeSide(bar: PendingBar, tick: number, { side, size, eventTimeNs }: RangeTrade) {
    if (!bar.levels) return
    if (bar.visits) {
      const visit = bar.visits.get(tick)
      if (visit) visit.lastSequence = bar.count
      else bar.visits.set(tick, { firstTime: bar.last.timeUs - bar.first.timeUs, firstSequence: bar.count, lastSequence: bar.count })
    }
    if (!side) { bar.match = undefined; return }
    const level = bar.levels.get(tick) ?? { buy: 0, sell: 0 }
    level[side] += size
    bar.levels.set(tick, level)
    const largest = side === 'buy' ? 'largestBuy' : 'largestSell'
    bar[largest] = Math.max(bar[largest], size)
    if (!eventTimeNs) { bar.match = undefined; return }
    const match = bar.match
    if (match?.time === eventTimeNs && match.side === side) {
      match.size += size
      match.crossed ||= match.tick !== tick
      if (match.crossed) {
        const sweep = side === 'buy' ? 'sweepBuy' : 'sweepSell'
        bar[sweep] = Math.max(bar[sweep], match.size)
      }
    } else {
      bar.match = { time: eventTimeNs, side, tick, size, crossed: false }
    }
  }

  private effort({ levels, lowTick, highTick }: PendingBar): RangeEffort | undefined {
    if (!levels) return
    const buy = { volume: 0, poc: lowTick, peak: 0 }
    const sell = { volume: 0, poc: highTick, peak: 0 }
    let highDelta = 0
    let lowDelta = 0
    let highBuyPoc = highTick
    let lowSellPoc = lowTick
    const edge = Math.floor((highTick - lowTick) / 4)
    for (const [tick, level] of levels) {
      buy.volume += level.buy
      sell.volume += level.sell
      if (level.buy > buy.peak || (level.buy === buy.peak && tick > buy.poc)) {
        buy.peak = level.buy
        buy.poc = tick
      }
      if (level.sell > sell.peak || (level.sell === sell.peak && tick < sell.poc)) {
        sell.peak = level.sell
        sell.poc = tick
      }
      const delta = level.buy - level.sell
      if (tick >= highTick - edge) {
        highDelta += delta
        const peak = levels.get(highBuyPoc)?.buy ?? 0
        if (level.buy > peak || (level.buy === peak && tick > highBuyPoc)) highBuyPoc = tick
      }
      if (tick <= lowTick + edge) {
        lowDelta += delta
        const peak = levels.get(lowSellPoc)?.sell ?? 0
        if (level.sell > peak || (level.sell === peak && tick < lowSellPoc)) lowSellPoc = tick
      }
    }
    return { buy: { volume: buy.volume, poc: buy.poc * this.tickSize },
      sell: { volume: sell.volume, poc: sell.poc * this.tickSize },
      highDelta, lowDelta, highBuyPoc: highBuyPoc * this.tickSize, lowSellPoc: lowSellPoc * this.tickSize }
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

  private priceTrace(bar: PendingBar): Float64Array | undefined {
    if (!bar.visits) return
    const trace = new Float64Array((bar.highTick - bar.lowTick + 1) * 3)
    for (const [tick, visit] of bar.visits) {
      const index = (tick - bar.lowTick) * 3
      trace[index] = visit.firstTime
      trace[index + 1] = visit.firstSequence
      trace[index + 2] = visit.lastSequence
    }
    return trace
  }

  candle(endUs?: number, endId?: number): RangeCandle | undefined {
    const bar = this.bar
    if (!bar) return
    const effort = this.effort(bar)
    return { symbol: this.symbol, timeframe: this.period, source: 'databento-cme', openTime: bar.openTime,
      closeTime: bar.last.timeUs / 1000, isClosed: endUs !== undefined, open: String(bar.first.price),
      high: String(bar.highTick * this.tickSize), low: String(bar.lowTick * this.tickSize), close: String(bar.last.price),
      volume: String(bar.volume), quoteVolume: String(bar.turnover), tradeCount: bar.count,
      ...(effort && { flow: { effort, largestBuy: bar.largestBuy, largestSell: bar.largestSell,
        sweepBuy: bar.sweepBuy, sweepSell: bar.sweepSell, trace: this.priceTrace(bar) }, ...(endUs !== undefined && { effort }) }),
      range: { startUs: bar.first.timeUs, startId: bar.first.id, endUs: endUs ?? bar.last.timeUs + 1, endId,
        ...(bar.cash && { cash: { ...bar.cash } }) } }
  }
}
