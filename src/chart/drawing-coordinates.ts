import { nextOpenTime, previousOpenTime } from '../market-data/intervals'
import { isRangePeriod } from '../market-data/range-bars'

type CandleTime = { timestamp: number }

function edgeSpan(candles: readonly CandleTime[], period: string, side: -1 | 1): number {
  const edge = side === -1 ? candles[0].timestamp : candles.at(-1)!.timestamp
  if (!isRangePeriod(period)) return side === -1 ? edge - previousOpenTime(edge, period) : nextOpenTime(edge, period) - edge
  const neighbor = side === -1 ? candles[1] : candles.at(-2)
  return neighbor ? Math.max(1, Math.abs(neighbor.timestamp - edge)) : 1
}

export function drawingIndexAt(candles: readonly CandleTime[], timestamp: number, period: string): number {
  const first = candles[0].timestamp
  const lastIndex = candles.length - 1
  const last = candles[lastIndex].timestamp
  if (timestamp < first) return (timestamp - first) / edgeSpan(candles, period, -1)
  if (timestamp >= last) return lastIndex + (timestamp - last) / edgeSpan(candles, period, 1)
  let low = 0
  let high = lastIndex
  while (low + 1 < high) {
    const mid = Math.floor((low + high) / 2)
    if (candles[mid].timestamp <= timestamp) low = mid
    else high = mid
  }
  return low + (timestamp - candles[low].timestamp) / (candles[high].timestamp - candles[low].timestamp)
}

export function drawingTimeAt(candles: readonly CandleTime[], index: number, period: string): number {
  const first = candles[0].timestamp
  const lastIndex = candles.length - 1
  const last = candles[lastIndex].timestamp
  if (index < 0) return Math.round(first + index * edgeSpan(candles, period, -1))
  if (index >= lastIndex) return Math.round(last + (index - lastIndex) * edgeSpan(candles, period, 1))
  const lower = Math.floor(index)
  const start = candles[lower].timestamp
  return Math.round(start + (index - lower) * (candles[lower + 1].timestamp - start))
}
