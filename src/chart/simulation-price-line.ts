import { registerOverlay, utils, type Chart, type OverlayFigure, type OverlayTemplate } from 'klinecharts'
import { alignOpenTime } from '../market-data/intervals'
import { isRangePeriod } from '../market-data/range-bars'
import { drawingIndexAt } from './drawing-coordinates'
import { chartCandleBounds } from '../market-data/chart-candle'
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
  microScalp?: boolean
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
    const showArrow = style.transparency < 100
    const alpha = style.transparency === 0 ? '' : Math.round(255 * (100 - style.transparency) / 100).toString(16).padStart(2, '0')
    const arrowHeight = showArrow ? 12 : 0
    const textHeight = 12
    const gap = 1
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
    // Keep newer fills nearest their execution prices when several share a candle.
    for (let index = trades.length - 1; index >= 0; index--) {
      const trade = trades[index]
      let candleTime: number | undefined
      if (isRangePeriod(timeframe)) {
        if (!candles.length) continue
        const candle = candles[Math.min(candles.length - 1, Math.floor(drawingIndexAt(candles, trade.timestamp + 0.999, timeframe)))]
        if (candle && chartCandleBounds(candle, timeframe).untilUs > trade.timestamp * 1000) candleTime = candle.timestamp
      } else candleTime = alignOpenTime(trade.timestamp, timeframe, 'floor')
      const candleIndex = candleTime === undefined ? undefined : visible.get(candleTime)
      if (candleIndex === undefined) continue
      if (cashCandles && (!cashCandles[candleIndex] || !cashRanges(trade.timestamp, trade.timestamp + 1).length)) continue
      if (!Number.isFinite(trade.price)) continue
      const x = xAxis.convertToPixel(candleIndex)
      const y = yAxis.convertToPixel(trade.price)
      if (x < 0 || x > bounding.width || !Number.isFinite(y) || y < 0 || y > bounding.height) continue
      const pnl = trade.realizedPnl
      const amount = style.showAmount && pnl !== null ? amountFormat.format(pnl) : ''
      const number = style.showNumber ? `#${trade.number}` : ''
      const amountColor = pnl === null || pnl === 0 ? style.entryColor : pnl > 0 ? style.profitColor : style.lossColor
      // Reserve room beside the arrow without shifting its tip off the fill.
      const arrowWidth = showArrow ? (trade.microScalp ? 40 : 12) : 0
      const width = Math.max(arrowWidth, ...[amount, number].filter(Boolean).map(value =>
        utils.calcTextWidth(value, textStyle.size, textStyle.weight, textStyle.family)))
      const center = Math.max(plotLeft + width / 2 + 2, Math.min(x, plotRight - width / 2 - 2))
      const amountSpace = amount ? textHeight : 0
      const height = amountSpace + arrowHeight + (number ? textHeight : 0)
      if (height === 0) continue
      const up = pnl === null ? trade.side === 'long' : trade.side === 'short'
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
      if (showArrow) {
        const tip = arrowTop + (up ? 0 : arrowHeight)
        const direction = up ? 1 : -1
        figures.push({
          type: 'polygon', ignoreEvent: true,
          attrs: { coordinates: [[0, 0], [6, 6], [2, 6], [2, arrowHeight], [-2, arrowHeight], [-2, 6], [-6, 6]]
            .map(([dx, dy]) => ({ x: center + dx, y: tip + direction * dy })) },
          styles: { style: 'fill', color: (up ? SIMULATION_BUY_COLOR : SIMULATION_SELL_COLOR) + alpha },
        })
        if (trade.microScalp) figures.push(text('微', center + 14, arrowTop + arrowHeight / 2, '#ffda86' + alpha))
      }
      if (amount) figures.push(text(amount, center, top + textHeight / 2, amountColor))
      if (number) figures.push(text(number, center, arrowTop + arrowHeight + textHeight / 2, style.entryColor))
    }
    return figures
  },
}

export function registerSimulationPriceLine(): void {
  registerOverlay(simulationPriceLine)
  registerOverlay(simulationTradeLabel)
}
