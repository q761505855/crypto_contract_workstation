import { writePreference } from '../storage/preference-events'
import { ctraderStorage } from '../storage/ctrader-storage'
import { isChartColor } from './colors'

export const SHOW_TRADE_OVERLAYS_KEY = 'chart.showTradeOverlays.v1'
export const TRADE_MARKER_STYLE_KEY = 'chart.tradeMarkerStyle.v1'

export interface TradeMarkerStyle {
  entryColor: string
  profitColor: string
  lossColor: string
  transparency: number
  showNumber: boolean
  showAmount: boolean
}

export const DEFAULT_TRADE_MARKER_STYLE: Readonly<TradeMarkerStyle> = {
  entryColor: '#a6b5c9',
  profitColor: '#4fd49f',
  lossColor: '#ff7f79',
  transparency: 35,
  showNumber: true,
  showAmount: true,
}

export function validateTradeMarkerStyle(value: unknown): TradeMarkerStyle {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('tradeMarkerStyle 格式无效')
  const { entryColor, profitColor, lossColor, transparency, showNumber, showAmount } = value as Record<string, unknown>
  if (!isChartColor(entryColor) || !isChartColor(profitColor) || !isChartColor(lossColor)) {
    throw new Error('tradeMarkerStyle 颜色无效')
  }
  if (typeof transparency !== 'number' || !Number.isInteger(transparency) || transparency < 0 || transparency > 100) {
    throw new Error('tradeMarkerStyle.transparency 必须是 0 至 100 的整数')
  }
  if (typeof showNumber !== 'boolean' || typeof showAmount !== 'boolean') {
    throw new Error('tradeMarkerStyle 的编号与金额开关必须是布尔值')
  }
  return { entryColor, profitColor, lossColor, transparency, showNumber, showAmount }
}

export function readTradeMarkerStyle(storage: Pick<Storage, 'getItem'> = ctraderStorage): TradeMarkerStyle {
  try {
    const saved = storage.getItem(TRADE_MARKER_STYLE_KEY)
    if (saved !== null) return validateTradeMarkerStyle(JSON.parse(saved))
  } catch {
    // A damaged browser preference falls back to the default chart style.
  }
  return { ...DEFAULT_TRADE_MARKER_STYLE }
}

export function saveTradeMarkerStyle(value: TradeMarkerStyle, storage: Pick<Storage, 'setItem'> = ctraderStorage): void {
  writePreference(storage, TRADE_MARKER_STYLE_KEY, JSON.stringify(validateTradeMarkerStyle(value)))
}

export function validateShowTradeOverlays(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new Error('showTradeOverlays 必须是布尔值')
  return value
}

export function readShowTradeOverlays(storage: Pick<Storage, 'getItem'> = ctraderStorage): boolean {
  try {
    const saved = storage.getItem(SHOW_TRADE_OVERLAYS_KEY)
    if (saved !== null) return validateShowTradeOverlays(JSON.parse(saved))
  } catch {
    // Damaged local preferences fall back to showing trade overlays.
  }
  return true
}

export function saveShowTradeOverlays(value: boolean, storage: Pick<Storage, 'setItem'> = ctraderStorage): void {
  writePreference(storage, SHOW_TRADE_OVERLAYS_KEY, JSON.stringify(validateShowTradeOverlays(value)))
}
