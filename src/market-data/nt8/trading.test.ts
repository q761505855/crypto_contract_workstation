import { afterEach, describe, expect, it, vi } from 'vitest'
import { readNt8Accounts, sendNt8Instruction, validLimit, type Nt8Account } from './trading'

const symbol = 'NQ 03-27'
const account: Nt8Account = {
  id: 'one', ticket: 'new', name: 'Example', connection: 'test', kind: 'live', enabled: true,
  currency: 'UsDollar', position: -1, balance: 0, openingEquity: null, equity: 0, realized: -2, unrealized: 2, orders: [],
}
const order = { kind: 'market', action: 'buy', quantity: 1, price: 0 } as const
const read = () => readNt8Accounts(symbol, new AbortController().signal)
afterEach(() => vi.unstubAllGlobals())

describe('NT8 trading', () => {
  it('preserves zero balances and empty order lists', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ symbol, accounts: [account] }))
    expect(await read()).toEqual([account])
  })

  it.each([
    { symbol: 'NQ 06-27', accounts: [account] },
    { symbol, accounts: [account, account] },
    { symbol, accounts: [{ ...account, kind: 'unknown' }] },
    { symbol, accounts: [{ ...account, balance: '0' }] },
    { symbol, accounts: [{ ...account, orders: [null] }] },
  ])('rejects mismatched, ambiguous or malformed account data %#', async data => {
    vi.stubGlobal('fetch', async () => Response.json(data))
    await expect(read()).rejects.toThrow()
  })

  it('checks exact tick increments without rounding manual input', () => {
    expect(validLimit('100.25', .25)).toBe(true)
    expect(validLimit('100.1', .1)).toBe(true)
    for (const value of ['', '0', '-1', '100.1', '100.25000000000000001', 'Infinity', 'NaN'])
      expect(validLimit(value, .25)).toBe(false)
  })

  it('binds a live instruction to the current account, position and single-use ticket', async () => {
    const post = vi.fn(async (_url: string, _options: RequestInit) => Response.json({ id: 'CCW-new' }))
    vi.stubGlobal('fetch', post)
    await expect(sendNt8Instruction(symbol, account, order)).resolves.toBeNull()
    const [url, options] = post.mock.calls[0]
    expect(new URL(url).searchParams.get('symbol')).toBe(symbol)
    expect(JSON.parse(String(options.body))).toEqual({ ...order, account: 'one', ticket: 'new', position: -1, live: true })
  })

  it('does not retry missing or unrelated receipts', async () => {
    const post = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(Response.json({ id: 'CCW-old' }))
    vi.stubGlobal('fetch', post)
    await expect(sendNt8Instruction(symbol, account, order)).rejects.toThrow()
    expect(post).toHaveBeenCalledTimes(1)
    await expect(sendNt8Instruction(symbol, account, order)).rejects.toThrow()
    expect(post).toHaveBeenCalledTimes(2)
  })
})
