import { useState } from 'react'
import Decimal from 'decimal.js'
import { formatDisplayTime } from '../format-display-time'
import { displayAmount } from '../format-amount'
import { activeOrder, cancelOrder, closeOrder, estimate, executionRows, levels, quoteUnit, riskOrder, roundTick, type RequestOrder } from '../market-data/nt8/positions'
import type { Nt8Account, Nt8Order } from '../market-data/nt8/trading'
import { riskPricePercent, riskTriggerPrice, type RiskInputMode } from '../simulation/risk-price'
import { WorkspaceDialog } from './WorkspaceDialog'
import { BalanceChart } from './ReviewStatistics'
import { PanelToggle } from './PanelToggle'
import type { TradingTab } from './TradingWorkspace'

export const orderStates: Record<string, string> = {
  Initialized: '初始化', Accepted: '已接受', Submitted: '已提交', Working: '挂单中', PartFilled: '部分成交',
  CancelPending: '撤单中', CancelSubmitted: '已申请撤单', Cancelled: '已撤销', Filled: '已成交', Rejected: '已拒绝',
  ChangePending: '改价中', ChangeSubmitted: '已申请改价',
}
const orderRoles = { entry: '入场', reduce: '减仓', target: '止盈', stop: '止损', external: 'NT8 外部' }
const orderName = (o: Nt8Order) => (orderRoles[o.role ?? 'entry'] ?? '委托') + ' · ' +
  (o.type === 'StopMarket' ? '止损市价' : o.type === 'StopLimit' ? '止损限价' : o.price ? '限价' : '市价') + (o.action === 'buy' ? '买入' : '卖出')
const amount = (n?: number | null) => n == null ? '—' : displayAmount(n)
const signed = (n?: number | null) => <span className={!n ? '' : n > 0 ? 'profit' : 'loss'}>{amount(n)}</span>
const targets = ['takeProfit', 'stopLoss'] as const

type ActionProps = { account: Nt8Account; tick: number; request: RequestOrder }

function RiskEditor({ account: a, tick, request }: ActionProps) {
  const current = levels(a)
  const [mode, setMode] = useState<RiskInputMode>('price')
  const [values, setValues] = useState({ takeProfit: String(current.takeProfit || ''), stopLoss: String(current.stopLoss || '') })
  const p = { side: a.position > 0 ? 'long' as const : 'short' as const, entryPrice: String(a.average) }
  const trigger = (key: typeof targets[number]) => {
    const decimal = riskTriggerPrice(values[key], mode, p, key === 'takeProfit' ? 'take-profit' : 'stop-loss', 12)
    return decimal ? roundTick(decimal.toNumber(), tick) : 0
  }
  function change(next: RiskInputMode) {
    const convert = (key: typeof targets[number]) => {
      const price = trigger(key)
      return !price ? '' : next === 'price' ? String(price) :
        riskPricePercent(new Decimal(price), p, key === 'takeProfit' ? 'take-profit' : 'stop-loss')
    }
    setValues({ takeProfit: convert('takeProfit'), stopLoss: convert('stopLoss') })
    setMode(next)
  }
  return <>
    <label className="panel-field">设置方式<select value={mode} onChange={e => change(e.target.value as RiskInputMode)}>
      <option value="price">按价格</option><option value="percent">按百分比（相对开仓均价）</option>
    </select></label>
    {targets.map(key => {
      const label = key === 'takeProfit' ? '止盈' : '止损'
      const price = trigger(key)
      return <div key={key}>
        <label className="panel-field">{label}{mode === 'price' ? '价格' : '百分比'}<input type="number" step="any" value={values[key]}
          onChange={e => setValues({ ...values, [key]: e.target.value })} /></label>
        <p className="muted-text">触发价 {price || '—'} · 预计盈亏 {signed(price ? estimate(a, price) : null)} {quoteUnit(a)}</p>
        <div className="compact-actions">
          <button type="button" disabled={!price} onClick={() => request(riskOrder({ ...current, [key]: price }))}>设置{label}</button>
          <button type="button" disabled={!current[key]} onClick={() => request(riskOrder({ ...current, [key]: 0 }))}>取消{label}</button>
        </div>
      </div>
    })}
    <p className="muted-text">当前止盈 {current.takeProfit || '未设置'} / 止损 {current.stopLoss || '未设置'}。按最小跳动取整，估算不含费用和滑点。</p>
    <button type="button" disabled={!trigger('takeProfit') || !trigger('stopLoss')}
      onClick={() => request(riskOrder({ takeProfit: trigger('takeProfit'), stopLoss: trigger('stopLoss') }))}>同时设置止盈止损</button>
  </>
}

function Position({ account: a, tick, symbol, request }: ActionProps & { symbol: string }) {
  const [editing, edit] = useState<'止盈止损' | '减仓和平仓' | '仓位详情'>()
  const size = Math.abs(a.position)
  const [quantity, setQuantity] = useState(String(size))
  const side = a.position > 0 ? '多仓' : '空仓'
  const current = levels(a)
  const submit: RequestOrder = order => { edit(undefined); request(order) }
  return <article className="compact-position" data-testid="nt8-position">
    <div className="position-summary">
      <div><span className={a.position > 0 ? 'profit' : 'loss'}>{side} · {size} 张</span><span>{symbol}</span><span>{a.name}</span></div>
      <dl className="position-values">
        <div><dt>开仓均价</dt><dd>{a.average}</dd></div><div><dt>当前价格</dt><dd>{a.mark || '—'}</dd></div>
        <div><dt>浮动盈亏</dt><dd>{signed(a.positionPnl)} {quoteUnit(a)}</dd></div>
        <div><dt>止盈 / 止损</dt><dd>{current.takeProfit || '—'} / {current.stopLoss || '—'}</dd></div>
        <div><dt>合约点值</dt><dd>{a.pointValue} {quoteUnit(a)}</dd></div>
        <div><dt>开仓时间</dt><dd>{a.openedAt ? formatDisplayTime(a.openedAt) : '—'}</dd></div>
      </dl>
    </div>
    <div className="position-actions">
      <button type="button" onClick={() => edit('止盈止损')}>止盈止损</button>
      <button type="button" onClick={() => edit('减仓和平仓')}>减仓 / 平仓</button>
      <button type="button" className="text-button" onClick={() => edit('仓位详情')}>详情</button>
    </div>
    <WorkspaceDialog open={!!editing} title={side + ' · ' + editing} onClose={() => edit(undefined)}>
      <p>{a.name} · {symbol} · {side} {size} 张 · 均价 {a.average}</p>
      {editing === '止盈止损' && <RiskEditor account={a} tick={tick} request={submit} />}
      {editing === '减仓和平仓' && <>
        <label className="panel-field">减仓张数<input type="number" min={1} max={size} step={1} value={quantity} onChange={e => setQuantity(e.target.value)} /></label>
        <div className="compact-actions">{[25, 50, 75].map(n => <button type="button" key={n} disabled={size * n < 100}
          onClick={() => submit(closeOrder(Math.floor(size * n / 100)))}>减 {n}%</button>)}</div>
        <div className="button-row"><button type="button" disabled={!Number.isInteger(+quantity) || +quantity < 1 || +quantity > size}
          onClick={() => submit(closeOrder(+quantity))}>按张数减仓</button>
          <button type="button" className="danger-button" onClick={() => submit(closeOrder(size))}>全部平仓</button></div>
        <p className="muted-text">按整张向下取整。全平仅处理本合约净仓和工作台保护单，其余挂单仍可能成交。</p>
      </>}
      {editing === '仓位详情' && <dl className="detail-list">
        <div><dt>名义价值</dt><dd>{a.mark ? displayAmount(size * a.mark * a.pointValue!) + ' ' + quoteUnit(a) : '—'}</dd></div>
        <div><dt>最小跳动</dt><dd>{tick} · 每跳 {amount(tick * a.pointValue!)} {quoteUnit(a)}</dd></div>
        <div><dt>止盈预计盈亏</dt><dd>{signed(current.takeProfit ? estimate(a, current.takeProfit) : null)}</dd></div>
        <div><dt>止损预计盈亏</dt><dd>{signed(current.stopLoss ? estimate(a, current.stopLoss) : null)}</dd></div>
      </dl>}
      <button className="dialog-done" type="button" onClick={() => edit(undefined)}>完成</button>
    </WorkspaceDialog>
  </article>
}

export type DockProps = { tab: TradingTab; onTabChange(tab: TradingTab): void; onClose(): void }
export function Nt8Dock({ account: a, symbol, tick, request, tab, onTabChange, onClose }: DockProps & {
  account?: Nt8Account; symbol: string; tick?: number; request?: RequestOrder
}) {
  const pending = a?.orders.filter(activeOrder) ?? []
  const fills = a?.executions ? executionRows(a) : []
  const closed = fills.filter(f => f.pnl !== null)
  const wins = closed.filter(f => f.pnl! > 0).length
  const gross = closed.reduce((sum, f) => sum + f.pnl!, 0)
  const fees = fills.reduce((sum, f) => sum + f.costs, 0)
  let running = 0, peak = 0
  const curve = [{ timestamp: fills[0]?.time ?? null, balance: '0', drawdown: '0' }, ...fills.map(f => {
    running += (f.pnl ?? 0) - f.costs
    peak = Math.max(peak, running)
    return { timestamp: f.time, balance: String(running), drawdown: String(running - peak) }
  })]
  const labels: [TradingTab, string][] = [['positions', '持仓 (' + (a?.position ? 1 : 0) + ')'],
    ['orders', '挂单 (' + pending.length + ')'], ['trades', '成交记录'], ['stats', '复盘统计'], ['ledger', '账户流水']]
  return <section className="simulation-dock" aria-label="NT8 持仓与交易面板">
    <header className="dock-heading">
      <div role="tablist" aria-label="交易记录类别">{labels.map(([key, label]) =>
        <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => onTabChange(key)}>{label}</button>)}</div>
      <PanelToggle label="持仓面板" expanded controls="workspace-dock-content" direction="down" onToggle={onClose} />
    </header>
    <div className="dock-body" role="tabpanel">
      {!a || !request ? <p className="muted-text">请先在下单面板选择 NT8 交易账户。</p> :
        !a.executions || !tick ? <p className="muted-text">持仓管理需要新版 NT8 插件和具体月份的期货合约。</p> : <>
          {tab === 'positions' && (a.position ? <Position key={[a.id, a.position, a.openedAt].join(':')} account={a} symbol={symbol} tick={tick} request={request} /> :
            <p className="muted-text">{a.name} · {symbol} · 当前无持仓</p>)}
          {tab === 'orders' && (!pending.length ? <p className="muted-text">当前无待成交挂单</p> : pending.map(o =>
            <article key={o.id} className="compact-position">
              <div className="position-summary">
                <div><span className={o.action === 'buy' ? 'profit' : 'loss'}>{orderName(o)}</span><span>{symbol}</span><span>{orderStates[o.state] ?? o.state}</span></div>
                <dl className="position-values">
                  <div><dt>委托价</dt><dd>{o.price || '市价'}</dd></div><div><dt>成交 / 委托</dt><dd>{o.filled} / {o.quantity} 张</dd></div>
                  <div><dt>止盈 / 止损</dt><dd>{o.takeProfit || (o.role === 'target' ? o.price : '—')} / {o.stopLoss || (o.role === 'stop' ? o.price : '—')}</dd></div>
                  <div><dt>委托时间</dt><dd>{o.time ? formatDisplayTime(o.time) : '—'}</dd></div>
                </dl>
              </div>
              <div className="position-actions">{o.canCancel ? <button type="button" onClick={() => request(cancelOrder(o))}>撤单</button>
                : (o.role === 'target' || o.role === 'stop') && a.position ? <button type="button"
                  onClick={() => request(riskOrder({ ...levels(a), [o.role === 'target' ? 'takeProfit' : 'stopLoss']: 0 }))}>撤销{orderRoles[o.role]}</button>
                  : <span className="muted-text">在 NT8 管理</span>}</div>
            </article>))}
          {['trades', 'stats', 'ledger'].includes(tab) && <>
            <p className="muted-text">{a.name} · {symbol} · NT8 已加载的最近 {fills.length} 笔成交（最多 500 笔）。按均价估算平仓损益，缺少成本时显示 —。{tab === 'ledger' && '仅含本合约成交产生的流水。'}</p>
            {tab === 'stats' ? <div className="review-dashboard"><div className="review-panels">
            <BalanceChart points={curve} currency={quoteUnit(a)} balanceLabel="累计净变动" orderLabel="按成交顺序" absoluteDrawdown
              note="仅汇总当前合约已知平仓损益并扣除已返回费用，回撤按金额显示。" />
            <dl className="position-values">
              <div><dt>成交张数</dt><dd>{fills.reduce((sum, f) => sum + f.quantity, 0)}</dd></div>
              <div><dt>平仓成交 / 盈利</dt><dd>{closed.length} / {wins}</dd></div>
              <div><dt>平仓胜率</dt><dd>{closed.length ? (100 * wins / closed.length).toFixed(1) + '%' : '—'}</dd></div>
              <div><dt>已知毛盈亏</dt><dd>{signed(gross)} {quoteUnit(a)}</dd></div>
              <div><dt>佣金及费用</dt><dd>{amount(fees)}</dd></div>
              <div><dt>最大盈利 / 亏损</dt><dd>{signed(Math.max(0, ...closed.map(f => f.pnl!)))} / {signed(Math.min(0, ...closed.map(f => f.pnl!)))}</dd></div>
            </dl></div></div> : <table className="nt8-fills">
              <thead><tr><th>时间</th><th>操作</th><th>方向</th><th>成交价</th><th>张数</th><th>平仓盈亏</th><th>费用</th><th>{tab === 'ledger' ? '净变动' : '净仓'}</th></tr></thead>
              <tbody>{fills.reverse().map(f => <tr key={f.number}>
                <td>{formatDisplayTime(f.time, undefined, 'second')}</td><td>{f.role === 'target' || f.role === 'stop' ? orderRoles[f.role] : f.label}</td>
                <td>{f.action === 'buy' ? '买入' : '卖出'}</td><td>{f.price}</td><td>{f.quantity}</td>
                <td>{signed(f.pnl)}</td><td>{amount(f.costs)}</td><td>{tab === 'ledger' ? signed(f.closed && f.pnl === null ? null : (f.pnl ?? 0) - f.costs) : f.net}</td>
              </tr>)}</tbody>
            </table>}
          </>}
        </>}
    </div>
  </section>
}
