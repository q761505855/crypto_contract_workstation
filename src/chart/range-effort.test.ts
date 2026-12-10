import { describe, expect, it } from 'vitest'
import type { RangeChartCandle } from '../market-data/chart-candle'
import { orderFlowSettings } from './order-flow-preferences'
import { calculateRangeEffort } from './range-effort'

const settings = orderFlowSettings('effort')
const quiet = (index: number): RangeChartCandle => ({
  timestamp: index * 3000, open: 100, high: 110, low: 100, close: 110, volume: 20,
  range: { startUs: index * 3_000_000, endUs: (index + 1) * 3_000_000, startId: index, endId: index + 1 },
  rangeEffort: { buy: { volume: 10, poc: 102 }, sell: { volume: 10, poc: 104 },
    highDelta: 0, lowDelta: 0, highBuyPoc: 110, lowSellPoc: 100 },
})
const baseline = Array.from({ length: 40 }, (_, index) => quiet(index))

describe('NQ Range effort zones', () => {
  it('identifies high-price absorption even when the full bar delta says buy', () => {
    const absorbed = { ...quiet(40), close: 100, volume: 120,
      rangeEffort: { buy: { volume: 90, poc: 109 }, sell: { volume: 30, poc: 104 },
        highDelta: 65, lowDelta: -6, highBuyPoc: 109, lowSellPoc: 101 } }
    const candles = [...baseline, absorbed]
    const next = { ...quiet(41), open: 99.75, high: 99.75, low: 89.75, close: 90 }
    expect(calculateRangeEffort(candles, settings).at(-1)?.zone).toBeUndefined()
    expect(calculateRangeEffort([...candles, { ...next, rangeEffort: undefined }], settings)[40].zone).toBeUndefined()
    expect(calculateRangeEffort([...candles, { ...next, close: 93 }], settings)[40].zone).toBeUndefined()
    expect(calculateRangeEffort([...candles, next], settings)[40].zone).toEqual({
      direction: 'down', kind: 'absorption', low: 100, high: 110, poc: 109, delta: 60,
    })
    expect(calculateRangeEffort(candles, { ...settings, mode: 'pressure', bounds: 'poc' }).at(-1)?.zone).toEqual({
      direction: 'up', kind: 'pressure', low: 106.5, high: 110, poc: 109, delta: 60,
    })
  })

  it('uses completed bars and only earlier samples, with no duplicate nearby zone', () => {
    const push = { ...quiet(40), volume: 100,
      rangeEffort: { buy: { volume: 80, poc: 101 }, sell: { volume: 20, poc: 103 },
        highDelta: 9, lowDelta: 45, highBuyPoc: 109, lowSellPoc: 101 } }
    expect(calculateRangeEffort([...baseline.slice(1), push], settings).at(-1)).toEqual({})
    const next = { ...quiet(41), open: 110.25, high: 120.25, low: 110.25, close: 120.25, volume: 150,
      rangeEffort: { ...push.rangeEffort, buy: { volume: 130, poc: 111 }, sell: { volume: 20, poc: 113 } } }
    const later = { ...quiet(42), open: 120.5, high: 130.5, low: 120.5, close: 130.5 }
    const candles = [...baseline, push, next, later]
    expect(calculateRangeEffort(candles, settings).slice(40)).toEqual([
      { zone: { direction: 'up', kind: 'continuation', low: 100, high: 110, poc: 101, delta: 60 } },
      {},
      {},
    ])
    const gap = { ...next, range: { ...next.range!, startId: 55 } }
    expect(calculateRangeEffort([...baseline, push, gap], settings)[40].zone).toBeUndefined()
  })

  it('recovers a quieter second push when signed flow and the next closed bar support it', () => {
    const liquidBaseline = baseline.map(bar => ({ ...bar, volume: 400 }))
    const first = { ...quiet(40), volume: 240,
      rangeEffort: { buy: { volume: 176, poc: 105 }, sell: { volume: 64, poc: 102 },
        highDelta: 8, lowDelta: 14, highBuyPoc: 110, lowSellPoc: 100 } }
    const second = { ...quiet(41), open: 110.25, high: 116.75, low: 106.75, close: 116.75, volume: 250,
      rangeEffort: { buy: { volume: 138, poc: 112 }, sell: { volume: 112, poc: 111 },
        highDelta: 10, lowDelta: -5, highBuyPoc: 116.75, lowSellPoc: 106.75 } }
    const next = { ...quiet(42), open: 117, high: 127, low: 117, close: 127 }
    const candles = [...liquidBaseline, first, second, next]
    expect(calculateRangeEffort(candles.slice(0, -1), settings).at(-1)).toEqual({})
    expect(calculateRangeEffort(candles, settings)[41].zone).toEqual({
      direction: 'up', kind: 'sequence', low: 106.75, high: 116.75, poc: 112, delta: 26,
    })
  })
})
