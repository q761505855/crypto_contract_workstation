import { EffortLevels } from '../candle-effort'
import type { RangeChartCandle } from '../chart-candle'
import { alignOpenTime, nextOpenTime } from '../intervals'
import type { Nt8Stream } from './stream'
import type { Nt8TickBook } from './ticks'

// NT8 time candles come from BarsRequest. Match the separate tick feed to
// those candles without changing chart prices, volume, or replay data.
export async function nt8TimeEffort(candles: readonly RangeChartCandle[], timeframe: string,
  book: Nt8TickBook | undefined, stream: Nt8Stream | undefined, signal: AbortSignal) {
  signal.throwIfAborted()
  if (!candles.length) return []
  const from = candles[0].timestamp * 1000
  const until = nextOpenTime(candles.at(-1)!.timestamp, timeframe) * 1000
  const buckets = new Map(candles.map(bar => [bar.timestamp, { levels: new EffortLevels(), volume: 0 }]))
  const add = (timeUs: number, price: number, size: number, side?: 'buy' | 'sell') => {
    const bucket = buckets.get(alignOpenTime(timeUs / 1000, timeframe, 'floor'))
    if (!bucket) return
    bucket.volume += size
    bucket.levels.add(price, size, side)
  }
  if (book && book.untilUs > from && book.fromUs < until) {
    await book.visit(Math.max(from, book.fromUs), Math.min(until, book.untilUs),
      t => add(t.timeUs, t.price, t.size, t.side), signal)
  }
  signal.throwIfAborted()
  // History owns the half-open intervals it downloaded, even for prints
  // without a reliable side. Those prints contribute volume but no Delta.
  const trades = stream?.trades ?? []
  for (let i = trades.length - 1; i >= 0 && trades[i].timeUs >= from; i--) {
    const t = trades[i]
    if (t.timeUs < until && !book?.overlaps(t.timeUs, t.timeUs + 1)) {
      add(t.timeUs, t.price, t.size, t.side ?? undefined)
    }
  }
  return candles.map(bar => {
    const { levels, volume } = buckets.get(bar.timestamp)!
    // Never infer pressure from a partial download or a mid-bar subscription.
    if (!volume || volume !== bar.volume) return bar
    return { ...bar, candleEffort: levels.summarize(bar.low, bar.high) }
  })
}
