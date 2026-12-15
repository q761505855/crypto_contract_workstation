import { describe, expect, it } from 'vitest'
import { calculateLinearRegression } from './linear-regression'

const candles = (...closes: number[]) => closes.map((close, index) => ({
  timestamp: 60_000 * index ** 2, open: close - 0.5, high: close + 1, low: close - 1, close,
}))

describe('rolling linear regression', () => {
  it('plots the last point of each least-squares fit, including when the curve turns', () => {
    const data = candles(10, 12, 11, 15, 10)
    const result = calculateLinearRegression(data, [3, 'close'])
    expect(result.slice(0, 2)).toEqual([{}, {}])
    expect(result[2].value).toBeCloseTo(11.5)
    expect(result[3].value).toBeCloseTo(85 / 6)
    expect(result[4].value).toBeCloseTo(11.5)
    expect(calculateLinearRegression(data.slice(0, 4), [3, 'close'])).toEqual(result.slice(0, 4))
  })

  it('uses the selected price and waits for a full window', () => {
    const data = candles(4, 6, 8)
    expect(calculateLinearRegression(data, [4, 'close'])).toEqual([{}, {}, {}])
    expect(calculateLinearRegression(data, [2, 'open'])).toEqual([{}, { value: 5.5 }, { value: 7.5 }])
    expect(calculateLinearRegression(data, [3, 'high'])).toEqual([{}, {}, { value: 9 }])
    expect(calculateLinearRegression(data, [3, 'low'])).toEqual([{}, {}, { value: 7 }])
  })
})
