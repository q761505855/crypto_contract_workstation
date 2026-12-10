import type { RangeChartCandle } from '../market-data/chart-candle'
import { newYorkCashWindows, type MarketSessionWindow } from './market-session-times'
import type { orderFlowSettings } from './order-flow-preferences'
import type { EffortZone } from './range-effort'

type EffortSettings = ReturnType<typeof orderFlowSettings<'effort'>>
type FlowCandle = RangeChartCandle & Required<Pick<RangeChartCandle, 'range' | 'rangeLastTime' | 'rangeFlow'>>

export const rangeTouchHorizonMinutes = 15
export const rangeTouchAdvance = 40
export const rangeTouchAdverse = 10
export const rangeTouchObservationBars = 3
const backgroundBars = 48
const minute = 60_000
const day = 1440 * minute

export const rangeBackgroundLabels = { up: '上涨趋势', down: '下跌趋势', range: '震荡', transition: '过渡' } as const
export interface RangeBackground {
  kind: keyof typeof rangeBackgroundLabels
  move: number
  efficiency: number
  shortMove: number
  position: number
  speed: number
}

export const rangeTouchGroups = [
  { label: '背景趋势', count: 5 }, { label: '色块位置', count: 6 },
  { label: '回踩与 K 线', count: 9 }, { label: '时段', count: 2 },
  { label: '主动成交与 Delta', count: 4 }, { label: '主动大单', count: 2 },
  { label: '扫单', count: 2 }, { label: '吸收迹象', count: 2 },
] as const
export const rangeTouchPriceFeatureCount = 22
export const rangeTouchDirectionIndex = 18

interface PricePrint { price: number; timeUs: number; sequence: number }
interface Contact extends PricePrint { index: number; direction: -1 | 0 | 1 }
export type RangeTouchOutcome = 0 | 1 | 2

export interface RangeTouchSettlement {
  zone: EffortZone
  outcome: RangeTouchOutcome
  contactPrice: number
  touchIndex: number
  touchSequence: number
}

interface TouchZone {
  zone: EffortZone
  origin: number
  contact?: Contact
}

export interface RangeTouchEvidence {
  zone: EffortZone
  age: number
  depth: number
  body: number
  closePosition: number
  upperWick: number
  lowerWick: number
  buy: number
  sell: number
  largestBuy: number
  largestSell: number
  sweepBuy: number
  sweepSell: number
  lowerAbsorption: number
  upperAbsorption: number
  features: number[]
  price: number
  time: number
  contactPrice: number
  touchIndex: number
  touchSequence: number
  direction: -1 | 0 | 1
}

export interface RangeTouchFrame {
  background?: RangeBackground
  cash: boolean
  hasFullHorizon: boolean
  candidateCount: number
  sample: (candle: RangeChartCandle) => RangeTouchEvidence | undefined
  settlements: (candle: RangeChartCandle) => RangeTouchSettlement[]
}

function backgroundBefore(candles: readonly RangeChartCandle[], index: number, open: number): RangeBackground | undefined {
  const start = index - backgroundBars
  if (start < 0 || candles[start].timestamp < open) return
  let travel = 0, high = -Infinity, low = Infinity
  let previous = candles[start]
  for (let j = start; j < index; j++) {
    const bar = candles[j]
    if (!bar.rangeEffort || !bar.range || (j > start &&
      (previous.range?.endUs !== bar.range.startUs || previous.range?.endId !== bar.range.startId))) return
    travel += Math.abs(bar.close - (j === start ? bar.open : previous.close))
    high = Math.max(high, bar.high)
    low = Math.min(low, bar.low)
    previous = bar
  }
  const move = previous.close - candles[start].open
  const efficiency = travel ? Math.abs(move) / travel : 0
  const kind = Math.abs(move) >= 60 && efficiency >= .28 ? (move > 0 ? 'up' : 'down') :
    Math.abs(move) <= 32 && efficiency <= .18 ? 'range' : 'transition'
  return { kind, move, efficiency, shortMove: previous.close - candles[index - 24].open,
    position: high > low ? (previous.close - low) / (high - low) : .5,
    speed: (previous.range!.endUs - candles[index - 8].range!.startUs) / 8_000_000 }
}

function touches({ zone }: TouchZone, candle: RangeChartCandle): boolean {
  return candle.low <= zone.high && candle.high >= zone.low
}

function outside(zone: EffortZone, price: number): boolean {
  return zone.direction === 'up' ? price > zone.high : price < zone.low
}

function hasFlow(candle: RangeChartCandle): candle is FlowCandle {
  return !!candle.range && candle.rangeLastTime !== undefined && !!candle.rangeFlow
}

function firstTrade(candle: FlowCandle, matches: (price: number) => boolean, after = 0, beforeUs = Infinity): PricePrint | undefined {
  const trace = candle.rangeFlow.trace
  if (!trace) return
  let best: PricePrint | undefined
  for (let i = 0; i < trace.length; i += 3) {
    const first = trace[i + 1], last = trace[i + 2]
    if (last <= after) continue
    const price = candle.low + i / 12
    if (!matches(price)) continue
    const sequence = first > after ? first : last
    const timeUs = first > after ? candle.range.startUs + trace[i] : Math.round(candle.rangeLastTime * 1000)
    if (timeUs <= beforeUs && (!best || sequence < best.sequence)) best = { price, sequence, timeUs }
  }
  return best
}

function observeZone(candidate: TouchZone, candle: FlowCandle, index: number, close: number):
  { contact: Contact; outcome?: RangeTouchOutcome } | undefined {
  const { zone } = candidate
  const first = !candidate.contact && touches(candidate, candle)
    ? firstTrade(candle, price => price >= zone.low && price <= zone.high) : undefined
  const contact = candidate.contact ?? (first && { ...first, index, direction: 0 as const })
  if (!contact) return
  const deadline = contact.timeUs + rangeTouchHorizonMinutes * 60_000_000
  if (deadline >= close * 1000) return
  const after = index === contact.index ? contact.sequence : 0
  const { price } = contact
  let direction = contact.direction
  if (!direction) {
    const impulse = firstTrade(candle, p => Math.abs(p - price) >= rangeTouchAdverse, after, deadline)
    if (impulse) direction = impulse.price > price ? 1 : -1
  }
  if (direction) {
    const decisive = firstTrade(candle, p => direction * (p - price) >= rangeTouchAdvance ||
      direction * (p - price) <= -rangeTouchAdverse, after, deadline)
    if (decisive) return { contact, outcome: direction * (decisive.price - price) < 0 ? 1 : direction > 0 ? 0 : 2 }
  }
  return { contact: { ...contact, direction }, ...(candle.rangeLastTime * 1000 >= deadline && { outcome: 1 }) }
}

function logRatio(buy: number, sell: number): number { return Math.log1p(buy) - Math.log1p(sell) }

function evidence(candles: readonly RangeChartCandle[], index: number, candle: FlowCandle,
  background: RangeBackground, candidate: TouchZone, contact: Contact, session: MarketSessionWindow): RangeTouchEvidence | undefined {
  const { zone, origin } = candidate
  const { index: touchedAt } = contact
  const { rangeFlow: { effort, largestBuy, largestSell, sweepBuy, sweepSell }, rangeLastTime: time } = candle
  const buy = effort.buy.volume, sell = effort.sell.volume
  if (!(buy + sell)) return
  const age = index - touchedAt
  const direction = zone.direction === 'up' ? 1 : -1
  const width = zone.high - zone.low
  const body = candle.close - candle.open
  const span = candle.high - candle.low
  const closePosition = span ? (candle.close - candle.low) / span : .5
  const upperWick = candle.high - Math.max(candle.open, candle.close)
  const lowerWick = Math.min(candle.open, candle.close) - candle.low
  const near = direction > 0 ? zone.high : zone.low
  let extreme = direction > 0 ? candle.low : candle.high
  let priorBuy = 0, priorSell = 0
  for (let j = index - 3; j < index; j++) {
    const prior = candles[j].rangeEffort!
    priorBuy += prior.buy.volume
    priorSell += prior.sell.volume
  }
  for (let j = touchedAt; j < index; j++) {
    extreme = direction > 0 ? Math.min(extreme, candles[j].low) : Math.max(extreme, candles[j].high)
  }
  const depth = Math.max(0, direction * (near - extreme))
  const lowerAbsorption = Math.max(0, -effort.lowDelta) / (buy + sell) * closePosition
  const upperAbsorption = Math.max(0, effort.highDelta) / (buy + sell) * (1 - closePosition)
  const features = [
    background.move / 60, background.efficiency, background.shortMove / 40,
    background.position, Math.log1p(background.speed),
    direction, width / 10, Number(zone.kind === 'absorption'), Number(zone.kind === 'sequence'),
    (candle.close - (zone.low + zone.high) / 2) / 10, Math.log1p((time - candles[origin + 1].timestamp) / 1000),
    age, depth / 10, body / 10, (lowerWick - upperWick) / 10, closePosition,
    Math.log1p((time - candle.range.startUs / 1000) / 1000),
    (candle.close - contact.price) / rangeTouchAdvance, contact.direction,
    (time * 1000 - contact.timeUs) / (rangeTouchHorizonMinutes * 60_000_000),
    (time - session.open) / (session.close - session.open),
    Number(!!session.midday && time >= session.midday[0] && time < session.midday[1]),
    (buy - sell) / (buy + sell), Math.log1p(buy + sell),
    logRatio(priorBuy, priorSell), zone.delta / (candles[origin].volume || 1),
    logRatio(largestBuy, largestSell), Math.log1p(Math.max(largestBuy, largestSell)),
    logRatio(sweepBuy, sweepSell), Math.log1p(Math.max(sweepBuy, sweepSell)),
    lowerAbsorption, upperAbsorption,
  ]
  return { zone, age, depth, body, closePosition, upperWick, lowerWick, buy, sell,
    largestBuy, largestSell, sweepBuy, sweepSell, lowerAbsorption, upperAbsorption, features, price: candle.close, time,
    contactPrice: contact.price, touchIndex: contact.index, touchSequence: contact.sequence, direction: contact.direction }
}

// Each callback can evaluate the completed bar or any prefix of its trades.
// The tracker commits contact only after the callback, so a prefix can never see that bar's future range.
export function visitRangeTouchFrames(candles: readonly RangeChartCandle[], points: readonly { zone?: EffortZone }[],
  settings: EffortSettings, visit: (index: number, frame: RangeTouchFrame) => void): void {
  let utcDay = -Infinity
  let session: MarketSessionWindow | undefined
  let candidates: TouchZone[] = []

  for (const [index, candle] of candles.entries()) {
    if (!candle.range) continue
    const date = Math.floor(candle.timestamp / day) * day
    if (date !== utcDay) {
      utcDay = date
      session = newYorkCashWindows(date, date + day)[Symbol.iterator]().next().value
      candidates = []
    }
    const cashWindow = session
    const time = candle.rangeLastTime ?? candle.timestamp
    if (!cashWindow || candle.timestamp < cashWindow.open || candle.timestamp >= cashWindow.close) {
      visit(index, { cash: false, hasFullHorizon: false, candidateCount: 0, sample: () => undefined, settlements: () => [] })
      continue
    }
    const hasFullHorizon = time + rangeTouchHorizonMinutes * minute < cashWindow.close
    const background = backgroundBefore(candles, index, cashWindow.open)
    const origin = index - 2
    const zone = points[origin]?.zone
    if (zone && candle.timestamp >= cashWindow.open && candles[origin].timestamp >= cashWindow.open &&
      outside(zone, candles[index - 1].close)) candidates.push({ zone, origin })

    candidates = candidates.filter(({ origin, contact }) => contact || index <= origin + settings.extendBars)
    visit(index, { background, cash: time < cashWindow.close, hasFullHorizon,
      candidateCount: candidates.filter(candidate => !candidate.contact || index < candidate.contact.index + rangeTouchObservationBars).length,
      sample: snapshot => {
        if (!background || !hasFlow(snapshot)) return
        let active: { candidate: TouchZone; contact: Contact } | undefined
        for (const candidate of candidates) {
          if (candidate.contact && index >= candidate.contact.index + rangeTouchObservationBars) continue
          const observation = observeZone(candidate, snapshot, index, cashWindow.close)
          if (!observation || observation.outcome !== undefined) continue
          const { contact } = observation
          if (!active || contact.index > active.contact.index ||
            contact.index === active.contact.index && contact.sequence >= active.contact.sequence) active = { candidate, contact }
        }
        return active && evidence(candles, index, snapshot, background, active.candidate, active.contact, cashWindow)
      },
      settlements: snapshot => {
        if (!hasFlow(snapshot)) return []
        const resolved: RangeTouchSettlement[] = []
        for (const candidate of candidates) {
          if (!candidate.contact && !background) continue
          const result = observeZone(candidate, snapshot, index, cashWindow.close)
          if (result?.outcome === undefined) continue
          resolved.push({ zone: candidate.zone, outcome: result.outcome,
            contactPrice: result.contact.price, touchIndex: result.contact.index, touchSequence: result.contact.sequence })
        }
        return resolved
      },
    })
    if (!candle.rangeEffort) continue
    candidates = candidates.filter(candidate => {
      const result = (candidate.contact || background) && hasFlow(candle) && observeZone(candidate, candle, index, cashWindow.close)
      if (result) {
        candidate.contact = result.contact
        return result.outcome === undefined
      }
      if (touches(candidate, candle)) return false
      return outside(candidate.zone, candle.close)
    })
  }
}

export function supportsRangeTouchModel(settings: EffortSettings): boolean {
  const { mode, bounds, percentile, extendBars } = settings
  return mode === 'confirmed' && bounds === 'candle' && percentile === 82 && extendBars === 20
}
