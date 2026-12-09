import Decimal from 'decimal.js'
import type { PositionSide, SimulationLedgerEntry, SimulationTrade } from './models'

export function closedPositionPnl(trades: readonly SimulationTrade[]): Decimal[] {
  const active = new Map<PositionSide, { quantity: Decimal; netPnl: Decimal }>()
  const outcomes: Decimal[] = []

  for (const trade of trades) {
    const { action, positionSide } = trade
    const quantity = new Decimal(trade.quantity)
    const netPnl = new Decimal(trade.realizedPnl).minus(trade.fee).minus(trade.liquidationFee)
    if (action === 'open') {
      active.set(positionSide, { quantity, netPnl })
      continue
    }

    const position = active.get(positionSide)
    if (position === undefined) continue
    position.netPnl = position.netPnl.plus(netPnl)
    position.quantity = action === 'add' ? position.quantity.plus(quantity) : position.quantity.minus(quantity)
    if (position.quantity.gt(0)) continue

    active.delete(positionSide)
    if (position.quantity.isZero()) outcomes.push(position.netPnl)
  }
  return outcomes
}

export function summarizePositionPnl(outcomes: readonly Decimal[]) {
  let winTotal = new Decimal(0)
  let lossTotal = new Decimal(0)
  let largestWin: Decimal | null = null
  let largestLoss: Decimal | null = null
  let wins = 0
  let losses = 0
  let breakevens = 0
  for (const pnl of outcomes) {
    if (pnl.gt(0)) {
      wins += 1
      winTotal = winTotal.plus(pnl)
      largestWin = Decimal.max(largestWin ?? pnl, pnl)
    } else if (pnl.lt(0)) {
      losses += 1
      lossTotal = lossTotal.plus(pnl)
      largestLoss = Decimal.min(largestLoss ?? pnl, pnl)
    } else {
      breakevens += 1
    }
  }

  const averageWin = wins ? winTotal.div(wins) : null
  const averageLoss = losses ? lossTotal.div(losses) : null
  return {
    completed: wins + losses + breakevens,
    wins,
    losses,
    breakevens,
    winRate: wins + losses ? new Decimal(wins).div(wins + losses).toString() : null,
    payoffRatio: averageWin && averageLoss ? averageWin.div(averageLoss.abs()).toString() : null,
    profitFactor: losses ? winTotal.div(lossTotal.abs()).toString() : wins ? 'Infinity' : null,
    averageWin: averageWin?.toString() ?? null,
    averageLoss: averageLoss?.toString() ?? null,
    largestWin: largestWin?.toString() ?? null,
    largestLoss: largestLoss?.toString() ?? null,
  }
}

export function summarizeClosedPositions(trades: readonly SimulationTrade[]) {
  return { ...summarizePositionPnl(closedPositionPnl(trades)), liquidations: trades.filter(trade => trade.action === 'liquidation').length }
}

export interface BalancePoint {
  timestamp: number | null
  balance: string
  drawdown: string
}

export function buildBalanceCurve(initialBalance: string, ledger: readonly SimulationLedgerEntry[]) {
  const points: BalancePoint[] = [{ timestamp: ledger[0]?.timestamp ?? null, balance: initialBalance, drawdown: '0' }]
  let peak = new Decimal(initialBalance)
  let maxDrawdown = new Decimal(0)
  let previous = peak
  let balanceAdjustments = new Decimal(0)

  for (const [index, entry] of ledger.entries()) {
    // An execution can post P&L and costs separately. Plot its final balance once.
    if (entry.tradeId !== null && entry.tradeId === ledger[index + 1]?.tradeId) continue
    const balance = new Decimal(entry.balanceAfter)
    if (entry.type === 'balance_adjustment') balanceAdjustments = balanceAdjustments.plus(entry.amount)
    if (balance.eq(previous)) continue

    const tradingBalance = balance.minus(balanceAdjustments)
    peak = Decimal.max(peak, tradingBalance)
    const drawdown = tradingBalance.minus(peak).div(peak)
    maxDrawdown = Decimal.max(maxDrawdown, drawdown.negated())
    points.push({ timestamp: entry.timestamp, balance: balance.toString(), drawdown: drawdown.toString() })
    previous = balance
  }

  return { points, maxDrawdown: maxDrawdown.toString() }
}
