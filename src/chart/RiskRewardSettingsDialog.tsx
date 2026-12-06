import { useState, type FormEvent } from 'react'
import { WorkspaceDialog } from '../components/WorkspaceDialog'
import { validateRiskRewardPreferences, type RiskRewardPreferences } from './risk-reward-preferences'

export function RiskRewardSettingsDialog({ preferences, currency, onSave, onClose }: {
  preferences: RiskRewardPreferences
  currency?: string
  onSave: (preferences: RiskRewardPreferences) => void
  onClose: () => void
}) {
  const [fixedLoss, setFixedLoss] = useState(preferences.mode !== 'ratio')
  const [lossUnit, setLossUnit] = useState(preferences.mode === 'fixed-loss-percent' ? 'percent' : 'amount')
  const [amount, setAmount] = useState(preferences.lossAmount?.toString() ?? '')
  const [capital, setCapital] = useState(preferences.percentage?.capital.toString() ?? '')
  const [percent, setPercent] = useState(preferences.percentage?.percent.toString() ?? '')
  const [error, setError] = useState('')
  const currencyLabel = currency ?? '账户币种'
  const save = (event: FormEvent) => {
    event.preventDefault()
    const mode = !fixedLoss ? 'ratio' : lossUnit === 'amount' ? 'fixed-loss' : 'fixed-loss-percent'
    const amountInput = Number(amount)
    const validAmount = Number.isFinite(amountInput) && amountInput > 0
    let validated: RiskRewardPreferences
    try {
      validated = validateRiskRewardPreferences({
        mode,
        lossAmount: mode === 'fixed-loss' || validAmount ? amountInput : preferences.lossAmount,
        percentage: mode === 'fixed-loss-percent' ? { capital: Number(capital), percent: Number(percent) } : preferences.percentage,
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
        <label>亏损额度方式
          <select value={lossUnit} onChange={event => {
            setLossUnit(event.currentTarget.value === 'percent' ? 'percent' : 'amount')
            setError('')
          }}>
            <option value="amount">按金额</option>
            <option value="percent">按百分比</option>
          </select>
        </label>
        {lossUnit === 'amount' ? <label>亏损金额（{currencyLabel}）
          <input type="number" step="any" required value={amount} onChange={event => {
            setAmount(event.currentTarget.value)
            setError('')
          }} />
        </label> : <>
          <label>账户资金（{currencyLabel}）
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
          <p>亏损额度按手动填写的账户资金乘以亏损百分比计算。</p>
        </>}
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
