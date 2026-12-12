import type { Indicator, IndicatorDrawParams, IndicatorTooltipData } from 'klinecharts'
import type { IvbPoint } from './ivb'
import { orderFlowSettings } from './order-flow-preferences'

const defaults = orderFlowSettings('ivb')
type Point = Partial<IvbPoint>
type DisplaySettings = typeof defaults & { axisInset?: () => number }
export function ivbSettings(indicator: Indicator<Point>): DisplaySettings {
  return (indicator.extendData as DisplaySettings | undefined) ?? defaults
}

const up = '#28be99', down = '#f06d80'

export function ivbTooltip(indicator: Indicator<Point>, index: number): IndicatorTooltipData['values'] {
  const p = indicator.result[index]
  const { minutes, showLevels } = ivbSettings(indicator)
  const b = p?.breakout
  const values = [{ title: minutes + 'm ', value: !p?.ready ? '需 NQ 美盘 15s / 1m / 5m 完整开盘数据'
    : b ? (b.direction > 0 ? '上破' : '下破') + ' · ' + b.price
    : p.sessionEnded ? '收盘未激活' : '等待 5 分钟收盘突破' }]
  if (!p?.ready) return values
  values.push({ title: '高 / 中 / 低 ', value: [p.high, p.mid, p.low].join(' / ') })
  if (showLevels && b) {
    b.targets.forEach((price, i) => {
      const status = i < (p.reached ?? 0) ? '已达' : p.sessionEnded ? '收盘未达' : '等待中'
      values.push({ title: 'T' + (i + 1) + ' ', value: price + ' ' + status })
    })
  } else if (showLevels && p.upper && p.lower && !p.sessionEnded) {
    values.push({ title: '上方待激活 ', value: p.upper.join(' / ') },
      { title: '下方待激活 ', value: p.lower.join(' / ') })
  }
  return values
}

export function drawIvb({ indicator, visibleRange, ctx, xAxis, yAxis, bounding, barSpace }: IndicatorDrawParams<Point>) {
  const { showLevels, showZone, axisInset } = ivbSettings(indicator)
  const { result } = indicator
  const limit = bounding.width - (axisInset?.() ?? 0) - 3
  const end = Math.min(result.length, visibleRange.to)
  ctx.save()
  ctx.font = '600 11px system-ui'
  ctx.textBaseline = 'middle'
  ctx.lineWidth = 1
  for (let i = Math.max(0, visibleRange.from); i < end;) {
    const p = result[i]
    if (!p.ready) { i++; continue }
    const start = i
    let signalAt = -1
    while (i < end && result[i].ready === p.ready) {
      if (signalAt < 0 && result[i].breakout) signalAt = i
      i++
    }
    const left = Math.max(0, xAxis.convertToPixel(start) - barSpace.bar / 2)
    const right = Math.min(limit, xAxis.convertToPixel(i - 1) + barSpace.bar / 2)
    if (right <= left) continue
    const labelPositions: number[] = []
    function line(x: number, price: number, title: string, color: string, dashed = false, endX = right, label = true) {
      const y = yAxis.convertToPixel(price)
      if (y < 0 || y > bounding.height) return
      ctx.strokeStyle = color
      ctx.setLineDash(dashed ? [5, 4] : [])
      ctx.beginPath()
      ctx.moveTo(x, y)
      ctx.lineTo(endX, y)
      ctx.stroke()
      if (!label) return
      const text = title + ' ' + price
      const width = Math.ceil(ctx.measureText(text).width) + 10
      const labelY = Math.min(bounding.height - 7, Math.max(7, y))
      if (right - x < width || labelPositions.some(other => Math.abs(other - labelY) < 14)) return
      labelPositions.push(labelY)
      ctx.save()
      ctx.globalCompositeOperation = 'source-over'
      ctx.fillStyle = '#121c2bed'
      ctx.fillRect(right - width, labelY - 7, width, 14)
      ctx.fillStyle = color
      ctx.fillText(text, right - width + 5, labelY)
      ctx.restore()
    }
    const last = result[i - 1]
    const b = last.breakout
    const from = result[start - 1]?.ready === p.ready ? left : xAxis.convertToPixel(start) + barSpace.bar / 2
    const activation = !b ? right : result[start - 1]?.breakout ? left
      : Math.min(right, xAxis.convertToPixel(signalAt) + barSpace.bar / 2)
    if (showLevels && activation > from) {
      // The first close selects a side. Keep the preceding preview neutral in replay.
      for (const levels of [p.upper!, p.lower!]) {
        levels.forEach((price, k) => line(from, price, '待 T' + (k + 1), '#92a3bd', true, activation, !b))
      }
    }
    if (b && signalAt >= 0) {
      if (!result[signalAt - 1]?.breakout) {
        const y = yAxis.convertToPixel(b.price)
        ctx.fillStyle = b.direction > 0 ? up : down
        ctx.beginPath()
        ctx.arc(activation, y, 3.5, 0, Math.PI * 2)
        ctx.fill()
      }
      if (showLevels && activation < right) {
        const pad = (p.high! - p.low!) / 10
        const colors = ['#f0b544', '#41b8df', '#bb93f9']
        const expired: string[] = []
        b.targets.forEach((price, k) => {
          const hit = k < (last.reached ?? 0)
          const missed = !hit && last.sessionEnded
          const name = 'T' + (k + 1)
          if (missed) expired.push(name)
          const tint = missed ? '#94a3b8' : colors[k]
          if (showZone) {
            const y = yAxis.convertToPixel(price + pad)
            ctx.fillStyle = tint + '16'
            ctx.fillRect(activation, y, right - activation, yAxis.convertToPixel(price - pad) - y)
          }
          line(activation, price, (hit ? '✓ ' : missed ? '× ' : '') + name, tint, true)
        })
        // Untouched prices often lie outside the visible scale. Keep the session result in view.
        if (expired.length) {
          const text = '收盘未达（失败） · ' + expired.join(' / ')
          const width = Math.min(right - left, Math.ceil(ctx.measureText(text).width) + 14)
          if (width >= 72 && bounding.height >= 24) {
            const y = bounding.height - 13
            ctx.save()
            ctx.globalCompositeOperation = 'source-over'
            ctx.fillStyle = '#121c2bf2'
            ctx.fillRect(right - width, y - 9, width, 18)
            ctx.fillStyle = '#f0c578'
            ctx.fillText(text, right - width + 7, y, width - 14)
            ctx.restore()
            labelPositions.push(y)
          }
        }
      }
    }
    line(left, p.high!, 'ORH', up)
    line(left, p.low!, 'ORL', down)
    line(left, p.mid!, '中线', '#92a3bd', true)
  }
  ctx.restore()
  return true
}
