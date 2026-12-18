import { describe, expect, it, vi } from 'vitest'
import type { Nt8Account, Nt8Fill } from './trading'
import { executionRows, fixedRiskPreview, nt8Overlays, positionRevision } from './positions'

const account: Nt8Account = {
  name: 'Sim101', id: 'a', kind: 'sim', ticket: 'first', currency: 'UsDollar', connection: 'test',
  enabled: true, position: 2, average: 100, mark: 101, pointValue: 20, positionPnl: 40,
  balance: 5000, equity: 5040, realized: 0, unrealized: 40, openingEquity: null,
  orders: [
    { id: 'one', role: 'stop', active: true, action: 'sell', quantity: 2, filled: 0, price: 98, state: 'Accepted', canCancel: false },
    { id: 'two', role: 'target', active: true, action: 'sell', quantity: 2, filled: 0, price: 110, state: 'Working', canCancel: false },
  ],
}
function fill(price: number, qty: number): Nt8Fill {
  return { time: 1, action: qty > 0 ? 'buy' : 'sell', quantity: Math.abs(qty), price, commission: 1, fee: 0, role: 'external' }
}

describe('NT8 management', () => {
  it('retains the other OCO price when dragging or cancelling one leg and rounds to the tick', () => {
    const request = vi.fn()
    const state = nt8Overlays(account, 'NQ 03-27', .25, request)
    expect(state.limitOrders).toHaveLength(0)
    const p = state.positions[0]
    expect(p.estimateRiskPnl(98)).toBe(-80)
    p.onStopLossPriceDrag!(99.17)
    expect(request).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'risk', stopLoss: 99.25, takeProfit: 110 }))
    p.onCancelTakeProfit!()
    expect(request).toHaveBeenLastCalledWith(expect.objectContaining({ stopLoss: 98, takeProfit: 0 }))
    p.onClosePosition!()
    expect(request).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'reduce', quantity: 2 }))
  })

  it('uses the short direction and guards a confirmation against changed size or exits', () => {
    const request = vi.fn()
    const short = { ...account, position: -2, orders: [] }
    const p = nt8Overlays(short, 'MNQ 03-27', .25, request).positions[0]
    p.onEntryPriceDrag!(103)
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ stopLoss: 103, takeProfit: 0 }))
    expect(positionRevision(short)).not.toBe(positionRevision(account))
    expect(positionRevision(account)).not.toBe(positionRevision({ ...account, orders: [] }))
    expect(positionRevision(account)).toBe(positionRevision({ ...account, ticket: 'new', mark: 105 }))
  })

  it('sizes a fixed-risk order in integer contracts and checks a small budget', () => {
    const settings = { maxLoss: '101', takeProfitRatio: '2' }
    expect(fixedRiskPreview(settings, 100, 97.51, .25, 20)).toMatchObject({
      count: '2', stopLossPrice: '97.5', takeProfitPrice: '105', estimatedLoss: '100', side: 'long',
    })
    expect(fixedRiskPreview(settings, 100, 106, .25, 20).unavailable).toBeTruthy()
    expect(fixedRiskPreview(settings, 100, 102, .25, 2)).toMatchObject({ side: 'short', takeProfitPrice: '96', count: '25' })
  })

  it('accounts for partial closes, reversals and a missing entry without inventing P&L', () => {
    const executions = [fill(100, 1), fill(102, 1), fill(103, -1), fill(99, -2), fill(98, 1)]
    expect(executionRows({ ...account, position: 0, executions }).map(f => f.pnl)).toEqual([null, null, 40, -40, 20])
    expect(executionRows({ ...account, position: 0, executions: executions.slice(2) }).map(f => f.pnl)).toEqual([null, null, 20])
  })
})
