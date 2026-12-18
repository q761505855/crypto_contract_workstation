import { readDatabentoTrades } from './dbn'
import { cmeTradingBounds } from './trading-day'
import { BYBIT_DAY_MS as DAY } from '../bybit/trades'
import { aggregateFuturesDay, type ArchiveBarPeriod, type BarResult } from '../futures-bars'
import { buildLocalTradeIndex, type LocalTradeIndex } from '../okx/local-trade-index'

export interface ArchiveTask {
  file: File
  product: string
  day: string
}

export interface ArchiveSummary {
  contracts: string[]
  volumes: [Map<string, number>, Map<string, number>]
}

type ArchiveContracts = [string | undefined, string | undefined]
export type ArchiveRead = { kind: 'summary' } | { kind: 'trades'; contracts: ArchiveContracts } |
  { kind: 'bars'; contracts: ArchiveContracts; effortPeriod?: ArchiveBarPeriod }
export type ArchiveResult = { kind: 'summary'; summary: ArchiveSummary } |
  BarResult | { kind: 'trades'; index: LocalTradeIndex }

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
  return aggregateFuturesDay(start, request.effortPeriod, accept => {
    scan((contract, trade) => {
      if (isSelected(contract, trade.time)) accept(trade)
    })
  })
}
