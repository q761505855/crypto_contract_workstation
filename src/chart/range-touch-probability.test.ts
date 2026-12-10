import { describe, expect, it, vi } from 'vitest'
import { toChartCandle, type RangeChartCandle } from '../market-data/chart-candle'
import { RangeBarBuilder } from '../market-data/range-bars'
import { orderFlowSettings } from './order-flow-preferences'
import type { EffortZone } from './range-effort'
import { addRangeTouchPredictions, roundedRangeTouchPercentages } from './range-touch-probability'
import { drawRangeTouchLabels } from './range-touch-renderer'

const open = Date.parse('2026-10-01T13:30:00Z')
const settings = orderFlowSettings('effort')
const effort = { buy: { volume: 15, poc: 101 }, sell: { volume: 5, poc: 104 },
  highDelta: 2, lowDelta: -2, highBuyPoc: 110, lowSellPoc: 100 }
const confirmed: EffortZone = { direction: 'up', kind: 'continuation', low: 100, high: 110, poc: 108, delta: 10 }

function withTrace(candle: RangeChartCandle): RangeChartCandle {
  const trace = new Float64Array(((candle.high - candle.low) * 4 + 1) * 3)
  for (const [index, price] of [candle.open, candle.high, candle.low, candle.close].entries()) {
    const offset = (price - candle.low) * 12
    if (!trace[offset + 1]) {
      trace[offset] = 500_000 * index
      trace[offset + 1] = index + 1
    }
    trace[offset + 2] = index + 1
  }
  return { ...candle, rangeFlow: { ...candle.rangeFlow!, trace } }
}

function bar(index: number, price = 120): RangeChartCandle {
  const timestamp = open + index * 3000
  return withTrace({ timestamp, open: price, high: price + 3, low: price - 3, close: price, volume: 20,
    rangeLastTime: timestamp + 2000, rangeEffort: effort,
    rangeFlow: { effort, largestBuy: 10, largestSell: 3, sweepBuy: 0, sweepSell: 0 },
    range: { startUs: timestamp * 1000, endUs: (timestamp + 3000) * 1000, startId: index, endId: index + 1 } })
}

function calculate(candles: RangeChartCandle[], origin = 49) {
  return addRangeTouchPredictions(candles, candles.map((_, index) => index === origin ? { zone: confirmed } : {}), settings)
}

describe('NQ range touch probabilities', () => {
  it('sees the first contact on an unfinished candle and uses only its observed price and flow', () => {
    const candles = Array.from({ length: 51 }, (_, index) => bar(index))
    const prefix = { ...bar(51, 114), rangeEffort: undefined }
    const advanced = withTrace({ ...prefix, low: 109, close: 109, rangeFlow: { ...prefix.rangeFlow!, largestSell: 25 } })
    expect(calculate([...candles, prefix]).at(-1)).toMatchObject({ touchStatus: 'waiting' })
    const observed = calculate([...candles, advanced]).at(-1)?.touch
    expect(observed?.evidence).toMatchObject({ age: 0, depth: 1, largestSell: 25, price: 109 })
    expect(observed?.probabilities.reduce((sum, p) => sum + p, 0)).toBeCloseTo(1)
    expect(roundedRangeTouchPercentages(observed!.probabilities).reduce((sum, p) => sum + p, 0)).toBe(100)
    const nextPrint = withTrace({ ...advanced, low: 107, close: 107, rangeFlow: { ...advanced.rangeFlow!, largestSell: 90 } })
    expect(calculate([...candles, nextPrint]).at(-1)?.touch?.probabilities).not.toEqual(observed?.probabilities)
  })

  it('waits for zone confirmation and updates for three bars without reopening the spent zone', () => {
    const warmup = Array.from({ length: 51 }, (_, index) => bar(index))
    warmup[49] = bar(49, 108)
    const candles = [...warmup, bar(51, 109), bar(52, 113), bar(53, 110), bar(54, 106)]
    const rows = calculate(candles)
    expect(rows.slice(49).map(row => row.touch?.evidence.age)).toEqual([undefined, undefined, 0, 1, 2, undefined])
    expect(rows[51].touch).toEqual(calculate(candles.slice(0, 52)).at(-1)?.touch)
  })

  it('locks the touch price and declares one result when the trade path becomes decisive', () => {
    const warmup = Array.from({ length: 51 }, (_, index) => bar(index))
    const touched = [...warmup, bar(51, 109), bar(52, 116)]
    const observing = calculate(touched).at(-1)
    expect(observing?.touch?.evidence).toMatchObject({ contactPrice: 109, direction: 1 })
    expect(observing?.touch?.probabilities[2]).toBe(0)
    expect(observing?.settlements).toBeUndefined()
    expect(calculate([...touched, bar(53, 151)]).at(-1)?.settlements).toEqual([
      { zone: confirmed, touchIndex: 51, touchSequence: 1, contactPrice: 109, outcome: 0 },
    ])
    expect(calculate([...touched, bar(53, 98)]).at(-1)?.settlements?.[0].outcome).toBe(1)
    expect(calculate([...warmup, bar(51, 109), bar(52, 97), bar(53, 68)]).at(-1)?.settlements?.[0].outcome).toBe(2)
    expect(roundedRangeTouchPercentages([.997, .003, 0])).toEqual([99, 1, 0])
  })

  it('draws the resolved probability beside its zone only once the confirming trade is visible', () => {
    const warmup = Array.from({ length: 51 }, (_, index) => bar(index))
    const rows = calculate([...warmup, bar(51, 109), bar(52, 116), bar(53, 151)])
    const ctx = { fillText: vi.fn(), fillRect: vi.fn(), save: vi.fn(), restore: vi.fn(), beginPath: vi.fn(),
      roundRect: vi.fn(), fill: vi.fn(), stroke: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn() }
    const draw = (to: number) => drawRangeTouchLabels({ ctx, bounding: { width: 900, height: 400 },
      indicator: { result: rows }, visibleRange: { from: 0, to }, barSpace: { bar: 6 },
      xAxis: { convertToPixel: (index: number) => index * 6 }, yAxis: { convertToPixel: (price: number) => 400 - price * 2 },
    } as unknown as Parameters<typeof drawRangeTouchLabels>[0])
    draw(53)
    expect(ctx.fillText.mock.calls.some(([text]) => text.includes('100%'))).toBe(false)
    draw(54)
    expect(ctx.fillText).toHaveBeenCalledWith('向上爆发 100%', 433, 199, 67)
  })

  it('does not publish a probability when the full outcome window crosses the close', () => {
    const shift = 375 * 60_000
    const candles = Array.from({ length: 52 }, (_, index) => {
      const c = bar(index, index === 51 ? 109 : 120)
      return { ...c, timestamp: c.timestamp + shift, rangeLastTime: c.rangeLastTime! + shift,
        range: { ...c.range!, startUs: c.range!.startUs + shift * 1000, endUs: c.range!.endUs + shift * 1000 } }
    })
    expect(calculate(candles).at(-1)).toMatchObject({ touchStatus: 'closing' })
    expect(calculate(candles).at(-1)?.touch).toBeUndefined()
  })

  it('updates same-matching-event sweep volume only after a second price has traded', () => {
    const builder = new RangeBarBuilder('NQ.FUT', '40r', .25)
    builder.push({ timeUs: 100, id: 1, price: 100, size: 8, side: 'buy', eventTimeNs: 10n })
    expect(toChartCandle(builder.candle()!).rangeFlow).toMatchObject({ largestBuy: 8, sweepBuy: 0 })
    builder.push({ timeUs: 101, id: 2, price: 100.25, size: 5, side: 'buy', eventTimeNs: 10n })
    const current = toChartCandle(builder.candle()!)
    expect(current.rangeFlow).toMatchObject({ largestBuy: 8, sweepBuy: 13 })
    expect(current.rangeEffort).toBeUndefined()
  })
})
