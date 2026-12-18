import type {
  ChartProOptions,
  Datafeed,
  Period,
  SymbolInfo,
} from '@klinecharts/pro'
import type { ChartIndicatorPreferences } from './indicator-preferences'
import type { CandleType, TooltipShowRule } from 'klinecharts'
import { readCandleColor, readCandleTransparency, readCandleType, type CandleDirection } from './candle-preferences'
import { WORKSTATION_TIMEFRAMES } from '../market-data/intervals'
import { cmeRangeTickSize, isRangePeriod, RANGE_PERIODS } from '../market-data/range-bars'

export const DEFAULT_SYMBOL: SymbolInfo = Object.freeze({
  exchange: 'BINANCE',
  market: 'USDT-M PERPETUAL',
  name: 'Bitcoin / Tether USDT Perpetual',
  shortName: 'BTCUSDT',
  ticker: 'BTCUSDT',
  priceCurrency: 'USDT',
  type: 'PERPETUAL',
  pricePrecision: 2,
  volumePrecision: 3,
})

export const SUPPORTED_PERIODS: readonly Period[] = Object.freeze([
  { multiplier: 1, timespan: 'minute', text: '1m' },
  { multiplier: 3, timespan: 'minute', text: '3m' },
  { multiplier: 5, timespan: 'minute', text: '5m' },
  { multiplier: 15, timespan: 'minute', text: '15m' },
  { multiplier: 30, timespan: 'minute', text: '30m' },
  { multiplier: 1, timespan: 'hour', text: '1h' },
  { multiplier: 2, timespan: 'hour', text: '2h' },
  { multiplier: 4, timespan: 'hour', text: '4h' },
  { multiplier: 6, timespan: 'hour', text: '6h' },
  { multiplier: 8, timespan: 'hour', text: '8h' },
  { multiplier: 12, timespan: 'hour', text: '12h' },
  { multiplier: 1, timespan: 'day', text: '1d' },
  { multiplier: 3, timespan: 'day', text: '3d' },
  { multiplier: 1, timespan: 'week', text: '1w' },
  { multiplier: 1, timespan: 'month', text: '1M' },
])

export const DEFAULT_CTRADER_SYMBOL: SymbolInfo = Object.freeze({
  exchange: 'CTRADER',
  market: 'CFD',
  name: 'EUR / USD',
  shortName: 'EURUSD',
  ticker: 'EURUSD',
  priceCurrency: 'USD',
  type: 'CFD',
  pricePrecision: 5,
  volumePrecision: 0,
})

export const DEFAULT_OKX_SYMBOL: SymbolInfo = Object.freeze({
  exchange: 'OKX', market: 'OKX USDT 永续', name: 'BTC / USDT 永续合约',
  shortName: 'BTC-USDT-SWAP', ticker: 'BTC-USDT-SWAP', priceCurrency: 'USDT',
  type: 'PERPETUAL', pricePrecision: 1, volumePrecision: 3,
})

const periodUnits = { s: 'second', m: 'minute', h: 'hour', d: 'day', w: 'week', M: 'month' } as const
export const CTRADER_PERIODS: readonly Period[] = Object.freeze(WORKSTATION_TIMEFRAMES.map(text => ({
  text,
  multiplier: Number(text.slice(0, -1)),
  timespan: periodUnits[text.slice(-1) as keyof typeof periodUnits],
})))
export const DEFAULT_CTRADER_PERIOD = CTRADER_PERIODS.find(period => period.text === '15m')!
const CME_RANGE_PERIODS: readonly Period[] = Object.entries(RANGE_PERIODS).map(([text, multiplier]) => ({
  text, multiplier, timespan: 'range',
}))
const CME_CHART_PERIODS = [...CTRADER_PERIODS, ...CME_RANGE_PERIODS]

export function chartPeriods(symbol: SymbolInfo): readonly Period[] {
  return (symbol.exchange === 'CME' && cmeRangeTickSize(symbol.ticker) !== undefined) || symbol.exchange === 'NT8' && !!symbol.ticker ? CME_CHART_PERIODS : CTRADER_PERIODS
}

export function chartPeriodForSymbol(symbol: SymbolInfo, period: Period): Period {
  return isRangePeriod(period.text) && !chartPeriods(symbol).some(candidate => candidate.text === period.text)
    ? DEFAULT_CTRADER_PERIOD : period
}

export function chartPeriodLabel(period: string): string {
  return isRangePeriod(period) ? `${RANGE_PERIODS[period]} Range` : period
}
export const DEFAULT_CHART_TIMEZONE = 'Asia/Shanghai'

export const DEFAULT_MAIN_INDICATORS = Object.freeze(['MA'])
export const DEFAULT_SUB_INDICATORS = Object.freeze(['VOL', 'MACD'])

export function candleBarColor(direction: CandleDirection, color: string) {
  return direction === 'up'
    ? { upColor: color, upBorderColor: color, upWickColor: color }
    : { downColor: color, downBorderColor: color, downWickColor: color }
}

export function createChartOptions(
  container: HTMLElement,
  datafeed: Datafeed,
  symbol: SymbolInfo = DEFAULT_CTRADER_SYMBOL,
  period: Period = DEFAULT_CTRADER_PERIOD,
  indicatorPreferences: ChartIndicatorPreferences | null = null,
): ChartProOptions {
  return {
    container,
    datafeed,
    drawingBarVisible: !(typeof window !== 'undefined' && window.matchMedia?.('(max-width: 767px), (max-width: 1023px) and (max-height: 520px)').matches),
    styles: {
      candle: {
        type: readCandleType() as CandleType,
        transparency: readCandleTransparency(),
        bar: {
          ...candleBarColor('up', readCandleColor('up')),
          ...candleBarColor('down', readCandleColor('down')),
        },
        tooltip: { showRule: 'none' as TooltipShowRule, offsetLeft: 24, offsetTop: 26 },
      },
      indicator: { tooltip: { offsetLeft: 24 } },
    },
    locale: 'zh-CN',
    mainIndicators:
      indicatorPreferences?.main.map((indicator) => indicator.name) ??
      [...DEFAULT_MAIN_INDICATORS],
    period,
    periods: [...chartPeriods(symbol)],
    subIndicators:
      indicatorPreferences?.sub.flatMap((pane) =>
        pane.indicators.map((indicator) => indicator.name),
      ) ?? [...DEFAULT_SUB_INDICATORS],
    symbol: { ...symbol },
    theme: 'dark',
    timezone: DEFAULT_CHART_TIMEZONE,
  }
}
