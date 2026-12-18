import { CANDLE_TRADE_STRIDE, type OrderFlowTask, type OrderFlowTaskResult, type OrderFlowWorkerReply, type TradeColumns } from './order-flow-worker-tasks'
import { TRADE_BUBBLE_MAX_GAP_US, type TradeBar } from './order-flow-bars'
import type { BubbleResult, BubbleTask, FootprintTask } from './order-flow-worker-tasks'
import { filteredTradeBubbles, largestTradeAmounts, type DisplayedTradeBubble } from './order-flow-bubbles'
import { footprintRowsFromLevels, mergeFootprintLevels } from './order-flow-metrics'
import { reserveWorker, workerCapacity } from '../market-data/worker-capacity'

interface Job {
  input: () => OrderFlowTask | Promise<OrderFlowTask>
  signal: AbortSignal
  resolve(result: OrderFlowTaskResult): void
  reject(error: unknown): void
  cancel(): void
}

interface Slot { worker: Worker; job?: Job; release?: () => void }

export class OrderFlowWorkers {
  readonly parallelism = workerCapacity
  private readonly slots = new Set<Slot>()
  private readonly waiting: Job[] = []
  private disabled = false

  get available(): boolean { return this.parallelism > 0 && !this.disabled }

  run<T extends OrderFlowTask>(input: () => T | Promise<T>, signal: AbortSignal, urgent = false): Promise<OrderFlowTaskResult<T>> {
    return new Promise((resolve, reject) => {
      signal.throwIfAborted()
      if (!this.available) throw new Error('后台计算不可用')
      const job: Job = { input, signal, resolve: result => resolve(result as OrderFlowTaskResult<T>), reject, cancel: () => {
        const slot = [...this.slots].find(slot => slot.job === job)
        if (slot) this.retire(slot)
        else {
          const index = this.waiting.indexOf(job)
          if (index >= 0) this.waiting.splice(index, 1)
        }
        signal.removeEventListener('abort', job.cancel)
        reject(signal.reason)
        this.pump()
      } }
      signal.addEventListener('abort', job.cancel, { once: true })
      if (urgent) this.waiting.unshift(job)
      else this.waiting.push(job)
      this.pump()
    })
  }

  private pump(): void {
    while (this.waiting.length > 0 && this.available) {
      let slot = [...this.slots].find(slot => !slot.job)
      if (!slot) {
        if (this.slots.size >= this.parallelism) return
        try {
          slot = { worker: new Worker(new URL('./order-flow-compute.worker.ts', import.meta.url), { type: 'module' }) }
          this.slots.add(slot)
        } catch (error) {
          this.disable(error)
          return
        }
      }
      this.start(slot, this.waiting.shift()!)
    }
  }

  private start(slot: Slot, job: Job): void {
    slot.job = job
    const finish = (receive: () => void) => {
      if (slot.job !== job) return
      job.signal.removeEventListener('abort', job.cancel)
      slot.job = undefined
      slot.release?.()
      slot.release = undefined
      receive()
      this.pump()
    }
    slot.worker.onmessage = ({ data }: MessageEvent<OrderFlowWorkerReply>) =>
      finish(() => 'result' in data ? job.resolve(data.result) : job.reject(new Error(data.error)))
    slot.worker.onerror = event => { event.preventDefault(); this.disable(new Error('无法启动订单流后台计算')) }
    slot.worker.onmessageerror = () => this.disable(new Error('无法读取订单流后台计算结果'))
    void reserveWorker(job.signal).then(async release => {
      if (slot.job !== job) { release(); return }
      slot.release = release
      const task = await job.input()
      if (slot.job === job) {
        const transfer = [task.values.buffer]
        if (task.kind === 'bubbles' && task.eventTimes) transfer.push(task.eventTimes.buffer)
        slot.worker.postMessage(task, transfer)
      }
    }).catch(error => finish(() => job.reject(error)))
  }

  private retire(slot: Slot): void {
    this.slots.delete(slot)
    slot.job = undefined
    slot.release?.()
    slot.release = undefined
    slot.worker.terminate()
  }

  private disable(error: unknown): void {
    this.disabled = true
    const running = [...this.slots].flatMap(slot => slot.job ? [slot.job] : [])
    for (const slot of this.slots) this.retire(slot)
    for (const job of [...running, ...this.waiting.splice(0)]) {
      job.signal.removeEventListener('abort', job.cancel)
      job.reject(error)
    }
  }
}

export const orderFlowWorkers = new OrderFlowWorkers()
export const WORKER_TRADE_THRESHOLD = 2048

export function candleTradeCount(bar: TradeBar): number {
  return bar.pointRanges.reduce((count, range) => count + range.until - range.from, 0)
}

const CANDLE_BATCH_ROWS = 32_768

function candleRanges(bar: TradeBar) {
  let first = 0
  return bar.pointRanges.map(range => {
    const begin = first
    first += range.until - range.from
    return { ...range, begin, end: first }
  })
}

async function candleBatches(ranges: ReturnType<typeof candleRanges>, aggregate: boolean,
  signal: AbortSignal): Promise<[number, number][]> {
  const count = ranges.at(-1)?.end ?? 0
  const batches: [number, number][] = []
  let rangeIndex = 0
  let nextYield = performance.now() + 8
  const timeAt = (row: number) => {
    while (ranges[rangeIndex].end <= row) rangeIndex++
    const range = ranges[rangeIndex]
    return range.points[range.from + row - range.begin].trade.timeUs
  }
  for (let first = 0; first < count;) {
    let end = Math.min(count, first + CANDLE_BATCH_ROWS)
    if (aggregate && end < count) {
      // A gap shared by the entire tape keeps any qualifying group in one batch.
      let previousTime = timeAt(end - 1)
      while (end < count) {
        if ((end & 8191) === 0 && performance.now() >= nextYield) {
          await new Promise(resolve => setTimeout(resolve, 0))
          signal.throwIfAborted()
          nextYield = performance.now() + 8
        }
        const time = timeAt(end)
        if (time - previousTime > TRADE_BUBBLE_MAX_GAP_US) break
        previousTime = time
        end++
      }
    }
    batches.push([first, end])
    first = end
  }
  return batches
}

async function packCandleTrades(ranges: ReturnType<typeof candleRanges>, first: number, end: number,
  aggregate: boolean, signal: AbortSignal): Promise<{ values: TradeColumns; eventTimes?: BubbleTask['eventTimes'] }> {
  const values = new Float64Array((end - first) * CANDLE_TRADE_STRIDE)
  let eventTimes: BubbleTask['eventTimes']
  let index = 0
  let nextYield = performance.now() + 8
  for (const range of ranges) {
    for (let row = Math.max(first, range.begin); row < Math.min(end, range.end); row++) {
      if ((index & 32767) === 0) {
        if (performance.now() >= nextYield) {
          await new Promise(resolve => setTimeout(resolve, 0))
          nextYield = performance.now() + 8
        }
        signal.throwIfAborted()
      }
      const { trade } = range.points[range.from + row - range.begin]
      if (aggregate && trade.eventTimeNs !== undefined) {
        eventTimes ??= new BigUint64Array(end - first)
        eventTimes[row - first] = trade.eventTimeNs
      }
      values[index++] = trade.price
      values[index++] = trade.side === 'buy' ? trade.size : -trade.size
      values[index++] = trade.timeUs
      values[index++] = trade.venue === 'NT8' ? 3 : trade.venue === 'CME' ? 2 : Number(trade.venue === 'OKX')
    }
  }
  return { values, eventTimes }
}

async function runCandleBatches<Task extends FootprintTask | BubbleTask>(bar: TradeBar, aggregate: boolean,
  input: (packed: Awaited<ReturnType<typeof packCandleTrades>>, firstRow: number) => Task,
  signal: AbortSignal): Promise<OrderFlowTaskResult<Task>[]> {
  const ranges = candleRanges(bar)
  const controller = new AbortController()
  const taskSignal = AbortSignal.any([signal, controller.signal])
  try {
    const batches = await candleBatches(ranges, aggregate, taskSignal)
    return await Promise.all(batches.map(([first, end]) =>
      orderFlowWorkers.run(async () => input(await packCandleTrades(ranges, first, end, aggregate, taskSignal), first), taskSignal)))
  } finally {
    controller.abort()
  }
}

export async function parallelFootprint(bar: TradeBar, input: Omit<FootprintTask, 'kind' | 'values'>,
  targetRows: number, signal: AbortSignal) {
  const batches = await runCandleBatches(bar, false, ({ values }) => ({ kind: 'footprint', values, ...input }), signal)
  signal.throwIfAborted()
  return footprintRowsFromLevels(mergeFootprintLevels(batches), input.settings, input.precision, targetRows)
}

type BubbleWorkerInput = Pick<BubbleTask, 'mode' | 'filter' | 'limit'>

async function parallelBubbles(bar: TradeBar, input: BubbleWorkerInput,
  signal: AbortSignal): Promise<DisplayedTradeBubble[]> {
  const batches = await runCandleBatches(bar, input.mode === 'aggregate',
    (packed, firstRow) => ({ kind: 'bubbles', ...packed, firstRow, ...input }), signal)
  signal.throwIfAborted()
  function* ranked() { for (const batch of batches) yield* batch }
  return restoreBubbleTrades(bar, largestTradeAmounts(ranked(), input.limit))
}

function restoreBubbleTrades(bar: TradeBar, results: BubbleResult[]): DisplayedTradeBubble[] {
  const bubbles: DisplayedTradeBubble[] = []
  let firstRow = 0
  let index = 0
  for (const { points, from, until } of bar.pointRanges) {
    const end = firstRow + until - from
    while (index < results.length && results[index].row < end) {
      const { row, price, size, amount, count, sweep } = results[index++]
      const { trade } = points[from + row - firstRow]
      bubbles.push({ trade: trade.size === size && trade.price === price ? trade : { ...trade, price, size }, amount, count, ...(sweep && { sweep }) })
    }
    firstRow = end
  }
  return bubbles
}

export class CandleWorkerResults<Result> {
  version = 0
  private results = new WeakMap<TradeBar, { key: string; result?: Result; failed?: boolean }>()
  private pending = new Map<TradeBar, AbortController>()

  constructor(private readonly changed: () => void) {}

  get(bar: TradeBar, key: string, calculate: (signal: AbortSignal) => Promise<Result>): Result | null | undefined {
    const existing = this.results.get(bar)
    if (existing?.key === key) return existing.failed ? undefined : existing.result ?? null
    if (!orderFlowWorkers.available || candleTradeCount(bar) < WORKER_TRADE_THRESHOLD) return
    this.pending.get(bar)?.abort()
    const controller = new AbortController()
    const state: { key: string; result?: Result; failed?: boolean } = { key }
    this.results.set(bar, state)
    this.pending.set(bar, controller)
    void calculate(controller.signal)
      .then(result => { state.result = result }, () => { state.failed = true }).finally(() => {
        if (controller.signal.aborted) return
        this.pending.delete(bar)
        this.version++
        this.changed()
      })
    return null
  }

  retain(visible: ReadonlySet<TradeBar>): void {
    for (const [bar, pending] of this.pending) {
      if (visible.has(bar)) continue
      pending.abort()
      this.pending.delete(bar)
      this.results.delete(bar)
    }
  }

  clear(): void {
    this.retain(new Set())
    this.results = new WeakMap()
    this.version++
  }
}

function isCandleTradePrefix(previous: TradeBar, current: TradeBar): boolean {
  return previous.cursor <= current.cursor && previous.pointRanges.every((range, index, ranges) => {
    const next = current.pointRanges[index]
    return next?.points === range.points && next.from === range.from &&
      (index === ranges.length - 1 ? next.until >= range.until : next.until === range.until)
  })
}

type CandleUpdates = 'static' | 'replay' | 'live'

// For a growing candle, let one snapshot finish while new trades arrive.
// Publish the last completed result until the next one is ready.
export class GrowingCandleResults<Result> {
  private readonly workers: CandleWorkerResults<Result>
  private readonly snapshots = new Map<number, {
    bar: TradeBar; key: string; displayKey: string; pending: boolean; value?: Result
  }>()

  constructor(changed: () => void) {
    this.workers = new CandleWorkerResults(changed)
  }

  get version(): number { return this.workers.version }

  resolve(timestamp: number, bar: TradeBar, key: string, updates: CandleUpdates,
    task: (snapshot: TradeBar, signal: AbortSignal) => Promise<Result>,
    calculate: (snapshot: TradeBar) => Result, displayKey = key): Result | null | undefined {
    const read = (snapshot: TradeBar) => this.workers.get(snapshot, key, signal => task(snapshot, signal))
    const saved = this.snapshots.get(timestamp)
    const growing = updates !== 'static'
    if (!growing && !saved) return read(bar)

    const previous = saved?.key === key && isCandleTradePrefix(saved.bar, bar) ? saved : undefined
    if (previous?.pending) {
      const result = read(previous.bar)
      if (result === null) return previous.value ?? null
      previous.value = result ?? calculate(previous.bar)
      previous.pending = false
    }
    if (previous?.bar === bar) {
      if (!growing) this.snapshots.delete(timestamp)
      return previous.value
    }

    const result = read(bar)
    if (!growing && result !== null) {
      this.snapshots.delete(timestamp)
      return result
    }
    // A late print rebuilds the backing array. Keep the same live candle's
    // last value during that replacement, never across a replay rewind.
    const fallback = updates === 'live' && saved?.displayKey === displayKey && saved.bar.cursor <= bar.cursor ? saved : previous
    const value = result === undefined ? calculate(bar) : result ?? fallback?.value
    this.snapshots.set(timestamp, { bar, key, displayKey, pending: result === null, value })
    return value ?? null
  }

  retain(visible?: ReadonlyMap<number, TradeBar>, growing = false): void {
    const retained = new Set(visible?.values())
    for (const [timestamp, snapshot] of this.snapshots) {
      const bar = visible?.get(timestamp)
      if (growing && bar && isCandleTradePrefix(snapshot.bar, bar)) retained.add(snapshot.bar)
      else this.snapshots.delete(timestamp)
    }
    this.workers.retain(retained)
  }

  clear(): void {
    this.snapshots.clear()
    this.workers.clear()
  }
}

export class BubbleWorkerResults extends GrowingCandleResults<DisplayedTradeBubble[]> {
  get(timestamp: number, bar: TradeBar, key: string, input: BubbleWorkerInput, updates: CandleUpdates): readonly DisplayedTradeBubble[] | undefined {
    const result = this.resolve(timestamp, bar, key, updates,
      (snapshot, signal) => parallelBubbles(snapshot, input, signal),
      snapshot => largestTradeAmounts(filteredTradeBubbles(snapshot, input.mode, input.filter), input.limit))
    return result === null ? [] : result
  }
}
