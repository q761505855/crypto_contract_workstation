import type { IndicatorDrawParams, IndicatorTooltipData } from 'klinecharts'
import type { orderFlowSettings } from './order-flow-preferences'
import type { EffortZone } from './range-effort'
import { rangeBackgroundLabels, rangeTouchAdvance, rangeTouchAdverse, rangeTouchHorizonMinutes, type RangeBackground, type RangeTouchSettlement } from './range-touch-features'
import { rangeTouchIncludesFlow, rangeTouchOutcomes, roundedRangeTouchPercentages, type RangeEffortPoint, type RangeTouchPrediction } from './range-touch-probability'

const outcomeColors = ['#54d9a6', '#acc1e5', '#ff9692']
const zoneKinds = { absorption: '吸收', continuation: '顺势推动', sequence: '连续推动', pressure: '主动成交' }
const statusLabels = {
  outside: '纽约常规时段更新', closing: '距纽约收盘 ≤15 分钟', warmup: '等待本时段 48 根完整 Range 柱',
  settings: '三向概率使用默认力度区参数', waiting: '等待色块首次回踩',
}
const signed = (value: number, digits = 0) => `${value > 0 ? '+' : ''}${value.toFixed(digits)}`
const percent = (value: number) => `${Math.round(value * 100)}%`

function backgroundText(background: RangeBackground): string {
  return `${rangeBackgroundLabels[background.kind]} · ${signed(background.move, 1)} 点 · 效率 ${percent(background.efficiency)}`
}

function zoneText({ evidence }: RangeTouchPrediction): string {
  const { zone, age } = evidence
  return `${zone.direction === 'up' ? '多方' : '空方'}${zoneKinds[zone.kind]} ${zone.low.toFixed(2)}–${zone.high.toFixed(2)} · 第 ${age + 1} 根`
}

function effectText(effect: RangeTouchPrediction['effects'][number]): string {
  return `${effect.label} → ${rangeTouchOutcomes[effect.outcome]} +${(effect.change * 100).toFixed(1)} 个百分点`
}

export function rangeTouchTooltip(point?: RangeEffortPoint, details = true): IndicatorTooltipData['values'] {
  if (!point) return []
  const values: IndicatorTooltipData['values'] = []
  if (point.background) values.push({ title: '背景 ', value: backgroundText(point.background) })
  if (point.touchStatus) values.push({ title: '', value: statusLabels[point.touchStatus] })
  if (details && point.touch) {
    const prediction = point.touch
    const { evidence: e } = prediction
    values.push(...roundedRangeTouchPercentages(prediction.probabilities).map((p, index) =>
      ({ title: `${rangeTouchOutcomes[index]} `, value: { text: `${p}%`, color: outcomeColors[index] } })))
    values.push({ title: '回踩 ', value: zoneText(prediction) },
      { title: '', value: `深度 ${e.depth.toFixed(2)} 点 · 实体 ${signed(e.body, 2)} 点 · 上/下影 ${e.upperWick.toFixed(2)} / ${e.lowerWick.toFixed(2)} 点` },
      { title: '', value: `主动买/卖 ${e.buy} / ${e.sell} · 吸收强度（下/上） ${percent(e.lowerAbsorption)} / ${percent(e.upperAbsorption)}` },
      { title: '', value: `最大单笔（买/卖） ${e.largestBuy} / ${e.largestSell} · 同撮合扫单 ${e.sweepBuy} / ${e.sweepSell}` })
    for (const effect of prediction.effects.slice(0, 2)) values.push({ title: '', value: effectText(effect) })
  }
  if (details) {
    for (const settlement of point.settlements ?? []) values.push({ title: '回踩已确认 ', value: `${rangeTouchOutcomes[settlement.outcome]} 100%` })
  }
  return values
}

export function latestRangeEffortPoint(points: readonly RangeEffortPoint[]): RangeEffortPoint | undefined {
  for (let index = points.length - 1; index >= 0; index--) {
    if (points[index]) return points[index]
  }
}

type Box = { x: number; y: number; width: number; height: number }
type ZoneReadout = { point: RangeEffortPoint; index: number; settlement?: RangeTouchSettlement }
const gap = 6
const padding = 5
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max))

export function rangeEffortBox({ xAxis, yAxis, barSpace }: IndicatorDrawParams<RangeEffortPoint>,
  index: number, zone: EffortZone, extendBars: number): Box {
  const y = yAxis.convertToPixel(zone.high)
  return { x: xAxis.convertToPixel(index) - barSpace.bar / 2, y, width: barSpace.bar * (extendBars + 1),
    height: Math.max(1, yAxis.convertToPixel(zone.low) - y) }
}

function adjacentBox(zone: Box, width: number, height: number, plot: { width: number; height: number }, anchorX: number) {
  const top = Math.min(64, Math.max(padding, plot.height - height - padding))
  const bottom = plot.height - padding
  const center = clamp(zone.y + zone.height / 2, padding, bottom)
  const right = zone.x + zone.width
  const left = zone.x
  const x = clamp(anchorX - width / 2, padding, plot.width - width - padding)
  const align = clamp(center - height / 2, top, bottom - height)
  const choices = [
    { x: right + gap, y: align },
    { x: left - width - gap, y: align },
    { x, y: zone.y - height - gap },
    { x, y: zone.y + zone.height + gap },
  ]
  const location = choices.find(candidate => candidate.x >= padding && candidate.x + width <= plot.width - padding &&
    candidate.y >= top && candidate.y + height <= bottom)
  return location && { ...location, width, height }
}

function overlaps(a: Box, b: Box): boolean {
  return a.x < b.x + b.width + 3 && a.x + a.width + 3 > b.x && a.y < b.y + b.height + 3 && a.y + a.height + 3 > b.y
}

function drawReadout(ctx: CanvasRenderingContext2D, card: Box, zone: Box, { point, settlement }: ZoneReadout, detailed: boolean) {
  const { x, y, width, height } = card
  const prediction = point.touch
  const probabilities = settlement ? rangeTouchOutcomes.map((_, index) => Number(index === settlement.outcome)) : prediction!.probabilities
  const left = x + 10, inner = width - 20
  const line = (message: string, offset: number, color = '#bdcbe0') => {
    ctx.fillStyle = color
    ctx.fillText(message, left, y + offset, inner)
  }
  ctx.save()
  const anchorX = clamp(card.x + card.width / 2, zone.x, zone.x + zone.width)
  const anchorY = clamp(card.y + card.height / 2, zone.y, zone.y + zone.height)
  ctx.beginPath()
  ctx.moveTo(anchorX, anchorY)
  ctx.lineTo(clamp(anchorX, card.x, card.x + card.width), clamp(anchorY, card.y, card.y + card.height))
  ctx.strokeStyle = settlement ? outcomeColors[settlement.outcome] : '#7284a3'
  ctx.stroke()
  ctx.beginPath()
  ctx.roundRect(x, y, width, height, 7)
  ctx.fillStyle = 'rgba(15, 23, 37, .96)'
  ctx.fill()
  ctx.strokeStyle = settlement ? outcomeColors[settlement.outcome] : '#526887'
  ctx.stroke()
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  ctx.font = '600 11px system-ui'
  if (detailed && point.background) line(backgroundText(point.background), 13, '#f0f5ff')
  if (settlement) line(`已确认 · 首次触及 ${settlement.contactPrice.toFixed(2)}`, 12, outcomeColors[settlement.outcome])
  const percentages = roundedRangeTouchPercentages(probabilities)
  let previous = 0
  for (const [index, p] of probabilities.entries()) {
    ctx.fillStyle = outcomeColors[index]
    if (detailed) ctx.fillRect(left + previous * inner, y + 23, p * inner, 4)
    previous += p
    const label = `${rangeTouchOutcomes[index]} ${percentages[index]}%`
    ctx.fillText(label, left + index * inner / 3, y + (detailed ? 38 : settlement ? 30 : 13), inner / 3 - 3)
  }
  if (detailed && prediction) {
    const { evidence: e } = prediction
    ctx.font = '11px system-ui'
    line(`触及 ${e.contactPrice.toFixed(2)} · 第 ${e.age + 1} 根 · ${rangeTouchHorizonMinutes} 分钟内 ${rangeTouchAdvance} 点 / 逆行 <${rangeTouchAdverse} 点`, 54)
    line(`深度 ${e.depth.toFixed(2)} · 实体 ${signed(e.body, 2)} · 收盘位置 ${percent(e.closePosition)}`, 70)
    line(`主动买/卖 ${e.buy} / ${e.sell} · Delta ${signed(e.buy - e.sell)}`, 86)
    const buyShare = e.buy / (e.buy + e.sell)
    ctx.fillStyle = outcomeColors[0]; ctx.fillRect(left, y + 94, buyShare * inner, 3)
    ctx.fillStyle = outcomeColors[2]; ctx.fillRect(left + buyShare * inner, y + 94, (1 - buyShare) * inner, 3)
    line(`最大单笔（买/卖） ${e.largestBuy} / ${e.largestSell} · 同撮合扫单 ${e.sweepBuy} / ${e.sweepSell}`, 106)
    line(`吸收强度（下/上） ${percent(e.lowerAbsorption)} / ${percent(e.upperAbsorption)}${rangeTouchIncludesFlow ? '' : ' · 盘口参考'}`, 122)
    for (const [index, effect] of prediction.effects.slice(0, 2).entries()) {
      line(effectText(effect), 138 + 14 * index, outcomeColors[effect.outcome])
    }
  }
  ctx.restore()
}

export function drawRangeTouchLabels(params: IndicatorDrawParams<RangeEffortPoint>): void {
  const { ctx, bounding, indicator, visibleRange, xAxis } = params
  if (bounding.width < 170) return
  const settings = indicator.extendData as ReturnType<typeof orderFlowSettings<'effort'>> | undefined
  const extend = settings?.extendBars ?? 20
  const end = Math.min(visibleRange.to, indicator.result.length)
  const start = Math.max(0, visibleRange.from - extend)
  const displayed = new Map<EffortZone, Box>()
  const readouts = new Map<EffortZone, ZoneReadout>()
  for (let index = start; index < end; index++) {
    const point = indicator.result[index]
    if (point?.zone) {
      const box = rangeEffortBox(params, index, point.zone, extend)
      if (box.x < bounding.width && box.x + box.width > 0 && box.y < bounding.height && box.y + box.height > 0) displayed.set(point.zone, box)
    }
    if (point?.touch && displayed.has(point.touch.evidence.zone)) readouts.set(point.touch.evidence.zone, { point, index })
    for (const settlement of point?.settlements ?? []) {
      if (displayed.has(settlement.zone)) readouts.set(settlement.zone, { point, index, settlement })
    }
  }
  const newest = latestRangeEffortPoint(indicator.result)
  const taken: Box[] = []
  const ordered = [...readouts].sort(([, a], [, b]) =>
    Number(b.point === newest) - Number(a.point === newest) || b.index - a.index)
  for (const [zone, readout] of ordered) {
    const box = displayed.get(zone)!
    const anchorX = xAxis.convertToPixel(readout.settlement?.touchIndex ?? readout.point.touch!.evidence.touchIndex)
    const prediction = readout.point.touch
    const detailedHeight = 134 + 14 * Math.min(2, prediction?.effects.length ?? 0)
    const detailed = !readout.settlement && readout.point === newest && bounding.width >= 315
      ? adjacentBox(box, Math.min(318, bounding.width - 12), detailedHeight, bounding, anchorX) : undefined
    const card = detailed ?? adjacentBox(box, Math.min(230, bounding.width - 12), readout.settlement ? 42 : 26, bounding, anchorX)
    if (!card || taken.some(other => overlaps(card, other))) continue
    drawReadout(ctx, card, box, readout, !!detailed)
    taken.push(card)
  }
}
