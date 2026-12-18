import type { Period, SymbolInfo } from '@klinecharts/pro'
import type { CandleEffort } from './candle-effort'

export const DATABENTO_PRICE_PRECISION = 9
export const DATABENTO_CHART_PRICE_PRECISION = 2

/** `mark` identifies legacy IndexedDB records only; active market services accept `trade`. */
export type CandleKind = 'trade' | 'mark'

export interface MarketSymbol {
  exchange?: 'OKX' | 'CME' | 'NT8'
  cme?: boolean
  preferred?: boolean
  symbol: string
  baseAsset: string
  quoteAsset: string
  contractType: 'PERPETUAL' | 'CFD' | 'FUTURES' | 'Stock' | 'Index' | 'Option' | 'Forex' | 'Cfd' | 'Spread' | 'CryptoCurrency'
  status: 'TRADING'
  onboardDate: number
  pricePrecision: number
  quantityPrecision: number
  description?: string
}

export interface CashCandlePrices { open: number; high: number; low: number; close: number; volume: number; turnover: number }

export interface MarketCandle {
  symbol: string
  timeframe: string
  openTime: number
  closeTime: number
  open: string
  high: string
  low: string
  close: string
  volume: string
  quoteVolume: string
  tradeCount: number
  isClosed: boolean
  source: 'binance' | 'ctrader' | 'okx' | 'okx-local' | 'databento-cme' | 'nt8'
  /** Quote tick count reported by cTrader. It is not exchange trade volume. */
  tickVolume?: number
  effort?: CandleEffort
  cashPrices?: CashCandlePrices | null
}

export interface MarketSelection {
  symbol: SymbolInfo
  period: Period
}

export interface MissingRange {
  from: number
  to: number
}

export interface SeriesSummary {
  count: number
  firstOpenTime: number | null
  lastOpenTime: number | null
  gaps: MissingRange[]
}

export interface DownloadProgress {
  kind: CandleKind
  received: number
  stored: number
  page: number
}

export const EMPTY_SERIES_SUMMARY: SeriesSummary = Object.freeze({
  count: 0,
  firstOpenTime: null,
  lastOpenTime: null,
  gaps: [],
})

export function normalizeMarketTicker(value: unknown): string | undefined {
  if (typeof value !== 'string') return
  const ticker = value.trim().toUpperCase()
  if (ticker.length > 0 && !/[\p{Cc}\p{Cf}]/u.test(ticker)) return ticker
}

export function toSymbolInfo(symbol: MarketSymbol): SymbolInfo {
  if (symbol.exchange === 'NT8') return {
    ticker: symbol.symbol, shortName: symbol.symbol, name: symbol.description, exchange: 'NT8', market: symbol.cme ? 'NT8-CME' : 'NT8',
    type: symbol.contractType, priceCurrency: symbol.quoteAsset, pricePrecision: symbol.pricePrecision, volumePrecision: 0,
  }
  if (symbol.exchange === 'CME') return {
    ticker: symbol.symbol, shortName: symbol.symbol, name: symbol.symbol, exchange: 'CME', market: 'Databento-CME',
    type: 'FUTURES', pricePrecision: symbol.pricePrecision, volumePrecision: 0,
  }
  const isCTrader = symbol.contractType === 'CFD'
  return {
    exchange: symbol.exchange ?? (isCTrader ? 'CTRADER' : 'BINANCE'),
    market: symbol.exchange === 'OKX' ? 'OKX USDT 永续' : isCTrader ? 'cTrader' : 'USDT-M PERPETUAL',
    name: isCTrader || symbol.exchange === 'OKX' ? symbol.description ?? symbol.symbol : `${symbol.baseAsset} / ${symbol.quoteAsset} Perpetual`,
    shortName: symbol.symbol,
    ticker: symbol.symbol,
    priceCurrency: symbol.quoteAsset,
    type: symbol.contractType,
    pricePrecision: symbol.pricePrecision,
    volumePrecision: isCTrader ? 0 : symbol.quantityPrecision,
  }
}
