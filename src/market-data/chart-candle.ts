import type { KLineData } from 'klinecharts'
import { isNqEffortSymbol } from './candle-effort'
import type { MarketCandle } from './models'
import { isRangePeriod, type RangeCandle } from './range-bars'
import { nextOpenTime } from './intervals'

export type RangeChartCandle = KLineData & {
  range?: RangeCandle['range']
  rangeLastTime?: number
  candleEffort?: MarketCandle['effort']
  nqTimeframe?: string
  databentoClosed?: boolean
  cashPrices?: MarketCandle['cashPrices']
}

export function chartCandleBounds(candle: Pick<RangeChartCandle, 'timestamp' | 'range'>, period: string) {
  const { range, timestamp } = candle
  if (range) return { fromUs: range.startUs, untilUs: range.endUs + Number(range.endId !== undefined) }
  return { fromUs: timestamp * 1000, untilUs: nextOpenTime(timestamp, period) * 1000 }
}

export function toChartCandle(candle: MarketCandle): RangeChartCandle {
  const { openTime, open, high, low, close, source, tickVolume } = candle
  const range = isRangePeriod(candle.timeframe) && 'range' in candle ? candle as RangeCandle : undefined
  return {
    timestamp: openTime,
    open: Number(open),
    high: Number(high),
    low: Number(low),
    close: Number(close),
    ...(range && { range: range.range, rangeLastTime: range.closeTime }),
    ...((source === 'databento-cme' || source === 'nt8') && {
      databentoClosed: candle.isClosed,
      // NT8 time bars identify NQ even when the gateway supplies only OHLCV.
      ...(isNqEffortSymbol(candle.symbol) && { nqTimeframe: candle.timeframe }),
    }),
    ...(candle.isClosed && candle.effort && { candleEffort: candle.effort }),
    ...(candle.isClosed && candle.cashPrices !== undefined && { cashPrices: candle.cashPrices }),
    ...(source === 'ctrader'
      ? { volume: tickVolume, volumeKind: 'quotes', ctraderClosed: candle.isClosed }
      : { volume: Number(candle.volume), turnover: Number(candle.quoteVolume) }),
  }
}
