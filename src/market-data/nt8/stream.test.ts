import { describe, expect, it } from 'vitest'
import { Nt8Stream, parseBatch, type Batch } from './stream'
import { defaultNt8Product } from './market'
import type { MarketSymbol } from '../models'

const symbol = 'NQ 03-27'
const minute = Date.UTC(2026, 11, 18, 12, 0)
const timeUs = minute * 1000
const trade = { type: 'trade', price: 101, bid: 100, ask: 101, timeUs, capturedUs: timeUs + 5,
  side: 'buy', sideSource: 'quote', size: 3, seq: 1 } as const
const batch = (events: Batch['events'], overrides?: Partial<Batch>) =>
  parseBatch(JSON.stringify({ v: 1, type: 'status', mode: 'synthetic', symbol, streamId: 'one',
    upstream: 'connected', subscribed: true, gap: false, events, ...overrides }), symbol)

describe('NT8 live market', () => {
  it('preserves equal trades, counts unknown volume only in candles and ignores repeated sequence numbers', () => {
    const stream = new Nt8Stream(symbol)
    const first = batch([trade, { ...trade, seq: 2 }, { ...trade, type: 'quote', seq: 3, bidSize: 40, askSize: 25 },
      { ...trade, seq: 4, price: 100.5, side: null, sideSource: 'unknown' }])
    stream.accept(first)
    stream.accept(first)
    const bars = stream.bars('1m')
    stream.accept(batch([{ ...trade, price: 100, side: 'sell', seq: 5 },
      { ...trade, timeUs: timeUs + 60000000, seq: 6 }]))
    expect(bars).toMatchObject([
      { openTime: minute, open: '101', high: '101', low: '100', close: '100', volume: '12', tradeCount: 4, isClosed: true },
      { openTime: minute + 60000, volume: '3', tradeCount: 1, isClosed: false },
    ])
    expect(stream.unknown).toBe(1)
    expect(stream.read(timeUs, timeUs + 1).map(t => [t.id, t.side, t.size])).toEqual([
      ['one-1', 'buy', 3], ['one-2', 'buy', 3], ['one-5', 'sell', 3],
    ])
    expect(stream.bars('5m')[0].volume).toBe('15')
  })

  it('retains the last contiguous cursor, resumes, and isolates overflow and upstream reconnect', () => {
    const stream = new Nt8Stream(symbol)
    stream.accept(batch([trade]))
    expect(() => stream.accept(batch([{ ...trade, seq: 2 }, { ...trade, seq: 4 }]))).toThrow('序号')
    expect(stream.seq).toBe(1)
    stream.accept(batch([trade, { ...trade, seq: 2 }]))
    expect(stream.bars('1m')[0].volume).toBe('6')
    stream.accept(batch([{ ...trade, seq: 90 }], { gap: true }))
    expect(stream.incomplete).toBe(true)
    expect(stream.bars('1m')[0].volume).toBe('3')
    stream.accept(batch([], { streamId: 'two', upstream: 'disconnected' }))
    expect(stream.bars('1m')).toEqual([])
    stream.accept(batch([trade], { streamId: 'three' }))
    expect(stream.read(timeUs, timeUs + 1)[0].id).toBe('three-1')
  })

  it('distinguishes append-only batches from corrections and real stream resets', () => {
    const stream = new Nt8Stream(symbol)
    const append = (seq: number, offset: number) => stream.accept(batch([{ ...trade, seq, timeUs: timeUs + offset }]))
    expect(append(1, 0).invalidateFrom).toBe(Infinity)
    expect(append(2, 100).invalidateFrom).toBe(Infinity)
    expect(append(3, 100).invalidateFrom).toBe(timeUs + 100)
    expect(append(4, 50)).toMatchObject({ reset: false, rebuild: true, invalidateFrom: timeUs + 50 })
    expect(stream.revision).toBe(0)
    expect(stream.accept(batch([], { gap: true })).reset).toBe(true)
    expect(stream.revision).toBe(1)
  })

  it('reorders late prints and rejects malformed or foreign frames', () => {
    const stream = new Nt8Stream(symbol)
    stream.accept(batch([trade]))
    stream.bars('1m')
    expect(stream.accept(batch([{ ...trade, seq: 2, timeUs: timeUs - 1 }])).rebuild).toBe(true)
    expect(stream.bars('1m').map(b => b.openTime)).toEqual([minute - 60000, minute])
    expect(() => batch([trade], { symbol: 'ES 03-27' })).toThrow()
    expect(() => batch([{ ...trade, size: 0 }])).toThrow()
    expect(() => batch([{ ...trade, side: 'sell' }])).toThrow()
    expect(() => batch([{ ...trade, side: null }])).toThrow()
  })

  it('prefers a restored product, then the current NQ expiry, then another product', () => {
    const products = [{ symbol: 'ES 03-27' }, { symbol: 'NQ 06-27' }, { symbol, preferred: true }] as MarketSymbol[]
    expect(defaultNt8Product(products, 'ES 03-27')).toBe(products[0])
    expect(defaultNt8Product(products, 'old')).toBe(products[2])
    expect(defaultNt8Product(products.slice(0, 1), '')).toBe(products[0])
  })
})
