import type { RangeChartCandle } from '../market-data/chart-candle'
import { NQ_TICK_SIZE as tick } from '../market-data/candle-effort'
import { newYorkCashWindows } from './market-session-times'

const minute = 60_000
const periods = new Map([['15s', 15_000], ['1m', minute], ['5m', 5 * minute]])
export type IvbMinutes = '15' | '30' | '60'
type Bar = Pick<RangeChartCandle, 'timestamp' | 'high' | 'low' | 'close'>

export interface IvbPoint {
  high: number
  low: number
  mid: number
  ready: number
  upper: number[]
  lower: number[]
  breakout?: { direction: 1 | -1; time: number; price: number; targets: number[] }
  reached: number
  sessionEnded?: boolean
}

// Opening-close projections. Ratios are fixed across opening windows and years.
function project(price: number, edge: number, sign: number, scale: number, width: number) {
  const gap = Math.max(1, Math.ceil(width * 0.1 / tick)) * tick
  let distance = sign * (edge - price)
  return [1.6, 2.6, 4.1].map(ratio => {
    distance = Math.max(distance + gap, Math.ceil(scale * ratio / tick - 1e-9) * tick)
    return price + sign * distance
  })
}

/** Feed contiguous closed bars from the cash open. Chart and historical replay share this state. */
export function ivbSession(open: number, close: number, step: number, duration: IvbMinutes) {
  const minutes = Number(duration)
  const ready = open + minutes * minute
  let high = -Infinity, low = Infinity, fiveHigh = -Infinity, fiveLow = Infinity, fiveSum = 0
  let point: IvbPoint | undefined
  let expected = open
  return (bar: Bar): IvbPoint | undefined => {
    if (bar.timestamp !== expected || expected + step > close) return
    expected += step
    const fiveClose = (expected - open) % (5 * minute) === 0
    if (expected <= ready) {
      high = Math.max(high, bar.high)
      low = Math.min(low, bar.low)
      fiveHigh = Math.max(fiveHigh, bar.high)
      fiveLow = Math.min(fiveLow, bar.low)
      if (fiveClose) {
        fiveSum += fiveHigh - fiveLow
        fiveHigh = -Infinity
        fiveLow = Infinity
      }
      if (expected < ready || high <= low) return
      const scale = fiveSum * 5 / minutes * Math.sqrt(((close - open) / minute - minutes) / (390 - minutes))
      point = {
        high, low, mid: (high + low) / 2, ready, reached: 0,
        upper: project(bar.close, high, 1, scale, high - low),
        lower: project(bar.close, low, -1, scale, high - low),
      }
    } else if (point?.breakout) {
      // Only subsequent bars count, even if the activation bar crossed a target.
      const { direction, targets } = point.breakout
      let reached = point.reached
      while (reached < targets.length && (direction > 0 ? bar.high >= targets[reached] : bar.low <= targets[reached])) reached++
      if (reached !== point.reached) point = { ...point, reached }
    } else if (point && fiveClose && expected < close) {
      const direction = bar.close > high ? 1 : bar.close < low ? -1 : 0
      if (direction) {
        const targets = direction > 0 ? point.upper : point.lower
        point = { ...point, breakout: { direction, time: expected, price: bar.close, targets } }
      }
    }
    return point && expected === close ? { ...point, sessionEnded: true } : point
  }
}

export function calculateIvb(candles: readonly RangeChartCandle[], duration: IvbMinutes = '15'): Partial<IvbPoint>[] {
  const points: Partial<IvbPoint>[] = Array.from({ length: candles.length }, () => ({}))
  if (!candles.length) return points
  let index = 0
  for (const { open, close } of newYorkCashWindows(candles[0].timestamp, candles.at(-1)!.timestamp + 1)) {
    while (index < candles.length && candles[index].timestamp < open) index++
    const first = candles[index]
    const step = periods.get(first?.effortTimeframe ?? '')
    if (!step || first.timestamp !== open) continue
    const update = ivbSession(open, close, step, duration)
    let point: IvbPoint | undefined
    let expected = open
    for (; index < candles.length && candles[index].timestamp < close; index++) {
      const bar = candles[index]
      if (bar.timestamp !== expected) break
      if (bar.databentoClosed === false) {
        if (point) points[index] = point
        break
      }
      if (!bar.candleEffort || bar.effortTimeframe !== first.effortTimeframe) break
      point = update(bar)
      if (point) points[index] = point
      expected += step
    }
  }
  return points
}
