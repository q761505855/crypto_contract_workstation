import Decimal from 'decimal.js'
import { quoteToAccount } from '../simulation/ctrader-trading'
import type { ReplayTradingTerms } from '../simulation/okx-trading'
import type { RiskRewardPercentage } from './risk-reward-preferences'

export interface RiskRewardContract {
  unit: '手' | '张'
  currency: string
  size: Decimal.Value
  toAccount?: (loss: Decimal, stop: Decimal) => Decimal
}

export interface RiskRewardSizing {
  lossAmount: number | Decimal
  lossPercent?: number
  contract?: RiskRewardContract
  loading: boolean
}

export function riskRewardContract(terms: ReplayTradingTerms): RiskRewardContract {
  if ('lotSize' in terms) return {
    unit: '手', currency: terms.accountCurrency, size: terms.lotSize,
    toAccount: (loss, stop) => quoteToAccount(terms, loss, stop),
  }
  return { unit: '张', currency: terms.accountCurrency, size: terms.contractValue }
}

export function cmeRiskRewardContract(multiplier: number): RiskRewardContract {
  return { unit: '张', currency: 'USD', size: multiplier }
}

export function percentageLossAmount({ capital, percent }: RiskRewardPercentage): Decimal {
  return new Decimal(capital).mul(percent).div(100)
}

export function fixedLossSize(amount: number | Decimal, entry: string, stop: string, contract: RiskRewardContract) {
  const stopPrice = new Decimal(stop)
  if (!stopPrice.gt(0)) return
  const quoteLoss = new Decimal(entry).minus(stopPrice).abs().mul(contract.size)
  const lossPerUnit = contract.toAccount?.(quoteLoss, stopPrice) ?? quoteLoss
  if (!lossPerUnit.isFinite() || !lossPerUnit.gt(0)) return
  return new Decimal(amount).div(lossPerUnit)
}
