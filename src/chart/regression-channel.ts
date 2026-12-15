import { registerIndicator, type IndicatorSeries, type IndicatorTemplate, type KLineData, type LineType } from 'klinecharts'

export const REGRESSION_CHANNEL = 'REGRESSION_CHANNEL'
const defaultParams = [100, 1]

interface ChannelValue {
  upper?: number
  middle?: number
  lower?: number
}

export function validRegressionChannelParams(params: unknown[]): params is [number, number] {
  const [length, deviations] = params
  return params.length === 2 && typeof length === 'number' && Number.isSafeInteger(length) && length >= 2 &&
    typeof deviations === 'number' && Number.isFinite(deviations) && deviations >= 0
}

export function calculateRegressionChannel(candles: KLineData[], params: unknown[]): ChannelValue[] {
  if (!validRegressionChannelParams(params) || candles.length < params[0]) return candles.map(() => ({}))

  const [length, deviations] = params
  const first = candles.length - length
  const origin = candles[first].close
  const center = (length - 1) / 2
  let sum = 0
  let covariance = 0
  let variance = 0
  for (let index = first; index < candles.length; index++) {
    const x = index - first - center
    const y = candles[index].close - origin
    sum += y
    covariance += x * y
    variance += x * x
  }
  const mean = sum / length
  const slope = covariance / variance
  const fit = (index: number) => mean + slope * (index - first - center)
  let squaredError = 0
  for (let index = first; index < candles.length; index++) {
    const residual = (candles[index].close - origin) - fit(index)
    squaredError += residual * residual
  }
  const offset = deviations * Math.sqrt(squaredError / length)

  return candles.map((_, index) => {
    if (index < first) return {}
    const middle = origin + fit(index)
    const upper = middle + offset
    const lower = middle - offset
    return Number.isFinite(upper) && Number.isFinite(lower) ? { upper, middle, lower } : {}
  })
}

const regressionChannelIndicator: IndicatorTemplate<ChannelValue> = {
  name: REGRESSION_CHANNEL,
  shortName: '回归通道',
  series: 'price' as IndicatorSeries,
  calcParams: defaultParams,
  figures: [
    { key: 'upper', title: '上轨: ', type: 'line' },
    { key: 'middle', title: '中轨: ', type: 'line' },
    { key: 'lower', title: '下轨: ', type: 'line' },
  ],
  styles: { lines: ['#43b9a8', '#e6a83b', '#43b9a8'].map(color => ({
    color, style: 'solid' as LineType, size: 1, smooth: false, dashedValue: [],
  })) },
  calc: (candles, indicator) => calculateRegressionChannel(candles, indicator.calcParams),
}

export function registerRegressionChannel(): void {
  registerIndicator(regressionChannelIndicator)
}
