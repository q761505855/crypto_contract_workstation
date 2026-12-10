import type { orderFlowSettings } from './order-flow-preferences'
import type { RangeChartCandle } from '../market-data/chart-candle'
import type { EffortZone } from './range-effort'
import { rangeTouchGroups, supportsRangeTouchModel, visitRangeTouchFrames, type RangeBackground, type RangeTouchEvidence, type RangeTouchSettlement } from './range-touch-features'
import model from './range-touch-model.json'

type EffortSettings = ReturnType<typeof orderFlowSettings<'effort'>>
export const rangeTouchOutcomes = ['向上爆发', '继续震荡', '向下爆发'] as const
export const rangeTouchIncludesFlow = model.variant === 'flow'

export interface RangeTouchPrediction {
  probabilities: readonly number[]
  evidence: RangeTouchEvidence
  effects: readonly { label: string; outcome: number; change: number }[]
}

export interface RangeEffortPoint {
  zone?: EffortZone
  background?: RangeBackground
  touch?: RangeTouchPrediction
  settlements?: RangeTouchSettlement[]
  touchStatus?: 'outside' | 'closing' | 'warmup' | 'settings' | 'waiting'
}

function softmax(scores: readonly number[], direction: RangeTouchEvidence['direction']): number[] {
  const blocked = direction > 0 ? 2 : direction < 0 ? 0 : -1
  const allowed = scores.map((score, index) => index === blocked ? -Infinity : score)
  const max = Math.max(...allowed)
  const weights = allowed.map(score => Math.exp(score - max))
  const sum = weights.reduce((total, weight) => total + weight, 0)
  return weights.map(weight => weight / sum)
}

export function predictRangeTouch(evidence: RangeTouchEvidence): RangeTouchPrediction {
  const scaled = evidence.features.map((value, index) => Math.max(-5, Math.min(5, (value - model.average[index]) / model.scale[index])))
  const scores = model.coefficients.map((row, outcome) => row.reduce((sum, weight, index) => sum + weight * scaled[index], model.intercept[outcome]))
  const probabilities = softmax(scores, evidence.direction)
  let start = 0
  const effects = rangeTouchGroups.map(({ label, count }) => {
    const end = start + count
    const withoutGroup = softmax(model.coefficients.map((row, outcome) => {
      let score = scores[outcome]
      for (let index = start; index < end; index++) score -= row[index] * scaled[index]
      return score
    }), evidence.direction)
    start = end
    const differences = probabilities.map((value, i) => value - withoutGroup[i])
    const outcome = differences.indexOf(Math.max(...differences))
    return { label, outcome, change: differences[outcome] }
  }).filter(effect => effect.change >= .005).sort((a, b) => b.change - a.change)
  return { probabilities, evidence, effects }
}

// Largest remainders preserve a 100% sum even when all three percentages round in the same direction.
export function roundedRangeTouchPercentages(probabilities: readonly number[]): number[] {
  const percents = probabilities.map(value => value * 100)
  const rounded = percents.map(Math.floor)
  const remaining = 100 - rounded.reduce((sum, value) => sum + value, 0)
  const order = rounded.map((_, index) => index).sort((a, b) => (percents[b] - rounded[b]) - (percents[a] - rounded[a]))
  for (let index = 0; index < remaining; index++) rounded[order[index]]++
  const whole = rounded.indexOf(100)
  if (whole >= 0 && probabilities[whole] < 1) {
    const second = order.find(index => index !== whole && probabilities[index] > 0)
    if (second !== undefined) { rounded[whole]--; rounded[second]++ }
  }
  return rounded
}

export function addRangeTouchPredictions(candles: readonly RangeChartCandle[], zones: RangeEffortPoint[], settings: EffortSettings): RangeEffortPoint[] {
  if (!candles.some(candle => candle.rangeFlow)) return zones
  const supported = supportsRangeTouchModel(settings)
  visitRangeTouchFrames(candles, zones, settings, (index, frame) => {
    const point = zones[index]
    point.background = frame.background
    if (supported) {
      const result = frame.settlements(candles[index])
      if (result.length) point.settlements = result
    }
    if (!frame.cash) point.touchStatus = 'outside'
    else if (!supported) point.touchStatus = 'settings'
    else if (!frame.background) point.touchStatus = 'warmup'
    else {
      const sample = frame.sample(candles[index])
      if (sample) point.touch = predictRangeTouch(sample)
      else point.touchStatus = frame.hasFullHorizon ? 'waiting' : 'closing'
    }
  })
  return zones
}
