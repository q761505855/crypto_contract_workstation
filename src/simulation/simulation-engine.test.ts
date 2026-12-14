import { describe, expect, it } from 'vitest'
import Decimal from 'decimal.js'
import { DEFAULT_SYMBOL, SUPPORTED_PERIODS } from '../chart/chart-config'
import type { MarketCandle } from '../market-data/models'
import type { ReplaySession, ReplayTradingConfig } from '../replay/models'
import { SimulationEngine } from './simulation-engine'
import { normalizeSimulationStatePrices, type LegacySimulationState } from './models'
import type { CTraderTradingTerms } from './ctrader-trading'
import { cmeContractMultiplier, defaultCmeFeePerContractSide } from './cme-fees'
import { estimateRiskPnl } from './risk-price'

const ZERO_FEE_CONFIG: ReplayTradingConfig = {
  initialBalance: '10000',
  leverage: 10,
  feeRate: '0',
  slippageRate: '0',
  maintenanceMarginRate: '0.01',
  liquidationFeeRate: '0',
}

function session(
  config: ReplayTradingConfig = ZERO_FEE_CONFIG,
): ReplaySession {
  return {
    schemaVersion: 2,
    id: 'session-1',
    symbol: DEFAULT_SYMBOL,
    period: SUPPORTED_PERIODS[0],
    startTime: 0,
    endTime: 600_000,
    currentTime: 0,
    currentIndex: 0,
    candleCount: 11,
    speed: 1,
    status: 'paused',
    hasTrades: false,
    active: true,
    tradingConfig: config,
    createdAt: 0,
    updatedAt: 0,
  }
}

function candle(
  openTime: number,
  values: {
    open?: string
    high?: string
    low?: string
    close?: string
  } = {},
): MarketCandle {
  const open = values.open ?? values.close ?? '100'
  const close = values.close ?? open
  return {
    symbol: 'BTCUSDT',
    timeframe: '1m',
    openTime,
    closeTime: openTime + 59_999,
    open,
    high: values.high ?? DecimalMax(open, close),
    low: values.low ?? DecimalMin(open, close),
    close,
    volume: '10',
    quoteVolume: '1000',
    tradeCount: 1,
    isClosed: true,
    source: 'binance',
  }
}

function DecimalMax(left: string, right: string): string {
  return Math.max(Number(left), Number(right)).toString()
}

function DecimalMin(left: string, right: string): string {
  return Math.min(Number(left), Number(right)).toString()
}

const icMarketsTerms: CTraderTradingTerms = {
  accountCurrency: 'USD', quoteCurrency: 'USD', quoteToUsd: '1', usdToAccount: '1',
  lotSize: '100', minQuantity: '1', quantityStep: '1', maxQuantity: '1000',
  accountLeverage: 500, leverageTiers: [{ upToUsd: '1000', leverage: 100 }, { upToUsd: '10000', leverage: 50 }],
  marginMode: 'max', stopOutRate: '0.5', stopOutMode: 'smart', stopOutOrder: 'margin',
  commission: { type: 1, rate: '30', minimumUsd: '0', minimumQuote: '0' },
  canShort: true, tradingMode: 0, pnlConversionFeeRate: '0',
}
const IC_MARKETS_CONFIG = { ...ZERO_FEE_CONFIG, maintenanceMarginRate: '0', leverage: 100, ctrader: icMarketsTerms }

describe('limit orders', () => {
  it('waits for newly revealed prices, fills a gap at a better price without slippage, and records the execution', () => {
    const replay = session({ ...ZERO_FEE_CONFIG, slippageRate: '0.02' })
    const engine = SimulationEngine.create(replay)
    expect(() => engine.placeLimitOrder('long', { quantity: '2' }, 101, candle(0))).toThrow('买入限价')
    engine.placeLimitOrder('long', { quantity: '2' }, 98, candle(0, { low: '96' }))
    expect(engine.snapshot()).toMatchObject({
      pendingLimitOrders: [{ side: 'long', price: '98', quantity: '2', placedAt: 59_999 }], positions: [], trades: [],
    })
    expect(engine.snapshot().account.usedMargin).toBe('0')
    const restored = SimulationEngine.restore(engine.snapshot(), replay)
    restored.processCandle(candle(0, { low: '96' }))
    restored.processCandle(candle(60_000, { low: '99' }))
    expect(restored.snapshot().pendingLimitOrders).toHaveLength(1)
    restored.processCandle(candle(120_000, { open: '97', close: '99', low: '96' }))
    expect(restored.snapshot()).toMatchObject({
      pendingLimitOrders: [], positions: [{ entryPrice: '97', lastPrice: '99' }],
      trades: [{ reason: 'limit', action: 'open', price: '97', slippage: '0' }],
    })
  })

  it('sizes the short at its selected entry, attaches protection only on fill and honors the next same-time tick', () => {
    const engine = SimulationEngine.create(session({ ...ZERO_FEE_CONFIG, slippageRate: '0.02' }))
    const settings = { maxLoss: '12', takeProfitRatio: '2' }
    const entry = engine.limitEntry(105, '100')
    expect(engine.previewFixedRiskOrder(settings, 110, '100', entry)).toMatchObject({
      side: 'short', count: '2', estimatedLoss: '10', stopLossPrice: '110', takeProfitPrice: '95',
    })
    const tick = (price: string) => ({ ...candle(0, { close: price }), closeTime: 0 })
    expect(() => engine.placeFixedRiskLimitOrder(entry, settings, 103, tick('100'))).toThrow('空单止损')
    engine.placeFixedRiskLimitOrder(entry, settings, 110, tick('100'))
    expect(engine.snapshot().positions).toEqual([])
    engine.processCandle(tick('106'), true)
    expect(engine.snapshot().positions[0]).toMatchObject({ entryPrice: '106', takeProfitPrice: '95', stopLossPrice: '110' })
    expect(engine.processCandle(tick('110'), true).exitAction).toBe('stop_loss')
  })

  it('executes a known same-bar stop and ignores a favorable extreme that may precede an intrabar entry', () => {
    const engine = SimulationEngine.create(session())
    const entry = engine.limitEntry(98, '100')
    const settings = { maxLoss: '3', takeProfitRatio: '2' }
    engine.placeFixedRiskLimitOrder(entry, settings, 95, candle(0))
    expect(engine.processCandle(candle(60_000, { high: '109', low: '97', close: '99' })).exitAction).toBeNull()
    expect(engine.snapshot().positions[0]).toMatchObject({ entryPrice: '98', stopLossPrice: '95', takeProfitPrice: '104' })
    engine.placeFixedRiskLimitOrder(engine.limitEntry(97, '99'), settings, 94, candle(60_000, { close: '99' }))
    const result = engine.processCandle(candle(120_000, { open: '99', high: '100', low: '93', close: '96' }))
    expect(result.exitAction).toBe('stop_loss')
    expect(engine.snapshot().trades.slice(-2)).toMatchObject([{ reason: 'limit', price: '97' }, { reason: 'stop_loss', price: '94' }])
  })

  it('rechecks funding on touch and never fills a canceled order', () => {
    const engine = SimulationEngine.create(session())
    engine.placeLimitOrder('long', { quantity: '2' }, 99, candle(0))
    engine.placeLimitOrder('short', { quantity: '2' }, 101, candle(0))
    engine.cancelLimitOrder(engine.snapshot().pendingLimitOrders![1].id)
    engine.setWalletBalance('1', 60_000)
    const result = engine.processCandle(candle(60_000, { low: '98', high: '102' }))
    expect(result.limitRejection).toContain('可用余额不足')
    expect(engine.snapshot()).toMatchObject({ pendingLimitOrders: [], trades: [], positions: [] })
  })
})

describe('fixed-risk orders', () => {
  it('rounds NQ contracts down after accounting for the multiplier, slippage and both trade fees', () => {
    const terms = { ...ZERO_FEE_CONFIG, slippageRate: '0.01', cmeFeePerContractSide: '2.87', cmeContractMultiplier: 20 }
    const replay: ReplaySession = { ...session(terms), marketSource: 'databento-cme',
      symbol: { ticker: 'NQ.FUT', exchange: 'CME', type: 'FUTURES', pricePrecision: 2, volumePrecision: 0 } }
    const engine = SimulationEngine.create(replay)
    const settings = { maxLoss: '100', takeProfitRatio: '1.5' }
    expect(engine.previewFixedRiskOrder(settings, 99, '100')).toMatchObject({
      side: 'long', count: '2', unit: '张', quantity: '2', maxCount: '48', stopLossPrice: '99',
      estimatedLoss: '91.48', takeProfitPrice: '104', estimatedProfit: '108.52', unavailable: null,
    })
    engine.openFixedRiskOrder(settings, 99, candle(0))
    expect(engine.snapshot().positions[0]).toMatchObject({
      quantity: '2', entryPrice: '101', stopLossPrice: '99', stopLossActiveAfterTime: 0,
      takeProfitPrice: '104', takeProfitActiveAfterTime: 0,
    })
    const restored = SimulationEngine.restore(engine.snapshot(), replay)
    expect(restored.processCandle(candle(60_000, { open: '100', close: '99' })).exitAction).toBe('stop_loss')
    expect(restored.snapshot().account.walletBalance).toBe('9908.52')
  })

  it('adds to an OKX short within its remaining tier and replaces the stop while retaining the existing take-profit', () => {
    const engine = SimulationEngine.create(session({ ...ZERO_FEE_CONFIG, okx: {
      accountCurrency: 'USDT', contractValue: '0.1', contractStep: '0.25', minContracts: '0.25',
      maxOrderContracts: '4', tickSize: '0.1', maxLeverage: 10,
      tiers: [{ maxContracts: '6', maxLeverage: 10, maintenanceMarginRate: '0.01' }],
    } }))
    const settings = { maxLoss: '100', takeProfitRatio: '2' }
    engine.openFixedRiskOrder(settings, 101.03, candle(0))
    expect(engine.snapshot().positions[0]).toMatchObject({ side: 'short', quantity: '0.4', takeProfitPrice: '98', stopLossPrice: '101' })
    const add = { ...settings, takeProfitRatio: null }
    expect(engine.previewFixedRiskOrder(add, 101.54, '100')).toMatchObject({
      side: 'short', count: '2', maxCount: '2', estimatedLoss: '0.3', stopLossPrice: '101.5',
    })
    expect(engine.openFixedRiskOrder(add, 101.54, candle(60_000))).toMatchObject({ action: 'add', quantity: '0.2' })
    expect(engine.snapshot().positions[0]).toMatchObject({
      quantity: '0.6', takeProfitPrice: '98', takeProfitActiveAfterTime: 0,
      stopLossPrice: '101.5', stopLossActiveAfterTime: 60_000,
    })
    expect(engine.previewFixedRiskOrder(add, 101.54, '100')).toMatchObject({
      count: '0', maxCount: '0', unavailable: '无法成交，余额或品种限额不足以开 1 张',
    })
  })

  it('keeps whole lots on the cTrader step grid and rejects an unaffordable order before changing state', () => {
    const engine = SimulationEngine.create(session({ ...IC_MARKETS_CONFIG,
      ctrader: { ...icMarketsTerms, minQuantity: '3', quantityStep: '3' },
    }))
    const settings = { maxLoss: '950', takeProfitRatio: '2' }
    expect(engine.previewFixedRiskOrder(settings, 99, '100')).toMatchObject({ count: '9', maxCount: '9', unit: '手', quantity: '900' })
    const belowMinimum = { ...settings, maxLoss: '299' }
    const before = engine.snapshot()
    expect(engine.previewFixedRiskOrder(belowMinimum, 99, '100')).toMatchObject({
      count: '0', takeProfitPrice: '102', unavailable: '无法成交，最大风险金额不足以开 3 手',
    })
    expect(() => engine.openFixedRiskOrder(belowMinimum, 99, candle(0))).toThrow('最大风险金额不足')
    expect(() => engine.openFixedRiskOrder({ ...settings, takeProfitRatio: '200' }, 101, candle(0))).toThrow('止盈价格')
    expect(engine.snapshot()).toEqual(before)
  })
})

describe('Databento-CME trading fees', () => {
  const config = { ...ZERO_FEE_CONFIG, maintenanceMarginRate: '0', cmeFeePerContractSide: '2.87' }
  const replay: ReplaySession = { ...session(config), marketSource: 'databento-cme',
    symbol: { ticker: 'NQ.FUT', exchange: 'CME', type: 'FUTURES', pricePrecision: 9, volumePrecision: 0 } }

  it('looks up product and dated contract codes without borrowing fees for spreads', () => {
    expect(defaultCmeFeePerContractSide('NQ.FUT')).toBe('2.87')
    expect(defaultCmeFeePerContractSide('MNQZ6')).toBe('0.94')
    expect(defaultCmeFeePerContractSide('6EH27')).toBe('3.09')
    expect(defaultCmeFeePerContractSide('NQZ6-NQH7')).toBeNull()
    expect(cmeContractMultiplier('NQ.FUT')).toBe(20)
    expect(cmeContractMultiplier('MNQZ6')).toBe(2)
    expect(cmeContractMultiplier('NQZ6-NQH7')).toBeUndefined()
  })

  it('values a four-contract NQ short in USD and leaves fees per contract', () => {
    const terms = { ...config, initialBalance: '250000', cmeContractMultiplier: 20 }
    const multipliedReplay = { ...replay, tradingConfig: terms }
    const engine = SimulationEngine.create(multipliedReplay)
    const entry = candle(0, { close: '24565.50' })
    expect(engine.previewOpen('short', { margin: '200000' }, entry.close)).toMatchObject({
      quantity: '4', notional: '1965240', requiredMargin: '196524', fee: '11.48',
      estimatedLiquidationPrice: '27022.05',
    })
    expect(engine.open('short', { quantity: '4' }, entry)).toMatchObject({ notional: '1965240', fee: '11.48' })
    const restored = SimulationEngine.restore(engine.snapshot(), multipliedReplay)
    restored.processCandle(candle(60_000, { close: '24566.50' }))
    const open = restored.snapshot()
    expect(open.positions[0]).toMatchObject({ quantity: '4', unrealizedPnl: '-80', notional: '1965320' })
    expect(estimateRiskPnl(open.positions[0], new Decimal(24589), open.config).toString()).toBe('-1891.48')
    restored.setStopLoss('short', '24589', 60_000)
    expect(restored.processCandle(candle(120_000, { open: '24580', close: '24589' })).exitAction).toBe('stop_loss')
    const closed = restored.snapshot()
    expect(closed.trades.at(-1)).toMatchObject({ realizedPnl: '-1880', fee: '11.48', notional: '1967120' })
    expect(closed.account).toMatchObject({ realizedPnl: '-1880', totalFees: '22.96', walletBalance: '248097.04' })
  })

  it('records MNQ slippage and manual close PnL at two dollars per point', () => {
    const terms = { ...config, cmeFeePerContractSide: '0.94', cmeContractMultiplier: 2, slippageRate: '0.01' }
    const engine = SimulationEngine.create({ ...replay, symbol: { ...replay.symbol, ticker: 'MNQH7' }, tradingConfig: terms })
    expect(engine.open('long', { quantity: '1' }, candle(0))).toMatchObject({ price: '101', slippage: '2', fee: '0.94' })
    expect(engine.closeAll('long', candle(60_000, { close: '110' }))).toMatchObject({
      price: '108.9', slippage: '2.2', realizedPnl: '15.8', fee: '0.94',
    })
  })

  it('charges each filled side and uses the same fee for previews, reductions and triggered exits', () => {
    const engine = SimulationEngine.create(replay)
    expect(engine.previewOpen('long', { margin: '25' }, '100')).toMatchObject({ quantity: '2', fee: '5.74' })
    expect(() => engine.open('long', { quantity: '1.5' }, candle(0))).toThrow('整数')
    expect(engine.open('long', { quantity: '2' }, candle(0)).fee).toBe('5.74')
    expect(engine.open('long', { quantity: '1' }, candle(60_000)).fee).toBe('2.87')
    expect(() => engine.reduce('long', '1.5', candle(120_000))).toThrow('整数')
    expect(engine.reduce('long', '1', candle(120_000, { close: '110' })).fee).toBe('2.87')
    const restored = SimulationEngine.restore(engine.snapshot(), replay)
    expect(estimateRiskPnl(restored.snapshot().positions[0], new Decimal(120), config).toString()).toBe('34.26')
    restored.setTakeProfit('long', '120', 120_000)
    expect(restored.processCandle(candle(180_000, { open: '115', close: '120' })).exitAction).toBe('take_profit')
    const state = restored.snapshot()
    expect(state.account).toMatchObject({ totalFees: '17.22', walletBalance: '10032.78' })
    expect(state.trades.at(-1)).toMatchObject({ action: 'take_profit', quantity: '2', fee: '5.74' })
    expect(state.ledger.filter(entry => entry.type === 'trading_fee').map(entry => entry.amount))
      .toEqual(['-5.74', '-2.87', '-2.87', '-5.74'])
  })

  it('charges the contract fee on liquidation and rejects orders without a fee schedule', () => {
    const engine = SimulationEngine.create(replay)
    engine.open('long', { quantity: '2' }, candle(0))
    expect(engine.processCandle(candle(60_000, { open: '80' })).exitAction).toBe('liquidation')
    expect(engine.snapshot().trades.at(-1)).toMatchObject({ action: 'liquidation', fee: '5.74', liquidationFee: '0' })
    const playbackOnly = SimulationEngine.create({ ...replay, tradingConfig: { ...config, cmeFeePerContractSide: null } })
    expect(() => playbackOnly.previewOpen('long', { quantity: '1' }, '100')).toThrow('缺少手续费')
    const legacy = SimulationEngine.create({ ...replay, tradingConfig: ZERO_FEE_CONFIG })
    expect(legacy.open('long', { quantity: '1' }, candle(0)).fee).toBe('0')
  })
})

describe('IC Markets replay', () => {
  it('sets a target wallet balance without changing positions or trading returns, including after restore', () => {
    const replay = session(IC_MARKETS_CONFIG)
    const engine = SimulationEngine.create(replay)
    engine.open('long', { lots: '0.05' }, candle(0))
    const before = engine.snapshot()
    engine.setWalletBalance('12500', 60_000)
    const adjusted = engine.snapshot()
    expect(adjusted.account).toMatchObject({ initialBalance: '10000', walletBalance: '12500', usedMargin: '5', availableBalance: '12495' })
    expect(adjusted.positions).toEqual(before.positions)
    expect(adjusted.trades).toEqual(before.trades)
    expect(adjusted.stats).toEqual(before.stats)
    expect(adjusted.ledger.at(-1)).toMatchObject({
      type: 'balance_adjustment', amount: '2500.015', balanceAfter: '12500', timestamp: 60_000, tradeId: null,
    })
    const restored = SimulationEngine.restore(adjusted, replay)
    restored.revalue(candle(60_000))
    expect(restored.snapshot().stats).toEqual(before.stats)
    restored.setWalletBalance('0', 60_000)
    const zero = restored.snapshot()
    expect(zero.account).toMatchObject({ walletBalance: '0', availableBalance: '-5' })
    expect(zero.stats).toEqual(before.stats)
    restored.setWalletBalance('0', 60_000)
    for (const invalid of ['', '-1', 'NaN', 'Infinity']) {
      expect(() => restored.setWalletBalance(invalid, 60_000)).toThrow(/钱包余额/)
    }
    expect(restored.snapshot()).toEqual(zero)
  })

  it('validates lot steps and charges by USD volume using tiered margin and hedged margin rules', () => {
    const engine = SimulationEngine.create(session(IC_MARKETS_CONFIG))
    expect(() => engine.previewOpen('long', { lots: '0.015' }, '100')).toThrow(/步长/)
    const preview = engine.previewOpen('long', { lots: '0.2' }, '100')
    expect(preview).toMatchObject({ quantity: '20', fee: '0.06', requiredMargin: '30' })
    engine.open('long', { lots: '0.2' }, candle(0))
    engine.open('short', { lots: '0.1' }, candle(0))
    expect(engine.snapshot().account).toMatchObject({ usedMargin: '30', totalFees: '0.09' })
  })

  it('adjusts cTrader order leverage during an open position and keeps its allocated margin', () => {
    const replay = session(IC_MARKETS_CONFIG)
    const engine = SimulationEngine.create(replay)
    engine.open('long', { lots: '0.05' }, candle(0))
    expect(engine.snapshot().account.usedMargin).toBe('5')
    engine.setLeverage(75)
    expect(engine.snapshot().account.usedMargin).toBe('5')
    // The add straddles two tiers: 500 / 75 + 500 / 50.
    expect(Number(engine.previewOpen('long', { lots: '0.1' }, '100').requiredMargin)).toBeCloseTo(500 / 75 + 500 / 50)
    engine.setLeverage(25)
    expect(engine.previewOpen('long', { lots: '0.1' }, '100').requiredMargin).toBe('40')
    expect(engine.previewOpen('long', { margin: '40' }, '100').quantity).toBe('10')
    engine.open('long', { lots: '0.1' }, candle(60_000))
    expect(engine.snapshot().account.usedMargin).toBe('45')

    const restored = SimulationEngine.restore(engine.snapshot(), replay)
    expect(restored.snapshot().config.leverage).toBe(25)
    expect(() => restored.setLeverage(101)).toThrow(/杠杆.*上限/)
    const beforeInvalid = restored.snapshot()
    expect(() => restored.setOrderSettings({ leverage: 100, slippageRate: '1' })).toThrow(/滑点率/)
    expect(restored.snapshot()).toEqual(beforeInvalid)
    restored.setOrderSettings({ leverage: 100, slippageRate: '0.001' })
    expect(restored.previewOpen('long', { lots: '0.1' }, '100').fillPrice).toBe('100.1')
    restored.setOrderSettings({ leverage: 100, slippageRate: '0' })
    expect(restored.previewOpen('long', { lots: '0.1' }, '100').requiredMargin).toBe('20')
    expect(restored.snapshot().account.usedMargin).toBe('45')
  })

  it('partially stops out only enough volume to restore account margin', () => {
    const terms = { ...icMarketsTerms, commission: { ...icMarketsTerms.commission, rate: '0' } }
    const engine = SimulationEngine.create(session({ ...IC_MARKETS_CONFIG, initialBalance: '100', ctrader: terms }))
    engine.open('long', { lots: '0.2' }, candle(0))
    engine.processCandle(candle(60_000, { close: '95.5' }))
    expect(engine.snapshot()).toMatchObject({
      positions: [{ quantity: '13', isolatedMargin: '19.5' }],
      account: { equity: '10', usedMargin: '19.5', totalLiquidationFees: '0' },
      trades: [{ action: 'open' }, { action: 'liquidation', quantity: '7' }],
    })
  })

  it('settles USDJPY exposure and realized P&L in USD using the simulated execution rate', () => {
    const terms = { ...icMarketsTerms, quoteCurrency: 'JPY', quoteToUsd: 'inverse-price', leverageTiers: [], accountLeverage: 100 }
    const engine = SimulationEngine.create(session({ ...IC_MARKETS_CONFIG, ctrader: terms }))
    const trade = engine.open('long', { lots: '0.2' }, candle(0))
    expect(trade).toMatchObject({ notional: '20', fee: '0.0006' })
    expect(engine.closeAll('long', candle(60_000, { close: '125' }))).toMatchObject({ realizedPnl: '4', fee: '0.0006' })
    expect(engine.snapshot().account.walletBalance).toBe('10003.9988')
  })

  it('charges the triple rollover once and restores its cursor without a duplicate ledger entry', () => {
    const wednesday = Date.UTC(2026, 0, 7, 21, 59)
    const terms = { ...icMarketsTerms, swap: { type: 'pips' as const, long: '-1', short: '0',
      pipPosition: 2, periodHours: 24, utcMinute: 1320, tripleDay: 3, skipPeriods: 0, weekends: false, moneyDigits: 2 } }
    const saved = session({ ...IC_MARKETS_CONFIG, ctrader: terms })
    const engine = SimulationEngine.create(saved)
    engine.open('long', { lots: '0.2' }, candle(wednesday))
    const next = candle(wednesday + 60_000)
    engine.processCandle(next)
    const restored = SimulationEngine.restore(engine.snapshot(), saved)
    restored.processCandle(next)
    expect(restored.snapshot().ledger.filter(entry => entry.type === 'swap')).toMatchObject([
      { amount: '-0.6', timestamp: next.openTime },
    ])
  })
})

describe('SimulationEngine account and position operations', () => {
  it('lets a later quote at the same millisecond trigger a newly set stop', () => {
    const engine = SimulationEngine.create(session())
    const first = { ...candle(123), timeframe: 'tick', closeTime: 123 }
    engine.open('long', { margin: '100' }, first)
    engine.setStopLoss('long', '98', 123)
    const later = { ...candle(123, { close: '97' }), timeframe: 'tick', closeTime: 123 }
    expect(engine.processCandle(later, true).exitAction).toBe('stop_loss')
    expect(engine.snapshot().trades.at(-1)?.timestamp).toBe(123)
  })

  it('changes shared contract leverage and prices new orders with it while preserving allocated margin', () => {
    const engine = SimulationEngine.create(session())
    engine.setLeverage(5)
    engine.open('long', { margin: '100' }, candle(0))
    engine.open('short', { quantity: '1' }, candle(0))
    const before = engine.snapshot()
    engine.setLeverage(20)
    const raised = engine.snapshot()
    expect(raised.config.leverage).toBe(20)
    expect(raised.positions).toEqual(before.positions.map(position => ({ ...position, leverage: 20 })))
    expect(raised.account).toEqual(before.account)
    expect(raised.trades).toEqual(before.trades)
    expect(raised.ledger).toEqual(before.ledger)
    expect(engine.previewOpen('long', { margin: '100' }, '100')).toMatchObject({ quantity: '20', requiredMargin: '100' })
    engine.open('short', { quantity: '2' }, candle(0))
    expect(engine.snapshot().positions[1]).toMatchObject({ leverage: 20, quantity: '3', isolatedMargin: '30' })
    expect(SimulationEngine.restore(engine.snapshot(), session()).snapshot()).toMatchObject({ config: { leverage: 20 } })
  })

  it('blocks decreasing leverage while either isolated side remains open', () => {
    const engine = SimulationEngine.create(session())
    engine.open('long', { quantity: '1' }, candle(0))
    engine.open('short', { quantity: '1' }, candle(0))
    engine.closeAll('long', candle(0))
    const before = engine.snapshot()
    expect(() => engine.setLeverage(9)).toThrow(/持仓.*降低杠杆/)
    expect(engine.snapshot()).toEqual(before)
    engine.closeAll('short', candle(0))
    engine.setLeverage(9)
    expect(engine.snapshot().config.leverage).toBe(9)
  })

  it.each([0, -1, 1.5, 126, NaN, Infinity])('rejects invalid leverage adjustments (%s)', leverage => {
    const engine = SimulationEngine.create(session())
    const before = engine.snapshot()
    expect(() => engine.setLeverage(leverage)).toThrow(/杠杆.*整数/)
    expect(engine.snapshot()).toEqual(before)
  })

  it('opens, adds, reduces, and fully closes a long position', () => {
    const engine = SimulationEngine.create(session())
    engine.open('long', { quantity: '1' }, candle(0, { close: '100' }))
    expect(engine.snapshot()).toMatchObject({
      account: { walletBalance: '10000', usedMargin: '10' },
      positions: [{
        side: 'long',
        quantity: '1',
        entryPrice: '100',
        isolatedMargin: '10',
      }],
    })

    engine.open(
      'long',
      { quantity: '1' },
      candle(60_000, { close: '120' }),
    )
    expect(engine.snapshot().positions[0]).toMatchObject({
      quantity: '2',
      entryPrice: '110',
      isolatedMargin: '22',
      liquidationPrice: '100',
    })

    const reduction = engine.reduce(
      'long',
      '1',
      candle(120_000, { close: '130' }),
    )
    expect(reduction).toMatchObject({
      action: 'reduce',
      realizedPnl: '20',
    })
    expect(engine.snapshot()).toMatchObject({
      account: { walletBalance: '10020', realizedPnl: '20' },
      positions: [{
        quantity: '1',
        entryPrice: '110',
        isolatedMargin: '11',
      }],
    })

    engine.closeAll('long', candle(180_000, { close: '130' }))
    expect(engine.snapshot()).toMatchObject({
      account: {
        walletBalance: '10040',
        usedMargin: '0',
        realizedPnl: '40',
      },
      positions: [],
      stats: {
        completedPositions: 1,
        wins: 1,
        largestWin: '20',
      },
    })
  })

  it('calculates short PnL', () => {
    const engine = SimulationEngine.create(session())
    engine.open('short', { quantity: '2' }, candle(0, { close: '100' }))
    engine.closeAll('short', candle(60_000, { close: '80' }))
    expect(engine.snapshot().account.realizedPnl).toBe('40')
  })

  it('deducts deterministic fees and directional slippage', () => {
    const engine = SimulationEngine.create(
      session({
        ...ZERO_FEE_CONFIG,
        feeRate: '0.001',
        slippageRate: '0.01',
      }),
    )
    const trade = engine.open(
      'long',
      { quantity: '1' },
      candle(0, { close: '100' }),
    )
    expect(trade).toMatchObject({
      price: '101',
      notional: '101',
      fee: '0.101',
      slippage: '1',
    })
    expect(engine.snapshot().account.walletBalance).toBe('9999.899')
  })

  it('supports margin sizing and rejects unaffordable orders', () => {
    const engine = SimulationEngine.create(session())
    expect(
      engine.previewOpen('long', { margin: '100' }, '100'),
    ).toMatchObject({
      quantity: '10',
      notional: '1000',
      requiredMargin: '100',
    })
    expect(() =>
      engine.previewOpen('long', { margin: '20000' }, '100'),
    ).toThrow('可用余额不足')
  })

  it('previews the resulting weighted position when adding', () => {
    const engine = SimulationEngine.create(session())
    engine.open('long', { quantity: '1' }, candle(0, { close: '100' }))

    expect(
      engine.previewOpen('long', { quantity: '1' }, '120'),
    ).toMatchObject({
      quantity: '1',
      fillPrice: '120',
      requiredMargin: '12',
      estimatedLiquidationPrice: '100',
    })
    expect(engine.previewOpen('short', { quantity: '1' }, '120').requiredMargin).toBe('12')
  })
})

describe('SimulationEngine candle trigger rules', () => {
  it.each([
    ['long', '110', '100', '115', '99', '110', '10'],
    ['short', '90', '100', '101', '85', '90', '10'],
    ['long', '110', '115', '120', '114', '115', '15'],
    ['short', '90', '85', '86', '80', '85', '15'],
  ] as const)('fills %s take profit at its trigger or a favorable opening gap (%s, open %s)', (side, target, open, high, low, fill, pnl) => {
    const engine = SimulationEngine.create(session({ ...ZERO_FEE_CONFIG, leverage: 2 }))
    engine.open(side, { quantity: '1' }, candle(0))
    engine.setTakeProfit(side, target, 0)
    engine.processCandle(candle(60_000, { open, high, low, close: open }))
    expect(engine.snapshot().positions).toEqual([])
    expect(engine.snapshot().trades.at(-1)).toMatchObject({ positionSide: side, action: 'take_profit', price: fill, realizedPnl: pnl })
  })

  it.each([['long', '120', '240'], ['short', '80', '160']] as const)('values a %s position using the ordinary close', (side, close, notional) => {
    const engine = SimulationEngine.create(session({ ...ZERO_FEE_CONFIG, leverage: 2 }))
    engine.open(side, { quantity: '2' }, candle(0, { close: '100' }))
    expect(engine.processCandle(candle(60_000, { close }))).toEqual({ exitAction: null, warning: null })
    expect(engine.snapshot().positions[0]).toMatchObject({ lastPrice: close, unrealizedPnl: '40', notional })
    expect(engine.snapshot().positions[0]).not.toHaveProperty('markPrice')
    expect(engine.snapshot().account).toMatchObject({ equity: '10040', unrealizedPnl: '40' })
  })

  it('uses the ordinary short gap for liquidation before take profit or stop loss', () => {
    const engine = SimulationEngine.create(session())
    engine.open('short', { quantity: '1' }, candle(0))
    engine.setTakeProfit('short', '90', 0)
    engine.setStopLoss('short', '105', 0)
    expect(engine.processCandle(candle(60_000, { open: '160', high: '170', low: '80', close: '100' })).exitAction).toBe('liquidation')
    expect(engine.snapshot().trades.at(-1)).toMatchObject({ price: '160', realizedPnl: '-60' })
  })
  it('allows moving a long stop loss above entry after the trade price rises', () => {
    const engine = SimulationEngine.create(session())
    engine.open('long', { quantity: '1' }, candle(0, { close: '100' }))
    engine.processCandle(
      candle(60_000, { open: '120', high: '121', low: '119', close: '120' }),
    )

    expect(engine.snapshot().positions[0]).toMatchObject({
      entryPrice: '100',
      lastPrice: '120',
    })
    expect(() => engine.setStopLoss('long', '110', 60_000)).not.toThrow()
    expect(engine.snapshot().positions[0]?.stopLossPrice).toBe('110')
    expect(() => engine.setStopLoss('long', '121', 60_000)).toThrow(
      '止损价格方向不正确',
    )
  })

  it('allows moving a short stop loss below entry after the trade price falls', () => {
    const engine = SimulationEngine.create(session())
    engine.open('short', { quantity: '1' }, candle(0, { close: '100' }))
    engine.processCandle(
      candle(60_000, { open: '80', high: '81', low: '79', close: '80' }),
    )

    expect(() => engine.setStopLoss('short', '90', 60_000)).not.toThrow()
    expect(engine.snapshot().positions[0]?.stopLossPrice).toBe('90')
    expect(() => engine.setStopLoss('short', '79', 60_000)).toThrow(
      '止损价格方向不正确',
    )
  })

  it('does not trigger exits on the candle where TP and SL were set', () => {
    const engine = SimulationEngine.create(
      session({ ...ZERO_FEE_CONFIG, leverage: 2 }),
    )
    engine.open('long', { quantity: '1' }, candle(0, { close: '100' }))
    engine.setTakeProfit('long', '110', 0)
    engine.setStopLoss('long', '90', 0)

    const result = engine.processCandle(
      candle(0, { open: '100', high: '120', low: '1', close: '100' }),
    )
    expect(result.exitAction).toBeNull()
    expect(engine.snapshot().positions[0]).toBeDefined()
  })

  it('uses liquidation, stop loss, take profit priority', () => {
    const engine = SimulationEngine.create(session())
    engine.open('long', { quantity: '1' }, candle(0, { close: '100' }))
    engine.setTakeProfit('long', '110', 0)
    engine.setStopLoss('long', '95', 0)

    const result = engine.processCandle(
      candle(60_000, {
        open: '100',
        high: '120',
        low: '80',
        close: '100',
      }),
    )

    expect(result.exitAction).toBe('liquidation')
    expect(engine.snapshot()).toMatchObject({
      positions: [],
      stats: { liquidations: 1, completedPositions: 1 },
    })
    expect(engine.snapshot().trades.at(-1)?.action).toBe('liquidation')
  })

  it('uses stop loss before take profit when both trade prices are touched', () => {
    const engine = SimulationEngine.create(
      session({ ...ZERO_FEE_CONFIG, leverage: 2 }),
    )
    engine.open('long', { quantity: '1' }, candle(0, { close: '100' }))
    engine.setTakeProfit('long', '110', 0)
    engine.setStopLoss('long', '90', 0)

    const result = engine.processCandle(
      candle(60_000, {
        open: '85',
        high: '120',
        low: '80',
        close: '100',
      }),
    )

    expect(result.exitAction).toBe('stop_loss')
    expect(engine.snapshot().trades.at(-1)).toMatchObject({
      action: 'stop_loss',
      price: '85',
      realizedPnl: '-15',
    })
  })

  it('liquidates from the ordinary candle gap without a separate price source', () => {
    const engine = SimulationEngine.create(session())
    engine.open('long', { quantity: '1' }, candle(0, { close: '100' }))
    const result = engine.processCandle(
      candle(60_000, { open: '50', high: '60', low: '40', close: '50' }),
    )
    expect(result).toEqual({
      exitAction: 'liquidation',
      warning: null,
    })
    expect(engine.snapshot().positions[0]).toBeUndefined()
    expect(engine.snapshot().trades.at(-1)?.price).toBe('50')
  })
})

describe('hedged positions', () => {
  it.each([{ quantity: '0' }, { quantity: '1e-100' }, { margin: '0' }])('rejects zero-sized orders without creating an unarchivable position (%j)', size => {
    const engine = SimulationEngine.create(session())
    const before = engine.snapshot()
    expect(() => engine.open('long', size, candle(0))).toThrow()
    expect(engine.snapshot()).toEqual(before)
  })

  it.each(['0', '1e-100'])('rejects risk prices rounded to zero without mutating either side (%s)', price => {
    const engine = SimulationEngine.create(session())
    engine.open('long', { quantity: '1' }, candle(0))
    engine.open('short', { quantity: '1' }, candle(0))
    const before = engine.snapshot()
    expect(() => engine.setStopLoss('long', price, 0)).toThrow()
    expect(() => engine.setTakeProfit('short', price, 0)).toThrow()
    expect(engine.snapshot()).toEqual(before)
  })

  it('holds both directions, merges only the same side and sums account valuations', () => {
    const engine = SimulationEngine.create(session({ ...ZERO_FEE_CONFIG, leverage: 2 }))
    engine.open('long', { quantity: '2' }, candle(0))
    engine.open('short', { quantity: '1' }, candle(0))
    engine.open('long', { quantity: '2' }, candle(60_000, { close: '120' }))
    expect(engine.snapshot().positions).toMatchObject([
      { side: 'long', quantity: '4', entryPrice: '110', isolatedMargin: '220', unrealizedPnl: '40' },
      { side: 'short', quantity: '1', entryPrice: '100', isolatedMargin: '50', unrealizedPnl: '-20' },
    ])
    expect(engine.snapshot().account).toMatchObject({ usedMargin: '270', availableBalance: '9730', unrealizedPnl: '20', equity: '10020' })
    expect(engine.snapshot().trades.map(trade => trade.action)).toEqual(['open', 'open', 'add'])
    expect(engine.previewOpen('short', { quantity: '1' }, '120').requiredMargin).toBe('60')
  })

  it('binds risk prices to a side through adds, reductions and reopening', () => {
    const engine = SimulationEngine.create(session({ ...ZERO_FEE_CONFIG, leverage: 2 }))
    engine.open('long', { quantity: '2' }, candle(0))
    engine.open('short', { quantity: '2' }, candle(0))
    engine.setTakeProfit('long', '120', 0)
    engine.setStopLoss('long', '90', 0)
    engine.setTakeProfit('short', '80', 0)
    engine.setStopLoss('short', '110', 0)
    engine.open('long', { quantity: '2' }, candle(0))
    engine.reduce('long', '1', candle(0))
    expect(engine.snapshot().positions).toMatchObject([
      { side: 'long', quantity: '3', takeProfitPrice: '120', stopLossPrice: '90' },
      { side: 'short', quantity: '2', takeProfitPrice: '80', stopLossPrice: '110' },
    ])
    engine.closeAll('long', candle(0))
    expect(engine.snapshot().positions).toMatchObject([{ side: 'short', takeProfitPrice: '80', stopLossPrice: '110' }])
    expect(() => engine.setStopLoss('long', '90', 0)).toThrow('当前没有')
    engine.open('long', { quantity: '1' }, candle(0))
    expect(engine.snapshot().positions.find(position => position.side === 'long')).toMatchObject({ takeProfitPrice: null, stopLossPrice: null })
  })

  it('processes both exits on the same candle and does not replay them', () => {
    const engine = SimulationEngine.create(session({ ...ZERO_FEE_CONFIG, leverage: 2 }))
    engine.open('long', { quantity: '1' }, candle(0))
    engine.open('short', { quantity: '2' }, candle(0))
    engine.setTakeProfit('long', '110', 0)
    engine.setStopLoss('short', '105', 0)
    const next = candle(60_000, { open: '100', high: '115', low: '99', close: '112' })
    engine.processCandle(next)
    expect(engine.snapshot().positions).toEqual([])
    expect(engine.snapshot().trades.slice(2)).toMatchObject([
      { positionSide: 'long', action: 'take_profit', price: '110', realizedPnl: '10' },
      { positionSide: 'short', action: 'stop_loss', price: '105', realizedPnl: '-10' },
    ])
    expect(engine.snapshot().account).toMatchObject({ walletBalance: '10000', usedMargin: '0' })
    engine.processCandle(next)
    expect(engine.snapshot().trades).toHaveLength(4)
  })

  it('liquidates only the affected side and values the survivor at the candle close', () => {
    const engine = SimulationEngine.create(session())
    engine.open('long', { quantity: '1' }, candle(0))
    engine.open('short', { quantity: '2' }, candle(0))
    engine.processCandle(candle(60_000, { open: '80', low: '79', high: '85', close: '82' }))
    expect(engine.snapshot().positions).toMatchObject([{ side: 'short', lastPrice: '82', unrealizedPnl: '36' }])
    expect(engine.snapshot().account).toMatchObject({ walletBalance: '9980', equity: '10016', usedMargin: '20', unrealizedPnl: '36' })
    expect(engine.snapshot().stats).toMatchObject({ liquidations: 1, completedPositions: 1 })
  })

  it('rejects sub-precision reductions without writing trades or changing either position', () => {
    const engine = SimulationEngine.create(session())
    engine.open('long', { quantity: '1' }, candle(0))
    engine.open('short', { quantity: '1' }, candle(0))
    const before = engine.snapshot()
    expect(() => engine.reduce('short', '1e-100', candle(0))).toThrow()
    expect(engine.snapshot()).toEqual(before)
  })
})

describe('legacy simulation price migration', () => {
  function legacyState(): LegacySimulationState {
    const engine = SimulationEngine.create(session())
    engine.open('long', { quantity: '1' }, candle(0))
    const { positions, ...fields } = engine.snapshot()
    const state: LegacySimulationState = { ...fields, schemaVersion: 1, position: positions[0] }
    Object.assign(state.position!, { markPrice: '80', lastPrice: '120' })
    state.warning = '缺少当前 K 线的标记价格，已停止强平判断。'
    return state
  }

  it('prefers saved ordinary prices, removes legacy fields and clears only obsolete warnings without mutation', () => {
    const state = legacyState()
    const migrated = normalizeSimulationStatePrices(state)
    expect(migrated.positions[0]?.lastPrice).toBe('120')
    expect(migrated.positions[0]).not.toHaveProperty('markPrice')
    expect(migrated.warning).toBeNull()
    expect(state.position).toHaveProperty('markPrice', '80')
    state.warning = '保留其他警告'
    expect(normalizeSimulationStatePrices(state).warning).toBe('保留其他警告')
  })

  it('uses a legacy price only when an ordinary saved price is missing', () => {
    const state = legacyState()
    delete (state.position as unknown as Record<string, unknown>).lastPrice
    expect(normalizeSimulationStatePrices(state).positions[0]).toMatchObject({ lastPrice: '80' })
    expect(normalizeSimulationStatePrices(state).positions[0]).not.toHaveProperty('markPrice')
  })

  it('revalues a restored position at the current ordinary candle without replaying exits, trades or ledger', () => {
    const state = legacyState()
    const engine = SimulationEngine.restore(state, session())
    engine.revalue(candle(60_000, { open: '50', low: '1', high: '130', close: '120' }))
    expect(engine.snapshot().positions[0]).toMatchObject({ lastPrice: '120', unrealizedPnl: '20', notional: '120' })
    expect(engine.snapshot().positions[0]).not.toHaveProperty('markPrice')
    expect(engine.snapshot().account.equity).toBe('10020')
    expect(engine.snapshot().trades).toEqual(state.trades)
    expect(engine.snapshot().ledger).toEqual(state.ledger)
  })

  it('preserves unrelated saved warnings during a valuation-only restore', () => {
    const state = legacyState()
    state.warning = '保留其他警告'
    const engine = SimulationEngine.restore(state, session())
    engine.revalue(candle(60_000, { close: '120' }))
    expect(engine.snapshot().warning).toBe('保留其他警告')
  })
})
