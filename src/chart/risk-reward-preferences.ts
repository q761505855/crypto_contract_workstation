import { ctraderStorage } from '../storage/ctrader-storage'
import { writePreference } from '../storage/preference-events'

export const RISK_REWARD_KEY = 'chart.riskReward.v1'
export interface RiskRewardPercentage {
  capital: number
  percent: number
}

export type RiskRewardPreferences = { lossAmount?: number; percentage?: RiskRewardPercentage } & (
  | { mode: 'ratio' }
  | { mode: 'fixed-loss'; lossAmount: number }
  | { mode: 'fixed-loss-percent'; percentage: RiskRewardPercentage }
)

const DEFAULT_RISK_REWARD: RiskRewardPreferences = { mode: 'ratio' }

export function isPositiveRiskRewardAmount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

export function isRiskRewardPercent(value: unknown): value is number {
  return isPositiveRiskRewardAmount(value) && value <= 100
}

export function validateRiskRewardPreferences(value: unknown): RiskRewardPreferences {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('riskReward 盈亏比设置无效')
  const { mode, lossAmount, percentage } = value as Record<string, unknown>
  if (mode !== 'ratio' && mode !== 'fixed-loss' && mode !== 'fixed-loss-percent') throw new Error('riskReward 盈亏比模式无效')
  if (lossAmount !== undefined && !isPositiveRiskRewardAmount(lossAmount)) throw new Error('riskReward 亏损金额必须大于 0')
  let validatedPercentage: RiskRewardPercentage | undefined
  if (percentage !== undefined) {
    if (!percentage || typeof percentage !== 'object' || Array.isArray(percentage)) throw new Error('riskReward 亏损百分比设置无效')
    const { capital, percent } = percentage as Record<string, unknown>
    if (!isPositiveRiskRewardAmount(capital)) throw new Error('riskReward 账户资金必须大于 0')
    if (!isRiskRewardPercent(percent)) throw new Error('riskReward 亏损百分比必须大于 0 且不超过 100%')
    validatedPercentage = { capital, percent }
  }
  const saved = { ...(lossAmount === undefined ? {} : { lossAmount }), ...(validatedPercentage && { percentage: validatedPercentage }) }
  if (mode === 'fixed-loss') {
    if (lossAmount === undefined) throw new Error('riskReward 亏损金额必须大于 0')
    return { mode, ...saved, lossAmount }
  }
  if (mode === 'fixed-loss-percent') {
    if (!validatedPercentage) throw new Error('riskReward 请填写账户资金和亏损百分比')
    return { mode, ...saved, percentage: validatedPercentage }
  }
  return { mode, ...saved }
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
