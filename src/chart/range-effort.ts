import type { RangeChartCandle } from '../market-data/chart-candle'
import { effortBandTotals, NQ_TICK_SIZE } from '../market-data/candle-effort'
import { nextOpenTime } from '../market-data/intervals'
import { isRangePeriod, RANGE_PERIODS } from '../market-data/range-bars'
import type { orderFlowSettings } from './order-flow-preferences'

type EffortSettings = ReturnType<typeof orderFlowSettings<'effort'>>
type EffortCandle = RangeChartCandle & Required<Pick<RangeChartCandle, 'candleEffort' | 'nqTimeframe' | 'volume'>>
const lookback = 200
const warmup = 40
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
  strength: EffortStrength
}

export interface EffortStrength {
  score: number
  formation: number
  historical: number
  historicalVolume: number
  strongestDelta: number
  priceVisits: number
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

type PressureMetric = 'absoluteDelta' | 'highBuying' | 'lowSelling'

interface ReactionCandidate {
  index: number
  sample: EffortSample
  direction: EffortZone['direction']
  momentum?: 'continuation' | 'sequence'
  absorptionPoc?: number
  prior: readonly EffortSample[]
}

interface ZoneOrigin {
  index: number
  low: number
  high: number
  direction: EffortZone['direction']
}

function hasEffort(candle: RangeChartCandle): candle is EffortCandle {
  return candle.databentoClosed !== false && !!candle.candleEffort && !!candle.nqTimeframe && !!candle.volume &&
    (!candle.range || candle.range.endId !== undefined)
}

function validSample({ high, low, candleEffort, nqTimeframe }: EffortCandle) {
  const minTicks = isRangePeriod(nqTimeframe) ? RANGE_PERIODS[nqTimeframe] * 0.75 : 1
  return high - low >= minTicks * NQ_TICK_SIZE && candleEffort.buy.volume + candleEffort.sell.volume > 0
}

export function effortHint(candles: readonly RangeChartCandle[], index: number, readBar?: (bar: RangeChartCandle) => RangeChartCandle) {
  const current = candles[index]
  if (!current) return
  if (!current.nqTimeframe) return '仅支持 NQ / MNQ'
  if (current.databentoClosed === false) index--
  let count = 0
  for (let i = index; i >= 0; i--) {
    const bar = readBar?.(candles[i]) ?? candles[i]
    if (!hasEffort(bar)) {
      if (i === index) return readBar ? '逐笔不完整，请检查「下载成交数据」' : '缺少完整逐笔成交'
      continue
    }
    if (i === index && !bar.candleEffort.buy.volume && !bar.candleEffort.sell.volume) return '缺少可靠的买卖方向'
    if (validSample(bar) && ++count >= warmup) return
  }
  return `有效历史柱 ${count} / ${warmup}`
}

function adjacent(previous: EffortCandle, next: EffortCandle): boolean {
  if (previous.nqTimeframe !== next.nqTimeframe) return false
  if (previous.range && next.range) {
    return previous.range.endUs === next.range.startUs && previous.range.endId === next.range.startId
  }
  return !previous.range && !next.range && nextOpenTime(previous.timestamp, previous.nqTimeframe) === next.timestamp
}

function isUnusual(history: EffortSample[], sample: EffortSample,
  key: 'volume' | PressureMetric, percentile: number, byVolume = false): boolean {
  const value = byVolume ? sample[key] / sample.volume : sample[key]
  if (history.length < warmup || value <= 0) return false
  const required = Math.ceil(history.length * percentile / 100)
  let lower = 0
  for (const prior of history) {
    const priorValue = byVolume ? prior[key] / prior.volume : prior[key]
    if (priorValue < value && ++lower === required) return true
  }
  return false
}

function meetsPressureShare(history: EffortSample[], sample: EffortSample, key: PressureMetric, percentile: number): boolean {
  return sample[key] >= sample.volume * 0.12 ||
    (!sample.candle.range && isUnusual(history, sample, key, percentile, true))
}

function continuesSequence(sample: EffortSample, swing: EffortSample[], sign: 1 | -1): boolean {
  const previous = swing.at(-1)
  if (!previous?.abnormalDelta || !adjacent(previous.candle, sample.candle)) return false
  const { candle, delta, span } = sample
  const before = previous.candle
  const previousCloseDistance = sign === 1 ? before.high - before.close : before.close - before.low
  return (!candle.range || !before.range || candle.range.endUs - before.range.startUs <= sequenceDurationUs) &&
    sign * delta > 0 && sign * previous.delta > 0 &&
    previousCloseDistance <= previous.span / 4 && sign * (before.close - before.open) >= previous.span / 2 &&
    sign * (candle.close - candle.open) >= span / 2 &&
    sign * (delta + previous.delta) >= (sample.volume + previous.volume) * 0.20 &&
    swing.every(({ candle: prior }) => sign === 1 ? candle.close > prior.high : candle.close < prior.low)
}

function priceReaction(index: number, sample: EffortSample, history: EffortSample[],
  strongPressure: boolean, percentile: number): ReactionCandidate | undefined {
  const { candle: { high, low, open, close, candleEffort }, span, delta } = sample
  const direction = close >= high - span / 4 ? 'up' : close <= low + span / 4 ? 'down' : undefined
  if (!direction) return
  const up = direction === 'up'
  const sign = up ? 1 : -1
  const swing = history.slice(-swingBars)
  const strongEdge = (key: 'highBuying' | 'lowSelling') =>
    isUnusual(history, sample, key, percentile) && meetsPressureShare(history, sample, key, percentile)
  const atSwingExtreme = swing.every(({ candle }) => up ? low <= candle.low : high >= candle.high)
  const absorptionPoc = atSwingExtreme && strongEdge(up ? 'lowSelling' : 'highBuying')
    ? up ? candleEffort.lowSellPoc : candleEffort.highBuyPoc : undefined
  let momentum: ReactionCandidate['momentum']
  if (sign * (close - open) >= span / 4 &&
    (strongPressure && sign * delta > 0 || strongEdge(up ? 'highBuying' : 'lowSelling')) &&
    isUnusual(history, sample, 'volume', 65)) {
    momentum = 'continuation'
  } else if (continuesSequence(sample, swing, sign)) {
    momentum = 'sequence'
  }
  if (absorptionPoc !== undefined || momentum) return { index, sample, direction, momentum, absorptionPoc, prior: history.slice() }
}

function rank(prior: readonly EffortSample[], value: number, read: (sample: EffortSample) => number): number {
  let lower = 0
  for (const sample of prior) {
    const historical = read(sample)
    lower += historical < value ? 1 : historical === value ? .5 : 0
  }
  return lower / Math.max(prior.length, 1)
}

function formationStrength(sample: EffortSample, prior: readonly EffortSample[], direction: EffortZone['direction'],
  kind: EffortZone['kind']): number {
  const up = direction === 'up'
  const sign = up ? 1 : -1
  const read = (bar: EffortSample) => kind === 'absorption' ? (up ? bar.lowSelling : bar.highBuying)
    : kind === 'pressure' || kind === 'sequence' ? Math.max(0, sign * bar.delta)
      : Math.max(sign * bar.delta, up ? bar.highBuying : bar.lowSelling)
  const flow = read(sample)
  const previous = kind === 'sequence' ? prior.at(-1) : undefined
  const imbalance = previous ? (flow + read(previous)) / (sample.volume + previous.volume) : flow / sample.volume
  return Math.round(18 + 22 * rank(prior, flow, read) + 12 * rank(prior, sample.volume, bar => bar.volume) +
    20 * Math.min(1, imbalance * 2))
}

function percentile(values: number[], fraction: number): number {
  values.sort((a, b) => a - b)
  return Math.max(1, values[Math.ceil(values.length * fraction) - 1] ?? 0)
}

function historicalStrength(candles: readonly RangeChartCandle[], index: number, low: number, high: number):
  Pick<EffortStrength, 'historical' | 'historicalVolume' | 'strongestDelta' | 'priceVisits'> {
  const timeframe = candles[index].nqTimeframe
  const lowTick = Math.round(low / NQ_TICK_SIZE)
  const highTick = Math.round(high / NQ_TICK_SIZE)
  const width = highTick - lowTick
  const referenceVolume: number[] = []
  const referenceDelta: number[] = []
  const visits: { volume: number; delta: number; weight: number }[] = []
  let historicalVolume = 0
  let strongestDelta = 0
  for (let j = Math.max(0, index - lookback); j < index; j++) {
    const bar = candles[j]
    const rows = bar.candleEffort?.priceTotals
    if (!rows?.length || bar.nqTimeframe !== timeframe || bar.databentoClosed === false) continue
    const bottom = Math.round(bar.low / NQ_TICK_SIZE)
    const top = Math.round(bar.high / NQ_TICK_SIZE)
    const centerLow = Math.max(bottom, Math.floor((bottom + top - width) / 2))
    const reference = effortBandTotals(rows, centerLow, centerLow + width)
    referenceVolume.push(reference.volume)
    referenceDelta.push(Math.abs(reference.delta))
    if (top < lowTick || bottom > highTick) continue
    const result = effortBandTotals(rows, lowTick, highTick)
    if (!result.volume) continue
    historicalVolume += result.volume
    if (Math.abs(result.delta) >= Math.abs(strongestDelta)) strongestDelta = result.delta
    visits.push({ ...result, weight: 2 ** (-(index - j - 1) / 100) })
  }
  let historical = 0
  if (visits.length && referenceVolume.length >= warmup) {
    const typicalVolume = percentile(referenceVolume, .65)
    const abnormalDelta = percentile(referenceDelta, .82)
    let volumeEvidence = 0
    let deltaEvidence = 0
    for (const { volume, delta, weight } of visits) {
      volumeEvidence = Math.max(volumeEvidence, weight * (volume - typicalVolume) / (volume + typicalVolume))
      const absoluteDelta = Math.abs(delta)
      if (absoluteDelta > abnormalDelta && absoluteDelta >= volume * .12) {
        deltaEvidence = Math.max(deltaEvidence, weight * (absoluteDelta - abnormalDelta) / (absoluteDelta + abnormalDelta))
      }
    }
    historical = Math.round(8 * volumeEvidence) + (deltaEvidence ? Math.max(1, Math.round(20 * deltaEvidence)) : 0)
  }
  return { historical, historicalVolume, strongestDelta, priceVisits: visits.length }
}

export function calculateRangeEffort(candles: readonly RangeChartCandle[], settings: EffortSettings): { zone?: EffortZone }[] {
  const history: EffortSample[] = []
  const results: { zone?: EffortZone }[] = Array.from({ length: candles.length }, () => ({}))
  let recentZones: ZoneOrigin[] = []
  let activeZones: { index: number; zone: EffortZone }[] = []
  let pending: ReactionCandidate | undefined

  function mark(index: number, sample: EffortSample, direction: EffortZone['direction'], kind: EffortZone['kind'], poc: number,
    prior: readonly EffortSample[]) {
    const { candle: { low, high }, span, delta } = sample
    while (recentZones.length && index - recentZones[0].index > overlapBars) recentZones.shift()
    const repeats = (previous: ZoneOrigin) => previous.direction === direction &&
      (kind !== 'pressure' && index - previous.index <= 2 ||
        Math.min(previous.high, high) - Math.max(previous.low, low) >= Math.min(previous.high - previous.low, span) / 2)
    // Pressure mode keeps its original comparison to just the last zone on that side.
    const comparable = kind === 'pressure' ? recentZones.filter(previous => previous.direction === direction).at(-1) : undefined
    if (kind === 'pressure' ? comparable && repeats(comparable) : recentZones.some(repeats)) return
    recentZones.push({ index, direction, low, high })
    const radius = Math.max(NQ_TICK_SIZE, Math.round(span / (4 * NQ_TICK_SIZE)) * NQ_TICK_SIZE)
    const zoneLow = settings.bounds === 'poc' ? Math.max(low, poc - radius) : low
    const zoneHigh = settings.bounds === 'poc' ? Math.min(high, poc + radius) : high
    const formation = formationStrength(sample, prior, direction, kind)
    const previous = historicalStrength(candles, index, zoneLow, zoneHigh)
    const zone: EffortZone = { direction, kind, delta, poc, low: zoneLow, high: zoneHigh,
      strength: { ...previous, formation, score: formation + previous.historical } }
    results[index] = { zone }
    if (settings.extendBars) activeZones.push({ index, zone })
  }

  for (const [index, candle] of candles.entries()) {
    const withEffort = hasEffort(candle)
    if (activeZones.length && (candle.databentoClosed ?? withEffort)) {
      activeZones = activeZones.filter(({ index: origin, zone }) => {
        if (index - origin > settings.extendBars) return false
        const broken = zone.direction === 'up' ? candle.close <= zone.low - NQ_TICK_SIZE : candle.close >= zone.high + NQ_TICK_SIZE
        if (!broken) return true
        results[origin] = {}
        return false
      })
      recentZones = recentZones.filter(({ index: origin }) => results[origin].zone)
    }
    if (pending && withEffort && adjacent(pending.sample.candle, candle)) {
      const { sample, direction, prior } = pending
      const advance = (candle.close - sample.candle.close) * (direction === 'up' ? 1 : -1)
      if (pending.absorptionPoc !== undefined && advance >= sample.span * 0.8) {
        mark(pending.index, sample, direction, 'absorption', pending.absorptionPoc, prior)
      } else if (pending.momentum && advance >= sample.span * 0.4) {
        const effort = sample.candle.candleEffort
        mark(pending.index, sample, direction, pending.momentum, direction === 'up' ? effort.buy.poc : effort.sell.poc, prior)
      }
    }
    pending = undefined
    if (!withEffort || !validSample(candle)) continue
    const { high, low, candleEffort: effort, volume } = candle
    const span = high - low
    const delta = effort.buy.volume - effort.sell.volume
    const sample: EffortSample = { candle, span, volume, delta, absoluteDelta: Math.abs(delta),
      highBuying: Math.max(0, effort.highDelta), lowSelling: Math.max(0, -effort.lowDelta), abnormalDelta: false }
    sample.abnormalDelta = isUnusual(history, sample, 'absoluteDelta', settings.percentile)
    const strongPressure = (sample.abnormalDelta || isUnusual(history, sample, 'volume', settings.percentile)) &&
      meetsPressureShare(history, sample, 'absoluteDelta', settings.percentile)
    if (settings.mode === 'pressure') {
      if (strongPressure) mark(index, sample, delta > 0 ? 'up' : 'down', 'pressure', delta > 0 ? effort.buy.poc : effort.sell.poc, history)
    } else if (history.length >= warmup) {
      pending = priceReaction(index, sample, history, strongPressure, settings.percentile)
    }
    history.push(sample)
    if (history.length > lookback) history.shift()
  }
  return results
}
