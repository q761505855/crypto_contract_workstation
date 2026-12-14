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
    const result = calculateIvb(data)
    expect(result.at(-1)?.reached).toBe(0)
    expect(ivbTooltip({ result } as Parameters<typeof ivbTooltip>[0], 19))
      .toContainEqual({ title: 'T1 ', value: '121 确认时已到价 · 待再次到价' })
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

describe('IVB long-only touch and 1R', () => {
  function session(count = 390, start = open) {
    const data = bars(start, 1, count)
    for (const bar of data.slice(15)) Object.assign(bar, { high: 109, low: 101, close: 105 })
    return data
  }
  const run = (data: RangeChartCandle[]) => calculateIvb(data, '30', 'long1R')

  it('locks at 10:00, ignores earlier lows, activates on a wick and freezes the first target exit', () => {
    const data = session(35)
    data[30].low = 95
    data[31].high = 110
    data[32].high = 120
    data[33].low = 99
    const result = run(data)
    expect(result[28]).toEqual({})
    expect(result[29]).toMatchObject({ high: 110, low: 100, upper: [120], lower: [], ready: open + 30 * minute })
    expect(result[30].breakout).toBeUndefined()
    expect(result[31].breakout).toEqual({ direction: 1, price: 110, time: open + 32 * minute, targets: [120] })
    expect(result[31].exit).toBeUndefined()
    expect(result[32]).toMatchObject({ reached: 1, exit: { reason: 'target', time: open + 33 * minute, price: 120 } })
    expect(result[34]).toBe(result[32])
    expect(run(data.slice(0, 32))).toEqual(result.slice(0, 32))
    data[32].databentoClosed = false
    expect(run(data)[32].exit).toBeUndefined()
    data[31].databentoClosed = false
    expect(run(data)[31].breakout).toBeUndefined()
  })

  it('handles gaps and same-bar target or stop hits without assuming a favorable path', () => {
    const data = session(33)
    Object.assign(data[30], { high: 112, low: 99 })
    expect(run(data)[30].exit?.reason).toBe('ambiguous')
    data[30].open = 111
    expect(run(data)[30]).toMatchObject({ breakout: { price: 111 }, exit: { reason: 'stop', price: 100 } })
    Object.assign(data[30], { open: 105, low: 101, high: 120 })
    expect(run(data)[30].exit?.reason).toBe('target')
    data[30].high = 111
    Object.assign(data[31], { high: 120, low: 98 })
    expect(run(data)[31].exit?.reason).toBe('ambiguous')
    data[31].open = 99
    expect(run(data)[32]).toMatchObject({ reached: 0, exit: { reason: 'stop', price: 99 } })
    data[31].open = 120
    expect(run(data)[32].exit?.reason).toBe('target')
  })

  it('cuts off at 15:00 NY or the early close, with no late entry or re-entry', () => {
    const data = session()
    data[330].high = 125
    expect(run(data).at(-1)).toMatchObject({ sessionEnded: true, reached: 0 })
    expect(run(data).at(-1)?.breakout).toBeUndefined()
    data[329].high = 110
    const result = run(data)
    expect(result[328].sessionEnded).toBeUndefined()
    expect(result.at(-1)?.exit).toEqual({ reason: 'cutoff', time: open + 330 * minute, price: 105 })
    const indicator = { result, extendData: { minutes: '30', rule: 'long1R', showLevels: true } } as Parameters<typeof ivbTooltip>[0]
    expect(ivbTooltip(indicator, 329)).toContainEqual({ title: '30m 仅多 ', value: '到时退出 · 105' })
    const early = session(210, Date.parse('2026-11-27T14:30Z'))
    early[35].high = 110
    expect(run(early).at(-1)?.exit).toEqual({ reason: 'cutoff', time: Date.parse('2026-11-27T18:00Z'), price: 105 })
  })
})
