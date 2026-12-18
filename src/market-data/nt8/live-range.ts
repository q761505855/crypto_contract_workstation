import { newYorkCashWindows } from '../../chart/market-session-times'
import { RangeBarBuilder, type RangeCandle, type RangePeriod, type RangeTrade } from '../range-bars'
import { tickBounds, tickDay, type Nt8TickBook } from './ticks'
import type { Nt8Stream } from './stream'

// Only the unfinished historical bar needs reconstructing. Subsequent batches
// append to that builder, without scanning a day of prints on every update.
export class Nt8LiveRange {
  private builder?: RangeBarBuilder
  private until = 0
  private offset = 0
  private readonly closed: RangeCandle[] = []
  private readonly boundary: number

  constructor(private readonly book: Nt8TickBook, private readonly period: RangePeriod) {
    this.boundary = book.untilUs
  }

  private push(trade: RangeTrade) {
    if (!this.builder || trade.timeUs >= this.until) {
      const last = this.builder?.candle()
      if (last) this.closed.push(last)
      const { from, to } = tickBounds(tickDay(trade.timeUs / 1000, this.book.cme), this.book.cme)
      this.until = to * 1000
      const cash = [...newYorkCashWindows(from, to)][0]
      this.builder = new RangeBarBuilder(this.book.symbol, this.period, this.book.tickSize, cash, 'nt8')
    }
    const closed = this.builder.push(trade)
    if (closed) this.closed.push(closed)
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

  rows(from = 0) {
    const tail = this.builder?.candle()
    const rows = this.closed.slice(from)
    if (tail) rows.push(tail)
    return rows
  }
}
