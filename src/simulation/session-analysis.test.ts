import { expect, it } from 'vitest'
import { DEFAULT_SYMBOL } from '../chart/chart-config'
import type { MarketCandle } from '../market-data/models'
import { DEFAULT_TRADING_CONFIG, type ReplaySession } from '../replay/models'
import { analyzeReplaySessions } from './session-analysis'
import { SimulationEngine } from './simulation-engine'

const day = 86_400_000

function replay(id: string, initialBalance: string, startTime = 0, currentTime = 2 * day): ReplaySession {
  return {
    id, schemaVersion: 2, symbol: DEFAULT_SYMBOL, period: { text: '1m', multiplier: 1, timespan: 'minute' },
    startTime, endTime: currentTime + day, currentTime, currentIndex: 0, candleCount: 1, speed: 1, status: 'paused',
    createdAt: 0, updatedAt: 0, active: false, hasTrades: true,
    tradingConfig: { ...DEFAULT_TRADING_CONFIG, initialBalance, feeRate: '0', slippageRate: '0' },
  }
}

function candle(openTime: number, price: string): MarketCandle {
  return { symbol: DEFAULT_SYMBOL.ticker, timeframe: '1m', openTime, closeTime: openTime + 59_999,
    open: price, high: price, low: price, close: price, volume: '1', quoteVolume: price, tradeCount: 1,
    isClosed: true, source: 'binance' }
}

it('scales trades to equal starting capital, merges overlapping dates and excludes manual transfers', () => {
  const first = replay('first', '1000')
  const second = replay('second', '4000', 0, day)
  const a = SimulationEngine.create(first)
  const b = SimulationEngine.create(second)
  a.open('long', { quantity: '5' }, candle(0, '100'))
  a.closeAll('long', candle(60_000, '120'))
  a.setWalletBalance('1500', day)
  a.open('short', { quantity: '3' }, candle(day, '100'))
  a.closeAll('short', candle(2 * day, '120'))
  b.open('long', { quantity: '20' }, candle(0, '100'))
  b.closeAll('long', candle(60_000, '90'))
  b.open('short', { quantity: '20' }, candle(day, '100'))
  b.closeAll('short', candle(day + 60_000, '80'))

  const report = analyzeReplaySessions([{ session: first, state: a.snapshot() }, { session: second, state: b.snapshot() }])
  expect(report.count).toBe(2)
  expect(report.sessions.map(row => row.metrics?.returnRate)).toEqual(['0.04', '0.05'])
  expect(report.sessions[0].metrics?.meanOpeningExposure).toBe('0.35')
  const combined = report.combined!
  expect(combined).toMatchObject({ returnRate: '0.045', winRate: '0.5', completed: 4, wins: 2, losses: 2, days: 3 })
  expect(Number(combined.profitFactor)).toBeCloseTo(2000 / 1100)
  expect(Number(combined.payoffRatio)).toBeCloseTo(1000 / 550)
  expect(Number(combined.maxDrawdown)).toBeCloseTo(300 / 10750)
  expect(combined.points.map(point => point.balance)).toEqual(['10000', '10250', '10750', '10450'])
  const returns = [250 / 10000, 500 / 10250, -300 / 10750]
  const mean = returns.reduce((total, value) => total + value, 0) / 3
  const deviation = Math.sqrt(returns.reduce((sum, value) => sum + (value - mean) ** 2, 0) / 2)
  expect(Number(combined.sharpe)).toBeCloseTo(mean / deviation * Math.sqrt(365))
})

it('keeps covered quiet days, skips gaps between replays and flags missing or empty records', () => {
  const first = replay('first', '1000', 0, day)
  const second = replay('second', '1000', 7 * day, 7 * day)
  const a = SimulationEngine.create(first)
  const b = SimulationEngine.create(second)
  a.open('long', { quantity: '2' }, candle(0, '100'))
  a.closeAll('long', candle(60_000, '120'))
  b.open('long', { quantity: '2' }, candle(7 * day, '100'))
  const secondState = b.snapshot()
  const result = analyzeReplaySessions([
    { session: first, state: a.snapshot() }, { session: second, state: secondState },
    { session: replay('missing', '1000') }, { session: { ...replay('empty', '1000'), hasTrades: false } },
  ])
  expect(result.sessions.map(row => row.status)).toEqual(['included', 'included', 'missing', 'empty'])
  expect(result.combined).toMatchObject({ completed: 1, profitFactor: 'Infinity', payoffRatio: null, returnRate: '0.02', days: 3 })
  expect(Number(result.combined?.sharpe)).toBeCloseTo(Math.sqrt(365 / 3))
  expect(result.sessions[1].metrics).toMatchObject({ completed: 0, winRate: null, profitFactor: null, sharpe: null })
  expect(analyzeReplaySessions([{ session: second, state: { ...secondState, ledger: [] } }]).combined).toBeUndefined()
})

it('posts execution fees once, includes financing in the curve and leaves single-day Sharpe blank', () => {
  const session = replay('fees', '1000', 0, 60_000)
  session.tradingConfig.feeRate = '0.01'
  const engine = SimulationEngine.create(session)
  engine.open('long', { quantity: '2' }, candle(0, '100'))
  engine.reduce('long', '1', candle(60_000, '130'))
  engine.closeAll('long', candle(60_000, '80'))
  const state = engine.snapshot()
  state.ledger.push({ entryId: 'swap', sessionId: session.id, timestamp: 60_000, type: 'swap', tradeId: null,
    amount: '-1', balanceAfter: '1004.9' })
  const metrics = analyzeReplaySessions([{ session, state }]).combined!
  expect(metrics).toMatchObject({ completed: 1, averageWin: '59', profitFactor: 'Infinity', returnRate: '0.0049', days: 1, sharpe: null })
  expect(metrics.points.map(point => point.balance)).toEqual(['10000', '9980', '10267', '10059', '10049'])
})
