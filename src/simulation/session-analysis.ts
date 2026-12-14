import Decimal from 'decimal.js'
import type { ReplaySession } from '../replay/models'
import type { SimulationState } from './models'
import { closedPositions, summarizePositionPnl, type BalancePoint } from './review-statistics'

export const SESSION_ANALYSIS_BASE = 10_000
const UTC_DAY = 86_400_000

interface BalanceChange { timestamp: number; amount: Decimal }
interface DayRange { first: number; last: number }

interface SessionData {
  changes: BalanceChange[]
  days: DayRange
  outcomes: Decimal[]
  openingExposure: Decimal[]
  fills: number
}

function summarizeSession(session: ReplaySession, state: SimulationState): SessionData | undefined {
  const initial = new Decimal(state.account.initialBalance)
  if (!initial.gt(0) || !state.ledger.some(entry => entry.type !== 'initial_balance' && entry.type !== 'balance_adjustment')) return
  const scale = (amount: Decimal) => amount.mul(SESSION_ANALYSIS_BASE).div(initial)
  const openings = new Map(state.trades.filter(trade => trade.action === 'open').map(trade => [trade.tradeId, trade]))
  const changes: BalanceChange[] = []
  const openingExposure: Decimal[] = []
  let wallet = initial
  let lastPostingTime = session.startTime

  for (const [index, entry] of state.ledger.entries()) {
    // Settlements may be posted ahead of an exit whose candle timestamp is earlier.
    lastPostingTime = Math.max(lastPostingTime, entry.timestamp)
    const opening = entry.tradeId === null ? undefined : openings.get(entry.tradeId)
    if (opening) {
      if (wallet.gt(0)) openingExposure.push(new Decimal(opening.notional).div(wallet))
      openings.delete(opening.tradeId)
    }
    // Plot the net wallet change once for a fill that posts P&L and fees separately.
    if (entry.tradeId !== null && entry.tradeId === state.ledger[index + 1]?.tradeId) continue
    const nextWallet = new Decimal(entry.balanceAfter)
    if (entry.type !== 'initial_balance' && entry.type !== 'balance_adjustment' && !nextWallet.eq(wallet)) {
      changes.push({ timestamp: lastPostingTime, amount: scale(nextWallet.minus(wallet)) })
    }
    wallet = nextWallet
  }

  return {
    changes, openingExposure, fills: state.trades.length,
    outcomes: closedPositions(state.trades).map(position => scale(position.netPnl)),
    days: { first: Math.floor(session.startTime / UTC_DAY), last: Math.floor(Math.max(session.currentTime, lastPostingTime) / UTC_DAY) },
  }
}

function dailySharpe(changes: readonly BalanceChange[], ranges: readonly DayRange[], weight: number) {
  let days = 0
  let lastDay = -Infinity
  for (const range of [...ranges].sort((left, right) => left.first - right.first)) {
    days += Math.max(0, range.last - Math.max(range.first, lastDay + 1) + 1)
    lastDay = Math.max(lastDay, range.last)
  }
  const dailyPnl = new Map<number, Decimal>()
  for (const change of changes) {
    const day = Math.floor(change.timestamp / UTC_DAY)
    dailyPnl.set(day, (dailyPnl.get(day) ?? new Decimal(0)).plus(change.amount))
  }
  let balance = new Decimal(SESSION_ANALYSIS_BASE).mul(weight)
  const returns: Decimal[] = []
  for (const [day, pnl] of dailyPnl) {
    if (balance.lte(0)) return { sharpe: null, days }
    if (!pnl.isZero()) returns.push(pnl.div(balance))
    balance = balance.plus(pnl)
    if (balance.lte(0) && day < lastDay) return { sharpe: null, days }
  }
  if (days < 2 || !returns.length || (returns.length === days && returns.every(value => value.eq(returns[0])))) {
    return { sharpe: null, days }
  }
  // Covered days with no change are zero-return samples, even without a ledger row.
  const mean = returns.reduce((sum, value) => sum.plus(value), new Decimal(0)).div(days)
  const squares = returns.reduce((sum, value) => sum.plus(value.minus(mean).pow(2)), mean.pow(2).mul(days - returns.length))
  const sharpe = mean.div(squares.div(days - 1).sqrt()).mul(Math.sqrt(365))
  return { sharpe: sharpe.toString(), days }
}

function analyze(data: readonly SessionData[], start: number) {
  const weight = data.length
  const changes = data.flatMap(session => session.changes).sort((left, right) => left.timestamp - right.timestamp)
  const points: BalancePoint[] = [{ timestamp: start, balance: String(SESSION_ANALYSIS_BASE), drawdown: '0' }]
  let balance = new Decimal(SESSION_ANALYSIS_BASE).mul(weight)
  let peak = balance
  let maxDrawdown = new Decimal(0)

  for (const [index, change] of changes.entries()) {
    balance = balance.plus(change.amount)
    // Simultaneous postings in a combined book have no cross-session execution order.
    if (weight > 1 && change.timestamp === changes[index + 1]?.timestamp) continue
    peak = Decimal.max(peak, balance)
    const drawdown = balance.minus(peak).div(peak)
    maxDrawdown = Decimal.max(maxDrawdown, drawdown.negated())
    points.push({ timestamp: change.timestamp, balance: balance.div(weight).toString(), drawdown: drawdown.toString() })
  }

  const exposures = data.flatMap(session => session.openingExposure)
  return {
    ...summarizePositionPnl(data.flatMap(session => session.outcomes)),
    ...dailySharpe(changes, data.map(session => session.days), weight),
    fills: data.reduce((total, session) => total + session.fills, 0),
    meanOpeningExposure: exposures.length ? exposures.reduce((sum, value) => sum.plus(value), new Decimal(0)).div(exposures.length).toString() : null,
    openingSamples: exposures.length,
    returnRate: balance.div(weight * SESSION_ANALYSIS_BASE).minus(1).toString(),
    maxDrawdown: maxDrawdown.toString(),
    points,
  }
}

export type SessionAnalysisMetrics = ReturnType<typeof analyze>

export function analyzeReplaySessions(inputs: readonly { session: ReplaySession; state?: SimulationState }[]) {
  const included: SessionData[] = []
  let firstStart = Infinity
  const sessions = inputs.map(({ session, state }) => {
    if (!state?.trades.length) {
      return { id: session.id, status: session.hasTrades ? 'missing' as const : 'empty' as const }
    }
    const data = summarizeSession(session, state)
    if (!data) return { id: session.id, status: 'missing' as const }
    included.push(data)
    firstStart = Math.min(firstStart, session.startTime)
    return { id: session.id, status: 'included' as const, metrics: analyze([data], session.startTime) }
  })
  const combined = included.length === 1 ? sessions.find(session => session.status === 'included')?.metrics
    : included.length ? analyze(included, firstStart) : undefined
  return { sessions, combined, count: included.length }
}
