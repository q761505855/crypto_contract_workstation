import { isRangePeriod, type RangeHistoryQuery, type RangePeriod } from '../range-bars'
import { Nt8LiveRange } from './live-range'
import { Nt8ReplayMarket } from './replay'
import { cmeTradingDay } from '../databento/trading-day'
import type { ChartPriceMarket } from '../ctrader-datafeed'
import { INITIAL_LIVE_STATUS, type LiveMarketStatus } from '../live-models'
import type { MarketSymbol } from '../models'
import { validateSelectedNt8Symbol } from '../symbol-preferences'
import { historyWindow, requestHistory } from './history'
import { Nt8TickBook, type TickStatus } from './ticks'
import { Nt8Stream, parseBatch, type Batch } from './stream'

export const nt8Host = '127.0.0.1:18765'
const host = nt8Host
const pagesOrigin = 'https://q761505855.github.io'
const localOrigins = ['http://localhost:5173', 'http://127.0.0.1:5173', 'http://localhost:4173', 'http://127.0.0.1:4173']
function offline() {
  return location.origin === pagesOrigin
    ? '未连接本机 NT8。请允许网站访问本机设备，确认已启动 NT8 并安装支持线上版的插件。'
    : '未连接本机 NT8 网关，请启动插件或合成行情服务。'
}
type Subscriber = Parameters<ChartPriceMarket['subscribe']>[0]
type FlowListener = (symbol: string, reset: boolean, invalidateFrom: number) => void

interface Product {
  symbol: string
  tickSize: number
  description: string
  currency: string
  kind: 'Future' | 'Stock' | 'Index' | 'Option' | 'Forex' | 'Cfd' | 'Spread' | 'CryptoCurrency'
  cme?: boolean
  preferred: boolean
}

function product(item: Product): MarketSymbol {
  const symbol = validateSelectedNt8Symbol(item.symbol)
  if (!Number.isFinite(item.tickSize) || item.tickSize <= 0 ||
      !['Future', 'Stock', 'Index', 'Option', 'Forex', 'Cfd', 'Spread', 'CryptoCurrency'].includes(item.kind) ||
      typeof item.currency !== 'string' || typeof item.description !== 'string') throw new Error('NT8 产品信息无效')
  const [mantissa, exponent] = String(item.tickSize).split('e')
  const decimals = (mantissa.split('.')[1]?.length ?? 0) - Number(exponent ?? 0)
  return { exchange: 'NT8', symbol, baseAsset: symbol, quoteAsset: item.currency, status: 'TRADING', onboardDate: 0,
    contractType: item.kind === 'Future' ? 'FUTURES' : item.kind, cme: item.cme === true, preferred: item.preferred === true,
    description: [item.description, item.kind, item.currency].filter(Boolean).join(' · '),
    pricePrecision: Math.min(20, Math.max(0, decimals)), quantityPrecision: 0 }
}

export function defaultNt8Product(items: MarketSymbol[], saved: string) {
  return items.find(p => p.symbol === saved) ?? items.find(p => p.preferred && /^NQ \d\d-\d\d$/.test(p.symbol))
    ?? items.find(p => /^NQ \d\d-\d\d$/.test(p.symbol)) ?? items[0]
}

class Channel {
  readonly ranges = new Map<RangePeriod, Nt8LiveRange>()
  readonly stream: Nt8Stream
  readonly listeners = new Set<Subscriber>()
  private socket?: WebSocket
  private retry?: ReturnType<typeof setTimeout>
  private watchdog?: ReturnType<typeof setTimeout>
  private attempt = 0
  private closed = false
  private lastStatus = 0
  private transportMs?: number
  private state?: Batch

  constructor(readonly symbol: string, cme: boolean, private readonly notify: FlowListener, private readonly refresh: () => Promise<MarketSymbol[]>) {
    this.stream = new Nt8Stream(symbol, cme ? 'CME' : 'NT8')
  }

  start() {
    if (this.socket || this.retry) {
      this.status(this.retry ? 'reconnecting' : this.state ? 'connected' : 'connecting')
      return
    }
    this.status('connecting')
    this.connect()
  }

  private connect() {
    if (this.closed) return
    const query = new URLSearchParams({ symbol: this.symbol })
    if (this.stream.streamId) {
      query.set('streamId', this.stream.streamId)
      query.set('after', String(this.stream.seq))
    }
    let socket: WebSocket
    try { socket = new WebSocket('ws://' + host + '/live?' + query) }
    catch { this.reconnect(offline()); return }
    this.socket = socket
    const watch = () => {
      clearTimeout(this.watchdog)
      this.watchdog = setTimeout(() => this.reconnect('NT8 心跳超时，正在重连。'), 6000)
    }
    watch()
    socket.onclose = () => { if (this.socket === socket) this.reconnect(offline()) }
    socket.onmessage = event => {
      if (this.socket !== socket) return
      const received = Date.now()
      const previousEvent = this.stream.last
      let batch: Batch
      let change
      const previousSeq = this.stream.seq
      try {
        batch = parseBatch(event.data, this.symbol)
        change = this.stream.accept(batch)
      } catch {
        this.reconnect('NT8 行情异常，正在按序补发。')
        return
      }
      watch()
      // A heartbeat or a replayed sequence must not age the last measurement.
      const last = this.stream.last
      if (last !== previousEvent) {
        const elapsed = last && received - Math.floor(last.capturedUs / 1000)
        this.transportMs = elapsed !== undefined && elapsed >= 0 ? elapsed : undefined
      }
      this.attempt = 0
      const previous = this.state
      this.state = batch
      const { earliest, rebuild } = change
      if (rebuild || earliest < Infinity) {
        if (change.reset) this.ranges.clear()
        const rangeUpdates = new Map([...this.ranges].map(([period, range]) => {
          const rows = rebuild ? range.reorder(this.stream, batch, previousSeq) : range.append(this.stream)
          if (!rows) this.ranges.delete(period)
          return [period, rows] as const
        }))
        for (const listener of this.listeners) {
          if (isRangePeriod(listener.timeframe)) {
            const rows = rangeUpdates.get(listener.timeframe)
            if (change.reset || (rangeUpdates.has(listener.timeframe) && !rows)) listener.onReset?.()
            else for (const bar of rows ?? []) listener.onCandle(bar)
            continue
          }
          const changedAt = change.reset ? earliest : this.stream.firstCandleChange(listener.timeframe, batch, previousSeq)
          if (!change.reset && changedAt === Infinity) continue
          const bars = this.stream.bars(listener.timeframe)
          // A late print in the current bucket only needs a candle repaint.
          if (change.reset || (rebuild && changedAt < (bars.at(-1)?.openTime ?? 0) * 1000)) listener.onReset?.()
          let i = bars.length - 1
          while (i > 0 && bars[i].openTime * 1000 > changedAt) i--
          // A new bucket also closes the preceding live or snapshot candle.
          // Publish that update while it is still the chart's last candle.
          if (i > 0 && bars[i].openTime * 1000 > change.previousEnd) i--
          for (; i >= 0 && i < bars.length; i++) listener.onCandle({ ...bars[i] })
        }
        this.notify(this.symbol, change.reset, change.invalidateFrom)
      }
      if (rebuild || previous?.upstream !== batch.upstream || previous.recovery !== batch.recovery ||
        previous.failed !== batch.failed || Date.now() - this.lastStatus >= 200) {
        this.lastStatus = Date.now()
        this.status('connected')
      }
    }
  }

  status(connection: LiveMarketStatus['connection'], message = '') {
    const { last, quote, trades, incomplete, unknown } = this.stream
    const b = this.state
    const upstream = connection === 'connected' && b ? b.upstream : 'waiting'
    const age = last && Date.now() - Math.floor(last.capturedUs / 1000)
    const warning = message || (upstream === 'disconnected' ? 'NT8 上游已断开。'
      : upstream === 'unavailable' ? 'NT8 订阅失败，请检查品种和连接。'
      : upstream === 'waiting' ? '正在等待 NT8 订阅。'
      : b?.recovery && b.failed ? '未读到新逐笔，正在重试。'
      : b?.recovery && !last ? '正在用 NT8 历史逐笔补齐行情。'
      : !last ? '等待首笔行情，请检查交易时段和数据权限。'
      : !b?.recovery && last.capturedUs - last.timeUs >= 5_000_000 ? 'NT8 上游行情延迟，请检查行情连接及插件版本。'
      : age && age > 15000 ? '超过 15 秒未收到新行情。' : '')
    const status: LiveMarketStatus = {
      ...INITIAL_LIVE_STATUS, connection, reconnectAttempt: this.attempt, candleClosed: trades.length ? false : null,
      lastPrice: trades.at(-1)?.price.toString() ?? null, lastMessageTime: last ? Math.floor(last.timeUs / 1000) : null,
      latencyMs: last ? Math.round(((b?.recovery ? Date.now() * 1000 : last.capturedUs) - last.timeUs) / 1000) : null,
      warning: [warning, incomplete && '存在缺口，订单流仅统计当前片段。'].filter(Boolean).join(' '),
      nt8: { mode: b?.mode, upstream, subscribed: connection === 'connected' && !!b?.subscribed, bid: quote?.bid, ask: quote?.ask,
        recovery: b?.recovery, rawLagMs: b?.rawLagMs, failed: b?.failed, transportMs: this.transportMs,
        bidSize: quote?.bidSize, askSize: quote?.askSize, count: trades.length, unknown,
        tradingDay: last && this.stream.venue === 'CME' ? cmeTradingDay(Math.floor(last.timeUs / 1000)) : undefined,
        since: trades.length ? Math.floor(trades[0].timeUs / 1000) : null },
    }
    for (const listener of this.listeners) listener.onStatus(status)
  }

  private disconnect() {
    clearTimeout(this.watchdog)
    this.transportMs = undefined
    const socket = this.socket
    this.socket = undefined
    socket?.close()
  }

  private reconnect(message: string) {
    this.disconnect()
    if (this.closed) return
    this.attempt++
    this.status('reconnecting', message)
    this.retry = setTimeout(async () => {
      try {
        // A restarted gateway requires a fresh catalogue before any subscription.
        const symbols = await this.refresh()
        if (!symbols.some(p => p.symbol === this.symbol)) { this.reconnect('此设备没有该 NT8 产品，请重新选品。'); return }
        this.retry = undefined
        this.connect()
      } catch { this.reconnect(offline()) }
    }, Math.min(500 * 2 ** this.attempt, 8000))
  }

  close() {
    this.closed = true
    clearTimeout(this.retry)
    this.disconnect()
  }
}

export class Nt8Market implements ChartPriceMarket {
  trading = false
  tradingTick(symbol: string) {
    return this.trading && this.products.get(symbol)?.contractType === 'FUTURES' ? this.tickSizes.get(symbol) : undefined
  }
  readonly source = 'nt8'
  readonly supportsLiveRange = true
  readonly replay = new Nt8ReplayMarket(symbol => this.ticks(symbol), symbol => this.ensureBook(symbol))
  private history: 'unknown' | 'available' | 'synthetic' | 'outdated' = 'unknown'
  private readonly tickSizes = new Map<string, number>()
  private readonly books = new Map<string, Nt8TickBook>()
  private catalog?: Promise<MarketSymbol[]>
  private products = new Map<string, MarketSymbol>()
  private readonly channels = new Map<string, Channel>()
  private readonly observers = new Set<FlowListener>()

  async getSymbols({ forceRefresh, signal }: { forceRefresh?: boolean; signal?: AbortSignal } = {}) {
    signal?.throwIfAborted()
    const pages = location.origin === pagesOrigin && location.pathname.startsWith('/crypto_contract_workstation/')
    if (!pages && !localOrigins.includes(location.origin))
      throw new Error('当前网址不支持 NT8，请打开工作台的 GitHub Pages 页面或本机 localhost:5173。')
    if (forceRefresh) this.catalog = undefined
    if (!this.catalog) {
      const pending = this.fetchCatalog().then(items => {
        if (this.catalog === pending) this.products = new Map(items.map(p => [p.symbol, p]))
        return items
      })
      this.catalog = pending
    }
    const request = this.catalog
    try {
      const items = await request
      signal?.throwIfAborted()
      return items
    } catch (error) {
      if (this.catalog === request && !signal?.aborted) this.catalog = undefined
      throw error
    }
  }

  private async fetchCatalog(): Promise<MarketSymbol[]> {
    const response = await fetch('http://' + host + '/symbols', { credentials: 'omit', cache: 'no-store',
      // Leave time to answer the browser's first local device permission prompt.
      signal: AbortSignal.timeout(location.origin === pagesOrigin ? 30000 : 8000) }).catch(() => { throw new Error(offline()) })
    if (!response.ok) throw new Error(offline())
    const value = await response.json()
    if (value?.v !== 1 || !Array.isArray(value.symbols)) throw new Error('NT8 产品目录无效')
    const items: MarketSymbol[] = []
    for (const item of value.symbols) {
      try { items.push(product(item)) } catch { /* Unsupported NT8 instrument names are not selectable. */ }
    }
    if (!items.length) throw new Error('NT8 未返回可用品种。')
    this.history = value.mode === 'synthetic' ? 'synthetic' : value.history === true ? 'available' : 'outdated'
    this.trading = value.mode === 'nt8' && value.trading === true
    this.tickSizes.clear()
    if (value.mode === 'nt8' && value.ticks === true) {
      for (const item of value.symbols) if (item?.tickSize > 0) this.tickSizes.set(item.symbol, item.tickSize)
    }
    return items
  }

  async getReplayTradingTerms(): Promise<undefined> { return undefined }
  stream(symbol: string) { return this.channels.get(symbol)?.stream }

  ticks(symbol: string) { return this.books.get(symbol) }

  watchTicks(symbol: string, listener: (status: TickStatus) => void) {
    const book = this.ensureBook(symbol)
    if (!book) {
      if (this.products.has(symbol) && this.history !== 'synthetic')
        listener({ busy: false, summary: '', message: '历史逐笔需要更新 NT8 插件并按 F5 编译' })
      return
    }
    const stop = book.watch(listener)
    if (this.channels.get(symbol)?.listeners.size) book.start()
    return () => {
      stop()
      if (!book.listeners.size) {
        book.cancel()
        this.books.delete(symbol)
        this.replay.invalidate()
      }
    }
  }

  private ensureBook(symbol: string) {
    const size = this.tickSizes.get(symbol)
    if (!size) return
    let book = this.books.get(symbol)
    if (!book) {
      book = new Nt8TickBook(host, symbol, !!this.products.get(symbol)?.cme, size, () => {
        this.channels.get(symbol)?.ranges.clear()
        this.replay.invalidate()
        for (const notify of this.observers) notify(symbol, true, 0)
      })
      this.books.set(symbol, book)
    }
    return book
  }

  onFlow(listener: FlowListener) {
    this.observers.add(listener)
    return () => this.observers.delete(listener)
  }

  private liveBars(symbol: string, timeframe: string, from: number, to: number) {
    return this.stream(symbol)?.bars(timeframe).filter(b => b.openTime >= from && b.openTime <= to).map(b => ({ ...b })) ?? []
  }

  async loadRangeCandles(symbol: string, period: RangePeriod, query: RangeHistoryQuery) {
    const book = this.ensureBook(symbol)
    const page = await this.replay.loadRangeCandles(symbol, period, query)
    if (!book || query.cursor || query.until * 1000 < book.untilUs || !book.untilUs) return page
    const channel = this.channelFor(symbol)
    const revision = book.revision
    let range = channel.ranges.get(period)
    if (!range) {
      range = new Nt8LiveRange(book, period)
      const tail = page.candles.at(-1) ?? (await this.replay.loadRangeCandles(symbol, period,
        { from: 0, until: Infinity, limit: 1, signal: query.signal })).candles.at(-1)
      await range.seed(tail, query.signal)
      query.signal?.throwIfAborted()
      if (revision !== book.revision) return page
      channel.ranges.set(period, range)
    }
    range.append(channel.stream)
    this.releaseIfIdle(channel)
    const rows = range.rows()
    if (!rows.length) return page
    const candles = [...page.candles.filter(c => c.openTime < rows[0].openTime),
      ...rows.filter(c => c.openTime >= query.from && c.openTime < query.until)]
    const limit = query.limit ?? Infinity
    return { candles: query.forward ? candles.slice(0, limit) : candles.slice(-limit), hasMore: page.hasMore || candles.length > limit }
  }

  async loadLatestCandles(symbol: string, timeframe: string, to: number, { signal }: { signal?: AbortSignal }) {
    const fallback = (warning?: string) => ({ candles: this.liveBars(symbol, timeframe, 0, Date.now()).slice(-499), warning })
    if (this.history === 'unknown' || this.history === 'synthetic' || !symbol) return fallback()
    if (this.history === 'outdated') return fallback('NT8 历史接口未启用，请更新插件并按 F5 编译。')
    // Start the selected chart's day alongside a slow snapshot. Defer briefly
    // so switching away from a default product doesn't download its whole day.
    const warm = setTimeout(() => {
      if (!signal?.aborted) this.books.get(symbol)?.start()
    }, 400)
    try {
      const page = await requestHistory(host, symbol, timeframe, historyWindow(timeframe, to), signal)
      signal?.throwIfAborted()
      const last = page.candles.at(-1)
      if (!last) return fallback('NT8 历史暂无数据，请检查合约及历史权限。')
      if (!page.streamId) return { candles: page.candles }
      const channel = this.channelFor(symbol)
      channel.stream.seed({ candle: last, streamId: page.streamId, resume: page.resume, through: page.through,
        coveredUntil: page.coveredUntil, before: page.before })
      this.releaseIfIdle(channel)
      const tail = channel.stream.bars(timeframe).filter(b => b.openTime >= last.openTime)
      return { candles: tail.length ? [...page.candles.slice(0, -1), ...tail.map(b => ({ ...b }))] : page.candles }
    } catch (error) {
      signal?.throwIfAborted()
      return fallback(error instanceof Error ? error.message : 'NT8 历史读取失败。')
    } finally { clearTimeout(warm) }
  }

  async loadCandles(_kind: 'trade', symbol: string, timeframe: string, from: number, to: number, { signal }: { signal?: AbortSignal } = {}) {
    if (this.history !== 'available') return this.liveBars(symbol, timeframe, from, to)
    const range = historyWindow(timeframe, to, from)
    if (range.from > range.to) return []
    return (await requestHistory(host, symbol, timeframe, range, signal)).candles
  }

  async loadRecentCandles(symbol: string, timeframe: string, to: number, options: { signal?: AbortSignal } = {}) {
    return (await this.loadRecentCandlesPage(symbol, timeframe, to, options)).candles
  }

  async loadRecentCandlesPage(symbol: string, timeframe: string, to: number, { signal }: { signal?: AbortSignal } = {}) {
    if (this.history !== 'available' || to < 0) return { candles: this.liveBars(symbol, timeframe, 0, to).slice(-499), nextTo: -1 }
    const page = await requestHistory(host, symbol, timeframe, historyWindow(timeframe, to), signal)
    return { candles: page.candles, nextTo: page.nextTo }
  }

  private channelFor(symbol: string) {
    let channel = this.channels.get(symbol)
    if (!channel) {
      channel = new Channel(symbol, !!this.products.get(symbol)?.cme, (...args) => {
        if (args[1]) void this.books.get(symbol)?.refreshToday()
        for (const notify of this.observers) notify(...args)
      },
        () => this.getSymbols({ forceRefresh: true }))
      this.channels.set(symbol, channel)
    }
    return channel
  }

  private releaseIfIdle(channel: Channel) {
    // Keep the snapshot until the chart subscribes after its asynchronous history read.
    setTimeout(() => {
      if (!channel.listeners.size && this.channels.get(channel.symbol) === channel) {
        channel.close()
        this.channels.delete(channel.symbol)
      }
    }, 1000)
  }

  subscribe(listener: Subscriber) {
    if (!this.products.has(listener.symbol)) return () => {}
    const channel = this.channelFor(listener.symbol)
    channel.listeners.add(listener)
    channel.start()
    this.books.get(listener.symbol)?.start()
    return () => {
      channel.listeners.delete(listener)
      this.releaseIfIdle(channel)
    }
  }

  dispose() {
    for (const channel of this.channels.values()) channel.close()
    this.channels.clear()
    for (const book of this.books.values()) book.cancel()
    this.books.clear()
    this.replay.invalidate()
  }
}
