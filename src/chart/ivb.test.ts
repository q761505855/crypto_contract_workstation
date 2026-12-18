import { describe, expect, it, vi } from 'vitest'
import type { Datafeed } from '@klinecharts/pro'
import { toChartCandle, type RangeChartCandle } from '../market-data/chart-candle'
import { alignOpenTime, WORKSTATION_TIMEFRAMES } from '../market-data/intervals'
import { historyWindow, parseHistory } from '../market-data/nt8/history'
import { calculateIvb } from './ivb'
import { ivbTooltip } from './ivb-display'
import { IvbHistory } from './ivb-history'

const open = Date.parse('2026-03-09T13:30:00Z')
const minute = 60_000
function bars(start = open, side = 1, count = 21): RangeChartCandle[] {
  return Array.from({ length: count }, (_, i) => ({
    timestamp: start + i * minute, open: 105, high: i >= 15 ? 150 : 110, low: i >= 15 ? 90 : 100,
    close: i >= 19 ? (side > 0 ? 111 : 99) : 105,
    databentoClosed: true, nqTimeframe: '1m',
  }))
}

describe('IVB first cash breakout', () => {
  it('uses NT8 NQ price bars without tick statistics, including the December cash open', ({ onTestFinished }) => {
    const start = Date.parse('2026-12-18T14:30:00Z')
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start + 21 * minute)
    onTestFinished(() => { clock.mockRestore() })
    const rows = bars(start).map((b): [number, number, number, number, number, number] =>
      [b.timestamp, b.open, b.high, b.low, b.close, 12])
    const symbol = 'NQ 03-27'
    const { candles } = parseHistory({ v: 1, mode: 'nt8', symbol, seconds: 60, streamId: null, through: 0, rows },
      symbol, '1m', historyWindow('1m', start + 21 * minute))
    const chart = candles.map(toChartCandle)
    expect(chart[0].candleEffort).toBeUndefined()
    expect(calculateIvb(chart)[19]).toMatchObject({ high: 110, low: 100, breakout: { direction: 1, price: 111 } })
    for (const other of ['MNQ 03-27', 'MNQ.FUT', 'MNQH7']) {
      expect(calculateIvb(candles.map(c => toChartCandle({ ...c, symbol: other })))).toEqual(calculateIvb(chart))
    }
    for (const other of ['MES 03-27', 'ES 03-27', 'MNQH7-MNQM7']) {
      expect(calculateIvb(candles.map(c => toChartCandle({ ...c, symbol: other }))).at(-1)).toEqual({})
    }
  })

  it('distinguishes premarket crosshairs, forming ranges, missing history and unsupported symbols', () => {
    const indicator = { result: [{}] } as Parameters<typeof ivbTooltip>[0]
    const status = (bar: RangeChartCandle) => ivbTooltip(indicator, 0, bar)[0].value
    const data = bars()
    expect(status({ ...data[0], timestamp: open - minute })).toBe('纽约现金时段外')
    expect(status({ ...data[14], databentoClosed: false })).toBe('开盘区间形成中')
    expect(status(data[19])).toContain('09:30')
    expect(status({ ...data[19], nqTimeframe: '15m' })).toContain('09:30')
    expect(status({ ...data[19], nqTimeframe: undefined })).toContain('仅支持')
  })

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
      ...b, nqTimeframe: '15s' as const, timestamp: b.timestamp + i * 15000,
    })))
    const fives = data.filter((_, i) => i % 5 === 0).map((b, i) => ({
      ...b, nqTimeframe: '5m' as const, high: Math.max(...data.slice(i * 5, i * 5 + 5).map(bar => bar.high)),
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

describe('IVB across chart periods', () => {
  function setup(timeframe: string, rows = bars()) {
    const context = { symbol: { ticker: 'MNQ 03-27' }, timeframe, until: open + 20 * minute, sessionId: 'test' }
    const read = vi.fn(async (_symbol, _period, from: number, to: number) =>
      rows.filter(b => b.timestamp >= from && b.timestamp <= to))
    const history = new IvbHistory({ getHistoryKLineData: read } as unknown as Datafeed, () => context)
    return { context, read, history }
  }
  const visible = { from: 0, to: 20 }

  it.each(['40r', '80r'])('uses the last closed minute at each %s boundary and respects replay rewind', async timeframe => {
    const { context, read, history } = setup(timeframe)
    const data = [15 * minute - 1, 20 * minute - 1, 20 * minute, 21 * minute].map((end, i) => ({
      ...bars()[0], timestamp: open + end - 1, nqTimeframe: timeframe,
      range: { startId: i, startUs: (open + end - 1) * 1000, endUs: (open + end) * 1000 },
    }))
    expect(await history.load(data, visible, '15', 'confirmed')).toBe(true)
    expect(read).toHaveBeenCalledWith(context.symbol, expect.objectContaining({ text: '1m' }), open,
      context.until - 1, false, expect.any(AbortSignal))
    const current = () => history.calculate(data, '15', 'confirmed')
    const reference = calculateIvb(bars())
    expect(current()).toEqual([{}, reference[18], reference[19], reference[19]])
    expect(await history.load(data, visible, '15', 'confirmed')).toBe(false)
    context.until += minute
    expect(current().at(-1)).toEqual(reference[19])
    await history.load(data, visible, '15', 'confirmed')
    expect(read).toHaveBeenCalledTimes(2)
    expect(read.mock.calls[1].slice(2, 4)).toEqual([open + 20 * minute, context.until - 1])
    expect(current().at(-1)).toEqual(reference[20])
    context.until -= 2 * minute
    expect(current().at(-1)).toEqual(reference[18])
    context.symbol = { ticker: 'NQ 03-27' }
    expect(current().at(-1)).toEqual({})
  })

  it.each(WORKSTATION_TIMEFRAMES)('matches the confirmed one-minute result on %s', async timeframe => {
    const { context, history } = setup(timeframe)
    const bar = { ...bars()[0], timestamp: alignOpenTime(context.until - 1, timeframe, 'floor'), nqTimeframe: timeframe }
    // Even a native period can open with only a late slice of the cash session.
    expect(await history.load([bar], visible, '15', 'confirmed')).toBe(true)
    expect(history.calculate([bar], '15', 'confirmed')[0]).toEqual(calculateIvb(bars())[19])
  })

  it('keeps complete native sessions local and never fills a missing minute with a later price', async () => {
    const incomplete = bars()
    incomplete.splice(6, 1)
    const { context, history, read } = setup('1m', incomplete)
    expect(await history.load(bars(), visible, '15', 'confirmed')).toBe(false)
    expect(read).not.toHaveBeenCalled()
    context.timeframe = '1h'
    const data = [{ ...bars()[0], nqTimeframe: '1h' }]
    await history.load(data, visible, '15', 'confirmed')
    expect(history.calculate(data, '15', 'confirmed')).toEqual([{}])
    expect(await history.load(data, visible, '15', 'confirmed')).toBe(false)
    expect(read).toHaveBeenCalledTimes(1)
  })

  it.each(['1w', '1M'])('chooses the last complete session in %s and refreshes when the rule changes', async timeframe => {
    const tomorrow = open + 86400000
    const first = bars(open, 1, 390)
    const { context, history } = setup(timeframe, [...first, ...bars(tomorrow, -1, 10)])
    context.until = tomorrow + 65 * minute
    const data = [{ ...first[0], timestamp: alignOpenTime(open, timeframe, 'floor'), nqTimeframe: timeframe }]
    for (const [minutes, rule] of [['60', 'confirmed'], ['30', 'long1R']] as const) {
      expect(await history.load(data, visible, minutes, rule)).toBe(true)
      expect(await history.load(data, visible, minutes, rule)).toBe(true)
      expect(await history.load(data, visible, minutes, rule)).toBe(false)
      const result = history.calculate(data, minutes, rule)
      expect(result[0]).toEqual(calculateIvb(first, minutes, rule).at(-1))
      const indicator = { result, extendData: { minutes, rule } } as Parameters<typeof ivbTooltip>[0]
      expect(ivbTooltip(indicator, 0, data[0])[0].title).toContain('2026-03-09')
    }
  })

  it('ignores an obsolete response after leaving the chart', async () => {
    const { history } = setup('30m')
    const data = [{ ...bars()[0], nqTimeframe: '30m' }]
    const pending = history.load(data, visible, '15', 'confirmed')
    history.reset()
    expect(await pending).toBe(false)
    expect(history.calculate(data, '15', 'confirmed')).toEqual([{}])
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
