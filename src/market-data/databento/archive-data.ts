import { readDatabentoTrades } from './dbn'
import { cmeTradingBounds } from './trading-day'
import { BYBIT_DAY_MS as DAY } from '../bybit/trades'
import { aggregateLocalBars, type LocalBar } from '../local-bars'
import { alignOpenTime } from '../intervals'
import { buildLocalTradeIndex, type LocalTradeIndex } from '../okx/local-trade-index'
import { EffortLevels } from '../candle-effort'
import { newYorkCashWindows } from '../../chart/market-session-times'

export interface ArchiveTask {
  file: File
  product: string
  day: string
}

export interface ArchiveSummary {
  contracts: string[]
  volumes: [Map<string, number>, Map<string, number>]
}

type ArchiveBars = Record<'15s' | '1m' | '1h' | '1d', LocalBar[]>
export type ArchiveBarPeriod = keyof ArchiveBars
type PackedEffortLevels = Map<number, Float64Array<ArrayBuffer>>
interface ArchiveEffort {
  levels: PackedEffortLevels
  cashBars: LocalBar[]
}
type ArchiveContracts = [string | undefined, string | undefined]
export type ArchiveRead = { kind: 'summary' } | { kind: 'trades'; contracts: ArchiveContracts } |
  { kind: 'bars'; contracts: ArchiveContracts; effortPeriod?: ArchiveBarPeriod }
export type ArchiveResult = { kind: 'summary'; summary: ArchiveSummary } |
  { kind: 'bars'; bars: ArchiveBars; effort?: ArchiveEffort } | { kind: 'trades'; index: LocalTradeIndex }
type TradeBar = LocalBar & { first: number; last: number }

function addEffort(levels: Map<number, EffortLevels>, open: number, price: number, size: number, side?: 'buy' | 'sell') {
  let group = levels.get(open)
  if (!group) levels.set(open, group = new EffortLevels())
  group.add(price, size, side)
}

function packEffort(levels: Map<number, EffortLevels>): PackedEffortLevels {
  return new Map([...levels].map(([open, group]) => [open, group.pack()]))
}

export async function readArchive(task: ArchiveTask, request: ArchiveRead, signal?: AbortSignal): Promise<ArchiveResult> {
  const start = Date.parse(task.day)
  const boundary = cmeTradingBounds(task.day).to
  const data = new Uint8Array(await task.file.arrayBuffer())
  signal?.throwIfAborted()
  const scan = (accept: Parameters<typeof readDatabentoTrades>[3]) => readDatabentoTrades(data, task.product, task.day,
    (contract, trade) => {
      if (trade.time < start || trade.time >= start + DAY) return
      accept(contract, trade)
    })
  if (request.kind === 'summary') {
    const volumes: ArchiveSummary['volumes'] = [new Map(), new Map()]
    const contracts = scan((contract, trade) => {
      const target = volumes[Number(trade.time >= boundary)]
      target.set(contract, (target.get(contract) ?? 0) + trade.size)
    })
    return { kind: 'summary', summary: { contracts, volumes } }
  }
  const isSelected = (contract: string, time: number) => request.contracts[Number(time >= boundary)] === contract
  if (request.kind === 'trades') {
    const index = (await buildLocalTradeIndex(async accept => {
      scan((contract, trade) => {
        if (isSelected(contract, trade.time)) accept(trade)
      })
      return true
    }))!
    return { kind: 'trades', index }
  }
  const bars = new Map<number, TradeBar>()
  const { effortPeriod } = request
  const cash = effortPeriod ? [...newYorkCashWindows(start, start + DAY)][0] : undefined
  const effortLevels = new Map<number, EffortLevels>()
  scan((contract, trade) => {
    if (!isSelected(contract, trade.time)) return
    const openTime = alignOpenTime(trade.time, '15s', 'floor')
    const { price, size, time, side } = trade
    if (effortPeriod) {
      const effortOpen = alignOpenTime(time, effortPeriod, 'floor')
      const direction = side === 'Buy' ? 'buy' : side === 'Sell' ? 'sell' : undefined
      addEffort(effortLevels, effortOpen, price, size, direction)
    }
    const bar = bars.get(openTime)
    if (!bar) {
      bars.set(openTime, { openTime, open: price, high: price, low: price, close: price,
        tradeCount: 1, volume: size, quoteVolume: price * size, first: time, last: time })
      return
    }
    if (time < bar.first) { bar.first = time; bar.open = price }
    if (time >= bar.last) { bar.last = time; bar.close = price }
    bar.high = Math.max(bar.high, price)
    bar.low = Math.min(bar.low, price)
    bar.volume += size
    bar.quoteVolume += price * size
    bar.tradeCount++
  })
  const secondBars = [...bars.values()].sort((a, b) => a.openTime - b.openTime).map(({ first: _first, last: _last, ...bar }) => bar)
  const minuteBars = aggregateLocalBars(secondBars, '1m')
  const hours = aggregateLocalBars(minuteBars, '1h')
  return { kind: 'bars', bars: { '15s': secondBars, '1m': minuteBars, '1h': hours, '1d': aggregateLocalBars(hours, '1d') },
    ...(effortPeriod && { effort: {
      levels: packEffort(effortLevels),
      cashBars: cash ? aggregateLocalBars(secondBars.filter(bar => bar.openTime >= cash.open && bar.openTime < cash.close), effortPeriod) : [],
    } }),
  }
}
