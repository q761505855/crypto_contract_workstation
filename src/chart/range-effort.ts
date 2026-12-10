import type { RangeChartCandle } from '../market-data/chart-candle'
import type { orderFlowSettings } from './order-flow-preferences'

type EffortSettings = ReturnType<typeof orderFlowSettings<'effort'>>
type EffortCandle = RangeChartCandle & Required<Pick<RangeChartCandle, 'range' | 'rangeEffort' | 'volume'>>
const lookback = 200
const warmup = 40
const tickSize = 0.25
const swingBars = 4
const overlapBars = 12
const sequenceDurationUs = 20_000_000

export interface EffortZone {
  direction: 'up' | 'down'
  kind: 'pressure' | 'continuation' | 'absorption' | 'sequence'
  low: number
  high: number
  poc: number
  delta: number
}

interface EffortSample {
  candle: EffortCandle
  span: number
  delta: number
  volume: number
  absoluteDelta: number
  highBuying: number
  lowSelling: number
  abnormalDelta: boolean
}

interface ReactionCandidate {
  index: number
  sample: EffortSample
  direction: EffortZone['direction']
  momentum?: 'continuation' | 'sequence'
  absorptionPoc?: number
}

interface ZoneOrigin {
  index: number
  low: number
  high: number
  direction: EffortZone['direction']
}

function hasEffort(candle: RangeChartCandle): candle is EffortCandle {
  return !!candle.rangeEffort && candle.range?.endId !== undefined && !!candle.volume
}

function adjacent(previous: EffortCandle, next: EffortCandle): boolean {
  return previous.range.endUs === next.range.startUs && previous.range.endId === next.range.startId
}

function isUnusual(history: EffortSample[], sample: EffortSample,
  key: 'volume' | 'absoluteDelta' | 'highBuying' | 'lowSelling', percentile: number): boolean {
  const value = sample[key]
  if (history.length < warmup || value <= 0) return false
  const required = Math.ceil(history.length * percentile / 100)
  let lower = 0
  for (const prior of history) if (prior[key] < value && ++lower === required) return true
  return false
}

function continuesSequence(sample: EffortSample, swing: EffortSample[], sign: 1 | -1): boolean {
  const previous = swing.at(-1)
  if (!previous?.abnormalDelta || !adjacent(previous.candle, sample.candle)) return false
  const { candle, delta, span } = sample
  const before = previous.candle
  const previousCloseDistance = sign === 1 ? before.high - before.close : before.close - before.low
  return candle.range.endUs - before.range.startUs <= sequenceDurationUs &&
    sign * delta > 0 && sign * previous.delta > 0 &&
    previousCloseDistance <= previous.span / 4 && sign * (before.close - before.open) >= previous.span / 2 &&
    sign * (candle.close - candle.open) >= span / 2 &&
    sign * (delta + previous.delta) >= (sample.volume + previous.volume) * 0.20 &&
    swing.every(({ candle: prior }) => sign === 1 ? candle.close > prior.high : candle.close < prior.low)
}

function priceReaction(index: number, sample: EffortSample, history: EffortSample[],
  strongPressure: boolean, percentile: number): ReactionCandidate | undefined {
  const { candle: { high, low, open, close, rangeEffort }, span, delta, volume } = sample
  const direction = close >= high - span / 4 ? 'up' : close <= low + span / 4 ? 'down' : undefined
  if (!direction) return
  const up = direction === 'up'
  const sign = up ? 1 : -1
  const swing = history.slice(-swingBars)
  const strongEdge = (key: 'highBuying' | 'lowSelling') =>
    sample[key] >= volume * 0.12 && isUnusual(history, sample, key, percentile)
  const atSwingExtreme = swing.every(({ candle }) => up ? low <= candle.low : high >= candle.high)
  const absorptionPoc = atSwingExtreme && strongEdge(up ? 'lowSelling' : 'highBuying')
    ? up ? rangeEffort.lowSellPoc : rangeEffort.highBuyPoc : undefined
  let momentum: ReactionCandidate['momentum']
  if (sign * (close - open) >= span / 4 &&
    (strongPressure && sign * delta > 0 || strongEdge(up ? 'highBuying' : 'lowSelling')) &&
    isUnusual(history, sample, 'volume', 65)) {
    momentum = 'continuation'
  } else if (continuesSequence(sample, swing, sign)) {
    momentum = 'sequence'
  }
  if (absorptionPoc !== undefined || momentum) return { index, sample, direction, momentum, absorptionPoc }
}

export function calculateRangeEffort(candles: readonly RangeChartCandle[], settings: EffortSettings): { zone?: EffortZone }[] {
  const history: EffortSample[] = []
  const results: { zone?: EffortZone }[] = Array.from({ length: candles.length }, () => ({}))
  const recentZones: ZoneOrigin[] = []
  let pending: ReactionCandidate | undefined

  function mark(index: number, sample: EffortSample, direction: EffortZone['direction'], kind: EffortZone['kind'], poc: number) {
    const { candle: { low, high }, span, delta } = sample
    while (recentZones.length && index - recentZones[0].index > overlapBars) recentZones.shift()
    const repeats = (previous: ZoneOrigin) => previous.direction === direction &&
      (kind !== 'pressure' && index - previous.index <= 2 ||
        Math.min(previous.high, high) - Math.max(previous.low, low) >= Math.min(previous.high - previous.low, span) / 2)
    // Pressure mode keeps its original comparison to just the last zone on that side.
    const comparable = kind === 'pressure' ? recentZones.filter(previous => previous.direction === direction).at(-1) : undefined
    if (kind === 'pressure' ? comparable && repeats(comparable) : recentZones.some(repeats)) return
    recentZones.push({ index, direction, low, high })
    const radius = Math.max(tickSize, Math.round(span / (4 * tickSize)) * tickSize)
    results[index] = { zone: { direction, kind, delta, poc,
      low: settings.bounds === 'poc' ? Math.max(low, poc - radius) : low,
      high: settings.bounds === 'poc' ? Math.min(high, poc + radius) : high } }
  }

  for (const [index, candle] of candles.entries()) {
    if (pending && hasEffort(candle) && adjacent(pending.sample.candle, candle)) {
      const { sample, direction } = pending
      const advance = (candle.close - sample.candle.close) * (direction === 'up' ? 1 : -1)
      if (pending.absorptionPoc !== undefined && advance >= sample.span * 0.8) {
        mark(pending.index, sample, direction, 'absorption', pending.absorptionPoc)
      } else if (pending.momentum && advance >= sample.span * 0.4) {
        const effort = sample.candle.rangeEffort
        mark(pending.index, sample, direction, pending.momentum, direction === 'up' ? effort.buy.poc : effort.sell.poc)
      }
    }
    pending = undefined
    if (!hasEffort(candle)) continue
    const { high, low, rangeEffort: effort, volume } = candle
    const span = high - low
    if (span < 30 * tickSize || effort.buy.volume + effort.sell.volume === 0) continue
    const delta = effort.buy.volume - effort.sell.volume
    const sample: EffortSample = { candle, span, volume, delta, absoluteDelta: Math.abs(delta),
      highBuying: Math.max(0, effort.highDelta), lowSelling: Math.max(0, -effort.lowDelta), abnormalDelta: false }
    sample.abnormalDelta = isUnusual(history, sample, 'absoluteDelta', settings.percentile)
    const strongPressure = sample.absoluteDelta >= volume * 0.12 &&
      (sample.abnormalDelta || isUnusual(history, sample, 'volume', settings.percentile))
    if (settings.mode === 'pressure') {
      if (strongPressure) mark(index, sample, delta > 0 ? 'up' : 'down', 'pressure', delta > 0 ? effort.buy.poc : effort.sell.poc)
    } else if (history.length >= warmup) {
      pending = priceReaction(index, sample, history, strongPressure, settings.percentile)
    }
    history.push(sample)
    if (history.length > lookback) history.shift()
  }
  return results
}
