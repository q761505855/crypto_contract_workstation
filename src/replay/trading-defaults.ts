import Decimal from 'decimal.js'
import { isOkxPriceSource, type PriceSource } from '../market-data/price-source-preferences'
import { validateSelectedDatabentoSymbol, validateSymbolTicker } from '../market-data/symbol-preferences'
import { isCmeFeePerContractSide } from '../simulation/cme-fees'
import { MAX_ADJUSTABLE_LEVERAGE } from '../simulation/models'
import { ctraderStorage } from '../storage/ctrader-storage'
import { writePreference } from '../storage/preference-events'
import { DEFAULT_TRADING_CONFIG } from './models'

export const REPLAY_TRADING_DEFAULTS_KEY = 'replay.tradingDefaults.v1'
const sources = ['ctrader', 'okx', 'okx-local', 'databento-cme'] as const
type SymbolValue<Value> = { symbol: string; value: Value }

interface SourceDefaults {
  initialBalance: string
  slippageRate: string
  leverageOverrides: SymbolValue<number>[]
}

export interface ReplayTradingDefaults {
  sources: Record<typeof sources[number], SourceDefaults>
  cmeFeeOverrides: SymbolValue<string>[]
}

const defaultSource = (): SourceDefaults => ({ initialBalance: DEFAULT_TRADING_CONFIG.initialBalance, slippageRate: '0', leverageOverrides: [] })
export const DEFAULT_REPLAY_TRADING_DEFAULTS: ReplayTradingDefaults = {
  sources: { ctrader: defaultSource(), okx: defaultSource(), 'okx-local': defaultSource(), 'databento-cme': defaultSource() },
  cmeFeeOverrides: [],
}

interface TradingDefaultsUpdate {
  initialBalance?: string
  slippageRate?: string
  leverage?: number | null
  cmeFee?: string | null
}

function decimal(value: unknown): value is string {
  return typeof value === 'string' && /^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value) && Number.isFinite(Number(value))
}

export function isReplayInitialBalance(value: unknown): value is string {
  return decimal(value) && Number(value) > 0
}

export function isReplaySlippage(value: unknown): value is string {
  return decimal(value) && new Decimal(value).lt(1)
}

export function isReplayDefaultLeverage(source: PriceSource, value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 &&
    (source !== 'databento-cme' || value <= MAX_ADJUSTABLE_LEVERAGE)
}

function object(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${field} 格式无效`)
  return value as Record<string, unknown>
}

function symbolForSource(source: PriceSource, value: unknown): string {
  if (source === 'databento-cme') return validateSelectedDatabentoSymbol(value)
  const ticker = validateSymbolTicker(value)
  if (isOkxPriceSource(source) && !/^[A-Z0-9]+-USDT-SWAP$/.test(ticker)) throw new Error('品种须为 OKX USDT 永续合约')
  return ticker
}

function overrides<Value>(input: unknown, source: PriceSource, field: string, accepts: (value: unknown) => value is Value): SymbolValue<Value>[] {
  if (!Array.isArray(input)) throw new Error(`${field} 须为列表`)
  const seen = new Set<string>()
  return input.map(entry => {
    const item = object(entry, field)
    let symbol: string
    try { symbol = symbolForSource(source, item.symbol) }
    catch { throw new Error(`${field} 包含无效品种`) }
    if (seen.has(symbol)) throw new Error(`${field} 包含重复品种`)
    if (!accepts(item.value)) throw new Error(`${field} 包含无效参数`)
    seen.add(symbol)
    return { symbol, value: item.value }
  }).sort((left, right) => left.symbol.localeCompare(right.symbol, 'en'))
}

export function validateReplayTradingDefaults(value: unknown): ReplayTradingDefaults {
  const field = 'preferences.replayTradingDefaults'
  const data = object(value, field)
  const perSource = object(data.sources, `${field}.sources`)
  if (Object.keys(perSource).length !== sources.length) throw new Error(`${field}.sources 须包含全部四个行情来源`)
  const validateSource = (source: PriceSource): SourceDefaults => {
    const label = `${field}.sources.${source}`
    const item = object(perSource[source], label)
    if (!isReplayInitialBalance(item.initialBalance)) throw new Error(`${label}.initialBalance 须为大于零的金额`)
    if (!isReplaySlippage(item.slippageRate)) throw new Error(`${label}.slippageRate 须大于等于零且小于 1`)
    return { initialBalance: item.initialBalance, slippageRate: item.slippageRate,
      leverageOverrides: overrides(item.leverageOverrides, source, `${label}.leverageOverrides`,
        (value): value is number => isReplayDefaultLeverage(source, value)) }
  }
  return {
    sources: { ctrader: validateSource('ctrader'), okx: validateSource('okx'),
      'okx-local': validateSource('okx-local'), 'databento-cme': validateSource('databento-cme') },
    cmeFeeOverrides: overrides(data.cmeFeeOverrides, 'databento-cme', `${field}.cmeFeeOverrides`, isCmeFeePerContractSide),
  }
}

export function readReplayTradingDefaults(storage: Pick<Storage, 'getItem'> = ctraderStorage): ReplayTradingDefaults | undefined {
  try {
    const saved = storage.getItem(REPLAY_TRADING_DEFAULTS_KEY)
    if (saved !== null) return validateReplayTradingDefaults(JSON.parse(saved))
  } catch { /* Fall back to the normal replay defaults when browser storage is damaged. */ }
  return undefined
}

function setOverride<Value>(items: SymbolValue<Value>[], symbol: string, value: Value | null | undefined): SymbolValue<Value>[] {
  if (value === undefined) return items
  const remaining = items.filter(item => item.symbol !== symbol)
  return value === null ? remaining : [...remaining, { symbol, value }]
}

export function saveReplayTradingDefaults(source: typeof sources[number], ticker: string, update: TradingDefaultsUpdate,
  storage: Pick<Storage, 'getItem' | 'setItem'> = ctraderStorage): ReplayTradingDefaults {
  const saved = readReplayTradingDefaults(storage) ?? DEFAULT_REPLAY_TRADING_DEFAULTS
  const current = saved.sources[source]
  const { leverage, cmeFee, ...amounts } = update
  const symbol = leverage !== undefined || cmeFee !== undefined ? symbolForSource(source, ticker) : ticker
  if (cmeFee !== undefined && source !== 'databento-cme') throw new Error('仅 Databento-CME 可保存每张单边手续费')
  const defaults = validateReplayTradingDefaults({
    sources: { ...saved.sources, [source]: { ...current, ...amounts,
      leverageOverrides: setOverride(current.leverageOverrides, symbol, leverage) } },
    cmeFeeOverrides: setOverride(saved.cmeFeeOverrides, symbol, cmeFee),
  })
  writePreference(storage, REPLAY_TRADING_DEFAULTS_KEY, JSON.stringify(defaults))
  return defaults
}
