import Decimal from 'decimal.js'
import type { SimulationOverlayState } from '../../chart/pro-chart-adapter'
import type { FixedRiskOrderPreview, FixedRiskOrderSettings, PositionSide } from '../../simulation/models'
import { classifyRiskPrice } from '../../simulation/risk-price'
import type { Nt8Account, Nt8Instruction, Nt8Order, Protection } from './trading'

export type RequestOrder = (order: Nt8Instruction) => void
export const activeOrder = (o: Nt8Order) => o.active ?? o.canCancel
export const roundTick = (price: number, tick: number) => new Decimal(price).div(tick).round().mul(tick).toNumber()
export const quoteUnit = (a: Nt8Account) => a.quoteCurrency === 'UsDollar' ? 'USD' : a.quoteCurrency ?? ''
export const closeOrder = (quantity: number): Nt8Instruction => ({ action: 'reduce', quantity, kind: 'market', price: 0 })
export const riskOrder = (prices: Protection): Nt8Instruction => ({ action: 'risk', quantity: 0, kind: 'oco', price: 0, ...prices })
export const cancelOrder = (o: Nt8Order): Nt8Instruction => ({ action: 'cancel', cancel: o.id, quantity: 0, price: 0 })
export const levels = (a: Nt8Account): Protection => ({
  takeProfit: a.orders.find(o => o.active && o.role === 'target')?.price ?? 0,
  stopLoss: a.orders.find(o => o.active && o.role === 'stop')?.price ?? 0,
})
export const estimate = (a: Nt8Account, price: number) => (price - a.average!) * a.position * a.pointValue!
export const positionRevision = (a: Nt8Account) => JSON.stringify([a.id, a.position, a.average, a.openedAt,
  a.orders.filter(activeOrder).map(o => [o.id, o.filled, o.price, o.quantity])])

export function fixedRiskPreview(settings: FixedRiskOrderSettings, basis: number, rawStop: number, tick: number, pointValue: number): FixedRiskOrderPreview {
  const stop = roundTick(rawStop, tick)
  const gap = new Decimal(basis).minus(stop)
  if (!basis || !pointValue || stop <= 0 || gap.isZero()) throw new Error('请选择与入场价不同的有效止损价')
  const loss = gap.abs().mul(pointValue)
  const count = new Decimal(settings.maxLoss).div(loss).floor()
  const target = settings.takeProfitRatio ? roundTick(gap.mul(settings.takeProfitRatio).plus(basis).toNumber(), tick) : null
  const unavailable = count.lt(1) ? '风险金额不足一张' : count.gt(2147483647) ? '张数过大'
    : target !== null && (!Number.isFinite(target) || target <= 0 || target === basis) ? '止盈价无效' : null
  return { side: gap.isPositive() ? 'long' : 'short', quantity: count.toString(), count: count.toString(),
    maxCount: count.toString(), unit: '张', stopLossPrice: String(stop), estimatedLoss: count.mul(loss).toString(),
    takeProfitPrice: target === null ? null : String(target), unavailable,
    estimatedProfit: target === null ? null : count.mul(pointValue).mul(new Decimal(target).minus(basis).abs()).toString() }
}

// Reconstruct only the fills provided by NT8. If history starts mid-position,
// suppress P&L until the first flat or reversal instead of assuming a cost basis.
export function executionRows(a: Nt8Account) {
  const fills = a.executions ?? []
  const signed = (f: typeof fills[number]) => f.action === 'buy' ? f.quantity : -f.quantity
  let net = a.position - fills.reduce((sum, f) => sum + signed(f), 0)
  let average: number | null = net === 0 ? 0 : null
  return fills.map((f, index) => {
    const n = signed(f)
    const closing = n * net < 0
    const closed = closing ? Math.min(Math.abs(net), f.quantity) : 0
    const pnl = !closing || average === null ? null : (f.price - average) * Math.sign(net) * closed * a.pointValue!
    const side: PositionSide = (closing ? net : n) > 0 ? 'long' : 'short'
    const next = net + n
    if (!next) average = 0
    else if (!net || next * net < 0) average = f.price
    else if (!closing && average !== null) average = (average * Math.abs(net) + f.price * f.quantity) / Math.abs(next)
    const label = !net ? '开仓' : !next ? '平仓' : next * net < 0 ? '反手' : closing ? '减仓' : '加仓'
    net = next
    return { ...f, number: index + 1, label, side, net, closed, pnl, costs: f.commission + f.fee }
  })
}

export function nt8Overlays(a: Nt8Account, symbol: string, tick: number, request: RequestOrder): SimulationOverlayState {
  const side: PositionSide = a.position > 0 ? 'long' : 'short'
  const current = levels(a)
  const update = (key: keyof Protection, price: number) => request(riskOrder({ ...current, [key]: roundTick(price, tick) }))
  const preview = (price: number) => classifyRiskPrice(side, a.mark ?? 0, roundTick(price, tick))
  return {
    sessionId: 'nt8-' + a.id + symbol, currentTime: Date.now(),
    limitOrders: a.orders.filter(o => o.active && o.price && o.role !== 'target' && o.role !== 'stop').map(o => ({
      id: o.id, side: o.action === 'buy' ? 'long' : 'short', price: String(o.price), quantity: String(o.quantity - o.filled),
      placedAt: o.time ?? 0, stopLossPrice: o.stopLoss ? String(o.stopLoss) : null, takeProfitPrice: o.takeProfit ? String(o.takeProfit) : null,
      label: (o.role === 'external' ? 'NT8 · ' : '待成交 · ') + (o.type?.includes('Stop') ? '止损' : '限价') +
        (o.action === 'buy' ? '买入' : '卖出') + ' ' + (o.quantity - o.filled) + ' 张',
      onCancel: o.canCancel ? () => request(cancelOrder(o)) : undefined,
    })),
    positions: a.position && a.average ? [{
      side, entryPrice: a.average, openedAt: a.openedAt || undefined, quantity: Math.abs(a.position),
      takeProfitPrice: current.takeProfit || null, stopLossPrice: current.stopLoss || null, liquidationPrice: 0, isolatedMargin: 0,
      unrealizedPnl: String(a.positionPnl ?? (a.mark ? estimate(a, a.mark) : NaN)),
      estimateRiskPnl: price => estimate(a, roundTick(price, tick)), previewEntryRisk: preview,
      onEntryPriceDrag: price => {
        const target = preview(price)
        if (target) update(target === 'take-profit' ? 'takeProfit' : 'stopLoss', price)
      },
      onTakeProfitPriceDrag: price => update('takeProfit', price), onStopLossPriceDrag: price => update('stopLoss', price),
      onCancelTakeProfit: () => update('takeProfit', 0), onCancelStopLoss: () => update('stopLoss', 0),
      onClosePosition: () => request(closeOrder(Math.abs(a.position))),
    }] : [],
    trades: executionRows(a).slice(-100).map(f => ({ timestamp: f.time, price: f.price, number: f.number,
      side: f.pnl === null ? (f.action === 'buy' ? 'long' : 'short') : f.side, realizedPnl: f.pnl })),
  }
}
