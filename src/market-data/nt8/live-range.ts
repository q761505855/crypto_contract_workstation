import { newYorkCashWindows } from '../../chart/market-session-times'
import { RangeBarBuilder, type RangeCandle, type RangePeriod, type RangeTrade } from '../range-bars'
import { tickBounds, tickDay, type Nt8TickBook } from './ticks'
import type { Batch, Nt8Stream } from './stream'

// Only the unfinished historical bar needs reconstructing. Subsequent batches
// append to that builder, without scanning a day of prints on every update.
export class Nt8LiveRange {
  private builder?: RangeBarBuilder
  private until = 0
  private offset = 0
  private readonly closed: RangeCandle[] = []
  private open: RangeTrade[] = []
  private readonly boundary: number

  constructor(private readonly book: Nt8TickBook, private readonly period: RangePeriod) {
    this.boundary = book.untilUs
  }

  private push(trade: RangeTrade) {
    if (!this.builder || trade.timeUs >= this.until) {
      const last = this.builder?.candle()
      if (last) this.closed.push(last)
      this.open = []
      const { from, to } = tickBounds(tickDay(trade.timeUs / 1000, this.book.cme), this.book.cme)
      this.until = to * 1000
      const cash = [...newYorkCashWindows(from, to)][0]
      this.builder = new RangeBarBuilder(this.book.symbol, this.period, this.book.tickSize, cash, 'nt8')
    }
    const closed = this.builder.push(trade)
    if (closed) {
      this.closed.push(closed)
      this.open = []
    }
    this.open.push(trade)
  }

  async seed(tail: RangeCandle | undefined, signal = new AbortController().signal) {
    if (!tail) return
    await this.book.visit(tail.range.startUs, this.boundary, trade => {
      if (trade.timeUs !== tail.range.startUs || trade.id >= tail.range.startId) this.push(trade)
    }, signal)
  }

  append(stream: Nt8Stream) {
    const begin = this.closed.length
    for (; this.offset < stream.trades.length; this.offset++) {
      const t = stream.trades[this.offset]
      if (t.timeUs >= this.boundary) this.push({ timeUs: t.timeUs, id: t.seq, price: t.price, size: t.size, side: t.side ?? undefined })
    }
    return this.rows(begin)
  }

  // Sorting the stream moves the old array offset. Only replay the open bar
  // unless a correction actually reaches an earlier Range bar.
  reorder(stream: Nt8Stream, batch: Batch, previousSeq: number) {
    if (stream.trades.length < this.offset) return undefined // buffer eviction
    this.offset = stream.trades.length
    const added: RangeTrade[] = []
    for (const t of batch.events) {
      if (t.type === 'trade' && t.seq > previousSeq && t.timeUs >= this.boundary)
        added.push({ timeUs: t.timeUs, id: t.seq, price: t.price, size: t.size, side: t.side ?? undefined })
    }
    if (!added.length) return []
    const first = this.open[0]
    if (first && (added.some(t => t.timeUs < first.timeUs) ||
        this.builder?.candle()?.openTime !== first.timeUs / 1000)) return undefined
    const begin = this.closed.length
    const trades = this.open.concat(added).sort((a, b) => a.timeUs - b.timeUs || a.id - b.id)
    this.builder = undefined
    for (const trade of trades) this.push(trade)
    return this.rows(begin)
  }

  rows(from = 0) {
    const tail = this.builder?.candle()
    const rows = this.closed.slice(from)
    if (tail) rows.push(tail)
    return rows
  }
}
