import { alignOpenTime, nextOpenTime } from '../intervals'
import type { MarketCandle } from '../models'

const DAY = 86_400_000
const PAGE = 499

export function historyWindow(timeframe: string, to: number, from?: number) {
  const width = nextOpenTime(0, timeframe)
  const seconds = timeframe === '15s' ? 15 : width < 3_600_000 ? 60 : 3600
  // Include closed sessions in the lookback. Never cut a chart bucket at the left edge.
  const maxDays = seconds === 15 ? 2 : seconds === 60 ? 16 : 180
  const lookback = Math.min(maxDays * DAY, PAGE * width + 3 * DAY)
  const start = alignOpenTime(Math.max(0, from ?? to - lookback, to - maxDays * DAY), timeframe, 'ceil')
  return { seconds, from: start, to: Math.floor(to) }
}

type Window = ReturnType<typeof historyWindow>
type Row = [number, number, number, number, number, number]
interface ResponseData {
  v: number
  mode: string
  seconds: number
  symbol: string
  rows: Row[]
  streamId: string | null
  resume?: number
  through: number
  before?: number | null
}

export function parseHistory(data: ResponseData, symbol: string, timeframe: string, range: Window) {
  const invalid = new Error('NT8 历史 K 线格式错误。')
  if (data?.v !== 1 || data.mode !== 'nt8' || data.symbol !== symbol || data.seconds !== range.seconds ||
    !(data.streamId === null || (typeof data.streamId === 'string' && data.streamId.length)) ||
    (data.resume !== undefined && (!Number.isSafeInteger(data.resume) || data.resume < 0 || data.resume > data.through)) ||
    (data.before != null && (!Number.isSafeInteger(data.before) || data.before < range.from || data.before > range.to)) ||
    !Number.isSafeInteger(data.through) || data.through < 0 || !Array.isArray(data.rows) || data.rows.length > 24000) throw invalid

  const candles: MarketCandle[] = []
  const step = range.seconds * 1000
  let previous = -1
  const now = Date.now()
  for (const row of data.rows) {
    if (!Array.isArray(row) || row.length !== 6 || !row.every(Number.isFinite)) throw invalid
    const [time, open, high, low, close, volume] = row
    if (time % step || time <= previous || time < range.from || time > range.to ||
      low > Math.min(open, close) || high < Math.max(open, close) || !Number.isSafeInteger(volume) || volume < 0) throw invalid
    previous = time
    const last = candles.at(-1)
    if (!last || time > last.closeTime) {
      const openTime = alignOpenTime(time, timeframe, 'floor')
      const closeTime = nextOpenTime(openTime, timeframe) - 1
      candles.push({ source: 'nt8', symbol, timeframe, openTime, closeTime, isClosed: closeTime < now,
        open: String(open), high: String(high), low: String(low), close: String(close),
        volume: String(volume), quoteVolume: '0', tradeCount: 0 })
    } else {
      last.high = String(Math.max(Number(last.high), high))
      last.low = String(Math.min(Number(last.low), low))
      last.close = String(close)
      last.volume = String(Number(last.volume) + volume)
    }
  }
  const page = candles.slice(-PAGE)
  return { candles: page, nextTo: (page[0]?.openTime ?? range.from) - 1,
    streamId: data.streamId, resume: data.resume ?? data.through, through: data.through, coveredUntil: previous + step,
    before: data.before ?? undefined }
}

export async function requestHistory(host: string, symbol: string, timeframe: string, range: Window, signal?: AbortSignal) {
  const query = new URLSearchParams({ symbol, seconds: String(range.seconds), from: String(range.from), to: String(range.to) })
  const timeout = AbortSignal.timeout(24000)
  const response = await fetch('http://' + host + '/history?' + query, {
    credentials: 'omit', cache: 'no-store', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  }).catch(() => {
    signal?.throwIfAborted()
    throw new Error(timeout.aborted ? 'NT8 历史请求超时，请重试。' : 'NT8 历史网关连接失败。')
  })
  if (response.status === 429) throw new Error('NT8 历史请求繁忙，请稍后重试。')
  if (response.status === 504) throw new Error('NT8 历史请求超时，请重试。')
  if (!response.ok) throw new Error('NT8 历史读取失败，请检查连接与品种历史权限。')
  const page = parseHistory(await response.json(), symbol, timeframe, range)
  signal?.throwIfAborted()
  return page
}
