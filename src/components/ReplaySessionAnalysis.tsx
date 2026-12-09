import { useState } from 'react'
import { displayAmount, displayRate } from '../format-amount'
import type { ReplaySession } from '../replay/models'
import type { SimulationState } from '../simulation/models'
import { analyzeReplaySessions, SESSION_ANALYSIS_BASE, type SessionAnalysisMetrics } from '../simulation/session-analysis'
import type { SimulationStateStore } from '../storage/simulation-state-store'
import { BalanceChart } from './ReviewStatistics'

const percent = (value: string | null) => value === null ? '—' : displayRate(value)
const ratio = (value: string | null) => value === null ? '—' : value === 'Infinity' ? '∞' : displayAmount(value)

function MetricCards({ metrics }: { metrics: SessionAnalysisMetrics }) {
  const cards = [
    ['已入账收益率', percent(metrics.returnRate), `期末 ${displayAmount(metrics.points.at(-1)!.balance)} 点`, Number(metrics.returnRate)],
    ['最大回撤', percent(metrics.maxDrawdown), '按已入账资金曲线', -Number(metrics.maxDrawdown)],
    ['盈利因子', ratio(metrics.profitFactor), '总盈利 ÷ 总亏损绝对值'],
    ['胜率', percent(metrics.winRate), '盈利仓位 ÷ 盈亏仓位'],
    ['盈亏比', metrics.payoffRatio === null ? '—' : `${ratio(metrics.payoffRatio)} : 1`, '平均盈利 ÷ 平均亏损绝对值'],
    ['年化夏普比率', ratio(metrics.sharpe), `${metrics.days} 个回放日样本`],
    ['完整平仓', metrics.completed.toLocaleString('zh-CN'), `${metrics.wins} 盈 · ${metrics.losses} 亏 · ${metrics.breakevens} 平 · ${metrics.fills} 次成交`],
    ['平均开仓敞口', percent(metrics.meanOpeningExposure), `${metrics.openingSamples} 笔 · 名义金额 ÷ 开仓前钱包余额`],
  ] as const

  return <dl className="review-metrics">
    {cards.map(([label, value, caption, tone]) => <div key={label} className="review-card review-metric">
      <dt>{label}</dt><dd className={tone ? tone > 0 ? 'profit' : 'loss' : undefined}>{value}</dd><dd className="review-caption">{caption}</dd>
    </div>)}
  </dl>
}

export function ReplaySessionAnalysis({ selected, titleOf, activeState, store, busy, analyzing, onBusyChange }: {
  selected: readonly ReplaySession[]
  titleOf(session: ReplaySession): string
  activeState: SimulationState | null
  store: Pick<SimulationStateStore, 'load'>
  busy: boolean
  analyzing: boolean
  onBusyChange(busy: boolean): void
}) {
  const [result, setResult] = useState<{
    report: ReturnType<typeof analyzeReplaySessions>
    titles: Map<string, string>
    readErrors: Set<string>
  }>()
  const [chartId, setChartId] = useState('')
  const [error, setError] = useState('')
  const chart = result?.report.sessions.find(row => row.id === chartId)?.metrics ?? result?.report.combined

  async function run() {
    onBusyChange(true)
    setResult(undefined)
    setError('')
    setChartId('')
    try {
      const readErrors = new Set<string>()
      const loaded = await Promise.allSettled(selected.map(async session =>
        activeState?.sessionId === session.id ? activeState : store.load(session.id)))
      const inputs = selected.map((session, index) => {
        const read = loaded[index]
        if (read.status === 'rejected') readErrors.add(session.id)
        return { session, state: read.status === 'fulfilled' ? read.value : undefined }
      })
      setResult({ report: analyzeReplaySessions(inputs), titles: new Map(selected.map(session => [session.id, titleOf(session)])), readErrors })
    } catch (reason) {
      setError(`无法计算会话指标：${reason instanceof Error ? reason.message : String(reason)}`)
    } finally {
      onBusyChange(false)
    }
  }

  return <section className="replay-analysis" aria-label="会话分析">
    <div className="replay-analysis-header">
      <h3>会话分析</h3>
      <button type="button" className="dialog-done" disabled={busy || !selected.length} onClick={() => void run()}>分析所选会话</button>
    </div>
    <p className="muted-text">{selected.length ? `已勾选 ${selected.length} 个会话` : '勾选一个或多个会话开始分析'} · 统一初始资金 {displayAmount(SESSION_ANALYSIS_BASE, 0)} 点</p>
    {analyzing && <p role="status">正在读取会话并计算指标…</p>}
    {error && <p className="panel-error" role="alert">{error}</p>}
    {result && <div className="review-dashboard">
      <p className="muted-text" role="status">{result.report.count ? `已分析 ${result.report.count} / ${result.report.sessions.length} 个会话` : '所选会话暂无可分析的成交和资金流水'}</p>
      {chart && <>
        <label className="replay-analysis-view">查看<select value={chartId} onChange={event => setChartId(event.target.value)}>
          <option value="">合并表现（会话等权）</option>
          {result.report.sessions.filter(row => row.metrics).map(row => <option key={row.id} value={row.id}>{result.titles.get(row.id)}</option>)}
        </select></label>
        <MetricCards metrics={chart} />
        <BalanceChart key={chartId} points={chart.points} currency="点" balanceLabel="标准化余额" orderLabel="按资金变动顺序"
          note="含已实现盈亏、交易费用、隔夜费和资金费。剔除手动调账及浮动盈亏。" />
      </>}
      <div className="replay-analysis-table" tabIndex={0} role="region" aria-label="会话对比">
        <table>
          <thead><tr>{['会话', '收益率', '最大回撤', '盈利因子', '胜率', '盈亏比', '夏普', '平仓数'].map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
          <tbody>{result.report.sessions.map(row => <tr key={row.id}>
            <th scope="row">{result.titles.get(row.id)}</th>
            {row.metrics ? <>
              <td>{percent(row.metrics.returnRate)}</td><td>{percent(row.metrics.maxDrawdown)}</td><td>{ratio(row.metrics.profitFactor)}</td>
              <td>{percent(row.metrics.winRate)}</td><td>{ratio(row.metrics.payoffRatio)}</td><td>{ratio(row.metrics.sharpe)}</td><td>{row.metrics.completed}</td>
            </> : <td colSpan={7}>{result.readErrors.has(row.id) ? '读取失败' : row.status === 'empty' ? '无成交' : '成交或资金流水缺失'}</td>}
          </tr>)}</tbody>
        </table>
      </div>
      <details className="replay-analysis-method">
        <summary>计算口径</summary>
        <p>每个会话按「统一资金 ÷ 原始本金」同比换算成交盈亏和费用，保留原始开仓及加减仓结果。合并曲线沿历史时间汇总，并取各会话标准化余额的等权平均。无成交或记录缺失的会话不计入。</p>
        <p>交易指标按完整持仓计算，合并分批减仓和成交费用。胜率排除持平仓位。有盈利且没有亏损时，盈利因子显示 ∞。</p>
        <p>夏普按 UTC 自然日的已入账收益率、零无风险利率和 √365 年化。纳入回放覆盖日，包含无资金变动的日期。样本不足或收益率无波动时显示 —。</p>
      </details>
    </div>}
  </section>
}
