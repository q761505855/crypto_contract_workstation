import Decimal from 'decimal.js'
import type { MarketCandle } from '../market-data/models'
import type { ReplayOrderSettings, ReplaySession, ReplayTradingConfig } from '../replay/models'
import { cTraderLeverage, cTraderMargin, cTraderSwap, cTraderTotalMargin, quoteToAccount, sameCTraderTradingTerms, validateCTraderTradingTerms } from './ctrader-trading'
import { validateCmeContractMultiplier, validateCmeFeePerContractSide } from './cme-fees'
import { tradingCommission } from './trading-commission'
import { estimateRiskPnl } from './risk-price'
import { okxMaximumLeverage, okxRiskTier, sameOkxTradingTerms, validateOkxTradingTerms, type OkxReplayRisk } from './okx-trading'
import { isAdjustableLeverage, MAX_ADJUSTABLE_LEVERAGE, minimumContractLeverage, normalizeSimulationStatePrices } from './models'
import type {
  CandleProcessResult,
  FixedRiskOrderPreview,
  FixedRiskOrderSettings,
  LedgerEntryType,
  LimitEntry,
  LimitOrderPreview,
  OrderPreview,
  OrderSizeInput,
  PositionSide,
  SimulationLedgerEntry,
  SimulationLimitOrder,
  SimulationPosition,
  SimulationState,
  StoredSimulationState,
  SimulationStats,
  SimulationTrade,
  TradeAction,
  TradeReason,
  TradeSide,
} from './models'

const ZERO = new Decimal(0)

/** Find the largest affordable multiple, including when a single multiple is unaffordable. */
function affordableMultiples(minimum: bigint, maximum: bigint, accepts: (multiples: bigint) => boolean): bigint {
  let low = minimum - 1n
  let high = maximum
  while (low < high) {
    const middle = (low + high + 1n) / 2n
    if (accepts(middle)) low = middle
    else high = middle - 1n
  }
  return low < minimum ? 0n : low
}

/** Reduce quantity step / lot size exactly, even when the decimal quotient repeats. */
function wholeLotStep(quantityStep: Decimal, lotSize: Decimal): Decimal {
  const [stepNumerator, stepDenominator] = quantityStep.toFraction()
  const [lotNumerator, lotDenominator] = lotSize.toFraction()
  const numerator = BigInt(stepNumerator.toFixed(0)) * BigInt(lotDenominator.toFixed(0))
  let a = numerator
  let b = BigInt(lotNumerator.toFixed(0)) * BigInt(stepDenominator.toFixed(0))
  while (b !== 0n) [a, b] = [b, a % b]
  return new Decimal((numerator / a).toString())
}

function decimal(value: Decimal.Value, field: string): Decimal {
  let result: Decimal
  try {
    result = new Decimal(value)
  } catch {
    throw new Error(`${field} 不是有效数字`)
  }
  if (!result.isFinite()) {
    throw new Error(`${field} 不是有效数字`)
  }
  return result
}

function nonNegative(value: Decimal.Value, field: string): Decimal {
  const result = decimal(value, field)
  if (result.isNegative()) {
    throw new Error(`${field} 不能为负数`)
  }
  return result
}

function positive(value: Decimal.Value, field: string): Decimal {
  const result = decimal(value, field)
  if (result.lessThanOrEqualTo(0)) {
    throw new Error(`${field} 必须大于 0`)
  }
  return result
}

function id(): string {
  return crypto.randomUUID()
}

function text(value: Decimal): string {
  return value.isZero() ? '0' : value.toString()
}

function emptyStats(): SimulationStats {
  return {
    totalReturn: '0',
    totalReturnRate: '0',
    totalTrades: 0,
    completedPositions: 0,
    wins: 0,
    losses: 0,
    winRate: '0',
    largestWin: '0',
    largestLoss: '0',
    liquidations: 0,
  }
}

export function validateSimulationConfig(
  config: ReplayTradingConfig,
): void {
  positive(config.initialBalance, '初始资金')
  if (!Number.isInteger(config.leverage) || config.leverage < 1) {
    throw new Error('杠杆必须是大于等于 1 的整数')
  }
  const feeRate = nonNegative(config.feeRate, '手续费率')
  const slippageRate = nonNegative(config.slippageRate, '滑点率')
  const maintenanceMarginRate = nonNegative(config.maintenanceMarginRate, '维持保证金率')
  const liquidationFeeRate = nonNegative(config.liquidationFeeRate, '强平费用率')
  const cmeFee = config.cmeFeePerContractSide
  validateCmeFeePerContractSide(cmeFee)
  validateCmeContractMultiplier(config.cmeContractMultiplier)
  if (config.cmeContractMultiplier !== undefined && cmeFee === undefined) {
    throw new Error('CME 合约乘数要求 CME 手续费规格')
  }
  if (cmeFee !== undefined && (config.ctrader !== undefined || config.okx !== undefined ||
      !feeRate.isZero() || !liquidationFeeRate.isZero())) {
    throw new Error('CME 每张单边手续费规格无效')
  }
  const riskRates = maintenanceMarginRate.plus(liquidationFeeRate)
  if (riskRates.greaterThanOrEqualTo(1)) {
    throw new Error('维持保证金率与强平费用率之和必须小于 1')
  }
  if (config.okx !== undefined) {
    validateOkxTradingTerms(config.okx)
    if (config.ctrader !== undefined || config.leverage > okxMaximumLeverage(config.okx) ||
        slippageRate.gte(1) || !new Decimal(config.maintenanceMarginRate).eq(config.okx.tiers[0].maintenanceMarginRate) ||
        config.okx.tiers.some(tier => new Decimal(tier.maintenanceMarginRate).plus(config.liquidationFeeRate).gte(1))) {
      throw new Error('OKX 模拟杠杆、滑点或维持保证金率与合约规格不符')
    }
  }
  if (config.ctrader !== undefined) {
    validateCTraderTradingTerms(config.ctrader)
    const maximum = cTraderLeverage(config.ctrader)
    if (config.leverage > maximum) throw new Error(`模拟杠杆不能超过当前品种的 ${maximum}× 上限`)
    if (slippageRate.gte(1)) throw new Error('滑点率必须小于 1')
    if (!riskRates.isZero() || !new Decimal(config.feeRate).isZero()) {
      throw new Error('IC Markets 回放必须按账户交易规格计算佣金和保证金')
    }
  }
}

export function validateAdjustableLeverage(leverage: number): void {
  if (!isAdjustableLeverage(leverage)) {
    throw new Error(`杠杆必须是 1–${MAX_ADJUSTABLE_LEVERAGE} 的整数`)
  }
}

export class SimulationEngine {
  private state: SimulationState
  private balanceAdjustments = ZERO
  private readonly pricePrecision: number
  private readonly quantityPrecision: number

  private constructor(
    state: StoredSimulationState,
    symbolPrecision: { price: number; quantity: number },
    private readonly now: () => number,
  ) {
    this.state = normalizeSimulationStatePrices(state)
    for (const entry of this.state.ledger) {
      if (entry.type === 'balance_adjustment') this.balanceAdjustments = this.balanceAdjustments.plus(entry.amount)
    }
    this.pricePrecision = symbolPrecision.price
    this.quantityPrecision = this.state.config.cmeFeePerContractSide === undefined ? symbolPrecision.quantity : 0
  }

  static create(
    session: ReplaySession,
    now: () => number = Date.now,
  ): SimulationEngine {
    validateSimulationConfig(session.tradingConfig)
    validateCmeContractMultiplier(session.tradingConfig.cmeContractMultiplier, session.symbol.ticker)
    const initial = positive(
      session.tradingConfig.initialBalance,
      '初始资金',
    )
    const timestamp = now()
    const state: SimulationState = {
      schemaVersion: 2,
      sessionId: session.id,
      symbol: session.symbol.ticker.toUpperCase(),
      config: { ...session.tradingConfig },
      account: {
        initialBalance: text(initial),
        walletBalance: text(initial),
        equity: text(initial),
        availableBalance: text(initial),
        usedMargin: '0',
        realizedPnl: '0',
        unrealizedPnl: '0',
        totalFees: '0',
        totalLiquidationFees: '0',
      },
      positions: [],
      trades: [],
      ledger: [
        {
          entryId: id(),
          sessionId: session.id,
          timestamp: session.startTime,
          type: 'initial_balance',
          amount: text(initial),
          balanceAfter: text(initial),
          tradeId: null,
        },
      ],
      stats: emptyStats(),
      warning: null,
      updatedAt: timestamp,
    }
    return new SimulationEngine(
      state,
      {
        price: session.symbol.pricePrecision ?? 8,
        quantity: session.symbol.volumePrecision ?? 8,
      },
      now,
    )
  }

  static restore(
    state: StoredSimulationState,
    session: ReplaySession,
    now: () => number = Date.now,
  ): SimulationEngine {
    validateSimulationConfig(state.config)
    if (state.sessionId !== session.id) {
      throw new Error('模拟交易状态与回放会话不匹配')
    }
    if (!sameCTraderTradingTerms(state.config.ctrader, session.tradingConfig.ctrader)) {
      throw new Error('模拟交易状态与回放会话的 IC Markets 交易规格不匹配')
    }
    if (!sameOkxTradingTerms(state.config.okx, session.tradingConfig.okx) || (state.config.okx &&
        (state.config.feeRate !== session.tradingConfig.feeRate ||
          state.config.liquidationFeeRate !== session.tradingConfig.liquidationFeeRate))) {
      throw new Error('模拟交易状态与回放会话的 OKX 交易规格不匹配')
    }
    if (state.config.cmeFeePerContractSide !== session.tradingConfig.cmeFeePerContractSide) {
      throw new Error('模拟交易状态与回放会话的 CME 手续费不匹配')
    }
    if (state.config.cmeContractMultiplier !== session.tradingConfig.cmeContractMultiplier) {
      throw new Error('模拟交易状态与回放会话的 CME 合约乘数不匹配')
    }
    validateCmeContractMultiplier(state.config.cmeContractMultiplier, session.symbol.ticker)
    return new SimulationEngine(
      state,
      {
        price: session.symbol.pricePrecision ?? 8,
        quantity: session.symbol.volumePrecision ?? 8,
      },
      now,
    )
  }

  snapshot(): SimulationState {
    return structuredClone(this.state)
  }

  setLeverage(leverage: number): void {
    this.setOrderSettings({ leverage, slippageRate: this.state.config.slippageRate })
  }

  setOrderSettings({ leverage, slippageRate }: ReplayOrderSettings): void {
    const previous = this.state.config
    if (!previous.ctrader && leverage !== previous.leverage) {
      if (!previous.okx) validateAdjustableLeverage(leverage)
      if (leverage < minimumContractLeverage(this.state)) {
        throw new Error('逐仓有持仓时不能降低杠杆')
      }
      if (previous.okx && this.state.positions.some(position =>
        leverage > (okxRiskTier(previous.okx!, new Decimal(position.quantity))?.maxLeverage ?? 0))) {
        throw new Error('杠杆超过 OKX 当前持仓档位上限')
      }
    }
    if (slippageRate !== previous.slippageRate && nonNegative(slippageRate, '滑点率').gte(1)) {
      throw new Error('滑点率必须小于 1')
    }
    const config = { ...previous, leverage, slippageRate }
    validateSimulationConfig(config)
    this.state.config = config
    // Both hedge sides share the contract setting; their allocated collateral is separate.
    for (const position of this.state.positions) position.leverage = leverage
    this.touch()
  }

  setWalletBalance(value: string, timestamp: number): void {
    const balance = nonNegative(value, '钱包余额')
    const adjustment = balance.minus(this.state.account.walletBalance)
    if (adjustment.isZero()) return
    this.applyWalletChange(adjustment, 'balance_adjustment', timestamp)
    this.balanceAdjustments = this.balanceAdjustments.plus(adjustment)
    this.recalculateAccount(new Decimal(this.state.account.unrealizedPnl))
  }

  previewOpen(
    side: PositionSide,
    size: OrderSizeInput,
    referencePrice: string,
  ): OrderPreview {
    const fillPrice = this.marketFillPrice(
      positive(referencePrice, '当前价格'),
      side === 'long' ? 'buy' : 'sell',
    )
    return this.previewOpenAt(side, size, fillPrice)
  }

  private previewOpenAt(side: PositionSide, size: OrderSizeInput, fillPrice: Decimal): OrderPreview {
    const existing = this.findPosition(side)
    const { quantity, margin } = this.resolveOrderSize(side, size, fillPrice)
    const notional = this.settlement(quantity.mul(fillPrice), fillPrice)
    const fee = this.commission(quantity, fillPrice)
    const requiredMargin = this.orderMargin(side, margin)
    const available = decimal(
      this.state.account.availableBalance,
      '可用余额',
    )
    if (requiredMargin.plus(fee).greaterThan(available)) {
      throw new Error('可用余额不足以支付保证金和手续费')
    }
    const resultingQuantity =
      existing === null
        ? quantity
        : decimal(existing.quantity, '持仓数量').plus(quantity)
    const resultingEntry =
      existing === null
        ? fillPrice
        : decimal(existing.entryPrice, '开仓均价')
            .mul(existing.quantity)
            .plus(fillPrice.mul(quantity))
            .div(resultingQuantity)
    const resultingMargin =
      existing === null
        ? margin
        : decimal(existing.isolatedMargin, '逐仓保证金').plus(margin)
    return {
      quantity: text(quantity),
      fillPrice: text(this.roundPrice(fillPrice)),
      notional: text(notional),
      requiredMargin: text(requiredMargin),
      fee: text(fee),
      estimatedLiquidationPrice: text(
        this.roundPrice(
          this.liquidationPrice(
            side,
            resultingQuantity,
            resultingEntry,
            resultingMargin,
          ),
        ),
      ),
    }
  }

  limitEntry(price: string | number, referencePrice: string, side?: PositionSide): LimitEntry {
    const limit = positive(this.roundPrice(positive(price, '限价')), '限价')
    const current = this.roundPrice(positive(referencePrice, '当前价格'))
    const direction = side ?? (limit.lt(current) ? 'long' : 'short')
    if (direction === 'long' ? limit.gte(current) : limit.lte(current)) {
      throw new Error(direction === 'long' ? '买入限价须低于当前价格' : '卖出限价须高于当前价格')
    }
    if (this.state.config.ctrader && direction === 'short' && !this.state.config.ctrader.canShort) {
      throw new Error('IC Markets 当前品种规格不允许做空')
    }
    return { side: direction, price: text(limit) }
  }

  previewLimitOrder(side: PositionSide, size: OrderSizeInput, price: number, referencePrice: string): LimitOrderPreview {
    const entry = this.limitEntry(price, referencePrice, side)
    const order = this.previewOpenAt(side, size, new Decimal(entry.price))
    const { ctrader, okx } = this.state.config
    return { ...entry, count: new Decimal(order.quantity).div(ctrader?.lotSize ?? okx?.contractValue ?? 1).toString(),
      unit: ctrader ? '手' : okx || this.state.config.cmeFeePerContractSide !== undefined ? '张' : '份',
      requiredMargin: order.requiredMargin }
  }

  previewFixedRiskOrder(settings: FixedRiskOrderSettings, stopLossValue: number, referencePrice: string, entry?: LimitEntry): FixedRiskOrderPreview {
    const maxLoss = positive(settings.maxLoss, '最大风险金额')
    const current = positive(referencePrice, '当前价格')
    const limit = entry && this.limitEntry(entry.price, referencePrice, entry.side)
    const reference = limit ? new Decimal(limit.price) : positive(this.roundPrice(current), '当前价格')
    const stop = positive(this.roundPrice(positive(stopLossValue, '止损价格')), '止损价格')
    if (stop.eq(reference)) throw new Error(limit ? '止损位不能与限价相同' : '止损位不能与当前价格相同')
    const side = stop.lt(reference) ? 'long' : 'short'
    if (limit && limit.side !== side) throw new Error(limit.side === 'long' ? '多单止损须低于入场限价' : '空单止损须高于入场限价')
    this.requireProtectionDistance('stopLoss', stop, reference)

    const fill = limit ? reference : positive(this.marketFillPrice(current, side === 'long' ? 'buy' : 'sell'), '预计成交价')
    const distance = fill.minus(stop)
    const takeProfit = settings.takeProfitRatio === null ? null
      : positive(this.roundPrice(fill.plus(distance.mul(positive(settings.takeProfitRatio, '固定止盈比例')))), '止盈价格')
    if (takeProfit !== null) {
      if (side === 'long' ? takeProfit.lte(fill) : takeProfit.gte(fill)) {
        throw new Error('止盈距离太小，请提高固定止盈比例或拉远止损位')
      }
      this.requireProtectionDistance('takeProfit', takeProfit, reference)
    }
    const { ctrader, okx, leverage, cmeFeePerContractSide } = this.state.config
    const available = new Decimal(this.state.account.availableBalance)
    if (ctrader && (ctrader.tradingMode !== 0 || (side === 'short' && !ctrader.canShort))) {
      throw new Error('IC Markets 当前品种规格不允许此方向开仓')
    }
    if (cmeFeePerContractSide === null) throw new Error('此品种缺少手续费，无法开仓')

    const unitSize = new Decimal(ctrader?.lotSize ?? okx?.contractValue ?? 1)
    const wholeStep = ctrader ? wholeLotStep(new Decimal(ctrader.quantityStep), unitSize)
      : wholeLotStep(new Decimal(okx?.contractStep ?? 1), new Decimal(1))
    const minimum = ctrader ? new Decimal(ctrader.minQuantity).div(unitSize) : new Decimal(okx?.minContracts ?? 1)
    const maximum = ctrader ? new Decimal(ctrader.maxQuantity).div(unitSize)
      : okx ? this.okxOrderLimit(side) : available.mul(leverage).div(this.settlement(fill, fill))
    const first = BigInt(minimum.div(wholeStep).ceil().toFixed(0))
    const last = BigInt(maximum.div(wholeStep).floor().toFixed(0))
    const orderQuantity = (multiples: bigint) => wholeStep.mul(multiples.toString()).mul(unitSize)
    const maxMultiples = affordableMultiples(first, last, multiples => {
      const { quantity, margin } = this.resolveOrderSize(side, { quantity: text(orderQuantity(multiples)) }, fill)
      return this.orderMargin(side, margin).plus(this.commission(quantity, fill)).lte(available)
    })
    const unit = ctrader ? '手' : '张'
    const minimumText = `${wholeStep.mul(first.toString())} ${unit}`

    const pnlAt = (multiples: bigint, price: Decimal) => {
      const quantity = orderQuantity(multiples)
      return estimateRiskPnl({ side, quantity: text(quantity), entryPrice: text(fill) }, price, this.state.config)
        .minus(this.commission(quantity, fill))
    }
    const multiples = affordableMultiples(first, maxMultiples, count => pnlAt(count, stop).negated().lte(maxLoss))
    const unavailable = maxMultiples === 0n ? `无法成交，余额或品种限额不足以开 ${minimumText}`
      : multiples === 0n ? `无法成交，最大风险金额不足以开 ${minimumText}` : null
    return {
      side, unit, count: text(wholeStep.mul(multiples.toString())), maxCount: text(wholeStep.mul(maxMultiples.toString())),
      quantity: text(orderQuantity(multiples)), stopLossPrice: text(stop),
      estimatedLoss: multiples === 0n ? '0' : text(pnlAt(multiples, stop).negated()),
      takeProfitPrice: takeProfit === null ? null : text(takeProfit),
      estimatedProfit: takeProfit === null || multiples === 0n ? null : text(pnlAt(multiples, takeProfit)),
      unavailable,
    }
  }

  openFixedRiskOrder(settings: FixedRiskOrderSettings, stopLoss: number, candle: MarketCandle): SimulationTrade {
    const order = this.previewFixedRiskOrder(settings, stopLoss, candle.close)
    if (order.unavailable) throw new Error(order.unavailable)
    return this.executeOpen(order.side, { quantity: order.quantity }, candle, order)
  }

  placeLimitOrder(side: PositionSide, size: OrderSizeInput, price: number, candle: MarketCandle): void {
    const entry = this.limitEntry(price, candle.close, side)
    const { quantity } = this.previewOpenAt(side, size, new Decimal(entry.price))
    this.addLimitOrder({ ...entry, quantity, stopLossPrice: null, takeProfitPrice: null }, candle)
  }

  placeFixedRiskLimitOrder(entry: LimitEntry, settings: FixedRiskOrderSettings, stopLoss: number, candle: MarketCandle): void {
    const limit = this.limitEntry(entry.price, candle.close, entry.side)
    const order = this.previewFixedRiskOrder(settings, stopLoss, candle.close, limit)
    if (order.unavailable) throw new Error(order.unavailable)
    const { quantity, stopLossPrice, takeProfitPrice } = order
    this.addLimitOrder({ ...limit, quantity, stopLossPrice, takeProfitPrice }, candle)
  }

  private addLimitOrder(order: Omit<SimulationLimitOrder, 'id' | 'placedAt'>, candle: MarketCandle): void {
    this.state.pendingLimitOrders ??= []
    this.state.pendingLimitOrders.push({ ...order, id: id(), placedAt: candle.closeTime })
    this.touch()
  }

  cancelLimitOrder(id: string): void {
    const orders = this.state.pendingLimitOrders
    if (!orders) return
    const index = orders.findIndex(order => order.id === id)
    if (index < 0) return
    orders.splice(index, 1)
    this.touch()
  }

  open(side: PositionSide, size: OrderSizeInput, candle: MarketCandle): SimulationTrade {
    return this.executeOpen(side, size, candle)
  }

  private executeOpen(
    side: PositionSide,
    size: OrderSizeInput,
    candle: MarketCandle,
    protection?: Pick<FixedRiskOrderPreview, 'stopLossPrice' | 'takeProfitPrice'>,
    limitFill?: Decimal,
  ): SimulationTrade {
    const reference = positive(candle.close, '当前 K 线收盘价')
    const tradeSide: TradeSide = side === 'long' ? 'buy' : 'sell'
    const fillPrice = limitFill ?? this.marketFillPrice(reference, tradeSide)
    const { quantity, margin } = this.resolveOrderSize(side, size, fillPrice)
    const fee = this.commission(quantity, fillPrice)
    const available = decimal(
      this.state.account.availableBalance,
      '可用余额',
    )
    if (this.orderMargin(side, margin).plus(fee).greaterThan(available)) {
      throw new Error('可用余额不足以支付保证金和手续费')
    }

    const existing = this.findPosition(side)
    const action: TradeAction = existing === null ? 'open' : 'add'
    let position: SimulationPosition
    if (existing === null) {
      position = {
        symbol: this.state.symbol,
        side,
        quantity: text(quantity),
        entryPrice: text(this.roundPrice(fillPrice)),
        lastPrice: text(this.roundPrice(reference)),
        notional: text(this.settlement(quantity.mul(reference), reference)),
        leverage: this.state.config.leverage,
        isolatedMargin: text(margin),
        maintenanceMarginRate:
          this.state.config.maintenanceMarginRate,
        liquidationPrice: '0',
        takeProfitPrice: null,
        stopLossPrice: null,
        unrealizedPnl: '0',
        openedAt: candle.openTime,
        updatedAt: candle.openTime,
        riskActiveAfterTime: candle.openTime,
        takeProfitActiveAfterTime: null,
        stopLossActiveAfterTime: null,
        ...(this.state.config.ctrader?.swap ? { swapCheckedThrough: candle.closeTime, swapPeriods: 0 } : {}),
        ...(this.state.config.okx ? { fundingCheckedThrough: candle.closeTime } : {}),
      }
    } else {
      const oldQuantity = decimal(existing.quantity, '持仓数量')
      const totalQuantity = oldQuantity.plus(quantity)
      const weightedEntry = decimal(existing.entryPrice, '开仓均价')
        .mul(oldQuantity)
        .plus(fillPrice.mul(quantity))
        .div(totalQuantity)
      position = {
        ...existing,
        quantity: text(totalQuantity),
        entryPrice: text(this.roundPrice(weightedEntry)),
        lastPrice: text(this.roundPrice(reference)),
        isolatedMargin: text(
          decimal(existing.isolatedMargin, '逐仓保证金').plus(margin),
        ),
        updatedAt: candle.openTime,
        riskActiveAfterTime: candle.openTime,
      }
    }
    if (protection) {
      position.stopLossPrice = protection.stopLossPrice
      position.stopLossActiveAfterTime = candle.openTime
      if (protection.takeProfitPrice !== null) {
        position.takeProfitPrice = protection.takeProfitPrice
        position.takeProfitActiveAfterTime = candle.openTime
      }
    }
    position.liquidationPrice = text(
      this.roundPrice(
        this.liquidationPrice(
          position.side,
          decimal(position.quantity, '持仓数量'),
          decimal(position.entryPrice, '开仓均价'),
          decimal(position.isolatedMargin, '逐仓保证金'),
        ),
      ),
    )

    if (existing === null) this.state.positions.push(position)
    else this.state.positions[this.state.positions.indexOf(existing)] = position
    this.applyWalletChange(fee.negated(), 'trading_fee', candle.openTime)
    const trade = this.recordTrade({
      timestamp: candle.openTime,
      side: tradeSide,
      positionSide: side,
      action,
      quantity,
      price: fillPrice,
      fee,
      liquidationFee: ZERO,
      slippage: limitFill ? ZERO : this.settlement(fillPrice.minus(reference).abs().mul(quantity), fillPrice),
      realizedPnl: ZERO,
      reason: limitFill ? 'limit' : 'manual',
    })
    this.attachTradeToLatestLedger(trade.tradeId)
    this.recalculate(reference, candle.openTime)
    return trade
  }

  reduce(
    side: PositionSide,
    quantityValue: string,
    candle: MarketCandle,
    action: 'reduce' | 'close' = 'reduce',
  ): SimulationTrade {
    const position = this.requirePosition(side)
    const currentQuantity = decimal(position.quantity, '持仓数量')
    const requested = positive(quantityValue, '减仓数量')
    const quantity = this.roundQuantity(requested)
    if (this.state.config.ctrader && !requested.eq(quantity)) throw new Error('减仓手数不符合 IC Markets 手数步长')
    const okx = this.state.config.okx
    if (okx && !requested.eq(quantity)) throw new Error('减仓张数不符合 OKX 下单步长')
    if (this.state.config.cmeFeePerContractSide !== undefined && !requested.eq(quantity)) throw new Error('CME 减仓张数必须为整数')
    if (quantity.lessThanOrEqualTo(0)) throw new Error('按当前精度计算后的减仓数量为 0')
    if (quantity.greaterThan(currentQuantity)) {
      throw new Error('减仓数量不能大于当前持仓数量')
    }
    const isFullClose = quantity.equals(currentQuantity)
    const terms = this.state.config.ctrader
    if (terms && !isFullClose && (quantity.lt(terms.minQuantity) || currentQuantity.minus(quantity).lt(terms.minQuantity))) {
      throw new Error('减仓数量和剩余仓位须满足 IC Markets 最小成交量')
    }
    if (okx && !isFullClose) {
      const minimum = new Decimal(okx.minContracts).mul(okx.contractValue)
      if (quantity.lt(minimum) || currentQuantity.minus(quantity).lt(minimum)) throw new Error('减仓和剩余仓位须满足 OKX 最小张数')
    }
    const resolvedAction: TradeAction = isFullClose ? 'close' : action
    return this.closeQuantity(
      position,
      quantity,
      positive(candle.close, '当前 K 线收盘价'),
      candle.openTime,
      resolvedAction,
      'manual',
      true,
    )
  }

  closeAll(side: PositionSide, candle: MarketCandle): SimulationTrade {
    const position = this.requirePosition(side)
    return this.reduce(side, position.quantity, candle, 'close')
  }

  setTakeProfit(side: PositionSide, priceValue: string | null, currentTime: number): void {
    const position = this.requirePosition(side)
    if (priceValue === null) {
      position.takeProfitPrice = null
      position.takeProfitActiveAfterTime = null
    } else {
      const price = positive(this.roundPrice(positive(priceValue, '止盈价格')), '止盈价格')
      const currentPrice = decimal(
        position.lastPrice,
        '当前成交价格',
      )
      if (
        (position.side === 'long' &&
          price.lessThanOrEqualTo(currentPrice)) ||
        (position.side === 'short' &&
          price.greaterThanOrEqualTo(currentPrice))
      ) {
        throw new Error('止盈价格方向不正确')
      }
      this.requireProtectionDistance('takeProfit', price, currentPrice)
      position.takeProfitPrice = text(price)
      position.takeProfitActiveAfterTime = currentTime
    }
    position.updatedAt = currentTime
    this.touch()
  }

  setStopLoss(side: PositionSide, priceValue: string | null, currentTime: number): void {
    const position = this.requirePosition(side)
    if (priceValue === null) {
      position.stopLossPrice = null
      position.stopLossActiveAfterTime = null
    } else {
      const price = positive(this.roundPrice(positive(priceValue, '止损价格')), '止损价格')
      const currentPrice = decimal(
        position.lastPrice,
        '当前成交价格',
      )
      if (
        (position.side === 'long' &&
          price.greaterThanOrEqualTo(currentPrice)) ||
        (position.side === 'short' &&
          price.lessThanOrEqualTo(currentPrice))
      ) {
        throw new Error('止损价格方向不正确')
      }
      this.requireProtectionDistance('stopLoss', price, currentPrice)
      position.stopLossPrice = text(price)
      position.stopLossActiveAfterTime = currentTime
    }
    position.updatedAt = currentTime
    this.touch()
  }

  /** Refresh restored valuation without replaying an already processed candle's exits. */
  revalue(candle: MarketCandle): void {
    this.recalculate(positive(candle.close, '当前成交价格'), candle.openTime)
  }

  private settlement(value: Decimal, price: Decimal): Decimal {
    const terms = this.state.config.ctrader
    const multiplier = this.state.config.cmeContractMultiplier
    return terms ? quoteToAccount(terms, value, price) : multiplier === undefined ? value : value.mul(multiplier)
  }

  private requireProtectionDistance(kind: 'stopLoss' | 'takeProfit', price: Decimal, reference: Decimal): void {
    const protection = this.state.config.ctrader?.protection
    if (!protection) return
    const specified = new Decimal(protection[kind])
    const minimum = protection.units === 'points' ? specified.div(10 ** protection.digits) : reference.mul(specified).div(10_000)
    if (price.minus(reference).abs().lt(minimum)) {
      throw new Error(`${kind === 'stopLoss' ? '止损' : '止盈'}价格与当前报价的距离小于 IC Markets 要求`)
    }
  }

  private commission(quantity: Decimal, price: Decimal): Decimal {
    return tradingCommission(this.state.config, quantity, price)
  }

  private positionPnl(position: SimulationPosition, price: Decimal, quantity: Decimal, realized = false): Decimal {
    const direction = position.side === 'long' ? 1 : -1
    const pnl = this.settlement(price.minus(position.entryPrice).mul(quantity).mul(direction), price)
    const terms = this.state.config.ctrader
    return terms && realized && terms.quoteCurrency !== terms.accountCurrency
      ? pnl.minus(pnl.abs().mul(terms.pnlConversionFeeRate)) : pnl
  }

  private totalMargin(adjustment?: { side: PositionSide; amount: Decimal }): Decimal {
    const sideMargin = (side: PositionSide) => new Decimal(this.findPosition(side)?.isolatedMargin ?? 0)
      .plus(adjustment?.side === side ? adjustment.amount : ZERO)
    const long = sideMargin('long')
    const short = sideMargin('short')
    const terms = this.state.config.ctrader
    return terms ? cTraderTotalMargin(terms, long, short) : long.plus(short)
  }

  private orderMargin(side: PositionSide, positionMargin: Decimal): Decimal {
    return this.state.config.ctrader ? Decimal.max(ZERO, this.totalMargin({ side, amount: positionMargin }).minus(this.totalMargin())) : positionMargin
  }

  private accrueSwap(candle: MarketCandle): void {
    const terms = this.state.config.ctrader
    if (!terms?.swap) return
    const { periodHours, utcMinute, skipPeriods, weekends, tripleDay } = terms.swap
    const period = periodHours * 3_600_000
    const offset = utcMinute * 60_000
    for (const position of this.state.positions) {
      const last = position.swapCheckedThrough ?? position.openedAt
      if (last >= candle.closeTime) continue
      let periods = position.swapPeriods ?? 0
      const price = new Decimal(position.lastPrice)
      for (let settlement = (Math.floor((last - offset) / period) + 1) * period + offset;
        settlement <= candle.closeTime; settlement += period) {
        const day = (new Date(settlement).getUTCDay() + 6) % 7 + 1
        if (!weekends && day > 5) continue
        periods += 1
        if (periods <= skipPeriods) continue
        const amount = cTraderSwap(terms, new Decimal(position.quantity), price, position.side, day === tripleDay ? 3 : 1)
        if (!amount.isZero()) this.applyWalletChange(amount, 'swap', settlement)
      }
      position.swapPeriods = periods
      position.swapCheckedThrough = candle.closeTime
    }
  }

  private processStopOut(candle: MarketCandle, riskCheckTime: number): boolean {
    const terms = this.state.config.ctrader!
    const eligible = (position: SimulationPosition) => riskCheckTime > position.riskActiveAfterTime
    let stopped = false
    for (const sample of new Set([candle.open, candle.low, candle.high])) {
      const price = positive(sample, '回放报价')
      while (true) {
        const margin = this.totalMargin()
        if (margin.isZero()) break
        const positions = this.state.positions.map(position => ({ position,
          pnl: this.positionPnl(position, price, new Decimal(position.quantity)),
        }))
        const equity = positions.reduce((value, item) => value.plus(item.pnl), new Decimal(this.state.account.walletBalance))
        if (equity.gte(margin.mul(terms.stopOutRate))) break
        const candidate = positions.filter(({ position }) => eligible(position)).sort((left, right) => terms.stopOutOrder === 'loss'
          ? left.pnl.cmp(right.pnl) : new Decimal(right.position.isolatedMargin).cmp(left.position.isolatedMargin))[0]
        if (!candidate) break
        const { position } = candidate
        const quantity = this.stopOutQuantity(position, price, equity)
        this.closeQuantity(position, quantity, price, candle.openTime, 'liquidation', 'liquidation', false)
        stopped = true
      }
    }
    return stopped
  }

  private stopOutQuantity(position: SimulationPosition, price: Decimal, equity: Decimal): Decimal {
    const terms = this.state.config.ctrader!
    const size = new Decimal(position.quantity)
    if (terms.stopOutMode === 'fair') return size
    const step = new Decimal(terms.quantityStep)
    const positionMargin = new Decimal(position.isolatedMargin)
    let low = new Decimal(terms.minQuantity).div(step).ceil().toNumber()
    let high = size.minus(terms.minQuantity).div(step).floor().toNumber()
    if (terms.marginMode === 'net' && positionMargin.gt(0)) {
      const opposite = this.findPosition(position.side === 'long' ? 'short' : 'long')
      high = Math.min(high, positionMargin.minus(opposite?.isolatedMargin ?? 0).div(positionMargin).mul(size).div(step).ceil().toNumber())
    }
    const restoresMargin = (steps: number) => {
      const quantity = step.mul(steps)
      const remaining = this.totalMargin({ side: position.side, amount: positionMargin.mul(quantity).div(size).negated() })
      const conversionFee = this.positionPnl(position, price, quantity).minus(this.positionPnl(position, price, quantity, true))
      return equity.minus(this.commission(quantity, price)).minus(conversionFee).gt(remaining.mul(terms.stopOutRate))
    }
    if (high < low || !restoresMargin(high)) return size
    while (low < high) {
      const middle = low + Math.floor((high - low) / 2)
      if (restoresMargin(middle)) high = middle
      else low = middle + 1
    }
    return step.mul(low)
  }

  processCandle(tradeCandle: MarketCandle, sameTimeTick = false, okxRisk?: OkxReplayRisk): CandleProcessResult {
    let exitAction: TradeAction | null = null
    const riskCheckTime = tradeCandle.openTime + Number(sameTimeTick)
    if (this.state.config.ctrader) {
      this.accrueSwap(tradeCandle)
      if (this.processStopOut(tradeCandle, riskCheckTime)) exitAction = 'liquidation'
    }
    if (this.state.config.okx && okxRisk) this.accrueFunding(tradeCandle, okxRisk)
    // Each side is evaluated independently, even if the other side exits on this candle.
    for (const position of [...this.state.positions]) {
      const action = this.processPositionCandle(position, tradeCandle, riskCheckTime, okxRisk?.mark)
      if (action === 'liquidation' || (action === 'stop_loss' && exitAction !== 'liquidation') || exitAction === null) {
        exitAction = action ?? exitAction
      }
    }
    const limitResult = this.processLimitOrders(tradeCandle, riskCheckTime)
    if (exitAction !== 'liquidation' && (limitResult.exitAction === 'stop_loss' || exitAction === null)) {
      exitAction = limitResult.exitAction ?? exitAction
    }
    this.recalculate(positive(tradeCandle.close, '当前成交价格'), tradeCandle.openTime)
    this.state.warning = okxRisk?.warning ?? null
    return { exitAction, warning: this.state.warning, ...(limitResult.limitRejection && { limitRejection: limitResult.limitRejection }) }
  }

  private processLimitOrders(candle: MarketCandle, checkTime: number): { exitAction: TradeAction | null; limitRejection?: string } {
    let exitAction: TradeAction | null = null
    let limitRejection: string | undefined
    // Same-time quotes are separate replay events. An OHLC bar only exposes its range after its close.
    for (const order of [...this.state.pendingLimitOrders ?? []]) {
      if (checkTime <= order.placedAt) continue
      const limit = new Decimal(order.price)
      const long = order.side === 'long'
      if (long ? limit.lt(candle.low) : limit.gt(candle.high)) continue
      const fill = this.roundPrice(long ? Decimal.min(limit, candle.open) : Decimal.max(limit, candle.open))
      const size = { quantity: order.quantity }
      this.recalculate(fill, candle.openTime)
      try {
        this.previewOpenAt(order.side, size, fill)
      } catch (reason) {
        this.cancelLimitOrder(order.id)
        limitRejection = `${long ? '买入' : '卖出'}限价单 ${order.price} 已撤销 · ${reason instanceof Error ? reason.message : String(reason)}`
        continue
      }
      this.executeOpen(order.side, size, { ...candle, close: text(fill) }, order.stopLossPrice === null ? undefined : {
        stopLossPrice: order.stopLossPrice, takeProfitPrice: order.takeProfitPrice,
      }, fill)
      this.cancelLimitOrder(order.id)
      const position = this.requirePosition(order.side)
      if (order.stopLossPrice !== null && this.stopLossTouched(position, candle)) {
        const stop = new Decimal(order.stopLossPrice)
        this.closeTriggered(position, long ? Decimal.min(stop, fill) : Decimal.max(stop, fill), stop,
          candle.openTime, 'stop_loss', 'stop_loss')
        exitAction = 'stop_loss'
      } else if (order.takeProfitPrice !== null) {
        const target = new Decimal(order.takeProfitPrice)
        // For an intrabar entry, a favorable extreme may predate the fill. The close always follows it.
        const filledAtOpen = long ? limit.gte(candle.open) : limit.lte(candle.open)
        const profitTouched = filledAtOpen ? this.takeProfitTouched(position, candle) : long ? target.lte(candle.close) : target.gte(candle.close)
        if (profitTouched) {
          this.closeTriggered(position, target, target, candle.openTime, 'take_profit', 'take_profit')
          exitAction ??= 'take_profit'
        }
      }
    }
    return { exitAction, limitRejection }
  }

  private accrueFunding(candle: MarketCandle, risk: OkxReplayRisk): void {
    for (const position of this.state.positions) {
      const quantity = new Decimal(position.quantity)
      let margin = new Decimal(position.isolatedMargin)
      let last = position.fundingCheckedThrough ?? position.openedAt
      for (const settlement of risk.funding) {
        if (settlement.timestamp <= last || settlement.timestamp > candle.closeTime) continue
        const amount = quantity.mul(settlement.price).mul(settlement.rate).mul(position.side === 'long' ? -1 : 1)
        if (!amount.isZero()) this.applyWalletChange(amount, 'funding', settlement.timestamp)
        margin = Decimal.max(0, margin.plus(amount))
        last = settlement.timestamp
      }
      position.fundingCheckedThrough = Math.max(last, candle.closeTime)
      if (!margin.eq(position.isolatedMargin)) {
        position.isolatedMargin = text(margin)
        position.liquidationPrice = text(this.roundPrice(this.liquidationPrice(position.side, quantity,
          new Decimal(position.entryPrice), margin)))
      }
    }
  }

  private processPositionCandle(position: SimulationPosition, tradeCandle: MarketCandle, riskCheckTime: number,
    mark?: MarketCandle): TradeAction | null {
    if (
      !this.state.config.ctrader &&
      riskCheckTime > position.riskActiveAfterTime &&
      this.liquidationTouched(position, mark ?? tradeCandle)
    ) {
      const trigger = decimal(position.liquidationPrice, '预估强平价')
      const open = decimal(tradeCandle.open, 'K 线开盘价')
      const exitPrice =
        position.side === 'long'
          ? Decimal.min(trigger, open)
          : Decimal.max(trigger, open)
      this.closeTriggered(
        position,
        mark ? Decimal.max(tradeCandle.low, Decimal.min(tradeCandle.high, exitPrice)) : exitPrice,
        trigger,
        tradeCandle.openTime,
        'liquidation',
        'liquidation',
      )
      return 'liquidation'
    }

    if (
      position.stopLossPrice !== null &&
      position.stopLossActiveAfterTime !== null &&
      riskCheckTime > position.stopLossActiveAfterTime &&
      this.stopLossTouched(position, tradeCandle)
    ) {
      const trigger = decimal(position.stopLossPrice, '止损价格')
      const open = decimal(tradeCandle.open, 'K 线开盘价')
      const exitPrice =
        position.side === 'long'
          ? Decimal.min(trigger, open)
          : Decimal.max(trigger, open)
      this.closeTriggered(
        position,
        exitPrice,
        trigger,
        tradeCandle.openTime,
        'stop_loss',
        'stop_loss',
      )
      return 'stop_loss'
    }

    if (
      position.takeProfitPrice !== null &&
      position.takeProfitActiveAfterTime !== null &&
      riskCheckTime > position.takeProfitActiveAfterTime &&
      this.takeProfitTouched(position, tradeCandle)
    ) {
      const trigger = decimal(position.takeProfitPrice, '止盈价格')
      const open = decimal(tradeCandle.open, 'K 线开盘价')
      const exitPrice =
        position.side === 'long'
          ? Decimal.max(trigger, open)
          : Decimal.min(trigger, open)
      this.closeTriggered(
        position,
        exitPrice,
        trigger,
        tradeCandle.openTime,
        'take_profit',
        'take_profit',
      )
      return 'take_profit'
    }

    return null
  }

  private okxOrderLimit(side: PositionSide): Decimal {
    const okx = this.state.config.okx!
    const current = new Decimal(this.findPosition(side)?.quantity ?? 0).div(okx.contractValue)
    const eligible = okx.tiers.filter(tier => tier.maxLeverage >= this.state.config.leverage).at(-1)
    return Decimal.min(okx.maxOrderContracts, new Decimal(eligible?.maxContracts ?? 0).minus(current))
  }

  private resolveOrderSize(
    side: PositionSide,
    size: OrderSizeInput,
    fillPrice: Decimal,
  ): { quantity: Decimal; margin: Decimal } {
    const terms = this.state.config.ctrader
    if (terms) {
      if (terms.tradingMode !== 0 || (side === 'short' && !terms.canShort)) {
        throw new Error('IC Markets 当前品种规格不允许此方向开仓')
      }
      const marginInput = size.margin?.trim()
      const quantityInput = size.quantity?.trim()
      const lotsInput = size.lots?.trim()
      if ([marginInput, quantityInput, lotsInput].filter(Boolean).length !== 1) {
        throw new Error('保证金金额、数量和手数必须且只能填写一项')
      }
      const currentSize = new Decimal(this.findPosition(side)?.quantity ?? 0)
      const leverage = this.state.config.leverage
      const leverageCap = leverage === cTraderLeverage(terms) ? terms.accountLeverage : leverage
      const marginFor = (size: Decimal) => cTraderMargin(terms, currentSize.plus(size), fillPrice, leverageCap)
        .minus(cTraderMargin(terms, currentSize, fillPrice, leverageCap))
      const step = new Decimal(terms.quantityStep)
      let quantity: Decimal
      if (marginInput) {
        const budget = positive(marginInput, '保证金金额')
        let low = 0
        let high = new Decimal(terms.maxQuantity).div(step).floor().toNumber()
        while (low < high) {
          const middle = low + Math.ceil((high - low) / 2)
          if (marginFor(step.mul(middle)).lte(budget)) low = middle
          else high = middle - 1
        }
        quantity = step.mul(low)
      } else {
        quantity = lotsInput ? positive(lotsInput, '下单手数').mul(terms.lotSize) : positive(quantityInput!, '下单数量')
        if (!quantity.mod(step).isZero()) throw new Error(`下单手数必须符合 ${step.div(terms.lotSize).toString()} 手的步长`)
      }
      if (quantity.lt(terms.minQuantity) || quantity.gt(terms.maxQuantity)) {
        const min = new Decimal(terms.minQuantity).div(terms.lotSize)
        const max = new Decimal(terms.maxQuantity).div(terms.lotSize)
        throw new Error(`IC Markets 单笔下单范围为 ${min.toString()}–${max.toString()} 手`)
      }
      return { quantity, margin: marginFor(quantity) }
    }
    const okx = this.state.config.okx
    if (okx) {
      const { leverage } = this.state.config
      const value = new Decimal(okx.contractValue)
      const step = new Decimal(okx.contractStep)
      const margin = size.margin?.trim()
      const contracts = size.lots?.trim()
      const quantityInput = size.quantity?.trim()
      if ([margin, contracts, quantityInput].filter(Boolean).length !== 1) throw new Error('请填写保证金金额或合约张数')
      const limit = this.okxOrderLimit(side)
      let count: Decimal
      if (margin) {
        const maximum = Decimal.min(positive(margin, '保证金金额').mul(leverage).div(fillPrice).div(value), limit)
        count = maximum.div(step).floor().mul(step)
      } else {
        count = contracts ? positive(contracts, '下单张数') : positive(quantityInput!, '下单数量').div(value)
        if (!count.mod(step).isZero()) throw new Error(`下单张数必须符合 ${step} 张的步长`)
      }
      if (count.lt(okx.minContracts) || count.gt(limit)) throw new Error(`OKX 当前杠杆及持仓下可下单 ${okx.minContracts}–${Decimal.max(0, limit)} 张`)
      const quantity = count.mul(value)
      return { quantity, margin: quantity.mul(fillPrice).div(leverage) }
    }
    const cmeFee = this.state.config.cmeFeePerContractSide
    if (cmeFee === null) throw new Error('此品种缺少手续费。请在新建回放时填写单边手续费。')
    const hasMargin = size.margin !== undefined && size.margin.trim() !== ''
    const hasQuantity =
      size.quantity !== undefined && size.quantity.trim() !== ''
    if (hasMargin === hasQuantity) {
      throw new Error('保证金金额和仓位数量必须且只能填写一项')
    }
    const notionalPerUnit = this.settlement(fillPrice, fillPrice)
    if (hasMargin) {
      const requestedMargin = positive(size.margin!, '保证金金额')
      const quantity = this.roundQuantity(
        requestedMargin.mul(this.state.config.leverage).div(notionalPerUnit),
      )
      if (quantity.lessThanOrEqualTo(0)) {
        throw new Error('按当前精度计算后的仓位数量为 0')
      }
      return {
        quantity,
        margin: quantity.mul(notionalPerUnit).div(this.state.config.leverage),
      }
    }
    const requested = positive(size.quantity!, '仓位数量')
    const quantity = this.roundQuantity(requested)
    if (cmeFee !== undefined && !requested.eq(quantity)) throw new Error('CME 下单张数必须为整数')
    if (quantity.lessThanOrEqualTo(0)) {
      throw new Error('按当前精度计算后的仓位数量为 0')
    }
    return {
      quantity,
      margin: quantity.mul(notionalPerUnit).div(this.state.config.leverage),
    }
  }

  private closeQuantity(
    position: SimulationPosition,
    quantity: Decimal,
    reference: Decimal,
    timestamp: number,
    action: TradeAction,
    reason: TradeReason,
    applySlippage: boolean,
  ): SimulationTrade {
    const tradeSide: TradeSide =
      position.side === 'long' ? 'sell' : 'buy'
    const fillPrice = applySlippage
      ? this.marketFillPrice(reference, tradeSide)
      : reference
    const oldQuantity = decimal(position.quantity, '持仓数量')
    const entry = decimal(position.entryPrice, '开仓均价')
    const realized = this.positionPnl(position, fillPrice, quantity, true)
    const fee = this.commission(quantity, fillPrice)
    const releasedMargin = decimal(
      position.isolatedMargin,
      '逐仓保证金',
    )
      .mul(quantity)
      .div(oldQuantity)

    this.applyWalletChange(realized, 'realized_pnl', timestamp)
    this.applyWalletChange(fee.negated(), 'trading_fee', timestamp)
    const trade = this.recordTrade({
      timestamp,
      side: tradeSide,
      positionSide: position.side,
      action,
      quantity,
      price: fillPrice,
      fee,
      liquidationFee: ZERO,
      slippage: this.settlement(fillPrice.minus(reference).abs().mul(quantity), fillPrice),
      realizedPnl: realized,
      reason,
    })
    this.attachTradeToRecentLedger(trade.tradeId, 2)

    const remaining = oldQuantity.minus(quantity)
    if (remaining.isZero()) {
      this.state.positions = this.state.positions.filter(value => value !== position)
      this.updateExitStats(realized, action)
    } else {
      position.quantity = text(remaining)
      position.isolatedMargin = text(
        decimal(position.isolatedMargin, '逐仓保证金').minus(
          releasedMargin,
        ),
      )
      position.updatedAt = timestamp
      position.riskActiveAfterTime = timestamp
      position.liquidationPrice = text(
        this.roundPrice(
          this.liquidationPrice(
            position.side,
            remaining,
            entry,
            decimal(position.isolatedMargin, '逐仓保证金'),
          ),
        ),
      )
      if (action === 'liquidation') this.state.stats.liquidations += 1
    }
    this.state.account.realizedPnl = text(
      decimal(this.state.account.realizedPnl, '累计已实现盈亏').plus(
        realized,
      ),
    )
    this.recalculate(reference, timestamp)
    return trade
  }

  private closeTriggered(
    position: SimulationPosition,
    exitPrice: Decimal,
    triggerPrice: Decimal,
    timestamp: number,
    action: 'take_profit' | 'stop_loss' | 'liquidation',
    reason: TradeReason,
  ): void {
    const quantity = decimal(position.quantity, '持仓数量')
    if (this.state.config.ctrader) {
      this.closeQuantity(position, quantity, exitPrice, timestamp, action, reason, false)
      return
    }
    const realized = this.positionPnl(position, exitPrice, quantity, true)
    const notional = this.settlement(exitPrice.mul(quantity), exitPrice)
    const fee =
      action === 'liquidation' && this.state.config.cmeFeePerContractSide === undefined
        ? ZERO
        : this.commission(quantity, exitPrice)
    const liquidationFee =
      action === 'liquidation'
        ? notional.mul(this.state.config.liquidationFeeRate)
        : ZERO
    this.applyWalletChange(realized, 'realized_pnl', timestamp)
    if (fee.isPositive()) {
      this.applyWalletChange(fee.negated(), 'trading_fee', timestamp)
    }
    if (liquidationFee.isPositive()) {
      this.applyWalletChange(
        liquidationFee.negated(),
        'liquidation_fee',
        timestamp,
      )
    }
    const trade = this.recordTrade({
      timestamp,
      side: position.side === 'long' ? 'sell' : 'buy',
      positionSide: position.side,
      action,
      quantity,
      price: exitPrice,
      fee,
      liquidationFee,
      slippage: this.settlement(exitPrice.minus(triggerPrice).abs().mul(quantity), exitPrice),
      realizedPnl: realized,
      reason,
    })
    this.attachTradeToRecentLedger(
      trade.tradeId,
      1 +
        Number(fee.isPositive()) +
        Number(liquidationFee.isPositive()),
    )
    this.state.account.realizedPnl = text(
      decimal(this.state.account.realizedPnl, '累计已实现盈亏').plus(
        realized,
      ),
    )
    this.state.positions = this.state.positions.filter(value => value !== position)
    this.updateExitStats(realized, action)
    this.recalculate(exitPrice, timestamp)
  }

  private recordTrade(input: {
    timestamp: number
    side: TradeSide
    positionSide: PositionSide
    action: TradeAction
    quantity: Decimal
    price: Decimal
    fee: Decimal
    liquidationFee: Decimal
    slippage: Decimal
    realizedPnl: Decimal
    reason: TradeReason
  }): SimulationTrade {
    const trade: SimulationTrade = {
      tradeId: id(),
      sessionId: this.state.sessionId,
      timestamp: input.timestamp,
      symbol: this.state.symbol,
      side: input.side,
      positionSide: input.positionSide,
      action: input.action,
      quantity: text(input.quantity),
      price: text(this.roundPrice(input.price)),
      notional: text(this.settlement(input.quantity.mul(input.price), input.price)),
      fee: text(input.fee),
      liquidationFee: text(input.liquidationFee),
      slippage: text(input.slippage),
      realizedPnl: text(input.realizedPnl),
      reason: input.reason,
    }
    this.state.trades.push(trade)
    this.state.stats.totalTrades = this.state.trades.length
    return trade
  }

  private applyWalletChange(
    amount: Decimal,
    type: LedgerEntryType,
    timestamp: number,
  ): void {
    const wallet = decimal(
      this.state.account.walletBalance,
      '钱包余额',
    ).plus(amount)
    this.state.account.walletBalance = text(wallet)
    if (type === 'trading_fee') {
      this.state.account.totalFees = text(
        decimal(this.state.account.totalFees, '累计手续费').plus(
          amount.abs(),
        ),
      )
    }
    if (type === 'liquidation_fee') {
      this.state.account.totalLiquidationFees = text(
        decimal(
          this.state.account.totalLiquidationFees,
          '累计强平费用',
        ).plus(amount.abs()),
      )
    }
    this.state.ledger.push({
      entryId: id(),
      sessionId: this.state.sessionId,
      timestamp,
      type,
      amount: text(amount),
      balanceAfter: text(wallet),
      tradeId: null,
    })
  }

  private attachTradeToLatestLedger(tradeId: string): void {
    const latest = this.state.ledger.at(-1)
    if (latest !== undefined) latest.tradeId = tradeId
  }

  private attachTradeToRecentLedger(tradeId: string, count: number): void {
    for (
      let index = this.state.ledger.length - count;
      index < this.state.ledger.length;
      index += 1
    ) {
      if (index >= 0) this.state.ledger[index].tradeId = tradeId
    }
  }

  private recalculate(
    lastPrice: Decimal,
    timestamp: number,
  ): void {
    let unrealized = ZERO
    for (const position of this.state.positions) {
      const quantity = decimal(position.quantity, '持仓数量')
      if (this.state.config.okx) position.maintenanceMarginRate = this.maintenanceRate(quantity)
      const positionPnl = this.positionPnl(position, lastPrice, quantity)
      unrealized = unrealized.plus(positionPnl)
      position.lastPrice = text(this.roundPrice(lastPrice))
      position.notional = text(this.settlement(quantity.mul(lastPrice), lastPrice))
      position.unrealizedPnl = text(positionPnl)
      position.updatedAt = timestamp
    }
    this.recalculateAccount(unrealized)
  }

  private recalculateAccount(unrealized: Decimal): void {
    const wallet = decimal(this.state.account.walletBalance, '钱包余额')
    const usedMargin = this.totalMargin()
    const initial = decimal(
      this.state.account.initialBalance,
      '初始资金',
    )
    this.state.account.unrealizedPnl = text(unrealized)
    this.state.account.usedMargin = text(usedMargin)
    this.state.account.equity = text(wallet.plus(unrealized))
    this.state.account.availableBalance = text(wallet.plus(this.state.config.ctrader ? unrealized : ZERO).minus(usedMargin))
    const totalReturn = wallet.plus(unrealized).minus(initial).minus(this.balanceAdjustments)
    this.state.stats.totalReturn = text(totalReturn)
    this.state.stats.totalReturnRate = text(totalReturn.div(initial))
    this.touch()
  }

  private updateExitStats(
    realized: Decimal,
    action: TradeAction,
  ): void {
    this.state.stats.completedPositions += 1
    if (realized.isPositive()) {
      this.state.stats.wins += 1
      if (
        realized.greaterThan(
          decimal(this.state.stats.largestWin, '最大单笔盈利'),
        )
      ) {
        this.state.stats.largestWin = text(realized)
      }
    } else if (realized.isNegative()) {
      this.state.stats.losses += 1
      if (
        realized.lessThan(
          decimal(this.state.stats.largestLoss, '最大单笔亏损'),
        )
      ) {
        this.state.stats.largestLoss = text(realized)
      }
    }
    if (action === 'liquidation') {
      this.state.stats.liquidations += 1
    }
    const decided = this.state.stats.wins + this.state.stats.losses
    this.state.stats.winRate =
      decided === 0
        ? '0'
        : text(new Decimal(this.state.stats.wins).div(decided))
  }

  private marketFillPrice(
    reference: Decimal,
    side: TradeSide,
  ): Decimal {
    const slippage = decimal(this.state.config.slippageRate, '滑点率')
    return this.roundPrice(
      side === 'buy'
        ? reference.mul(Decimal.add(1, slippage))
        : reference.mul(Decimal.sub(1, slippage)),
    )
  }

  private liquidationPrice(
    side: PositionSide,
    quantity: Decimal,
    entryPrice: Decimal,
    isolatedMargin: Decimal,
  ): Decimal {
    if (this.state.config.ctrader) return ZERO
    const maintenance = decimal(
      this.maintenanceRate(quantity),
      '维持保证金率',
    )
    const liquidationFee = decimal(
      this.state.config.liquidationFeeRate,
      '强平费用率',
    )
    const rates = maintenance.plus(liquidationFee)
    const exposure = quantity.mul(this.state.config.cmeContractMultiplier ?? 1)
    if (side === 'long') {
      return Decimal.max(
        ZERO,
        exposure
          .mul(entryPrice)
          .minus(isolatedMargin)
          .div(exposure.mul(Decimal.sub(1, rates))),
      )
    }
    return exposure
      .mul(entryPrice)
      .plus(isolatedMargin)
      .div(exposure.mul(Decimal.add(1, rates)))
  }

  private maintenanceRate(quantity: Decimal): string {
    const terms = this.state.config.okx
    return (terms && okxRiskTier(terms, quantity)?.maintenanceMarginRate) ?? this.state.config.maintenanceMarginRate
  }

  private liquidationTouched(
    position: SimulationPosition,
    candle: MarketCandle,
  ): boolean {
    const price = decimal(position.liquidationPrice, '预估强平价')
    return position.side === 'long'
      ? decimal(candle.low, 'K 线最低价').lessThanOrEqualTo(price)
      : decimal(candle.high, 'K 线最高价').greaterThanOrEqualTo(
          price,
        )
  }

  private stopLossTouched(
    position: SimulationPosition,
    candle: MarketCandle,
  ): boolean {
    const price = decimal(position.stopLossPrice!, '止损价格')
    return position.side === 'long'
      ? decimal(candle.low, '最低价').lessThanOrEqualTo(price)
      : decimal(candle.high, '最高价').greaterThanOrEqualTo(price)
  }

  private takeProfitTouched(
    position: SimulationPosition,
    candle: MarketCandle,
  ): boolean {
    const price = decimal(position.takeProfitPrice!, '止盈价格')
    return position.side === 'long'
      ? decimal(candle.high, '最高价').greaterThanOrEqualTo(price)
      : decimal(candle.low, '最低价').lessThanOrEqualTo(price)
  }

  private roundPrice(value: Decimal): Decimal {
    const okx = this.state.config.okx
    if (okx) return value.div(okx.tickSize).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).mul(okx.tickSize)
    return value.toDecimalPlaces(
      this.pricePrecision,
      Decimal.ROUND_HALF_UP,
    )
  }

  private roundQuantity(value: Decimal): Decimal {
    const terms = this.state.config.ctrader
    if (terms) return value.div(terms.quantityStep).floor().mul(terms.quantityStep)
    const okx = this.state.config.okx
    if (okx) {
      const step = new Decimal(okx.contractStep).mul(okx.contractValue)
      return value.div(step).floor().mul(step)
    }
    return value.toDecimalPlaces(
      this.quantityPrecision,
      Decimal.ROUND_DOWN,
    )
  }

  private findPosition(side: PositionSide): SimulationPosition | null {
    return this.state.positions.find(position => position.side === side) ?? null
  }

  private requirePosition(side: PositionSide): SimulationPosition {
    const position = this.findPosition(side)
    if (position === null) throw new Error('当前没有该方向持仓')
    return position
  }

  private touch(): void {
    this.state.updatedAt = this.now()
  }
}
