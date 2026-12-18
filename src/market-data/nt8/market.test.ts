import { afterEach, expect, it, vi } from 'vitest'
import { Nt8Market } from './market'

const pages = 'https://q761505855.github.io/crypto_contract_workstation/'
const symbol = 'NQ 03-27'
const catalog = { v: 1, mode: 'nt8', symbols: [{ symbol, tickSize: 0.25, description: 'NQ', currency: 'USD', kind: 'Future' }] }

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('separates local delivery time from feed clock skew and ignores heartbeats and duplicate frames', async () => {
  vi.useFakeTimers()
  const now = Date.UTC(2026, 11, 18, 15)
  vi.setSystemTime(now)
  vi.stubGlobal('location', new URL(pages))
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(catalog)))
  let send!: (frame: object) => void
  vi.stubGlobal('WebSocket', class {
    onmessage?: (event: { data: string }) => void
    constructor() { send = frame => this.onmessage?.({ data: JSON.stringify(frame) }) }
    close() {}
  })
  const market = new Nt8Market()
  await market.getSymbols()
  const onStatus = vi.fn()
  market.subscribe({ symbol, timeframe: '1m', getHistoryCandle: () => undefined, onCandle: vi.fn(), onStatus })
  const batch = { v: 1, type: 'status', mode: 'nt8', symbol, streamId: 'one', gap: false,
    subscribed: true, upstream: 'connected', events: [{ type: 'trade', seq: 1, timeUs: (now + 20) * 1000,
      capturedUs: (now - 3) * 1000, price: 101, size: 1, bid: 100, ask: 101, side: 'buy', sideSource: 'quote' }] }
  send(batch)
  const status = () => onStatus.mock.lastCall?.[0]
  expect(status()).toMatchObject({ latencyMs: -23, nt8: { transportMs: 3, count: 1 } })
  vi.advanceTimersByTime(1000)
  send({ ...batch, events: [] })
  vi.advanceTimersByTime(1000)
  send(batch)
  expect(status().nt8).toMatchObject({ transportMs: 3, count: 1 })
  send({ ...batch, streamId: 'two', gap: true, events: [] })
  expect(status().nt8.transportMs).toBeUndefined()
  market.dispose()
})

it.each([pages, 'http://localhost:5173/', 'http://127.0.0.1:4173/'])('reads only the loopback gateway from %s', async url => {
  vi.stubGlobal('location', new URL(url))
  const fetch = vi.fn().mockResolvedValue(Response.json({ ...catalog, history: true }))
  vi.stubGlobal('fetch', fetch)
  const market = new Nt8Market()
  expect(await market.getSymbols()).toMatchObject([{ symbol }])
  expect(fetch).toHaveBeenCalledWith('http://127.0.0.1:18765/symbols', expect.objectContaining({ credentials: 'omit' }))
})

it.each([pages.replace('https:', 'http:'), pages.replace('.io/', '.io.example.org/'),
  pages.replace('q761505855', 'other'), pages.replace('workstation/', 'workstation-copy/'), 'http://localhost:5174/'])(
  'does not contact NT8 from %s', async url => {
    vi.stubGlobal('location', new URL(url))
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    await expect(new Nt8Market().getSymbols()).rejects.toThrow('当前网址不支持')
    expect(fetch).not.toHaveBeenCalled()
  })

it('distinguishes blocked loopback access from a confirmed outdated AddOn', async () => {
  vi.stubGlobal('location', new URL(pages))
  vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(Response.json(catalog)))
  const market = new Nt8Market()
  await expect(market.getSymbols()).rejects.toThrow('允许网站访问本机设备')
  expect(await market.loadLatestCandles(symbol, '1m', Date.now(), {})).toMatchObject({ candles: [], warning: undefined })
  const listener = vi.fn()
  market.watchTicks(symbol, listener)
  expect(listener).not.toHaveBeenCalled()
  await market.getSymbols()
  expect(await market.loadLatestCandles(symbol, '1m', Date.now(), {})).toMatchObject({ warning: expect.stringContaining('F5') })
  market.watchTicks(symbol, listener)
  expect(listener).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('F5') }))
})
