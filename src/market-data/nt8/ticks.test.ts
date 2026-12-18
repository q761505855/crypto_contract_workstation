// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { decodeTicks, initialTickDay, Nt8TickBook } from './ticks'
import { Nt8Stream, type Batch } from './stream'
import { Nt8ReplayMarket } from './replay'
import { Nt8LiveRange } from './live-range'
import { nt8TimeEffort } from './time-effort'

const symbol = 'NQ 03-27'
const start = Date.UTC(2026, 0, 5)
const day = 86400000
function packet(from: number, until: number, rows: number[][]) {
  return new Float64Array([81001, from, until, rows.length, ...rows.flat()]).buffer
}
function mockDay(url: string, wrongSymbol = false) {
  const q = new URL(url).searchParams
  const from = Number(q.get('from')), until = Number(q.get('until'))
  return new Response(packet(from, until, [[from * 1000, 101, 4, 100, 101]]), {
    headers: { 'X-NT8-Symbol': encodeURIComponent(wrongSymbol ? 'ES' : symbol) },
  })
}
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('NT8 historical ticks', () => {
  it('preserves equal prints and order, omits locked and inside quotes, rejects defaults and truncated responses', () => {
    const t = start * 1000
    const decode = (rows: number[][]) => decodeTicks(packet(start, start + day, rows), start, start + day, 0.25)
    const buy = [t, 101, 3, 100, 101]
    const parsed = decode([buy, buy, [t, 100, 2, 100, 101], [t, 100, 3, 100, 100], [t, 100.5, 1, 100, 101]])
    expect([...parsed.values]).toEqual([t, 101, 3, 1, t, 101, 3, 1, t, 100, 2, -1, t, 100, 3, 0, t, 100.5, 1, 0])
    expect(parsed.unknown).toBe(2)
    expect(decode([[t, 100, 2, 100, 100.25]]).unknown).toBe(1)
    expect(() => decode([[t + 1, 101, 1, 100, 101], buy])).toThrow('无效')
    expect(() => decode([[t, 100]])).toThrow('无效')
  })

  it('loads more than five days sequentially and keeps all completed dates available for revisits', async () => {
    const book = new Nt8TickBook('localhost', symbol, false, 0.25, vi.fn())
    let running = 0, peak = 0
    const calls: number[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      const q = new URL(url).searchParams
      calls.push(Number(q.get('from')))
      expect(Number(q.get('until')) - Number(q.get('from'))).toBe(day)
      peak = Math.max(peak, ++running)
      await Promise.resolve()
      running--
      return mockDay(url)
    })
    await book.download('2026-01-05', '2026-01-12')
    await book.download('2026-01-05', '2026-01-12')
    expect(peak).toBe(1)
    expect(calls).toEqual(Array.from({ length: 8 }, (_, i) => start + day * i))
    for (const from of calls) expect(await book.readHour(from * 1000, from * 1000 + 1)).toMatchObject([{ size: 4 }])
    expect(book.covers(start * 1000, (start + 8 * day) * 1000)).toBe(true)
    expect(book.deltaBefore(start + day, true)).toBe(0)
    expect(book.deltaBefore(start + day + 15000, true)).toBe(4)
    expect(book.deltaBefore(start + day + 15000, false)).toBe(8)
  })

  it('loads just the CME trading day by default, then splices live trades at the exclusive time boundary', async () => {
    const now = start + 1234
    vi.spyOn(Date, 'now').mockReturnValue(now)
    const fetch = vi.fn(async (url: string) => mockDay(url))
    vi.stubGlobal('fetch', fetch)
    const changed = vi.fn()
    const book = new Nt8TickBook('localhost', symbol, true, 0.25, changed)
    book.start()
    book.start()
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1))
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(book.fromUs).toBe((start - 3600000) * 1000)
    expect(initialTickDay(start - day, true)).toBe('2026-01-02')
    const stream = new Nt8Stream(symbol)
    const events: Batch['events'] = [-1, 0, 1].map((offset, i) => ({
      type: 'trade', price: 101, size: 3, timeUs: now * 1000 + offset, capturedUs: now * 1000,
      bid: 100, ask: 101, seq: i + 1, side: 'buy', sideSource: 'quote',
    }))
    stream.accept({ v: 1, type: 'status', mode: 'nt8', symbol, streamId: 'x', subscribed: true, upstream: 'connected', gap: false, events })
    expect((await book.readHour(start * 1000, now * 1000 + 2, stream)).map(t => t.id)).toEqual(['2', '3'])
    expect(book.covers(start * 1000, now * 1000 + 2, stream)).toBe(true)
  })

  it('matches closed time bars across the tick cutoff, counting unknown volume and rejecting incomplete bars', async () => {
    const cutoff = start + 30000
    vi.spyOn(Date, 'now').mockReturnValue(cutoff)
    const rows = [[start * 1000, 101, 4, 100, 101], [cutoff * 1000 - 1, 100, 3, 100, 100]]
    vi.stubGlobal('fetch', async () => new Response(packet(start, cutoff, rows), {
      headers: { 'X-NT8-Symbol': encodeURIComponent(symbol) },
    }))
    const book = new Nt8TickBook('localhost', symbol, false, 0.25, vi.fn())
    await book.download('2026-01-05', '2026-01-05')
    const stream = new Nt8Stream(symbol)
    const events: Batch['events'] = [-1, 0, 30_000_000].map((offset, i) => ({
      type: 'trade', price: 100, size: 2, timeUs: cutoff * 1000 + offset, capturedUs: cutoff * 1000,
      bid: 100, ask: 101, seq: i + 1, side: 'sell', sideSource: 'quote',
    }))
    stream.accept({ v: 1, type: 'status', mode: 'nt8', symbol, streamId: 'a', subscribed: true, upstream: 'connected', gap: false, events })
    const bar = { timestamp: start, open: 101, high: 101, low: 100, close: 100, volume: 9, nqTimeframe: '1m', databentoClosed: true }
    const controller = new AbortController()
    const load = (volume: number) => nt8TimeEffort([{ ...bar, volume }, { ...bar, timestamp: start + 60000, volume: 2 }],
      '1m', book, stream, controller.signal)
    const [first, next] = await load(9)
    expect(first.candleEffort).toMatchObject({ buy: { volume: 4, poc: 101 }, sell: { volume: 2, poc: 100 },
      priceTotals: new Float64Array([400, 5, -2, 404, 9, 2]) })
    expect(next.candleEffort?.sell.volume).toBe(2)
    expect((await load(10))[0].candleEffort).toBeUndefined()
    controller.abort()
    await expect(load(9)).rejects.toMatchObject({ name: 'AbortError' })
  })

  it.each([symbol, 'MNQ 03-27'])('restores %s days and shares prints across time, Range, tick replay and a live handoff', async symbol => {
    const t = start * 1000
    const rows = [[t, 100, 1, 99, 100], [t, 101, 4, 100, 102], [t, 111, 3, 111, 112], [t + 12000000, 110, 2, 109, 110]]
    const fetch = vi.fn(async (url: string) => {
      const q = new URL(url).searchParams
      const from = Number(q.get('from')), until = Number(q.get('until'))
      return new Response(packet(from, until, rows), { headers: { 'X-NT8-Symbol': encodeURIComponent(symbol) } })
    })
    vi.stubGlobal('fetch', fetch)
    const book: Nt8TickBook = new Nt8TickBook('localhost', symbol, true, 0.25, () => market.invalidate())
    const market: Nt8ReplayMarket = new Nt8ReplayMarket(() => book, () => book)
    const signal = new AbortController().signal
    const days = ['2026-01-05']
    await market.restoreDays(symbol, days, signal)
    await market.restoreDays(symbol, days, signal)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(market.activeDays(symbol)).toEqual(days)
    await expect(market.prepareReplay(symbol, start - day, signal)).rejects.toThrow('下载成交数据')
    await market.prepareReplay(symbol, start, signal)
    expect(await market.loadCandles('trade', symbol, '15s', start, start)).toMatchObject([
      { source: 'nt8', high: '111', low: '100', close: '110', volume: '10', tradeCount: 4, isClosed: true,
        effort: { buy: { volume: 3 }, sell: { volume: 3 } } },
    ])
    expect((await market.loadTicks(symbol, start, start)).map(tick => tick.price)).toEqual(['100', '101', '111'])
    expect((await book.readHour(t, t + 1)).map(row => row.id)).toEqual(['0', '2'])
    const query = { from: start, until: start + day }
    const partial = await market.loadRangeCandles(symbol, '40r', { ...query, cursor: { until: start + 1, tickIndex: 1 } })
    expect(partial.candles).toMatchObject([{ close: '101', volume: '5', isClosed: false, range: { endId: 2 } }])
    const full = await market.loadRangeCandles(symbol, '40r', query)
    expect(full.candles).toMatchObject([{ volume: '5', isClosed: true, effort: { buy: { volume: 1 } } },
      { volume: '5', range: { startId: 2 } }])
    const range = new Nt8LiveRange(book, '40r')
    await range.seed(full.candles.at(-1))
    const stream = new Nt8Stream(symbol)
    const events: Batch['events'] = [-1, 0, 1].map((offset, i) => ({
      type: 'trade', price: i === 2 ? 123 : 110, size: 3, timeUs: book.untilUs + offset, capturedUs: book.untilUs,
      bid: 109, ask: 110, seq: i + 1, side: 'buy', sideSource: 'quote',
    }))
    stream.accept({ v: 1, type: 'status', mode: 'nt8', symbol, streamId: 'x', subscribed: true, upstream: 'connected', gap: false, events })
    expect(range.append(stream)).toMatchObject([{ volume: '5' }, { volume: '3' }, { volume: '3' }])
    expect(range.append(stream)).toMatchObject([{ volume: '3' }])
    expect((await market.loadRangeCandles(symbol, '40r', query)).candles).toEqual(full.candles)
  })

  it('isolates saved dates from today until the user appends them or leaves replay', async () => {
    const fetch = vi.fn(async (url: string) => mockDay(url))
    vi.stubGlobal('fetch', fetch)
    const book: Nt8TickBook = new Nt8TickBook('localhost', symbol, false, 0.25, () => market.invalidate())
    const market: Nt8ReplayMarket = new Nt8ReplayMarket(() => book, () => book)
    const signal = new AbortController().signal
    const today = '2026-01-07', saved = '2026-01-05'
    const loading = book.download(today, today)
    await market.restoreDays(symbol, [saved], signal)
    await loading
    expect(book.dates).toEqual([saved])
    expect(book.utcDays).toEqual([saved])
    expect((await market.historyBounds(symbol))?.to).toBe(start + day - 1)
    expect(await book.readHour((start + day * 2) * 1000, (start + day * 3) * 1000)).toEqual([])
    await book.download(today, today)
    expect(book.dates).toEqual([saved, today])
    expect(fetch).toHaveBeenCalledTimes(2)
    await market.restoreDays(symbol, [saved], signal)
    book.selectDays()
    expect(book.dates).toEqual([saved, today])
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('does not publish bad days, continues after errors and cancels queued days without losing earlier data', async () => {
    const book = new Nt8TickBook('localhost', symbol, false, 0.25, vi.fn())
    let calls = 0
    vi.stubGlobal('fetch', async (url: string) => {
      calls++
      if (calls === 4) book.cancel()
      return mockDay(url, calls === 2)
    })
    expect(await book.download('2026-01-05', '2026-01-15')).toContain('已停止')
    expect(calls).toBe(4)
    expect(book.covers(start * 1000, (start + 3 * day) * 1000)).toBe(false)
    expect((await book.readHour(start * 1000, start * 1000 + 1))).toHaveLength(1)
    expect(book.untilUs).toBe((start + 3 * day) * 1000)
  })
})
