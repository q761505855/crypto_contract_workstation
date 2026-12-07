import { normalizeSimulationStatePrices, type SimulationState } from '../simulation/models'
import type { IDBPTransaction, StoreNames } from 'idb'
import { openWorkstationDatabase, type WorkstationDatabase } from './market-data-store'

export interface SimulationStateStore {
  save(state: SimulationState): Promise<void>
  load(sessionId: string): Promise<SimulationState | undefined>
}

const MIN_TIME = Number.MIN_SAFE_INTEGER
const MAX_TIME = Number.MAX_SAFE_INTEGER

export function simulationSessionRange(sessionId: string): IDBKeyRange {
  return IDBKeyRange.bound(
    [sessionId, MIN_TIME],
    [sessionId, MAX_TIME],
  )
}

export const REPLAY_STORES = ['replaySessions', 'simulationStates', 'simulationTrades', 'simulationLedger'] as const

type ReplayTransaction<Mode extends 'readonly' | 'readwrite', Stores extends readonly StoreNames<WorkstationDatabase>[]> =
  Pick<IDBPTransaction<WorkstationDatabase, Stores, Mode>, 'objectStore'>

export async function readSimulationState(transaction: ReplayTransaction<'readonly' | 'readwrite', typeof REPLAY_STORES>, sessionId: string): Promise<SimulationState | undefined> {
  const state = await transaction.objectStore('simulationStates').get(sessionId)
  if (state === undefined) return undefined
  const range = simulationSessionRange(sessionId)
  const [trades, ledger] = await Promise.all([
    transaction.objectStore('simulationTrades').index('by-session-time').getAll(range),
    transaction.objectStore('simulationLedger').index('by-session-time').getAll(range),
  ])
  const ordered = <Row extends { _sequence?: number; timestamp: number }>(rows: Row[]) => rows
    .sort((left, right) => (left._sequence ?? left.timestamp) - (right._sequence ?? right.timestamp))
    .map(({ _sequence: _ignored, ...row }) => row)
  return normalizeSimulationStatePrices({ ...state, trades: ordered(trades), ledger: ordered(ledger) })
}

export async function replaceSimulationState<Stores extends readonly StoreNames<WorkstationDatabase>[]>(transaction: ReplayTransaction<'readwrite', Stores>, sessionId: string, state?: SimulationState): Promise<void> {
  const range = simulationSessionRange(sessionId)
  const trades = transaction.objectStore('simulationTrades')
  const ledger = transaction.objectStore('simulationLedger')
  await Promise.all([
    trades.index('by-session-time').getAllKeys(range).then(keys => Promise.all(keys.map(key => trades.delete(key)))),
    ledger.index('by-session-time').getAllKeys(range).then(keys => Promise.all(keys.map(key => ledger.delete(key)))),
  ])
  const states = transaction.objectStore('simulationStates')
  if (state === undefined) {
    await states.delete(sessionId)
    return
  }
  await Promise.all([
    states.put({ ...state, trades: [], ledger: [] }),
    ...state.trades.map((trade, index) => trades.put({ ...trade, _sequence: index })),
    ...state.ledger.map((entry, index) => ledger.put({ ...entry, _sequence: index })),
  ])
}

export class IndexedDbSimulationStateStore
  implements SimulationStateStore
{
  constructor(private readonly databaseName?: string) {}

  async save(state: SimulationState): Promise<void> {
    const database = await openWorkstationDatabase(this.databaseName)
    const transaction = database.transaction(REPLAY_STORES, 'readwrite')
    // Check in the same transaction as the write so a late autosave cannot leave orphan rows.
    if (await transaction.objectStore('replaySessions').getKey(state.sessionId) === undefined) {
      await transaction.done
      return
    }
    await Promise.all([
      replaceSimulationState(transaction, state.sessionId, state), transaction.done,
    ])
  }

  async load(sessionId: string): Promise<SimulationState | undefined> {
    const database = await openWorkstationDatabase(this.databaseName)
    const transaction = database.transaction(REPLAY_STORES)
    const [state] = await Promise.all([readSimulationState(transaction, sessionId), transaction.done])
    return state
  }
}
