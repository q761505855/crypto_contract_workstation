import { registerOverlay, utils, type Chart, type OverlayFigure, type OverlayTemplate } from 'klinecharts'
import { alignOpenTime } from '../market-data/intervals'
import { cashRanges, displayCandles, isCashChart } from './new-york-cash'
import type { TradeMarkerStyle } from './trade-overlay-preferences'

export const SIMULATION_PRICE_LINE = 'simulationPriceLine'
export const SIMULATION_TRADE_LABEL = 'simulationTradeLabel'
export const SIMULATION_BUY_COLOR = '#4fd49f'
export const SIMULATION_SELL_COLOR = '#ff7f79'

export interface SimulationTradeLabel {
  timestamp: number
  price: number
  side: 'long' | 'short'
  number: number
  realizedPnl: number | null
}

interface SimulationTradeLabelData {
  chart: Chart
  trades: readonly SimulationTradeLabel[]
  timeframe: string
  style: TradeMarkerStyle
}

export interface SimulationPriceLineData {
  color: string
  active: boolean
  placeLabel?: (y: number) => void
}

const simulationPriceLine: OverlayTemplate = {
  name: SIMULATION_PRICE_LINE,
  totalStep: 2,
  createPointFigures: ({ coordinates, bounding, overlay }) => {
    const point = coordinates[0]
    if (!point) return []
    const data = overlay.extendData as SimulationPriceLineData
    data.placeLabel?.(point.y)
    return {
      type: 'line',
      ignoreEvent: true,
      attrs: { coordinates: [{ x: 0, y: point.y }, { x: bounding.width, y: point.y }] },
      styles: { color: data.color, size: data.active ? 2 : 1, style: 'dashed', dashedValue: [4, 4] },
    }
  },
  createYAxisFigures: ({ coordinates, bounding, precision, overlay, thousandsSeparator, decimalFoldThreshold, yAxis }) => {
    const point = coordinates[0]
    const value = overlay.points[0]?.value
    if (!point || point.y < 0 || point.y > bounding.height || typeof value !== 'number') return []
    const { color, active } = overlay.extendData as SimulationPriceLineData
    const price = utils.formatFoldDecimal(
      utils.formatThousands(value.toFixed(precision.price), thousandsSeparator),
      decimalFoldThreshold,
    )
    const fromZero = yAxis?.isFromZero()
    return {
      type: 'text',
      ignoreEvent: true,
      attrs: { x: fromZero ? 0 : bounding.width, y: point.y, text: price, align: fromZero ? 'left' : 'right', baseline: 'middle' },
      styles: {
        style: 'stroke_fill',
        color: active ? '#111820' : color,
        backgroundColor: active ? color : '#141d29',
        borderColor: color,
        borderSize: 1,
        borderRadius: 3,
        paddingLeft: 3,
        paddingRight: 3,
        paddingTop: 3,
        paddingBottom: 3,
      },
    }
  },
}

const amountFormat = new Intl.NumberFormat('zh-CN', {
  signDisplay: 'exceptZero', minimumFractionDigits: 2, maximumFractionDigits: 2,
})

function arrowColor(color: string, opacity: number): string {
  if (color === 'transparent' || opacity === 1) return color
  if (color.startsWith('#')) {
    const hex = color.length <= 5 ? [...color.slice(1)].map(digit => digit.repeat(2)).join('') : color.slice(1)
    const alpha = hex.length === 8 ? parseInt(hex.slice(6), 16) : 255
    return `#${hex.slice(0, 6)}${Math.round(alpha * opacity).toString(16).padStart(2, '0')}`
  }
  const [red, green, blue, alpha = '1'] = color.match(/[\d.]+/g) ?? []
  return `rgba(${red}, ${green}, ${blue}, ${Number(alpha) * opacity})`
}

const simulationTradeLabel: OverlayTemplate = {
  name: SIMULATION_TRADE_LABEL,
  totalStep: 2,
  createPointFigures: ({ overlay, bounding, xAxis, yAxis, defaultStyles }) => {
    if (xAxis === null || yAxis === null) return []
    const { chart, trades, timeframe, style } = overlay.extendData as SimulationTradeLabelData
    const candles = chart.getDataList()
    const { from, to } = chart.getVisibleRange()
    const visible = new Map<number, number>()
    for (let index = Math.max(0, from); index < Math.min(to, candles.length); index++) {
      visible.set(candles[index].timestamp, index)
    }
    const textStyle = { size: 11, family: defaultStyles.text.family, weight: 600, backgroundColor: 'transparent' }
    const arrowHeight = 14
    const textHeight = 14
    const gap = 3
    const axis = chart.getStyles().yAxis
    const cashCandles = isCashChart(chart) ? displayCandles(chart) : undefined
    const insideAxisWidth = axis.inside && typeof axis.size === 'number' ? axis.size : 0
    const plotLeft = axis.position === 'left' ? insideAxisWidth : 0
    const plotRight = bounding.width - (axis.position === 'right' ? insideAxisWidth : 0)
    const labels: { center: number; width: number; top: number; height: number }[] = []
    const figures: OverlayFigure[] = []
    const text = (value: string, x: number, y: number, color: string): OverlayFigure => ({
      type: 'text', ignoreEvent: true,
      attrs: { x, y, text: value, align: 'center', baseline: 'middle' },
      styles: { ...textStyle, color },
    })
    const opacity = 1 - style.transparency / 100
    const arrows = {
      entry: arrowColor(style.entryColor, opacity),
      profit: arrowColor(style.profitColor, opacity),
      loss: arrowColor(style.lossColor, opacity),
    }
    // Keep newer fills nearest their execution prices when several share a candle.
    for (let index = trades.length - 1; index >= 0; index--) {
      const trade = trades[index]
      const candleIndex = visible.get(alignOpenTime(trade.timestamp, timeframe, 'floor'))
      if (candleIndex === undefined) continue
      if (cashCandles && (!cashCandles[candleIndex] || !cashRanges(trade.timestamp, trade.timestamp + 1).length)) continue
      if (!Number.isFinite(trade.price)) continue
      const x = xAxis.convertToPixel(candleIndex)
      const y = yAxis.convertToPixel(trade.price)
      if (x < 0 || x > bounding.width || !Number.isFinite(y) || y < 0 || y > bounding.height) continue
      const pnl = trade.realizedPnl
      const amount = style.showAmount && pnl !== null ? amountFormat.format(pnl) : ''
      const number = style.showNumber ? `#${trade.number}` : ''
      const tone = pnl === null || pnl === 0 ? 'entry' : pnl > 0 ? 'profit' : 'loss'
      const color = style[`${tone}Color`]
      const width = Math.max(12, ...[amount, number].filter(Boolean).map(value =>
        utils.calcTextWidth(value, textStyle.size, textStyle.weight, textStyle.family)))
      const center = Math.max(plotLeft + width / 2 + 2, Math.min(x, plotRight - width / 2 - 2))
      const amountSpace = amount ? textHeight : 0
      const height = amountSpace + arrowHeight + (number ? textHeight : 0)
      const up = trade.side === 'long'
      const idealTop = Math.max(0, Math.min(y - amountSpace - (up ? 0 : arrowHeight), bounding.height - height))
      const nearby = labels.filter(label => Math.abs(center - label.center) < (width + label.width) / 2 + gap)
      const candidates = [idealTop, ...nearby.flatMap(label => [label.top - height - gap, label.top + label.height + gap])]
      const top = candidates
        .filter(candidate => candidate >= 0 && candidate + height <= bounding.height &&
          nearby.every(label => candidate >= label.top + label.height + gap || candidate + height + gap <= label.top))
        .sort((a, b) => Math.abs(a - idealTop) - Math.abs(b - idealTop))[0]
      if (top === undefined) continue
      labels.push({ center, width, top, height })
      const arrowTop = top + amountSpace
      if (opacity > 0) {
        const tip = arrowTop + (up ? 0 : arrowHeight)
        const direction = up ? 1 : -1
        figures.push({
          type: 'polygon', ignoreEvent: true,
          attrs: { coordinates: [[0, 0], [6, 7], [2, 7], [2, arrowHeight], [-2, arrowHeight], [-2, 7], [-6, 7]]
            .map(([dx, dy]) => ({ x: center + dx, y: tip + direction * dy })) },
          styles: { style: 'fill', color: arrows[tone] },
        })
      }
      if (amount) figures.push(text(amount, center, top + textHeight / 2, color))
      if (number) figures.push(text(number, center, arrowTop + arrowHeight + textHeight / 2, color))
    }
    return figures
  },
}

export function registerSimulationPriceLine(): void {
  registerOverlay(simulationPriceLine)
  registerOverlay(simulationTradeLabel)
}
