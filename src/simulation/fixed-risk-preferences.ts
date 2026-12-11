import { ctraderStorage } from '../storage/ctrader-storage'
import { writePreference } from '../storage/preference-events'

export const FIXED_RISK_ORDER_KEY = 'simulation.fixedRiskOrder.v1'

export interface FixedRiskOrderPreferences {
  takeProfitEnabled: boolean
  takeProfitRatio: string
}

export const DEFAULT_FIXED_RISK_ORDER_PREFERENCES: FixedRiskOrderPreferences = { takeProfitEnabled: false, takeProfitRatio: '2' }

export function isPositiveOrderAmount(value: unknown): value is string {
  return typeof value === 'string' && /^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value) &&
    Number.isFinite(Number(value)) && Number(value) > 0
}

export function validateFixedRiskOrderPreferences(input: unknown): FixedRiskOrderPreferences {
  const value = input as Partial<FixedRiskOrderPreferences> | null | undefined
  if (typeof value?.takeProfitEnabled !== 'boolean' || !isPositiveOrderAmount(value.takeProfitRatio)) {
    throw new Error('preferences.fixedRiskOrder 须包含止盈开关和大于零的止盈比例')
  }
  return { takeProfitEnabled: value.takeProfitEnabled, takeProfitRatio: value.takeProfitRatio }
}

export function readFixedRiskOrderPreferences(storage: Pick<Storage, 'getItem'> = ctraderStorage): FixedRiskOrderPreferences | undefined {
  try {
    const raw = storage.getItem(FIXED_RISK_ORDER_KEY)
    if (raw !== null) return validateFixedRiskOrderPreferences(JSON.parse(raw))
  } catch { /* Use defaults for unavailable or damaged local preferences. */ }
  return undefined
}

export function loadFixedRiskOrderPreferences(): FixedRiskOrderPreferences {
  return readFixedRiskOrderPreferences() ?? DEFAULT_FIXED_RISK_ORDER_PREFERENCES
}

export function saveFixedRiskOrderPreferences(value: FixedRiskOrderPreferences, storage: Pick<Storage, 'getItem' | 'setItem'> = ctraderStorage): void {
  writePreference(storage, FIXED_RISK_ORDER_KEY, JSON.stringify(validateFixedRiskOrderPreferences(value)))
}
