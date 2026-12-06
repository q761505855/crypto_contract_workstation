import { useState, type FormEvent } from 'react'
import { WorkspaceDialog } from '../components/WorkspaceDialog'
import { isPositiveRiskRewardAmount, isRiskRewardPercent, validateRiskRewardPreferences, type RiskRewardPreferences } from './risk-reward-preferences'
import { percentageLossAmount } from './risk-reward-sizing'

export function RiskRewardSettingsDialog({ preferences, currency, onSave, onClose }: {
  preferences: RiskRewardPreferences
  currency?: string
  onSave: (preferences: RiskRewardPreferences) => void
  onClose: () => void
}) {
  const [fixedLoss, setFixedLoss] = useState(preferences.mode !== 'ratio')
  const [capital, setCapital] = useState(preferences.percentage?.capital.toString() ?? '')
  const [percent, setPercent] = useState(preferences.percentage?.percent.toString() ?? '')
  const [error, setError] = useState('')
  const percentage = { capital: Number(capital), percent: Number(percent) }
  const lossAmount = isPositiveRiskRewardAmount(percentage.capital) && isRiskRewardPercent(percentage.percent)
    ? percentageLossAmount(percentage).toString()
    : undefined
  const save = (event: FormEvent) => {
    event.preventDefault()
    let validated: RiskRewardPreferences
    try {
      validated = validateRiskRewardPreferences({
        mode: fixedLoss ? 'fixed-loss-percent' : 'ratio',
        percentage: fixedLoss ? percentage : preferences.percentage,
      })
    } catch (invalid) {
      setError(invalid instanceof Error ? invalid.message.replace(/^riskReward /, '') : '请检查盈亏比设置。')
      return
    }
    try { onSave(validated) }
    catch { setError('无法保存盈亏比设置，请检查浏览器存储。') }
  }

  return <WorkspaceDialog open title="盈亏比设置" onClose={onClose}>
    <form className="risk-reward-settings" noValidate onSubmit={save}>
      <label>计算模式
        <select value={fixedLoss ? 'fixed-loss' : 'ratio'} onChange={event => {
          setFixedLoss(event.currentTarget.value === 'fixed-loss')
          setError('')
        }}>
          <option value="ratio">普通盈亏比</option>
          <option value="fixed-loss">固定亏损</option>
        </select>
      </label>
      {fixedLoss && <>
        <label>账户资金（{currency ?? '账户币种'}）
          <input type="number" step="any" required value={capital} onChange={event => {
            setCapital(event.currentTarget.value)
            setError('')
          }} />
        </label>
        <label>亏损百分比（%）
          <input type="number" step="any" max="100" required value={percent} onChange={event => {
            setPercent(event.currentTarget.value)
            setError('')
          }} />
        </label>
        <p>亏损额 <output aria-label="亏损额">{lossAmount === undefined ? '—' : currency ? `${lossAmount} ${currency}` : lossAmount}</output></p>
        {preferences.mode === 'fixed-loss' && <p>保存后将使用本次计算的亏损额。</p>}
      </>}
      {error && <p role="alert">{error}</p>}
      <div className="workspace-dialog-actions">
        <button type="button" onClick={onClose}>取消</button>
        <button type="submit" className="primary">保存</button>
      </div>
    </form>
  </WorkspaceDialog>
}
