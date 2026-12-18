import { afterEach, expect, it, vi } from 'vitest'
import { Nt8Market } from './market'

const pages = 'https://q761505855.github.io/crypto_contract_workstation/'
const symbol = 'NQ 03-27'
const catalog = { v: 1, mode: 'nt8', symbols: [{ symbol, tickSize: 0.25, description: 'NQ', currency: 'USD', kind: 'Future' }] }

afterEach(() => vi.unstubAllGlobals())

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
