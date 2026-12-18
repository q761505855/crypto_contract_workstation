import { registerIndicator, type Indicator, type IndicatorDrawParams, type IndicatorTooltipData, type VisibleRange } from 'klinecharts'
import { CANDLE_PROFILE_LINE_HEIGHT, paintVolumeProfileRows, volumeProfileBarColor, volumeProfileDisplayType, volumeProfilePriceLines, volumeProfileTotals, type VolumeProfile, type VolumeProfilePrices, type VolumeProfileRow } from './order-flow'
import type { CvdCandle, FootprintRow, VwapPoint } from './order-flow-metrics'
import { CANDLE_VOLUME_PROFILE, CVD, FOOTPRINT, IVB, RANGE_EFFORT, VISIBLE_VOLUME_PROFILE, VOLUME_DELTA, VWAP, orderFlowSettings, ivbTitle, rangeEffortTitle, vwapBands, type FootprintType } from './order-flow-preferences'
import { calculateIvb, type IvbPoint } from './ivb'
import { drawIvb, ivbSettings, ivbTooltip } from './ivb-display'
import { calculateRangeEffort, effortHint, type EffortZone } from './range-effort'
import type { RangeChartCandle } from '../market-data/chart-candle'

export const footprintTitle = '足迹图（Footprint）'
const volumeDeltaTitle = '成交量 Delta'
const divergenceColor = '#ffd54a'
export const cvdTitle = '累计成交量差（CVD）'
export const visibleProfileTitle = '可见范围成交分布（Volume Profile）'
export const candleProfileTitle = 'K线成交量分布图'
const defaultVisibleProfile = orderFlowSettings('visibleProfile')
const defaultEffort = orderFlowSettings('effort')
type RangeEffortPoint = ReturnType<typeof calculateRangeEffort>[number]

function* visibleEffortZones(result: readonly RangeEffortPoint[], { from, to }: VisibleRange, extendBars: number) {
  for (let index = Math.max(0, from - extendBars); index < Math.min(to, result.length); index++) {
    const zone = result[index]?.zone
    if (zone) yield { index, zone }
  }
}

type EffortDisplay = typeof defaultEffort & { readBar?: (bar: RangeChartCandle) => RangeChartCandle }
function effortSettings(indicator: Indicator<RangeEffortPoint>): EffortDisplay {
  return (indicator.extendData as EffortDisplay | undefined) ?? defaultEffort
}

function effortCashPriceRange(indicator: Indicator<RangeEffortPoint>, visibleRange: VisibleRange) {
  let min = Infinity
  let max = -Infinity
  for (const { zone } of visibleEffortZones(indicator.result, visibleRange, effortSettings(indicator).extendBars)) {
    min = Math.min(min, zone.low)
    max = Math.max(max, zone.high)
  }
  if (min <= max) return { min, max }
}

function effortRect({ xAxis, yAxis, barSpace }: IndicatorDrawParams<RangeEffortPoint>, index: number, zone: EffortZone, extendBars: number) {
  const y = yAxis.convertToPixel(zone.high)
  return { x: xAxis.convertToPixel(index) - barSpace.bar / 2, y, width: barSpace.bar * (extendBars + 1),
    height: Math.max(1, yAxis.convertToPixel(zone.low) - y) }
}

function drawRangeEffort(params: IndicatorDrawParams<RangeEffortPoint>): boolean {
  const { ctx, indicator, visibleRange, bounding } = params
  const { extendBars } = effortSettings(indicator)
  ctx.save()
  ctx.beginPath()
  ctx.rect(0, 0, bounding.width, bounding.height)
  ctx.clip()
  ctx.lineWidth = 1
  for (const { index, zone } of visibleEffortZones(indicator.result, visibleRange, extendBars)) {
    const { x, y, width, height } = effortRect(params, index, zone, extendBars)
    const opacity = 0.12 + 0.56 * zone.strength.score / 100
    ctx.fillStyle = `rgba(${zone.direction === 'up' ? '33, 175, 119' : '227, 74, 92'}, ${opacity})`
    ctx.strokeStyle = zone.direction === 'up' ? '#3ed49b90' : '#f1738290'
    ctx.fillRect(x, y, width, height)
    ctx.strokeRect(x, y, width, height)
  }
  ctx.restore()
  return true
}

function drawEffortStrength(params: IndicatorDrawParams<RangeEffortPoint>): void {
  const { ctx, indicator, visibleRange, bounding } = params
  const { extendBars } = effortSettings(indicator)
  ctx.save()
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  ctx.fillStyle = '#fff'
  ctx.strokeStyle = '#101722d9'
  ctx.lineWidth = 2
  for (const { index, zone } of visibleEffortZones(indicator.result, visibleRange, extendBars)) {
    const { x, y, width, height } = effortRect(params, index, zone, extendBars)
    const left = Math.max(0, x)
    const right = Math.min(bounding.width, x + width)
    const top = Math.max(0, y)
    const bottom = Math.min(bounding.height, y + height)
    if (bottom <= top || right - left < 4 || bounding.height < 9) continue
    const fontSize = Math.max(9, Math.min(14, Math.floor(bottom - top) - 2))
    ctx.font = `700 ${fontSize}px system-ui`
    const label = String(zone.strength.score)
    const textWidth = ctx.measureText(label).width
    const textX = left + Math.min(7, Math.max(1, (right - left - textWidth) / 2))
    const textY = Math.max(fontSize / 2, Math.min(bounding.height - fontSize / 2, (top + bottom) / 2))
    const available = right - textX - 1
    ctx.strokeText(label, textX, textY, available)
    ctx.fillText(label, textX, textY, available)
  }
  ctx.restore()
}

export interface FootprintDisplay {
  rows?: ReadonlyMap<number, readonly FootprintRow[]>
  settings: ReturnType<typeof orderFlowSettings<'footprint'>>
  message?: string
  shareCandleSpace?: boolean
}

export interface VolumeDeltaDisplay {
  values?: ReadonlyMap<number, number>
  message?: string
}

interface VolumeDeltaPoint { delta?: number; mirror: number; divergent: boolean }

export function volumeDeltaDiverges(open: number, close: number, delta: number | undefined): boolean {
  return delta !== undefined && ((close > open && delta < 0) || (close < open && delta > 0))
}

export interface CvdDisplay {
  values?: ReadonlyMap<number, CvdCandle>
  settings: ReturnType<typeof orderFlowSettings<'cvd'>>
  message?: string
}

type CvdPoint = Partial<CvdCandle> & { zero?: number }

export interface VwapDisplay {
  values?: ReadonlyMap<number, VwapPoint>
  settings: ReturnType<typeof orderFlowSettings<'vwap'>>
  precision: number
  message?: string
}

type VwapBand = typeof vwapBands[number]
type VwapLineKey = 'price' | VwapBand['upper' | 'lower']
type VwapChartPoint = Partial<VwapPoint & Record<VwapLineKey, number>>

export interface VisibleProfileDisplay {
  rows?: readonly VolumeProfileRow[]
  prices?: VolumeProfilePrices
  precision: number
  axisInset: () => number
  settings?: typeof defaultVisibleProfile
  message?: string
}

export interface CandleProfileDisplay {
  profiles?: ReadonlyMap<number, VolumeProfile>
  settings: ReturnType<typeof orderFlowSettings<'candleProfile'>>
  precision: number
  message?: string
}

const amount = new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 2 })
export const formatFlowAmount = (value: number): string => amount.format(value)

export function formatProfileAmount(type: CandleProfileDisplay['settings']['type'], { buy, sell }: VolumeProfileRow): string {
  if (type === 'bidAsk') return `${formatFlowAmount(sell)} / ${formatFlowAmount(buy)}`
  if (type === 'volumeDelta') return `${formatFlowAmount(buy - sell)} / ${formatFlowAmount(buy + sell)}`
  return formatFlowAmount(type === 'delta' ? buy - sell : buy + sell)
}

type DrawFootprintCell = (value: number, maximum: number, left: number, size: number, color: string, imbalance: boolean) => void

function paintFootprint({ ctx, barSpace, bounding, indicator, kLineDataList, visibleRange, xAxis, yAxis }: IndicatorDrawParams, foreground: boolean): void {
  const display = indicator.extendData as FootprintDisplay | undefined
  if (!display?.rows || barSpace.bar < 18 || (foreground && !display.settings.showText)) return
  const { settings } = display
  const plotType = settings.plotType === 'matchText' ? settings.type : settings.plotType
  const width = display.shareCandleSpace ? barSpace.bar / 2 - 8 : barSpace.bar - 14
  if (width < 4) return
  const half = (width - 1) / 2
  const splitText = settings.type === 'bidAsk' || settings.type === 'volumeDelta'
  if (foreground && (splitText ? half : width) < 10) return
  ctx.save()
  ctx.beginPath()
  ctx.rect(0, 0, bounding.width, bounding.height)
  ctx.clip()
  if (foreground) {
    ctx.globalCompositeOperation = 'source-over'
    ctx.globalAlpha = 1
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
  }
  for (let index = Math.max(visibleRange.from, 0); index < Math.min(visibleRange.to, kLineDataList.length); index++) {
    const rows = display.rows.get(kLineDataList[index].timestamp)
    if (!rows?.length) continue
    const x = xAxis.convertToPixel(index) + 6
    let maxVolume = 0
    let maxDelta = 0
    let previousTextY = Infinity
    let previousFontSize = 0
    if (!foreground) {
      for (const { buy, sell } of rows) {
        maxVolume = Math.max(maxVolume, buy + sell)
        maxDelta = Math.max(maxDelta, Math.abs(buy - sell))
      }
    }
    for (const row of rows) {
      const low = yAxis.convertToPixel(row.low)
      const high = yAxis.convertToPixel(row.high)
      const top = Math.min(low, high)
      const height = Math.max(1, Math.abs(high - low) - 0.5)
      if (top > bounding.height || top + height < 0) continue
      const volume = row.buy + row.sell
      const delta = row.buy - row.sell
      const side = delta >= 0 ? settings.askColor : settings.bidColor
      const imbalance = row.askImbalance || row.bidImbalance
      const drawCells = (type: FootprintType, cell: DrawFootprintCell) => {
        if (type === 'bidAsk') {
          cell(row.sell, maxVolume, x, half, settings.bidColor, row.bidImbalance)
          cell(row.buy, maxVolume, x + half + 1, half, settings.askColor, row.askImbalance)
        } else if (type === 'volumeDelta') {
          cell(delta, maxDelta, x, half, side, imbalance)
          cell(volume, maxVolume, x + half + 1, half, side, false)
        } else {
          cell(type === 'volume' ? volume : delta, type === 'volume' ? maxVolume : maxDelta, x, width, side, imbalance)
        }
      }
      if (foreground) {
        const textY = top + height / 2
        const fontSize = rows.length === 1 ? settings.fontSize
          : Math.min(settings.fontSize, Math.max(8, Math.floor(Math.abs(high - low))))
        if (Math.abs(textY - previousTextY) < (previousFontSize + fontSize) / 2) continue
        ctx.font = `${fontSize}px system-ui`
        drawCells(settings.type, (value, _maximum, left, size, _color, highlight) => {
          ctx.fillStyle = settings.showImbalance && highlight ? settings.imbalanceColor : settings.textColor
          ctx.fillText(formatFlowAmount(value), left + size / 2, textY, size - 2)
        })
        previousTextY = textY
        previousFontSize = fontSize
        continue
      }
      drawCells(plotType, (value, maximum, left, size, color, highlight) => {
        const ratio = maximum > 0 ? Math.abs(value) / maximum : 0
        const fillWidth = settings.layout === 'histogram' ? size * ratio : size
        ctx.globalAlpha = settings.shading === 'fade' ? 0.13 + ratio * 0.58 : 0.48
        ctx.fillStyle = color
        if (value !== 0) ctx.fillRect(left, top, fillWidth, height)
        ctx.globalAlpha = 1
        if (settings.showImbalance && highlight) {
          ctx.fillStyle = settings.imbalanceColor
          ctx.fillRect(left, top, Math.min(2, size), height)
        }
      })
      if (settings.showPoc && row.poc) {
        ctx.strokeStyle = settings.pocColor
        ctx.lineWidth = 1
        ctx.strokeRect(x + 0.5, top + 0.5, width - 1, Math.max(0, height - 1))
      }
    }
  }
  ctx.restore()
}

export function drawFootprint(params: IndicatorDrawParams): boolean {
  paintFootprint(params, false)
  // A running chart can still use the previous dependency bundle during an update.
  if (!params.indicator.drawForeground) drawFootprintText(params)
  return true
}

export function drawFootprintText(params: IndicatorDrawParams): void {
  paintFootprint(params, true)
}

function drawVolumeDelta({ ctx, barSpace, indicator, visibleRange, xAxis, yAxis, bounding }: IndicatorDrawParams<VolumeDeltaPoint>): boolean {
  const zero = yAxis.convertToPixel(0)
  const width = Math.max(1, barSpace.gapBar)
  ctx.save()
  ctx.fillStyle = '#8894a7'
  ctx.fillRect(0, zero, bounding.width, 1)
  for (let index = visibleRange.from; index < visibleRange.to; index++) {
    const { delta, divergent } = indicator.result[index] ?? {}
    if (delta === undefined || delta === 0) continue
    const x = xAxis.convertToPixel(index)
    const direction = delta > 0 ? -1 : 1
    const height = Math.max(1, Math.abs(yAxis.convertToPixel(delta) - zero))
    if (divergent) {
      // Leave the signed bar intact and extend the gold edge at its tip for narrow columns.
      const highlightWidth = Math.min(barSpace.bar, width + 2)
      ctx.fillStyle = divergenceColor
      ctx.fillRect(x - highlightWidth / 2, zero, highlightWidth, direction * (height + 3))
    }
    ctx.fillStyle = delta > 0 ? '#22c55e' : '#ef4444'
    ctx.fillRect(x - width / 2, zero, width, direction * height)
  }
  ctx.restore()
  return true
}

function drawCvd({ ctx, barSpace, indicator, visibleRange, xAxis, yAxis, bounding }: IndicatorDrawParams<CvdPoint>): boolean {
  const display = indicator.extendData as CvdDisplay | undefined
  if (!display?.values?.size) return true
  const { settings } = display
  const zero = yAxis.convertToPixel(0)
  ctx.save()
  ctx.beginPath()
  ctx.rect(0, 0, bounding.width, bounding.height)
  ctx.clip()
  if (settings.showZero) {
    ctx.fillStyle = settings.zeroColor
    ctx.fillRect(0, zero, bounding.width, 1)
  }
  let previous: { x: number; y: number } | undefined
  for (let index = Math.max(visibleRange.from - 1, 0); index < Math.min(visibleRange.to + 1, indicator.result.length); index++) {
    const { open, high, low, close } = indicator.result[index] ?? {}
    if (close === undefined) { previous = undefined; continue }
    const x = xAxis.convertToPixel(index)
    const y = yAxis.convertToPixel(close)
    const color = close >= 0 ? settings.positiveColor : settings.negativeColor
    if (settings.plot === 'candlestick' && open !== undefined && high !== undefined && low !== undefined) {
      const top = yAxis.convertToPixel(high)
      const bottom = yAxis.convertToPixel(low)
      const openY = yAxis.convertToPixel(open)
      const width = Math.max(1, Math.min(18, barSpace.gapBar))
      ctx.fillStyle = close >= open ? settings.positiveColor : settings.negativeColor
      ctx.fillRect(x - 0.5, top, 1, bottom - top)
      ctx.fillRect(x - width / 2, Math.min(openY, y), width, Math.max(1, Math.abs(openY - y)))
    } else if (settings.plot === 'histogram') {
      ctx.fillStyle = color
      const width = Math.min(18, barSpace.gapBar)
      ctx.fillRect(x - width / 2, Math.min(y, zero), width, Math.max(1, Math.abs(y - zero)))
    } else if (settings.plot === 'line') {
      ctx.strokeStyle = color
      ctx.lineWidth = settings.lineWidth
      ctx.beginPath()
      ctx.moveTo(previous?.x ?? x - 1, previous?.y ?? y)
      ctx.lineTo(x, y)
      ctx.stroke()
    }
    previous = { x, y }
  }
  ctx.restore()
  return true
}

function drawVwap({ ctx, indicator, visibleRange, xAxis, yAxis, barSpace }: IndicatorDrawParams<VwapChartPoint>): boolean {
  const settings = (indicator.extendData as VwapDisplay | undefined)?.settings
  if (!settings) return true
  const { result } = indicator
  const start = Math.max(0, visibleRange.from - 1)
  const end = Math.min(visibleRange.to + 1, result.length)
  const bandDash = { solid: [], dashed: [5, 4], dotted: [1, 3] }[settings.bandStyle]

  function drawLine(key: VwapLineKey, color: string, width: number, dash: number[]) {
    ctx.strokeStyle = color
    ctx.lineWidth = width
    ctx.setLineDash(dash)
    ctx.beginPath()
    for (let index = start; index < end; index++) {
      const point = result[index]
      const price = point?.[key]
      if (price === undefined) continue
      const x = xAxis.convertToPixel(index)
      const y = yAxis.convertToPixel(price)
      if (index === start || result[index - 1]?.[key] === undefined || result[index - 1].day !== point.day) {
        ctx.moveTo(x - barSpace.gapBar / 2, y)
      }
      ctx.lineTo(x, y)
    }
    ctx.stroke()
  }

  ctx.save()
  for (const band of vwapBands) {
    if (!settings[band.enabled]) continue
    drawLine(band.upper, settings[band.upColor], settings.bandWidth, bandDash)
    drawLine(band.lower, settings[band.downColor], settings.bandWidth, bandDash)
  }
  drawLine('price', settings.lineColor, settings.lineWidth, [])
  ctx.restore()
  return true
}

const summaryAmount = new Intl.NumberFormat('en-US', { notation: 'compact', maximumSignificantDigits: 3 })
const summaryPercent = new Intl.NumberFormat('en-US', { style: 'percent', maximumSignificantDigits: 2 })

function paintCandleProfileSummary(ctx: CanvasRenderingContext2D, profile: VolumeProfile, settings: CandleProfileDisplay['settings'],
  x: number, top: number, width: number, paneHeight: number) {
  if (top < 0 || top >= paneHeight) return
  const { delta, volume } = volumeProfileTotals(profile)
  if (!(volume > 0)) return
  const neutral = '#e7eef8'
  const color = delta > 0 ? '#49d4ae' : delta < 0 ? '#ff827e' : neutral
  const lines = []
  if (settings.showDeltaPercent) lines.push({ text: summaryPercent.format(delta / volume), color })
  if (settings.showDeltaAmount) lines.push({ text: summaryAmount.format(delta), color })
  if (settings.showTotalVolume) lines.push({ text: summaryAmount.format(volume), color: neutral })

  const lineHeight = width < 32 ? 12 : CANDLE_PROFILE_LINE_HEIGHT
  let y = Math.max(2, top - 12 - lines.length * lineHeight)
  ctx.save()
  ctx.font = `600 ${lineHeight - 3}px system-ui`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.strokeStyle = '#101722d9'
  ctx.lineWidth = 2
  ctx.setLineDash([])
  for (const line of lines) {
    ctx.fillStyle = line.color
    ctx.strokeText(line.text, x, y + lineHeight / 2, width)
    ctx.fillText(line.text, x, y + lineHeight / 2, width)
    y += lineHeight
  }
  ctx.restore()
}

function paintCandleVolumeProfile({ ctx, barSpace, bounding, indicator, kLineDataList, visibleRange, xAxis, yAxis }: IndicatorDrawParams, foreground: boolean): void {
  const display = indicator.extendData as CandleProfileDisplay | undefined
  if (!display?.profiles?.size) return
  const { profiles, settings, precision } = display
  const showSummary = settings.showDeltaPercent || settings.showDeltaAmount || settings.showTotalVolume
  if (foreground && !settings.showPoc && !settings.showValueArea && !showSummary) return
  const type = volumeProfileDisplayType(settings.type, settings.showDelta)
  const split = type !== 'volume'
  const availableWidth = barSpace.bar / 2 - 6
  const minimumWidth = split ? 5 : 2
  if (availableWidth < minimumWidth) return
  const width = Math.max(minimumWidth, availableWidth * settings.width / 100)
  const barWidth = split ? width / 2 : width

  ctx.save()
  ctx.beginPath()
  ctx.rect(0, 0, bounding.width, bounding.height)
  ctx.clip()
  ctx.globalCompositeOperation = foreground ? 'source-over' : 'destination-over'
  ctx.font = '10px system-ui'
  ctx.textAlign = 'left'
  ctx.textBaseline = 'bottom'
  const pixelAt = (value: number) => yAxis.convertToPixel(value)
  const paintBar = (x: number, top: number, size: number, height: number, color: string) => {
    ctx.fillStyle = color
    ctx.fillRect(x, top, size, height)
  }
  for (let index = Math.max(0, visibleRange.from); index < Math.min(visibleRange.to, kLineDataList.length); index++) {
    const candle = kLineDataList[index]
    const profile = profiles.get(candle.timestamp)
    if (!profile?.rows.length) continue
    const candleX = xAxis.convertToPixel(index)
    const right = candleX - 6
    const axisX = right - barWidth
    if (!foreground) {
      paintVolumeProfileRows(profile, type, settings, { axisX, barWidth, paneHeight: bounding.height, pixelAt },
        paintBar, settings.showValues && barWidth >= 18 ? (row, top, height) => {
          if (height < 13) return
          ctx.fillStyle = '#e7eef8'
          ctx.fillText(formatProfileAmount(type, row), axisX + 2, top + height, barWidth - 2)
        } : undefined)
      if (settings.showValueArea) {
        const vah = pixelAt(profile.vah)
        const val = pixelAt(profile.val)
        const top = Math.max(0, Math.min(vah, val))
        const bottom = Math.min(bounding.height, Math.max(vah, val))
        if (bottom > top) {
          // In destination-over mode this later fill goes behind the bars.
          const alpha = ctx.globalAlpha
          ctx.globalAlpha = alpha * 0.20
          paintBar(axisX, top, barWidth, bottom - top, settings.valueAreaColor)
          ctx.globalAlpha = alpha
        }
      }
      continue
    }
    const lineEnd = candleX + barSpace.bar / 2
    let lastLabel = -Infinity
    for (const { name, value, color, solid, y } of volumeProfilePriceLines(profile, settings, pixelAt)) {
      if (y < 0 || y >= bounding.height) continue
      ctx.strokeStyle = color
      ctx.lineWidth = solid ? 1.5 : 1
      ctx.setLineDash(solid ? [] : [4, 3])
      ctx.beginPath()
      ctx.moveTo(axisX, y)
      ctx.lineTo(lineEnd, y)
      ctx.stroke()
      if (settings.showLabels && barWidth >= 24) {
        const label = `${name} ${value.toFixed(precision)}`
        lastLabel = Math.max(10, y, lastLabel + 11)
        if (lastLabel > bounding.height) continue
        const labelWidth = Math.min(barWidth, ctx.measureText(label).width + 4)
        ctx.fillStyle = 'rgba(18,26,39,0.86)'
        ctx.fillRect(axisX, lastLabel - 10, labelWidth, 11)
        ctx.fillStyle = color
        ctx.fillText(label, axisX + 2, lastLabel, labelWidth - 2)
      }
    }
    if (showSummary) {
      const textWidth = Math.min(availableWidth, Math.max(36, width))
      const top = Math.min(pixelAt(candle.high), pixelAt(profile.rows.at(-1)!.high))
      paintCandleProfileSummary(ctx, profile, settings, right - textWidth / 2, top, textWidth, bounding.height)
    }
  }
  ctx.restore()
}

export function drawCandleVolumeProfile(params: IndicatorDrawParams): boolean {
  paintCandleVolumeProfile(params, false)
  // Keep the lines visible with an older chart runtime during an update.
  if (!params.indicator.drawForeground) drawCandleVolumeProfileLevels(params)
  return true
}

export function drawCandleVolumeProfileLevels(params: IndicatorDrawParams): void {
  paintCandleVolumeProfile(params, true)
}

export function drawVisibleVolumeProfile({ ctx, bounding, indicator, yAxis }: IndicatorDrawParams): boolean {
  const display = indicator.extendData as VisibleProfileDisplay | undefined
  if (!display?.rows?.length) return true
  const { settings = defaultVisibleProfile, rows, prices } = display
  const type = volumeProfileDisplayType(settings.type, settings.showDelta)
  const showVolume = type !== 'delta'
  const showDelta = type !== 'volume'
  const both = showVolume && showDelta
  const right = bounding.width - display.axisInset() - 3
  const available = right - 3
  const offset = Math.floor(available * settings.offset / 100)
  const totalWidth = Math.floor(available * settings.width / 100)
  const left = settings.placement === 'left' ? 3 + offset : right - offset - totalWidth
  const columnWidth = both ? (totalWidth - 2) / 2 : totalWidth
  if (columnWidth < 4) return true
  const deltaLeft = both ? left + columnWidth + 2 : left
  let maxVolume = 0
  let maxDelta = 0
  for (const { buy, sell } of rows) {
    if (showVolume) maxVolume = Math.max(maxVolume, buy + sell)
    if (showDelta) maxDelta = Math.max(maxDelta, Math.abs(buy - sell))
  }
  ctx.save()
  ctx.beginPath()
  ctx.rect(left, 0, totalWidth, bounding.height)
  ctx.clip()
  for (const [index, { low, high, buy, sell }] of rows.entries()) {
    if (!(buy + sell)) continue
    const y1 = yAxis.convertToPixel(low)
    const y2 = yAxis.convertToPixel(high)
    const top = Math.min(y1, y2)
    const height = Math.max(1, Math.abs(y1 - y2) - 0.5)
    if (top >= bounding.height || top + height <= 0) continue
    if (maxVolume > 0) {
      const volumeWidth = (buy + sell) / maxVolume * columnWidth
      ctx.fillStyle = volumeProfileBarColor({ low, high }, prices, settings, rows[index + 1]?.low !== high)
      ctx.fillRect(left + columnWidth - volumeWidth, top, volumeWidth, height)
    }
    const delta = buy - sell
    if (maxDelta > 0 && delta !== 0) {
      ctx.fillStyle = delta > 0 ? settings.positiveColor : settings.negativeColor
      ctx.fillRect(deltaLeft, top, Math.abs(delta) / maxDelta * columnWidth, height)
    }
  }
  if (settings.showHeaders && columnWidth >= 32) {
    ctx.font = '11px system-ui'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'top'
    if (showVolume) {
      ctx.fillStyle = '#92b5f6'
      ctx.fillText('成交量', left + columnWidth / 2, 5, columnWidth)
    }
    if (showDelta) {
      ctx.fillStyle = '#aab7c9'
      ctx.fillText('Delta', deltaLeft + columnWidth / 2, 5, columnWidth)
    }
  }
  ctx.restore()
  if (prices) {
    const lines = volumeProfilePriceLines(prices, settings, value => yAxis.convertToPixel(value))
    ctx.save()
    ctx.font = '11px system-ui'
    ctx.textAlign = 'left'
    ctx.textBaseline = 'bottom'
    let lastLabel = settings.showHeaders && columnWidth >= 32 ? 15 : 0
    for (const { name, value, color, solid, y } of lines) {
      if (y < 0 || y > bounding.height) continue
      ctx.strokeStyle = color
      ctx.lineWidth = solid ? 1.5 : 1
      ctx.setLineDash(solid ? [] : [4, 3])
      ctx.beginPath()
      ctx.moveTo(left, y)
      ctx.lineTo(0, y)
      ctx.stroke()
      if (settings.showLabels && totalWidth > 6) {
        const label = `${name} ${value.toFixed(display.precision)}`
        lastLabel = Math.max(y, lastLabel + 13)
        const labelWidth = Math.min(totalWidth, ctx.measureText(label).width + 6)
        ctx.fillStyle = 'rgba(18,26,39,0.86)'
        ctx.fillRect(left, lastLabel - 12, labelWidth, 13)
        ctx.fillStyle = color
        ctx.fillText(label, left + 3, lastLabel, totalWidth - 6)
      }
    }
    ctx.restore()
  }
  return true
}

function flowTooltip(name: string, defaultStyles: IndicatorDrawParams['defaultStyles'], visible: boolean,
  values: IndicatorTooltipData['values'], configurable = false): IndicatorTooltipData {
  const icons = defaultStyles.tooltip.icons.filter(icon =>
    icon.id !== (visible ? 'visible' : 'invisible') && (configurable || icon.id !== 'setting'))
  return { name, calcParamsText: '', icons, values }
}

export function registerOrderFlowIndicators(): void {
  registerIndicator<Partial<IvbPoint>>({
    name: IVB, shortName: ivbTitle, calcParams: [], figures: [], zLevel: -1, useSourceData: true,
    calc: (candles, indicator) => {
      const { minutes, rule, history } = ivbSettings(indicator)
      return history ? history.calculate(candles, minutes, rule) : calculateIvb(candles, minutes, rule)
    },
    draw: drawIvb,
    createTooltipDataSource: ({ indicator, defaultStyles, crosshair, kLineDataList }) => {
      const index = crosshair.dataIndex ?? indicator.result.length - 1
      return flowTooltip(ivbTitle, defaultStyles, indicator.visible, ivbTooltip(indicator, index, kLineDataList[index]), true)
    },
  })
  registerIndicator<RangeEffortPoint>({
    name: RANGE_EFFORT, shortName: rangeEffortTitle, calcParams: [], figures: [], zLevel: -2,
    useSourceData: true,
    getCashPriceRange: effortCashPriceRange,
    calc: (candles, indicator) => {
      const settings = effortSettings(indicator)
      return calculateRangeEffort(settings.readBar ? candles.map(settings.readBar) : candles, settings)
    },
    draw: drawRangeEffort,
    drawForeground: drawEffortStrength,
    createTooltipDataSource: ({ indicator, defaultStyles, crosshair, kLineDataList }) => {
      const index = crosshair.dataIndex ?? kLineDataList.length - 1
      const strength = (indicator.result[index] as RangeEffortPoint | undefined)?.zone?.strength
      const values: IndicatorTooltipData['values'] = strength ? [
        { title: '强度 ', value: String(strength.score) },
        { title: '触发柱 ', value: String(strength.formation) },
        { title: '同价区加分 ', value: `+${strength.historical}` },
        { title: '历史同区成交 ', value: `${formatFlowAmount(strength.historicalVolume)} 张` },
        { title: '单柱最大绝对 Delta ', value: `${strength.strongestDelta > 0 ? '+' : ''}${formatFlowAmount(strength.strongestDelta)}` },
      ] : []
      if (!strength && indicator.visible) {
        const hint = effortHint(kLineDataList, index, effortSettings(indicator).readBar)
        if (hint) values.push({ title: '', value: hint })
      }
      return flowTooltip(rangeEffortTitle, defaultStyles, indicator.visible, values, true)
    },
  })
  registerIndicator<VwapChartPoint>({
    name: VWAP, shortName: VWAP, calcParams: [],
    figures: ['price', ...vwapBands.flatMap(({ upper, lower }) => [upper, lower])].map(key => ({ key })),
    calc: (candles, { extendData }) => {
      const display = extendData as VwapDisplay | undefined
      if (!display?.values) return []
      const { settings, values } = display
      const enabled = vwapBands.filter(band => settings[band.enabled])
      return candles.map(({ timestamp }) => {
        const point = values.get(timestamp)
        if (!point) return {}
        const result: VwapChartPoint = { ...point }
        const unit = settings.bandMode === 'deviation' ? point.deviation : Math.abs(point.price) / 100
        for (const band of enabled) {
          const offset = unit * settings[band.distance]
          result[band.upper] = point.price + offset
          result[band.lower] = point.price - offset
        }
        return result
      })
    },
    draw: drawVwap,
    createTooltipDataSource: ({ indicator, crosshair, defaultStyles }) => {
      const display = indicator.extendData as VwapDisplay | undefined
      const point = indicator.result[crosshair.dataIndex ?? indicator.result.length - 1]
      const values: IndicatorTooltipData['values'] = []
      if (point?.price !== undefined && display) {
        const { settings, precision } = display
        values.push({ title: '', value: point.price.toFixed(precision) })
        const unit = settings.bandMode === 'deviation' ? 'σ' : '%'
        for (const band of vwapBands) {
          const upper = point[band.upper]
          const lower = point[band.lower]
          if (upper === undefined || lower === undefined) continue
          const label = `${settings[band.distance]}${unit} `
          values.push({ title: `+${label}`, value: upper.toFixed(precision) }, { title: `−${label}`, value: lower.toFixed(precision) })
        }
      }
      if (display?.message) values.push({ title: '', value: display.message })
      return flowTooltip(VWAP, defaultStyles, indicator.visible, values, true)
    },
  })
  registerIndicator({
    name: CANDLE_VOLUME_PROFILE, shortName: candleProfileTitle, calcParams: [], figures: [], zLevel: -1, calc: () => [],
    draw: drawCandleVolumeProfile,
    drawForeground: drawCandleVolumeProfileLevels,
    createTooltipDataSource: ({ indicator, defaultStyles }) => {
      const message = (indicator.extendData as CandleProfileDisplay | undefined)?.message
      return flowTooltip(candleProfileTitle, defaultStyles, indicator.visible, message ? [{ title: '', value: message }] : [], true)
    },
  })
  registerIndicator({
    name: VISIBLE_VOLUME_PROFILE, shortName: visibleProfileTitle, calcParams: [], figures: [], calc: () => [],
    draw: drawVisibleVolumeProfile,
    createTooltipDataSource: ({ indicator, defaultStyles }) => {
      const message = (indicator.extendData as VisibleProfileDisplay | undefined)?.message
      return flowTooltip(visibleProfileTitle, defaultStyles, indicator.visible, message ? [{ title: '', value: message }] : [], true)
    },
  })
  registerIndicator({
    name: FOOTPRINT, shortName: footprintTitle, zLevel: -1, calc: () => [], draw: drawFootprint, figures: [],
    drawForeground: drawFootprintText,
    createTooltipDataSource: ({ indicator, defaultStyles }): IndicatorTooltipData => {
      const message = (indicator.extendData as FootprintDisplay | undefined)?.message
      return { name: footprintTitle, calcParamsText: '', icons: defaultStyles.tooltip.icons.filter(icon => icon.id !== (indicator.visible ? 'visible' : 'invisible')),
        values: message ? [{ title: '', value: message }] : [] }
    },
  })
  registerIndicator<VolumeDeltaPoint>({
    name: VOLUME_DELTA, shortName: volumeDeltaTitle, precision: 3, calcParams: [],
    // The unpainted mirror keeps the visible Y range symmetric even with one-sided flow.
    figures: [{ key: 'delta' }, { key: 'mirror' }],
    calc: (candles, indicator) => {
      const values = (indicator.extendData as VolumeDeltaDisplay | undefined)?.values
      return candles.map(({ timestamp, open, close }) => {
        const delta = values?.get(timestamp)
        return { delta, mirror: delta === undefined ? 0 : -delta, divergent: volumeDeltaDiverges(open, close, delta) }
      })
    },
    draw: drawVolumeDelta,
    createTooltipDataSource: ({ indicator, crosshair, defaultStyles }) => {
      const message = (indicator.extendData as VolumeDeltaDisplay | undefined)?.message
      const { delta, divergent } = indicator.result[crosshair.dataIndex ?? indicator.result.length - 1] ?? {}
      const values: IndicatorTooltipData['values'] = []
      if (delta !== undefined) values.push({ title: '', value: `${delta > 0 ? '+' : ''}${formatFlowAmount(delta)}` })
      if (divergent) values.push({ title: '', value: { text: '背离', color: divergenceColor } })
      if (message) values.push({ title: '', value: message })
      return flowTooltip(volumeDeltaTitle, defaultStyles, indicator.visible, values)
    },
  })
  registerIndicator({
    name: CVD, shortName: cvdTitle, precision: 3,
    figures: [{ key: 'open' }, { key: 'high' }, { key: 'low' }, { key: 'close' }, { key: 'zero' }],
    calc: (candles, indicator) => {
      const display = indicator.extendData as CvdDisplay | undefined
      return candles.map(({ timestamp }) => {
        const candle = display?.values?.get(timestamp)
        if (!candle || !display) return {}
        const { plot, showZero } = display.settings
        const zero = showZero || plot === 'histogram' ? 0 : undefined
        return { ...(plot === 'candlestick' ? candle : { close: candle.close }), zero }
      })
    },
    draw: drawCvd,
    createTooltipDataSource: ({ indicator, crosshair, defaultStyles }): IndicatorTooltipData => {
      const display = indicator.extendData as CvdDisplay | undefined
      const point = indicator.result[crosshair.dataIndex ?? indicator.result.length - 1] as CvdPoint | undefined
      const { open, high, low, close } = point ?? {}
      const values: IndicatorTooltipData['values'] = []
      if (open !== undefined && high !== undefined && low !== undefined && close !== undefined) {
        values.push({ title: '开 ', value: formatFlowAmount(open) }, { title: '高 ', value: formatFlowAmount(high) },
          { title: '低 ', value: formatFlowAmount(low) }, { title: '收 ', value: formatFlowAmount(close) })
      } else if (close !== undefined) values.push({ title: '', value: formatFlowAmount(close) })
      if (display?.message) values.push({ title: '', value: display.message })
      return { name: cvdTitle, calcParamsText: '', icons: defaultStyles.tooltip.icons.filter(icon => icon.id !== (indicator.visible ? 'visible' : 'invisible')),
        values }
    },
  })
}
