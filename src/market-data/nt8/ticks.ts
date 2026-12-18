import { BYBIT_DAY_MS as DAY, bybitDay, bybitDayStart, type BybitTrade } from '../bybit/trades'
import { cmeTradingBounds, cmeTradingDay, previousCmeTradingDay } from '../databento/trading-day'
import type { RangeTrade } from '../range-bars'
import type { Nt8Stream } from './stream'

const HOUR_US = 3_600_000_000
const STEP_US = 15_000_000
interface TickHour { untilUs: number; data: Blob; cumulative: Float64Array }
interface TickDay { count: number; unknown: number; untilUs: number; pages: Map<number, TickHour> }

export function tickDay(time: number, cme: boolean) {
  return cme ? cmeTradingDay(time) : bybitDay(time)
}

export function tickBounds(day: string, cme: boolean) {
  const from = bybitDayStart(day)
  return cme ? cmeTradingBounds(day) : { from, to: from + DAY }
}

export function initialTickDay(time: number, cme: boolean) {
  const day = tickDay(time, cme)
  return cme && [0, 6].includes(new Date(day).getUTCDay()) ? previousCmeTradingDay(day) : day
}

// Keep all prints in source order. The fourth column is signed direction, zero for unknown.
export function decodeTicks(buffer: ArrayBuffer, from: number, until: number, tickSize: number) {
  const invalid = new Error('NT8 历史逐笔数据无效')
  if (buffer.byteLength < 32 || buffer.byteLength % 8 !== 0) throw invalid
  const data = new Float64Array(buffer)
  const count = data[3]
  if (data[0] !== 81001 || data[1] !== from || data[2] !== until || !Number.isSafeInteger(count) ||
      count < 0 || count > 2_000_000 || data.length !== 4 + 5 * count) throw invalid
  const values = new Float64Array(count * 4)
  let previous = from * 1000
  let known = 0
  let defaults = 0
  for (let i = 4; i < data.length; i += 5) {
    const time = data[i], price = data[i + 1], size = data[i + 2], bid = data[i + 3], ask = data[i + 4]
    if (!Number.isSafeInteger(time) || time < previous || time >= until * 1000 || !Number.isFinite(price) ||
        !Number.isSafeInteger(size) || size <= 0) throw invalid
    previous = time
    const index = (i - 4) / 5 * 4
    values[index] = time
    values[index + 1] = price
    values[index + 2] = size
    if (!Number.isFinite(bid) || !Number.isFinite(ask) || !bid || !ask || bid >= ask || (price > bid && price < ask)) continue
    if (price === bid && Math.abs(ask - bid - tickSize) < tickSize * 1e-6) defaults++
    known++
    values[index + 3] = price >= ask ? 1 : -1
  }
  // NT8 can substitute Bid=Last and Ask=Last+one tick for a feed missing stamped quotes.
  if (defaults === known) {
    for (let i = 3; i < values.length; i += 4) values[i] = 0
    known = 0
  }
  return { values, unknown: count - known }
}

function appendTicks(data: Float64Array, from: number, until: number, rows: BybitTrade[], venue: 'CME' | 'NT8') {
  let lo = 0, hi = data.length / 4
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (data[mid * 4] < from) lo = mid + 1
    else hi = mid
  }
  for (let i = lo * 4; i < data.length && data[i] < until; i += 4) {
    const side = data[i + 3]
    if (side) rows.push({ venue, id: String(i / 4), timeUs: data[i], price: data[i + 1],
      size: data[i + 2], side: side > 0 ? 'buy' : 'sell' })
  }
}

export interface TickStatus { busy: boolean; message: string; summary: string }

export class Nt8TickBook {
  revision = 0
  readonly listeners = new Set<(status: TickStatus) => void>()
  private readonly cachedDays = new Map<string, TickDay>()
  private readonly days = new Map<string, TickDay>()
  private readonly idle = new Set<() => void>()
  private readonly hours = new Map<number, TickHour>()
  private job?: AbortController
  private started = false
  private status: TickStatus = { busy: false, message: '', summary: '' }
  fromUs = Infinity
  untilUs = 0

  constructor(private readonly host: string, readonly symbol: string, readonly cme: boolean,
    readonly tickSize: number, private readonly changed: () => void) {}

  get dates() { return [...this.days.keys()].sort() }
  get utcDays() { return [...new Set([...this.hours.keys()].map(t => bybitDay(t / 1000)))].sort() }
  get busy() { return !!this.job }
  hasDay(day: string) { return this.cachedDays.has(day) }

  // A restored session only sees its saved dates. Keep the other blobs for
  // returning to the live chart, without decoding or duplicating the prints.
  selectDays(days: readonly string[] = [...this.cachedDays.keys()]) {
    if (days.length === this.days.size && days.every(day => this.days.has(day))) return false
    if (days.some(day => !this.hasDay(day))) throw new Error('缺少 NT8 会话逐笔数据')
    this.days.clear()
    this.hours.clear()
    this.fromUs = Infinity
    this.untilUs = 0
    for (const day of days) this.activate(day, this.cachedDays.get(day)!)
    this.revision++
    this.changed()
    this.update('')
    return true
  }

  private activate(day: string, data: TickDay) {
    this.days.set(day, data)
    for (const [hour, page] of data.pages) this.hours.set(hour, page)
    this.fromUs = Math.min(this.fromUs, tickBounds(day, this.cme).from * 1000)
    this.untilUs = Math.max(this.untilUs, data.untilUs)
  }

  async visit(from: number, until: number, accept: (trade: RangeTrade) => void, signal: AbortSignal) {
    for (let hour = Math.floor(from / HOUR_US) * HOUR_US; hour < until; hour += HOUR_US) {
      signal.throwIfAborted()
      const page = this.hours.get(hour)
      if (!page) continue
      const data = new Float64Array(await page.data.arrayBuffer())
      signal.throwIfAborted()
      for (let i = 0; i < data.length && data[i] < until; i += 4) {
        if (data[i] < from) continue
        const side = data[i + 3]
        accept({ timeUs: data[i], id: i / 4, price: data[i + 1], size: data[i + 2],
          side: !side ? undefined : side > 0 ? 'buy' : 'sell' })
      }
    }
  }

  overlaps(from: number, until: number) {
    for (let hour = Math.floor(from / HOUR_US) * HOUR_US; hour < until; hour += HOUR_US) {
      if ((this.hours.get(hour)?.untilUs ?? 0) > from) return true
    }
    return false
  }

  covers(from: number, until: number, stream?: Nt8Stream) {
    const live = stream?.trades
    const first = live?.[0]?.timeUs ?? Infinity
    const last = (live?.at(-1)?.timeUs ?? -1) + 1
    let cursor = from
    while (cursor < until) {
      const end = this.hours.get(Math.floor(cursor / HOUR_US) * HOUR_US)?.untilUs
      if (end === undefined || end <= cursor) break
      cursor = end
    }
    if (cursor >= until) return true
    // The first live bar can begin partway through a bucket. Never bridge a gap between days.
    const capture = Math.min(first, stream?.captureStartUs ?? Infinity)
    return until <= last && (cursor >= capture || (cursor === from && until > first))
  }

  // CVD may start before the first chart candle, notably on 15s charts.
  // Walk only the contiguous downloaded prefix and respect the selected UTC reset.
  deltaBefore(time: number, daily: boolean) {
    const floor = daily ? Math.floor(time / DAY) * DAY * 1000 : this.fromUs
    let cursor = time * 1000, total = 0
    while (cursor > floor) {
      const hour = Math.floor((cursor - 1) / HOUR_US) * HOUR_US
      const page = this.hours.get(hour)
      if (!page || page.untilUs < cursor) break
      total += page.cumulative[Math.floor((cursor - hour) / STEP_US)]
      cursor = hour
    }
    return total
  }

  // Chart scans are split on UTC hour boundaries. History owns its half-open interval,
  // including unknown-side rows. Never re-add matching live prints from that interval.
  async readHour(from: number, until: number, stream?: Nt8Stream) {
    const page = this.hours.get(Math.floor(from / HOUR_US) * HOUR_US)
    if (!page || page.untilUs <= from) return stream?.read(from, until, true) ?? []
    const rows: BybitTrade[] = []
    appendTicks(new Float64Array(await page.data.arrayBuffer()), from, until, rows, this.cme ? 'CME' : 'NT8')
    if (stream && page.untilUs < until) for (const trade of stream.read(page.untilUs, until, true)) rows.push(trade)
    return rows
  }

  watch(listener: (status: TickStatus) => void) {
    this.listeners.add(listener)
    listener(this.status)
    return () => { this.listeners.delete(listener) }
  }

  private update(message: string) {
    let count = 0, unknown = 0
    for (const day of this.days.values()) { count += day.count; unknown += day.unknown }
    const summary = count ? this.days.size + ' 天 · ' + (count - unknown).toLocaleString() + ' 笔已判向 · ' + unknown.toLocaleString() + ' 笔未知' : ''
    this.status = { busy: !!this.job, message, summary }
    for (const listener of this.listeners) listener(this.status)
  }

  start() {
    if (this.started) return
    this.started = true
    void this.refreshToday()
  }

  refreshToday() {
    if (this.busy) return
    const day = initialTickDay(Date.now(), this.cme)
    return this.download(day, day)
  }

  async whenIdle(signal: AbortSignal) {
    signal.throwIfAborted()
    if (!this.busy) return
    await new Promise<void>((resolve, reject) => {
      const abort = () => {
        this.idle.delete(onChange)
        reject(signal.reason)
      }
      const onChange = () => {
        this.idle.delete(onChange)
        signal.removeEventListener('abort', abort)
        resolve()
      }
      signal.addEventListener('abort', abort, { once: true })
      this.idle.add(onChange)
    })
  }

  cancel() { this.job?.abort() }

  private async request(from: number, until: number, signal: AbortSignal): Promise<ReturnType<typeof decodeTicks>[]> {
    const query = new URLSearchParams({ symbol: this.symbol, from: String(from), until: String(until) })
    const response = await fetch('http://' + this.host + '/ticks?' + query, {
      cache: 'no-store', credentials: 'omit', signal: AbortSignal.any([signal, AbortSignal.timeout(80000)]),
    })
    if (response.status === 413 && until - from > 3600000) {
      // A very active day can exceed the gateway's response budget. Finish this day before moving on.
      const mid = Math.floor((from + until) / 2)
      const first = await this.request(from, mid, signal)
      return first.concat(await this.request(mid, until, signal))
    }
    if (response.status === 429) throw new Error('NT8 逐笔请求繁忙，请稍后重试')
    if (!response.ok || decodeURIComponent(response.headers.get('X-NT8-Symbol') ?? '') !== this.symbol)
      throw new Error('NT8 逐笔读取失败，请检查合约和历史权限')
    const buffer = await response.arrayBuffer()
    signal.throwIfAborted()
    return [decodeTicks(buffer, from, until, this.tickSize)]
  }

  private async loadDay(day: string, signal: AbortSignal, cacheOnly: boolean) {
    const { from, to } = tickBounds(day, this.cme)
    const until = Math.min(Date.now(), to)
    if (until <= from) return false
    const cached = this.cachedDays.get(day)
    if (cached && cached.untilUs >= until * 1000) {
      if (!cacheOnly && !this.days.has(day)) this.selectDays([...this.days.keys(), day])
      return true
    }
    const chunks = await this.request(from, until, signal)
    signal.throwIfAborted()
    const count = chunks.reduce((n, part) => n + part.values.length / 4, 0)
    if (!count) return false
    // Keep binary blobs for the session, expanding only the hours the chart actually needs.
    const pending = new Map<number, TickHour>()
    const positions = chunks.map(() => 0)
    for (let hour = from * 1000; hour < until * 1000; hour += HOUR_US) {
      const untilUs = Math.min(until * 1000, hour + HOUR_US)
      const cumulative = new Float64Array(HOUR_US / STEP_US + 1)
      const parts = chunks.map(({ values }, index) => {
        const start = positions[index]
        while (positions[index] < values.length && values[positions[index]] < untilUs) {
          const i = positions[index]
          cumulative[1 + Math.floor((values[i] - hour) / STEP_US)] += values[i + 2] * values[i + 3]
          positions[index] += 4
        }
        return values.subarray(start, positions[index])
      })
      for (let i = 1; i < cumulative.length; i++) cumulative[i] += cumulative[i - 1]
      pending.set(hour, { untilUs, data: new Blob(parts), cumulative })
    }
    const unknown = chunks.reduce((n, part) => n + part.unknown, 0)
    const data = { count, unknown, untilUs: until * 1000, pages: pending }
    this.cachedDays.set(day, data)
    if (cacheOnly) return true
    this.activate(day, data)
    this.revision++
    this.changed()
    if (unknown === count) this.update(day + ' 缺少可靠的买卖报价，仅支持价格回放')
    return true
  }

  async download(start: string, end: string, cacheOnly = false) {
    if (this.job) throw new Error('正在读取 NT8 逐笔，请稍候')
    const first = bybitDayStart(start), last = bybitDayStart(end)
    const days = (last - first) / DAY + 1
    if (days < 1 || end > tickDay(Date.now(), this.cme)) throw new Error('请选择有效的 NT8 逐笔日期范围')
    const job = this.job = new AbortController()
    let message = ''
    let empty = 0, failed = 0, completed = 0
    let failure = ''
    try {
      for (let i = 0; i < days; i++) {
        job.signal.throwIfAborted()
        const date = first + i * DAY
        const day = bybitDay(date)
        this.update('正在读取 NT8 逐笔 ' + day + ' · ' + (i + 1) + '/' + days)
        try {
          if (await this.loadDay(day, job.signal, cacheOnly)) completed++
          else empty++
        } catch (error) {
          job.signal.throwIfAborted()
          failed++
          failure = day + ' ' + (error instanceof Error ? error.message : 'NT8 逐笔加载失败')
        }
        if (i + 1 < days) await new Promise(resolve => setTimeout(resolve, 0))
      }
      const noQuotes = [...this.days.values()].filter(d => d.count === d.unknown).length
      message = [noQuotes && noQuotes + ' 天缺少可靠报价，仅支持价格回放', days > 1 && '已加载 ' + completed + ' 天', empty && empty + ' 天无成交',
        failed && failed + ' 天失败 · ' + failure].filter(Boolean).join(' · ')
    } catch (error) {
      message = job.signal.aborted ? '已停止下载，已完成 ' + completed + ' 天' : 'NT8 逐笔加载失败'
    } finally {
      this.job = undefined
      this.update(message)
      for (const done of this.idle) done()
    }
    return message
  }
}
