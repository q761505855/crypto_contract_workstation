import { describe, expect, it } from 'vitest'
import { calculateRegressionChannel } from './regression-channel'

const candles = (...closes: number[]) => closes.map((close, index) => ({
  timestamp: 60_000 * index ** 2, open: close, high: close + 1, low: close - 1, close,
}))

describe('regression channel', () => {
  it('fits the latest window by bar index and uses the population deviation of the residuals', () => {
    const result = calculateRegressionChannel(candles(500, 10, 12, 11, 15), [4, 1.5])
    const offset = 1.5 * Math.sqrt(1.05)
    expect(result[0]).toEqual({})
    const fit = [9.9, 11.3, 12.7, 14.1]
    result.slice(1).forEach(({ middle, upper, lower }, index) => {
      expect(middle).toBeCloseTo(fit[index])
      expect(upper).toBeCloseTo(fit[index] + offset)
      expect(lower).toBeCloseTo(fit[index] - offset)
    })
  })

  it('waits for the full window and moves it when a new candle arrives', () => {
    const input = candles(2, 4, 6, 8)
    expect(calculateRegressionChannel(input.slice(0, 2), [3, 1])).toEqual([{}, {}])
    expect(calculateRegressionChannel(input.slice(0, 3), [3, 1])[0]).toEqual({ upper: 2, middle: 2, lower: 2 })
    expect(calculateRegressionChannel(input, [3, 1])).toEqual([
      {}, { upper: 4, middle: 4, lower: 4 }, { upper: 6, middle: 6, lower: 6 }, { upper: 8, middle: 8, lower: 8 },
    ])
    expect(calculateRegressionChannel(candles(10, 12, 11, 15), [4, 0]).at(-1))
      .toEqual({ upper: 14.1, middle: 14.1, lower: 14.1 })
  })
})
