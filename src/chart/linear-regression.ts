import { registerIndicator, type IndicatorSeries, type IndicatorTemplate, type KLineData, type LineType } from 'klinecharts'

export const LINEAR_REGRESSION = 'LINEAR_REGRESSION'
const sources = ['close', 'open', 'high', 'low'] as const
type PriceSource = typeof sources[number]
const colors = ['#52b79f', '#7896c4']

interface RegressionValue {
  value?: number
}

export function validLinearRegressionParams(params: unknown[]): params is [number, PriceSource] {
  const [period, source] = params
  return params.length === 2 && typeof period === 'number' && Number.isSafeInteger(period) && period >= 2 &&
    sources.some(option => source === option)
}

export function calculateLinearRegression(candles: KLineData[], params: unknown[]): RegressionValue[] {
  if (!validLinearRegressionParams(params) || candles.length < params[0]) return candles.map(() => ({}))

  const [period, source] = params
  const origin = candles[0][source]
  const center = (period - 1) / 2
  const variance = period * (period ** 2 - 1) / 12
  let sum = 0
  let covariance = 0

  return candles.map((candle, index) => {
    const incoming = candle[source] - origin
    if (index < period) {
      covariance += (index - center) * incoming
      sum += incoming
    } else {
      const outgoing = candles[index - period][source] - origin
      // One bar leaves, the remaining bars shift one index left, and the new bar enters on the right.
      covariance += center * (outgoing + incoming) - (sum - outgoing)
      sum += incoming - outgoing
    }
    if (index < period - 1) return {}
    const value = origin + sum / period + covariance / variance * center
    return Number.isFinite(value) ? { value } : {}
  })
}

const linearRegressionIndicator: IndicatorTemplate<RegressionValue> = {
  name: LINEAR_REGRESSION,
  shortName: 'Linear Regression',
  series: 'price' as IndicatorSeries,
  calcParams: [21, 'close'],
  figures: [{
    key: 'value', title: '回归值: ', type: 'line',
    styles: ({ current, next }, indicator) => {
      const from = current.indicatorData?.value
      const to = next.indicatorData?.value
      const colorIndex = from !== undefined && to !== undefined && to < from ? 1 : 0
      return { color: indicator.styles?.lines?.[colorIndex]?.color ?? colors[colorIndex] }
    },
  }],
  styles: { lines: colors.map(color => ({ color, style: 'solid' as LineType, size: 1, smooth: false, dashedValue: [] })) },
  calc: (candles, indicator) => calculateLinearRegression(candles, indicator.calcParams),
}

export function registerLinearRegression(): void {
  registerIndicator(linearRegressionIndicator)
}
