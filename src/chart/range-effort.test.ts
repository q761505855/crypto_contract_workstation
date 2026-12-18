import { describe, expect, it } from 'vitest'
import type { RangeChartCandle } from '../market-data/chart-candle'
import { EffortLevels } from '../market-data/candle-effort'
import { nextOpenTime } from '../market-data/intervals'
import { orderFlowSettings } from './order-flow-preferences'
import { calculateRangeEffort, effortHint } from './range-effort'

const settings = orderFlowSettings('effort')
const quiet = (index: number): RangeChartCandle => ({
  timestamp: index * 3000, open: 100, high: 110, low: 100, close: 110, volume: 20,
  nqTimeframe: '40r',
  range: { startUs: index * 3_000_000, endUs: (index + 1) * 3_000_000, startId: index, endId: index + 1 },
  candleEffort: { buy: { volume: 10, poc: 102 }, sell: { volume: 10, poc: 104 },
    highDelta: 0, lowDelta: 0, highBuyPoc: 110, lowSellPoc: 100 },
})
const baseline = Array.from({ length: 40 }, (_, index) => quiet(index))
const strength = (score: number) => ({ score, formation: score, historical: 0, historicalVolume: 0, strongestDelta: 0, priceVisits: 0 })

describe('NQ Range effort zones', () => {
  it('distinguishes missing ticks, unreliable sides and the effective sample count', () => {
    const missing = { ...quiet(39), candleEffort: undefined }
    expect(effortHint([missing], 0, bar => bar)).toContain('下载成交数据')
    expect(effortHint([missing], 0, () => ({ ...missing, candleEffort: new EffortLevels().summarize(100, 110) })))
      .toContain('买卖方向')
    expect(effortHint([...baseline.slice(0, 39), { ...missing, databentoClosed: false }], 39)).toBe('有效历史柱 39 / 40')
    expect(effortHint(baseline, 39)).toBeUndefined()
  })

  it('identifies high-price absorption even when the full bar delta says buy', () => {
    const absorbed = { ...quiet(40), close: 100, volume: 120,
      candleEffort: { buy: { volume: 90, poc: 109 }, sell: { volume: 30, poc: 104 },
        highDelta: 65, lowDelta: -6, highBuyPoc: 109, lowSellPoc: 101 } }
    const candles = [...baseline, absorbed]
    const next = { ...quiet(41), open: 99.75, high: 99.75, low: 89.75, close: 90 }
    expect(calculateRangeEffort(candles, settings).at(-1)?.zone).toBeUndefined()
    expect(calculateRangeEffort([...candles, { ...next, candleEffort: undefined }], settings)[40].zone).toBeUndefined()
    expect(calculateRangeEffort([...candles, { ...next, close: 93 }], settings)[40].zone).toBeUndefined()
    expect(calculateRangeEffort([...candles, next], settings)[40].zone).toEqual({
      direction: 'down', kind: 'absorption', low: 100, high: 110, poc: 109, delta: 60, strength: strength(72),
    })
    expect(calculateRangeEffort(candles, { ...settings, mode: 'pressure', bounds: 'poc' }).at(-1)?.zone).toEqual({
      direction: 'up', kind: 'pressure', low: 106.5, high: 110, poc: 109, delta: 60, strength: strength(72),
    })
  })

  it('uses completed bars and only earlier samples, with no duplicate nearby zone', () => {
    const push = { ...quiet(40), volume: 100,
      candleEffort: { buy: { volume: 80, poc: 101 }, sell: { volume: 20, poc: 103 },
        highDelta: 9, lowDelta: 45, highBuyPoc: 109, lowSellPoc: 101 } }
    expect(calculateRangeEffort([...baseline.slice(1), push], settings).at(-1)).toEqual({})
    const next = { ...quiet(41), open: 110.25, high: 120.25, low: 110.25, close: 120.25, volume: 150,
      candleEffort: { ...push.candleEffort, buy: { volume: 130, poc: 111 }, sell: { volume: 20, poc: 113 } } }
    const later = { ...quiet(42), open: 120.5, high: 130.5, low: 120.5, close: 130.5 }
    const candles = [...baseline, push, next, later]
    expect(calculateRangeEffort(candles, settings).slice(40)).toEqual([
      { zone: { direction: 'up', kind: 'continuation', low: 100, high: 110, poc: 101, delta: 60, strength: strength(72) } },
      {},
      {},
    ])
    const gap = { ...next, range: { ...next.range!, startId: 55 } }
    expect(calculateRangeEffort([...baseline, push, gap], settings)[40].zone).toBeUndefined()
  })

  it('adds historical weight only for trades within the drawn box, using known history at formation', () => {
    const history = baseline.map(bar => {
      const levels = new EffortLevels()
      levels.add(105, 9, 'buy')
      levels.add(105, 8, 'sell')
      levels.add(105, 3)
      return { ...bar, candleEffort: { ...bar.candleEffort!, priceTotals: levels.summarize(100, 110).priceTotals } }
    })
    const signalLevels = new EffortLevels()
    signalLevels.add(108, 80, 'buy')
    signalLevels.add(101, 20, 'sell')
    const signal = { ...quiet(40), volume: 100, candleEffort: signalLevels.summarize(100, 110) }
    const pressure = { ...settings, mode: 'pressure' as const, bounds: 'poc' as const }
    function score(price?: number, side: 'buy' | 'sell' = 'buy') {
      const candles = history.slice()
      if (price !== undefined) {
        const levels = new EffortLevels()
        levels.add(price, 90, side)
        levels.add(price, 10)
        candles[39] = { ...candles[39], candleEffort: { ...candles[39].candleEffort!, priceTotals: levels.summarize(100, 110).priceTotals } }
      }
      return calculateRangeEffort([...candles, signal], pressure)[40].zone!.strength
    }
    expect(score()).toEqual(strength(72))
    expect(score(105)).toEqual(score())
    expect(score(108)).toMatchObject({ historicalVolume: 100, strongestDelta: 90, priceVisits: 1 })
    expect(score(108).score).toBeGreaterThan(score().score)
    expect(score(108, 'sell')).toEqual({ ...score(108), strongestDelta: -90 })
    const future = { ...quiet(41), candleEffort: signalLevels.summarize(100, 110) }
    expect(calculateRangeEffort([...history, signal, future], pressure)[40].zone?.strength).toEqual(score())
  })

  it.each(['up', 'down'] as const)('retires an active %s zone only after a completed bar closes through its far edge', direction => {
    const up = direction === 'up'
    const signal = { ...quiet(40), volume: 100, close: up ? 110 : 100,
      candleEffort: { ...quiet(40).candleEffort!, buy: { volume: up ? 90 : 10, poc: 109 },
        sell: { volume: up ? 10 : 90, poc: 101 } } }
    const end = up ? 100 : 110
    const through = end + (up ? -0.25 : 0.25)
    const wick = { ...quiet(41), open: end, low: up ? through : 100.25, high: up ? 109.75 : through, close: end }
    const closing = { ...quiet(42), open: end, high: Math.max(end, through), low: Math.min(end, through), close: through,
      candleEffort: undefined, databentoClosed: false }
    const pressure = { ...settings, mode: 'pressure' as const }
    const seen = [...baseline, signal, wick]
    expect(calculateRangeEffort(seen, pressure)[40].zone?.direction).toBe(direction)
    expect(calculateRangeEffort([...seen, closing], pressure)[40].zone?.direction).toBe(direction)
    expect(calculateRangeEffort([...seen, { ...closing, databentoClosed: true }], pressure)[40].zone).toBeUndefined()
    expect(calculateRangeEffort([...seen, { ...closing, databentoClosed: true }], { ...pressure, extendBars: 1 })[40].zone?.direction).toBe(direction)
    expect(calculateRangeEffort([...seen, { ...closing, databentoClosed: true }], { ...pressure, extendBars: 0 })[40].zone?.direction).toBe(direction)
  })

  it('tests the displayed POC boundary on time candles', () => {
    const candles = [...baseline, { ...quiet(40), volume: 120,
      candleEffort: { ...quiet(40).candleEffort!, buy: { volume: 100, poc: 108 } } },
    { ...quiet(41), databentoClosed: true, low: 104, close: 105.25, candleEffort: undefined }]
      .map((bar, index) => ({ ...bar, range: undefined, timestamp: index * 15_000, nqTimeframe: '15s' }))
    const pressure = { ...settings, mode: 'pressure' as const }
    expect(calculateRangeEffort(candles, pressure)[40].zone).toBeDefined()
    expect(calculateRangeEffort(candles, { ...pressure, bounds: 'poc' })[40].zone).toBeUndefined()
  })

  it.each(['15s', '1m', '1d', '1w', '1M'])('confirms a small-span %s signal only at the next complete bucket', timeframe => {
    let timestamp = Date.UTC(2020, 0, 6)
    const timeBars = Array.from({ length: 42 }, (_, index) => {
      const start = timestamp
      timestamp = nextOpenTime(timestamp, timeframe)
      return { ...quiet(index), range: undefined, nqTimeframe: timeframe, timestamp: start, high: 101, close: 101 }
    })
    timeBars[40] = { ...timeBars[40], volume: 120, candleEffort: { ...timeBars[40].candleEffort!, buy: { volume: 100, poc: 101 } } }
    timeBars[41] = { ...timeBars[41], high: 102, close: 102 }
    expect(calculateRangeEffort(timeBars.slice(0, -1), settings)[40].zone).toBeUndefined()
    expect(calculateRangeEffort(timeBars, settings)[40].zone).toMatchObject({ direction: 'up', high: 101 })
    timeBars[41].timestamp = timestamp
    expect(calculateRangeEffort(timeBars, settings)[40].zone).toBeUndefined()
  })

  it('confirms a 15-minute imbalance above its own history even below the fixed Range share', () => {
    const bars = Array.from({ length: 42 }, (_, index) => ({
      ...quiet(index), range: undefined, nqTimeframe: '15m', timestamp: index * 900_000,
      volume: 1000, candleEffort: { ...quiet(index).candleEffort!, buy: { volume: 515, poc: 102 }, sell: { volume: 485, poc: 104 } },
    }))
    const history = bars.slice(0, 40)
    const surge = { ...bars[40], volume: 1200,
      candleEffort: { ...bars[40].candleEffort, buy: { volume: 643, poc: 109 }, sell: { volume: 557, poc: 104 } } }
    const next = { ...bars[41], high: 116, close: 116 }
    expect(calculateRangeEffort([...history, surge], settings)[40].zone).toBeUndefined()
    expect(calculateRangeEffort([...history, surge, next], settings)[40].zone).toMatchObject({ direction: 'up', delta: 86 })
    const ranges = [...history, surge, next].map((bar, index) => ({ ...bar,
      timestamp: quiet(index).timestamp, range: quiet(index).range, nqTimeframe: '40r',
    }))
    expect(calculateRangeEffort(ranges, settings)[40].zone).toBeUndefined()
  })

  it('recovers a quieter second push when signed flow and the next closed bar support it', () => {
    const liquidBaseline = baseline.map(bar => ({ ...bar, volume: 400 }))
    const first = { ...quiet(40), volume: 240,
      candleEffort: { buy: { volume: 176, poc: 105 }, sell: { volume: 64, poc: 102 },
        highDelta: 8, lowDelta: 14, highBuyPoc: 110, lowSellPoc: 100 } }
    const second = { ...quiet(41), open: 110.25, high: 116.75, low: 106.75, close: 116.75, volume: 250,
      candleEffort: { buy: { volume: 138, poc: 112 }, sell: { volume: 112, poc: 111 },
        highDelta: 10, lowDelta: -5, highBuyPoc: 116.75, lowSellPoc: 106.75 } }
    const next = { ...quiet(42), open: 117, high: 127, low: 117, close: 127 }
    const candles = [...liquidBaseline, first, second, next]
    expect(calculateRangeEffort(candles.slice(0, -1), settings).at(-1)).toEqual({})
    expect(calculateRangeEffort(candles, settings)[41].zone).toEqual({
      direction: 'up', kind: 'sequence', low: 106.75, high: 116.75, poc: 112, delta: 26, strength: strength(51),
    })
  })
})
