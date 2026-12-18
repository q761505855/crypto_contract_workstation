import { describe, expect, it } from 'vitest'
import { historyWindow, parseHistory } from './history'
import { Nt8Stream, type Batch } from './stream'

const symbol = 'NQ 03-27'
const start = Date.UTC(2026, 0, 6, 1)
const minute = 60000
const range = historyWindow('5m', start + 3 * minute)
const frame = {
  v: 1, mode: 'nt8', symbol, seconds: 60, streamId: 'a', resume: 90, through: 92,
  rows: [[start, 100, 103, 98, 102, 8], [start + minute, 102, 105, 101, 104, 7]] as [number, number, number, number, number, number][],
}
function batch(times: number[]): Batch {
  return { v: 1, type: 'status', mode: 'nt8', symbol, streamId: 'a', gap: false, upstream: 'connected', subscribed: true,
    events: times.map((time, i) => ({ type: 'trade', seq: 91 + i, timeUs: time * 1000, capturedUs: time * 1000,
      price: 106 + i, size: 3, side: 'buy', bid: 105, ask: 106, sideSource: 'quote' })) }
}

describe('NT8 history', () => {
  it('aligns bounded pages on whole UTC periods and does not fill closed sessions', () => {
    for (const [period, seconds, days] of [['15s', 15, 2], ['30m', 60, 16], ['1h', 3600, 180], ['1M', 3600, 180]] as const) {
      const window = historyWindow(period, start - 1)
      expect(window.seconds).toBe(seconds)
      expect(window.to - window.from).toBeLessThanOrEqual(days * 86400000)
      expect(window.from % (seconds * 1000)).toBe(0)
    }
    const page = parseHistory(frame, symbol, '5m', range)
    expect(page.candles).toMatchObject([{ openTime: start, closeTime: start + 5 * minute - 1,
      open: '100', high: '105', low: '98', close: '104', volume: '15', tradeCount: 0 }])
    expect(page.nextTo).toBe(start - 1)
    expect(parseHistory({ ...frame, rows: [] }, symbol, '5m', range).nextTo).toBe(range.from - 1)
  })

  it('keeps the latest 499 bars and rejects foreign, unsorted or malformed data', () => {
    const rows = Array.from({ length: 600 }, (_, i): typeof frame.rows[number] => [start - (599 - i) * minute, 1, 2, 1, 2, 1])
    const page = parseHistory({ ...frame, rows }, symbol, '1m', range)
    expect(page.candles).toHaveLength(499)
    expect(page.nextTo).toBe(start - 498 * minute - 1)
    for (const change of [{ symbol: 'ES' }, { seconds: 15 }, { through: 89 }, { mode: 'synthetic' },
      { rows: frame.rows.slice().reverse() }, { rows: [frame.rows[0], frame.rows[0]] }]) {
      expect(() => parseHistory({ ...frame, ...change }, symbol, '5m', range)).toThrow('格式')
    }
    expect(() => parseHistory({ ...frame, rows: [[start, 10, 9, 8, 8, 1]] }, symbol, '5m', range)).toThrow('格式')
  })

  it('replays only uncovered volume across a minute boundary, including a period change and a late print', () => {
    const stream = new Nt8Stream(symbol)
    const page = parseHistory(frame, symbol, '5m', range)
    stream.seed({ ...page, streamId: 'a', candle: page.candles[0] })
    expect(stream.seq).toBe(90)
    const events = batch([start + minute, start + 2 * minute, start + 2 * minute + 200])
    stream.accept(events)
    stream.accept(events)
    expect(stream.bars('5m')).toMatchObject([{ open: '100', high: '108', low: '98', close: '108', volume: '21' }])
    expect(stream.read(start * 1000, (start + 3 * minute) * 1000)).toHaveLength(3)
    const finer = parseHistory(frame, symbol, '1m', range)
    stream.seed({ ...finer, streamId: 'a', candle: finer.candles[1] })
    expect(stream.bars('1m').map(b => b.volume)).toEqual(['7', '6'])
    stream.accept(batch([start + minute, start + 2 * minute, start + 2 * minute + 200, start + 2 * minute + 100]))
    expect(stream.bars('5m')).toMatchObject([{ high: '109', close: '108', volume: '24' }])
    stream.accept({ ...batch([]), streamId: 'b', gap: true })
    expect(stream.bars('5m')).toEqual([])
  })

  it('uses an exact cutoff for recovered bars even when sequence and capture times overlap', () => {
    const before = start + minute + 3000
    const page = parseHistory({ ...frame, before }, symbol, '5m', range)
    const stream = new Nt8Stream(symbol)
    stream.seed({ ...page, streamId: 'a', candle: page.candles[0] })
    const events = batch([before - 1, before, before, before - 2, before + 1])
    stream.accept(events)
    stream.accept(events)
    expect(stream.firstCandleChange('5m', events, 90)).toBe(before * 1000)
    expect(stream.bars('5m')).toMatchObject([{ volume: '24', tradeCount: 3, close: '110' }])
    expect(() => parseHistory({ ...frame, before: range.to + 1 }, symbol, '5m', range)).toThrow('格式')
  })
})
