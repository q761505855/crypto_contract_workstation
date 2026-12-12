import { describe, expect, it } from 'vitest'
import { EffortLevels } from '../market-data/candle-effort'
import type { RangeChartCandle } from '../market-data/chart-candle'
import { calculateIvb } from './ivb'
import { ivbTooltip } from './ivb-display'

const open = Date.parse('2026-03-09T13:30:00Z')
const minute = 60_000
function bars(start = open, side = 1, count = 21): RangeChartCandle[] {
  const levels = new EffortLevels()
  levels.add(105, 10, side > 0 ? 'buy' : 'sell')
  return Array.from({ length: count }, (_, i) => ({
    timestamp: start + i * minute, open: 105, high: i >= 15 ? 150 : 110, low: i >= 15 ? 90 : 100,
    close: i >= 19 ? (side > 0 ? 111 : 99) : 105,
    databentoClosed: true, effortTimeframe: '1m', candleEffort: levels.summarize(100, 110),
  }))
}

describe('IVB first cash breakout', () => {
  it('fixes both sides at the opening close, then activates without Delta and ignores all earlier wicks', () => {
    const data = bars(open, -1, 25)
    data[19].close = 111
    Object.assign(data[20], { high: 120.75, low: 80 })
    Object.assign(data[21], { high: 121, low: 85 })
    Object.assign(data[22], { high: 131, low: 90 })
    Object.assign(data[23], { high: 132, low: 96 })
    Object.assign(data[24], { high: 146, low: 88, close: 99 })
    const result = calculateIvb(data)
    expect(result[13].ready).toBeUndefined()
    expect(result[14]).toMatchObject({ upper: [121, 131, 146], lower: [89, 79, 64], mid: 105 })
    expect(result[18].breakout).toBeUndefined()
    expect(result[19].breakout).toEqual({ direction: 1, time: open + 20 * minute, price: 111, targets: [121, 131, 146] })
    expect(result.slice(19).map(p => p.reached)).toEqual([0, 0, 1, 2, 2, 3])
    expect(result[24].breakout).toBe(result[19].breakout)
    expect(result.slice(0, 20)).toEqual(calculateIvb(data.slice(0, 20)))
  })

  it('requires a strict closed five-minute breakout, keeps the downside after a reverse break', () => {
    const data = bars(open, 1, 31)
    data[19].close = 110
    data[24].close = 99
    data[24].databentoClosed = false
    expect(calculateIvb(data)[24].breakout).toBeUndefined()
    data[24].databentoClosed = true
    for (const bar of data.slice(25, 30)) Object.assign(bar, { high: 170, low: 100, close: 155 })
    Object.assign(data[30], { high: 155, low: 79, close: 85 })
    const result = calculateIvb(data)
    expect(result[23].breakout).toBeUndefined()
    expect(result[24].breakout).toMatchObject({ direction: -1, targets: [89, 79, 64] })
    expect(result[29].reached).toBe(0)
    expect(result[30].breakout).toBe(result[24].breakout)
    expect(result[30].reached).toBe(2)
    data[30].databentoClosed = false
    expect(calculateIvb(data)[30].reached).toBe(0)
  })

  it('never credits an activation close that is already beyond T1', () => {
    const data = bars()
    data[19].close = 125
    Object.assign(data[20], { high: 120, low: 110 })
    expect(calculateIvb(data).at(-1)?.reached).toBe(0)
    data[20].high = 121
    expect(calculateIvb(data).at(-1)?.reached).toBe(1)
  })

  it('reconstructs identical targets and activations on all supported timeframes', () => {
    const data = bars(open, -1, 70)
    data.forEach((b, i) => Object.assign(b, {
      high: 110 + i % 3, low: 100 - i % 5, close: [19, 34, 64].includes(i) ? 114 : 105,
    }))
    for (const b of data) b.high = Math.max(b.high, b.close)
    const quarters = data.flatMap(b => Array.from({ length: 4 }, (_, i) => ({
      ...b, effortTimeframe: '15s' as const, timestamp: b.timestamp + i * 15000,
    })))
    const fives = data.filter((_, i) => i % 5 === 0).map((b, i) => ({
      ...b, effortTimeframe: '5m' as const, high: Math.max(...data.slice(i * 5, i * 5 + 5).map(bar => bar.high)),
      low: 96, close: data[5 * i + 4].close,
    }))
    for (const minutes of ['15', '30', '60'] as const) {
      const one = calculateIvb(data, minutes).at(-1)
      expect(one?.ready).toBe(open + Number(minutes) * minute)
      expect(calculateIvb(quarters, minutes).at(-1)).toEqual(one)
      expect(calculateIvb(fives, minutes).at(-1)).toEqual(one)
    }
  })

  it('resets at the next open and never bridges a gap or closed holiday', () => {
    const data = bars()
    data.splice(4, 1)
    expect(calculateIvb(data).at(-1)).toEqual({})
    expect(calculateIvb(bars().slice(1)).at(-1)).toEqual({})
    expect(calculateIvb(bars(Date.parse('2026-12-25T14:30Z'))).at(-1)).toEqual({})
    expect(calculateIvb([...data, ...bars(open + 86400000)]).at(-1)?.breakout?.direction).toBe(1)
  })

  it('accounts for early closes, excludes the final close as an activation and marks missed targets', () => {
    const data = bars(Date.parse('2026-11-27T14:30Z'), 1, 210)
    for (const bar of data.slice(15)) Object.assign(bar, { high: 110, low: 100, close: 105 })
    Object.assign(data[209], { high: 115, close: 111 })
    const empty = calculateIvb(data)
    expect(empty[209].breakout).toBeUndefined()
    expect(empty[209].sessionEnded).toBe(true)
    Object.assign(data[19], { high: 115, close: 111 })
    const result = calculateIvb(data)
    expect(result[19].upper?.[0]).toBe(116.75)
    const indicator = { result } as Parameters<typeof ivbTooltip>[0]
    expect(ivbTooltip(indicator, 18)[0].value).toContain('等待')
    expect(ivbTooltip(indicator, 208)).toContainEqual({ title: 'T1 ', value: '116.75 等待中' })
    expect(ivbTooltip(indicator, 209)).toContainEqual({ title: 'T1 ', value: '116.75 收盘未达' })
    data[209].databentoClosed = false
    expect(calculateIvb(data)[209].sessionEnded).toBeUndefined()
  })
})
