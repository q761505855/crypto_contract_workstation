import { BYBIT_DAY_MS as DAY } from '../bybit/trades'
import { FuturesHistory, cached, fileKey, type FuturesDay } from '../futures-history'
import { aggregateFuturesDay, type ArchiveBarPeriod, type BarResult } from '../futures-bars'
import { buildLocalTradeIndex } from '../okx/local-trade-index'
import { tickBounds, type Nt8TickBook } from './ticks'

// This adapter is deliberately separate from the live BarsRequest feed. A replay
// can only read the selected prints, never a bar from the live connection.
export class Nt8ReplayMarket extends FuturesHistory<FuturesDay> {
  readonly source = 'nt8'
  historyRevision = 0
  private readonly candles = new Map<string, Promise<BarResult>>()
  private readonly listeners = new Set<() => void>()

  constructor(private readonly lookup: (symbol: string) => Nt8TickBook | undefined,
    private readonly ensure: (symbol: string) => Nt8TickBook | undefined) { super() }

  subscribeArchives(listener: () => void) {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  invalidate() {
    this.historyRevision++
    this.cancelled.abort()
    this.cancelled = new AbortController()
    this.clearIndexes()
    this.candles.clear()
    this.rangeSessions.clear()
    for (const notify of this.listeners) notify()
  }

  activeDays(symbol: string) { return this.lookup(symbol)?.dates ?? [] }

  setActiveDays(symbol: string, days: readonly string[]) {
    const book = this.lookup(symbol)
    if (!book) throw new Error('找不到 NT8 会话合约')
    return book.selectDays(days)
  }

  async restoreDays(symbol: string, days: readonly string[], signal: AbortSignal) {
    if (!days.length) throw new Error('NT8 会话缺少交易日清单')
    const book = this.ensure(symbol)
    if (!book) throw new Error('请连接 NT8 并确认目录中有该合约')
    await book.whenIdle(signal)
    const cancel = () => book.cancel()
    signal.addEventListener('abort', cancel, { once: true })
    try {
      for (const day of days) {
        signal.throwIfAborted()
        if (book.hasDay(day)) continue
        const message = await book.download(day, day, true)
        signal.throwIfAborted()
        if (!book.hasDay(day)) throw new Error(symbol + ' 缺少 ' + day + ' 的逐笔数据。' + message)
      }
      return book.selectDays(days)
    } finally { signal.removeEventListener('abort', cancel) }
  }

  async prepareReplay(symbol: string, time: number, signal: AbortSignal) {
    const book = this.lookup(symbol)
    if (!book) throw new Error('请先连接支持历史逐笔的 NT8 网关。')
    await book.whenIdle(signal)
    if (book.untilUs && time * 1000 >= book.untilUs && time <= Date.now()) await book.refreshToday()
    signal.throwIfAborted()
    if (!book.overlaps(time * 1000, time * 1000 + 1)) {
      throw new Error('该起点尚未加载逐笔行情。请先通过「下载成交数据」加载对应日期，或将图表移到已加载的时间。')
    }
  }

  async historyBounds(symbol: string, signal?: AbortSignal) {
    signal?.throwIfAborted()
    const book = this.lookup(symbol)
    if (book?.untilUs) return { from: book.fromUs / 1000, to: book.untilUs / 1000 - 1 }
  }

  protected rangeBounds(symbol: string, day: string) { return tickBounds(day, !!this.lookup(symbol)?.cme) }
  protected rangeTickSize(symbol: string) { return this.lookup(symbol)?.tickSize }
  protected hasClosed(symbol: string, from: number, to: number) {
    const book = this.lookup(symbol)
    return !!book && book.covers(from * 1000, (to + 1) * 1000)
  }

  protected async archives(symbol: string, signal?: AbortSignal) {
    signal?.throwIfAborted()
    const active = (this.lookup(symbol)?.utcDays ?? []).map(day => ({ symbol, day, start: Date.parse(day) }))
    return { all: active, active }
  }

  protected async readIndex(file: FuturesDay, _all: FuturesDay[], signal: AbortSignal) {
    const book = this.lookup(file.symbol)
    if (!book) throw new Error('请先下载该合约的逐笔数据')
    return (await buildLocalTradeIndex(async accept => {
      await book.visit(file.start * 1000, (file.start + DAY) * 1000, t => accept({
        id: String(t.id), time: t.timeUs / 1000, size: t.size, price: t.price,
        side: t.side === 'buy' ? 'Buy' : t.side === 'sell' ? 'Sell' : undefined,
      }), signal)
      return true
    }))!
  }

  protected bars(file: FuturesDay, _all: FuturesDay[], effortPeriod?: ArchiveBarPeriod): Promise<BarResult> {
    const signal = this.cancelled.signal
    return cached(this.candles, fileKey(file) + ':' + effortPeriod, async () => {
      const book = this.lookup(file.symbol)
      if (!book) throw new Error('请先下载该合约的逐笔数据')
      const result = await aggregateFuturesDay(file.start, effortPeriod, accept =>
        book.visit(file.start * 1000, (file.start + DAY) * 1000, t => accept({
          time: t.timeUs / 1000, size: t.size, price: t.price,
          side: t.side === 'buy' ? 'Buy' : t.side === 'sell' ? 'Sell' : undefined,
        }), signal))
      if (this.candles.size > 40) this.candles.delete(this.candles.keys().next().value!)
      return result
    })
  }
}
