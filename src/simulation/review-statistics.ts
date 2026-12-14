import Decimal from 'decimal.js'
import type { PositionSide, SimulationLedgerEntry, SimulationTrade } from './models'

const MICRO_SCALP_LIMIT_MS = 10_000

export function closedPositions(trades: readonly SimulationTrade[]) {
  const active = new Map<PositionSide, { quantity: Decimal; netPnl: Decimal; openedAt: number }>()
  const outcomes: { netPnl: Decimal; closeTradeId: string; holdingMs: number }[] = []

  for (const trade of trades) {
    const { action, positionSide } = trade
    const quantity = new Decimal(trade.quantity)
    const netPnl = new Decimal(trade.realizedPnl).minus(trade.fee).minus(trade.liquidationFee)
    if (action === 'open') {
      active.set(positionSide, { quantity, netPnl, openedAt: trade.timestamp })
      continue
    }

    const position = active.get(positionSide)
    if (position === undefined) continue
    position.netPnl = position.netPnl.plus(netPnl)
    position.quantity = action === 'add' ? position.quantity.plus(quantity) : position.quantity.minus(quantity)
    if (position.quantity.gt(0)) continue

    active.delete(positionSide)
    if (position.quantity.isZero()) {
      outcomes.push({ netPnl: position.netPnl, closeTradeId: trade.tradeId, holdingMs: trade.timestamp - position.openedAt })
    }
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
    totalProfit: winTotal.toString(),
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
  const positions = closedPositions(trades)
  const summary = summarizePositionPnl(positions.map(position => position.netPnl))
  const microScalpDurations = new Map<string, number>()
  let microScalpProfit = new Decimal(0)
  for (const { netPnl, closeTradeId, holdingMs } of positions) {
    if (netPnl.gt(0) && holdingMs >= 0 && holdingMs < MICRO_SCALP_LIMIT_MS) {
      microScalpDurations.set(closeTradeId, holdingMs)
      microScalpProfit = microScalpProfit.plus(netPnl)
    }
  }
  return {
    ...summary,
    microScalpDurations,
    microScalpProfit: microScalpProfit.toString(),
    microScalpProfitShare: summary.wins ? microScalpProfit.div(summary.totalProfit).toString() : null,
    liquidations: trades.filter(trade => trade.action === 'liquidation').length,
  }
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
