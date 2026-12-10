// Run with Node 24: node --experimental-transform-types scripts/study-nq-range-touch.mjs <NQ.FUT directory> <samples.jsonl>
import { readFileSync, writeFileSync, appendFileSync, existsSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { join } from 'node:path'

registerHooks({
  load(url, context, next) {
    if (url.startsWith('file:') && url.endsWith('.json')) {
      return { format: 'module', source: 'export default ' + readFileSync(new URL(url), 'utf8'), shortCircuit: true }
    }
    return next(url, context)
  },
  resolve(specifier, context, next) {
    try { return next(specifier, context) } catch (error) {
      if (error.code === 'ERR_MODULE_NOT_FOUND' && specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier)) {
        return next(specifier + '.ts', context)
      }
      throw error
    }
  },
})

const { readDatabentoTrades } = await import('../src/market-data/databento/dbn.ts')
const { cmeTradingBounds } = await import('../src/market-data/databento/trading-day.ts')
const { newYorkCashWindows } = await import('../src/chart/market-session-times.ts')
const { RangeBarBuilder } = await import('../src/market-data/range-bars.ts')
const { toChartCandle } = await import('../src/market-data/chart-candle.ts')
const { calculateRangeEffort } = await import('../src/chart/range-effort.ts')
const { orderFlowSettings } = await import('../src/chart/order-flow-preferences.ts')
const { rangeTouchAdvance, rangeTouchAdverse, rangeTouchHorizonMinutes, rangeTouchPriceFeatureCount, rangeTouchDirectionIndex, visitRangeTouchFrames } =
  await import('../src/chart/range-touch-features.ts')

const [root, output, onlyFrom, onlyTo = '2026-11-23'] = process.argv.slice(2)
if (!root || !output) throw new Error('Provide the NQ.FUT archive directory and output JSONL file')
const settings = orderFlowSettings('effort')
const dayMs = 86_400_000
const dateKey = ms => new Date(ms).toISOString().slice(0, 10)
const fileFor = date => join(root, 'glbx-mdp3-' + date.replaceAll('-', '') + '.trades.dbn.zst')
const contractWindows = [
  ['NQH6', '2026-01-02', '2026-03-11'],
  ['NQM6', '2026-03-16', '2026-06-10'],
  ['NQU6', '2026-06-15', '2026-09-09'],
  ['NQZ6', '2026-09-14', '2026-11-23'],
]
const blockSize = 128
const checkpoints = [0, 8, 32, 128, 512, 2048]
let previousFile

function load(day, symbol, session) {
  const bounds = cmeTradingBounds(day)
  const builder = new RangeBarBuilder(symbol, '40r', 0.25, session)
  const candles = [], starts = [], prices = [], times = [], ids = [], sizes = [], sides = [], events = []
  const minima = [], maxima = []
  let lastStart = 0
  for (const utcDate of new Set([dateKey(bounds.from), day])) {
    const name = fileFor(utcDate)
    if (!existsSync(name)) throw new Error('Archive day missing ' + name)
    const bytes = previousFile?.name === name ? previousFile.bytes : readFileSync(name)
    previousFile = { name, bytes }
    readDatabentoTrades(bytes, symbol, utcDate, (_, row) => {
      if (row.time < bounds.from || row.time >= session.close) return
      const timeUs = Math.round(row.time * 1000), id = Number(row.id), side = row.side?.toLowerCase()
      const index = times.length, tick = Math.round(row.price * 4), block = Math.floor(index / blockSize)
      if (index && (timeUs < times[index - 1] || timeUs === times[index - 1] && id < ids[index - 1])) {
        throw new Error('Trades out of order in ' + day)
      }
      const bar = builder.push({ price: row.price, size: row.size, timeUs, id, side, eventTimeNs: row.eventTimeNs })
      if (bar) { candles.push(toChartCandle(bar)); starts.push(lastStart); lastStart = index }
      prices.push(tick); times.push(timeUs); ids.push(id); sizes.push(row.size)
      sides.push(side); events.push(row.eventTimeNs)
      minima[block] = Math.min(minima[block] ?? Infinity, tick)
      maxima[block] = Math.max(maxima[block] ?? -Infinity, tick)
    })
  }
  const current = builder.candle()
  if (!current) throw new Error('No trades in ' + day + ' for ' + symbol)
  candles.push(toChartCandle(current))
  starts.push(lastStart, times.length)
  return { candles, starts, prices, times, ids, sizes, sides, events, minima, maxima }
}

function firstOutside(tape, index, limit, low, high) {
  const { prices, minima, maxima } = tape
  while (index < limit) {
    const block = Math.floor(index / blockSize)
    if (minima[block] > low && maxima[block] < high) {
      index = (block + 1) * blockSize
      continue
    }
    const end = Math.min(limit, (block + 1) * blockSize)
    for (; index < end; index++) if (prices[index] <= low || prices[index] >= high) return index
  }
  return -1
}

function outcome(tape, last) {
  const { prices, times } = tape
  const end = times[last] + rangeTouchHorizonMinutes * 60_000_000
  const price = prices[last], adverse = rangeTouchAdverse * 4, advance = rangeTouchAdvance * 4
  let low = last + 1, high = times.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (times[middle] <= end) low = middle + 1
    else high = middle
  }
  const first = firstOutside(tape, last + 1, low, price - adverse, price + adverse)
  if (first < 0) return 1
  const up = prices[first] >= price + adverse
  const final = firstOutside(tape, first, low, price - (up ? adverse : advance), price + (up ? advance : adverse))
  if (final < 0) return 1
  return prices[final] >= price + advance ? 0 : prices[final] <= price - advance ? 2 : 1
}

function samplesFor(tape, symbol, session) {
  const { candles, starts, prices, times, ids, sizes, sides, events } = tape
  const zones = calculateRangeEffort(candles, settings)
  const rows = []
  const settled = [0, 0, 0]
  visitRangeTouchFrames(candles, zones, settings, (index, frame) => {
    for (const result of frame.settlements(candles[index])) {
      const fixedTick = starts[result.touchIndex] + result.touchSequence - 1
      if (outcome(tape, fixedTick) !== result.outcome) throw new Error('Display settlement disagrees with the raw trade path')
      settled[result.outcome]++
    }
    if (!frame.cash || !frame.background || !frame.candidateCount) return
    const start = starts[index], last = starts[index + 1] - 1
    const builder = new RangeBarBuilder(symbol, '40r', 0.25, session)
    let max = -Infinity, min = Infinity, first = -1, next = 0
    function add(sample, tick, stage) {
      if (Math.abs(sample.price * 4 - prices[tick]) > 0.001 || sample.time !== times[tick] / 1000 ||
        sample.features.some(x => !Number.isFinite(x))) throw new Error('Non-causal or invalid feature snapshot')
      const touchTick = starts[sample.touchIndex] + sample.touchSequence - 1
      if (prices[touchTick] !== sample.contactPrice * 4 || touchTick > tick) throw new Error('Invalid fixed touch anchor')
      const label = outcome(tape, touchTick)
      if (sample.direction > 0 && label === 2 || sample.direction < 0 && label === 0) {
        throw new Error('Trade path cannot resolve against an established 10-point move')
      }
      rows.push({ stage, label, features: sample.features, age: sample.age, bar: index })
    }
    for (let tick = start; tick < last; tick++) {
      const price = prices[tick], extreme = price < min || price > max
      min = Math.min(min, price); max = Math.max(max, price)
      builder.push({ price: price / 4, timeUs: times[tick], id: ids[tick], size: sizes[tick],
        side: sides[tick], eventTimeNs: events[tick] })
      if (first < 0 ? !extreme : tick - first !== checkpoints[next]) continue
      const snapshot = frame.sample(toChartCandle(builder.candle()))
      if (snapshot) {
        if (first < 0) first = tick
        add(snapshot, tick, next === 0 ? 'first' : 'partial')
        next++
      }
    }
    const closed = frame.sample(candles[index])
    if (closed) add(closed, last, 'last')
  })
  return { samples: rows, settled }
}

writeFileSync(output, JSON.stringify({ priceFeatureCount: rangeTouchPriceFeatureCount, directionIndex: rangeTouchDirectionIndex, checkpoints }) + '\n')
let count = 0, observations = 0
for (const [symbol, from, to] of contractWindows) {
  for (let ms = Date.parse(from); ms <= Date.parse(to); ms += dayMs) {
    const day = dateKey(ms)
    if (day === '2026-03-05' || (onlyFrom && day < onlyFrom) || day > onlyTo) continue
    const session = newYorkCashWindows(ms, ms + dayMs).next().value
    if (!session) continue
    const { samples, settled } = samplesFor(load(day, symbol, session), symbol, session)
    appendFileSync(output, JSON.stringify({ day, symbol, samples, settled }) + '\n')
    observations += samples.length
    if (++count % 10 === 0) console.log(day, count, observations)
  }
}
console.log('Sessions', count, 'Snapshots', observations)
