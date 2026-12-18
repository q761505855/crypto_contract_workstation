import type { Indicator, IndicatorDrawParams, IndicatorTooltipData } from 'klinecharts'
import type { RangeChartCandle } from '../market-data/chart-candle'
import { ivbStep, type IvbMinutes, type IvbPoint } from './ivb'
import { ivbBarEnd, type IvbHistory } from './ivb-history'
import { newYorkCashWindows } from './market-session-times'
import { orderFlowSettings } from './order-flow-preferences'

const defaults = orderFlowSettings('ivb')
type Point = Partial<IvbPoint>
type DisplaySettings = typeof defaults & { axisInset?: () => number; history?: IvbHistory }
export function ivbSettings(indicator: Indicator<Point>): DisplaySettings {
  return (indicator.extendData as DisplaySettings | undefined) ?? defaults
}

const up = '#28be99', down = '#f06d80'

function longStatus(p: Point) {
  const exit = p.exit
  if (!p.breakout) return p.sessionEnded ? '截止未触发' : '等待触及上沿'
  if (!exit) return '已触发'
  if (exit.reason === 'ambiguous') return '同柱顺序不明'
  const reason = { target: '目标已达', stop: '止损', cutoff: '到时退出' }[exit.reason]
  return reason + ' · ' + exit.price
}

function pendingStatus(candle: RangeChartCandle | undefined, minutes: IvbMinutes, history?: IvbHistory) {
  if (!candle?.nqTimeframe) return '仅支持 NQ / MNQ'
  const { timestamp } = candle
  const end = Math.min(ivbBarEnd(candle), history?.until ?? Infinity)
  const session = [...newYorkCashWindows(timestamp, end)].at(-1)
  if (!session) return '纽约现金时段外'
  const through = candle.databentoClosed || !ivbStep(candle) ? end : timestamp
  if (through < session.open + Number(minutes) * 60_000) return '开盘区间形成中'
  return ivbStep(candle) ? '需加载纽约 09:30 起的连续 K 线' : '需加载纽约 09:30 起的连续 1 分钟线'
}

export function ivbTooltip(indicator: Indicator<Point>, index: number, candle?: RangeChartCandle): IndicatorTooltipData['values'] {
  const p = indicator.result[index]
  const { minutes, showLevels, rule, history } = ivbSettings(indicator)
  const b = p?.breakout
  const day = p?.ready && (candle?.nqTimeframe === '1w' || candle?.nqTimeframe === '1M')
    ? new Date(p.ready).toISOString().slice(0, 10) + ' ' : ''
  if (rule === 'long1R' && p?.ready) {
    const values = [{ title: day + minutes + 'm 仅多 ', value: longStatus(p) },
      { title: '上沿 / 止损 ', value: p.high + ' / ' + p.low }]
    if (b) values.push({ title: '模拟入场 ', value: String(b.price) })
    if (showLevels) values.push({ title: '1R 目标 ', value: String(p.upper![0]) })
    return values
  }
  const values = [{ title: day + minutes + 'm ', value: !p?.ready ? pendingStatus(candle, minutes, history)
    : b ? (b.direction > 0 ? '上破' : '下破') + ' · ' + b.price
    : p.sessionEnded ? '收盘未激活' : '等待 5 分钟收盘突破' }]
  if (!p?.ready) return values
  values.push({ title: '高 / 中 / 低 ', value: [p.high, p.mid, p.low].join(' / ') })
  if (showLevels && b) {
    b.targets.forEach((price, i) => {
      const passed = b.direction * (b.price - price) >= 0
      const status = i < (p.reached ?? 0) ? '已达' : p.sessionEnded ? '收盘未达' : '等待中'
      const detail = i < (p.reached ?? 0) ? '再次到价' : p.sessionEnded ? '未再到价' : '待再次到价'
      values.push({ title: 'T' + (i + 1) + ' ', value: price + ' ' + (passed ? '确认时已到价 · ' + detail : status) })
    })
  } else if (showLevels && p.upper && p.lower && !p.sessionEnded) {
    values.push({ title: '上方待激活 ', value: p.upper.join(' / ') },
      { title: '下方待激活 ', value: p.lower.join(' / ') })
  }
  return values
}

export function drawIvb({ indicator, visibleRange, ctx, xAxis, yAxis, bounding, barSpace, kLineDataList }: IndicatorDrawParams<Point>) {
  const { showLevels, showZone, axisInset, rule } = ivbSettings(indicator)
  const long = rule === 'long1R'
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
    let exitAt = -1
    while (i < end && result[i].ready === p.ready) {
      if (signalAt < 0 && result[i].breakout) signalAt = i
      if (exitAt < 0 && result[i].exit) exitAt = i
      i++
    }
    const left = Math.max(0, xAxis.convertToPixel(start) - barSpace.bar / 2)
    const projected = !ivbStep(kLineDataList[start])
    const barRight = xAxis.convertToPixel(i - 1) + barSpace.bar / 2
    const right = Math.min(limit, projected && i === result.length ? Math.max(barRight, left + 116) : barRight)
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
    const previous = result[start - 1]?.ready === p.ready ? result[start - 1] : undefined
    const from = previous || projected ? left : xAxis.convertToPixel(start) + barSpace.bar / 2
    const activation = !b ? right : previous?.breakout ? left
      : Math.min(right, xAxis.convertToPixel(signalAt) + (projected ? 0 : barSpace.bar / 2))
    if (showLevels && activation > from) {
      // Keep the preceding preview neutral in replay.
      for (const levels of [p.upper!, p.lower!]) {
        levels.forEach((price, k) => line(from, price, long ? '1R' : '待 T' + (k + 1), '#92a3bd', true, activation, !b))
      }
    }
    let message = long && last.sessionEnded ? longStatus(last) : ''
    if (b && signalAt >= 0) {
      if (!previous?.breakout) {
        const y = yAxis.convertToPixel(b.price)
        ctx.fillStyle = b.direction > 0 ? up : down
        ctx.beginPath()
        ctx.arc(activation, y, 3.5, 0, Math.PI * 2)
        ctx.fill()
      }
      if (exitAt >= 0 && !previous?.exit && last.exit && last.exit.reason !== 'ambiguous') {
        const x = xAxis.convertToPixel(exitAt) + barSpace.bar / 2
        const y = yAxis.convertToPixel(last.exit.price)
        ctx.fillStyle = last.exit.reason === 'stop' ? down : last.exit.reason === 'target' ? up : '#f0c578'
        if (x <= right) ctx.fillRect(x - 3, y - 3, 6, 6)
      }
      if (showLevels && activation < right) {
        const pad = (p.high! - p.low!) / 10
        const colors = ['#f0b544', '#41b8df', '#bb93f9']
        const expired: string[] = []
        b.targets.forEach((price, k) => {
          const hit = k < (last.reached ?? 0)
          const missed = !long && !hit && last.sessionEnded
          const name = long ? '1R' : 'T' + (k + 1)
          if (missed) expired.push(name)
          const tint = !hit && last.sessionEnded ? '#94a3b8' : colors[k]
          if (showZone) {
            const y = yAxis.convertToPixel(price + pad)
            ctx.fillStyle = tint + '16'
            ctx.fillRect(activation, y, right - activation, yAxis.convertToPixel(price - pad) - y)
          }
          line(activation, price, (hit ? '✓ ' : missed ? '× ' : '') + name, tint, true)
        })
        if (expired.length) message = '收盘未达（失败） · ' + expired.join(' / ')
      }
    }
    // Keep the session result in view even when targets are outside the scale.
    if (message) {
      const width = Math.min(right - left, Math.ceil(ctx.measureText(message).width) + 14)
      if (width >= 72 && bounding.height >= 24) {
        const y = bounding.height - 13
        ctx.save()
        ctx.globalCompositeOperation = 'source-over'
        ctx.fillStyle = '#121c2bf2'
        ctx.fillRect(right - width, y - 9, width, 18)
        ctx.fillStyle = '#f0c578'
        ctx.fillText(message, right - width + 7, y, width - 14)
        ctx.restore()
        labelPositions.push(y)
      }
    }
    line(left, p.high!, 'ORH', up)
    line(left, p.low!, long ? 'ORL 止损' : 'ORL', down)
    line(left, p.mid!, '中线', '#92a3bd', true)
  }
  ctx.restore()
  return true
}
