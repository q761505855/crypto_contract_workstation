import { ctraderStorage } from '../storage/ctrader-storage'
import { writePreference } from '../storage/preference-events'

export const RISK_REWARD_KEY = 'chart.riskReward.v1'
export type RiskRewardPreferences =
  | { mode: 'ratio'; lossAmount?: number }
  | { mode: 'fixed-loss'; lossAmount: number }

const DEFAULT_RISK_REWARD: RiskRewardPreferences = { mode: 'ratio' }

export function validateRiskRewardPreferences(value: unknown): RiskRewardPreferences {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('riskReward 盈亏比设置无效')
  const { mode, lossAmount } = value as Record<string, unknown>
  if (mode === 'ratio' && lossAmount === undefined) return { mode }
  if (mode !== 'ratio' && mode !== 'fixed-loss') throw new Error('riskReward 盈亏比模式无效')
  if (typeof lossAmount !== 'number' || !Number.isFinite(lossAmount) || lossAmount <= 0) {
    throw new Error('riskReward 亏损金额必须为大于 0 的有限数字')
  }
  return { mode, lossAmount }
}

export function readRiskRewardPreferences(storage: Pick<Storage, 'getItem'> = ctraderStorage): RiskRewardPreferences {
  try {
    const value = storage.getItem(RISK_REWARD_KEY)
    if (value !== null) return validateRiskRewardPreferences(JSON.parse(value))
  } catch { /* Use the default when browser storage is unavailable or invalid. */ }
  return DEFAULT_RISK_REWARD
}

export function saveRiskRewardPreferences(preferences: RiskRewardPreferences,
  storage: Pick<Storage, 'getItem' | 'setItem'> = ctraderStorage): RiskRewardPreferences {
  const validated = validateRiskRewardPreferences(preferences)
  writePreference(storage, RISK_REWARD_KEY, JSON.stringify(validated))
  return validated
}
