import { useState, type FormEvent } from 'react'
import { WorkspaceDialog } from '../components/WorkspaceDialog'
import { validateRiskRewardPreferences, type RiskRewardPreferences } from './risk-reward-preferences'

export function RiskRewardSettingsDialog({ preferences, currency, onSave, onClose }: {
  preferences: RiskRewardPreferences
  currency?: string
  onSave: (preferences: RiskRewardPreferences) => void
  onClose: () => void
}) {
  const [mode, setMode] = useState(preferences.mode)
  const [amount, setAmount] = useState(preferences.lossAmount?.toString() ?? '')
  const [error, setError] = useState('')
  const save = (event: FormEvent) => {
    event.preventDefault()
    const input = Number(amount)
    const lossAmount = Number.isFinite(input) && input > 0 ? input : undefined
    if (mode === 'fixed-loss' && lossAmount === undefined) {
      setError('请输入大于 0 的亏损金额。')
      return
    }
    try { onSave(validateRiskRewardPreferences({ mode, lossAmount: lossAmount ?? preferences.lossAmount })) }
    catch { setError('无法保存盈亏比设置，请检查浏览器存储。') }
  }

  return <WorkspaceDialog open title="盈亏比设置" onClose={onClose}>
    <form className="risk-reward-settings" noValidate onSubmit={save}>
      <label>计算模式
        <select value={mode} onChange={event => {
          setMode(event.currentTarget.value === 'fixed-loss' ? 'fixed-loss' : 'ratio')
          setError('')
        }}>
          <option value="ratio">普通盈亏比</option>
          <option value="fixed-loss">固定亏损</option>
        </select>
      </label>
      {mode === 'fixed-loss' && <>
        <label>亏损金额{currency ? `（${currency}）` : '（账户币种）'}
          <input type="number" step="any" required value={amount} onChange={event => {
            setAmount(event.currentTarget.value)
            setError('')
          }} />
        </label>
        <p>按入场与止损价差计算参考下单量，保留小数。亏损估算仅计价格变动。</p>
      </>}
      {error && <p role="alert">{error}</p>}
      <div className="workspace-dialog-actions">
        <button type="button" onClick={onClose}>取消</button>
        <button type="submit" className="primary">保存</button>
      </div>
    </form>
  </WorkspaceDialog>
}
