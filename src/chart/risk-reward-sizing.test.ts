import { describe, expect, it } from 'vitest'
import type { CTraderTradingTerms } from '../simulation/ctrader-trading'
import type { OkxTradingTerms } from '../simulation/okx-trading'
import { cmeRiskRewardContract, fixedLossSize, percentageLossAmount, riskRewardContract } from './risk-reward-sizing'

describe('fixed-loss risk reward sizing', () => {
  it('uses cTrader lot size and converts the price loss at the stop into the account currency', () => {
    const terms: CTraderTradingTerms = {
      lotSize: '100000', minQuantity: '1000', quantityStep: '1000', maxQuantity: '1000000',
      accountCurrency: 'USD', quoteCurrency: 'JPY', quoteToUsd: 'inverse-price', usdToAccount: '1',
      tradingMode: 0, canShort: true, accountLeverage: 30, leverageTiers: [], marginMode: 'max',
      stopOutRate: '0.5', stopOutMode: 'smart', stopOutOrder: 'margin', pnlConversionFeeRate: '0',
      commission: { type: 1, rate: '0', minimumUsd: '0', minimumQuote: '0' },
    }
    const contract = riskRewardContract(terms)
    expect(contract).toMatchObject({ unit: '手', currency: 'USD' })
    expect(fixedLossSize(25, '150', '149', contract)?.toString()).toBe('0.03725')
    expect(fixedLossSize(25, '150', '151', contract)?.toString()).toBe('0.03775')
    expect(fixedLossSize(25, '150', '150', contract)).toBeUndefined()
  })

  it('preserves fractional contracts for OKX and CME', () => {
    const terms: OkxTradingTerms = {
      accountCurrency: 'USDT', contractValue: '0.01', minContracts: '1', contractStep: '1',
      maxOrderContracts: '100', tickSize: '0.01', maxLeverage: 10, tiers: [],
    }
    const okx = riskRewardContract(terms)
    expect(okx).toMatchObject({ unit: '张', currency: 'USDT' })
    expect(fixedLossSize(1.25, '20000', '19900', okx)?.toString()).toBe('1.25')
    expect(fixedLossSize(25, '19000', '18990', cmeRiskRewardContract(20))?.toString()).toBe('0.125')
  })

  it('uses the percentage of capital as the loss amount and keeps decimal precision', () => {
    const amount = percentageLossAmount({ capital: 1000.01, percent: 2.5 })
    expect(amount.toString()).toBe('25.00025')
    expect(fixedLossSize(amount, '19000', '19010', cmeRiskRewardContract(20))?.toString()).toBe('0.12500125')
    expect(percentageLossAmount({ capital: 1000.01, percent: 100 }).toString()).toBe('1000.01')
  })
})
