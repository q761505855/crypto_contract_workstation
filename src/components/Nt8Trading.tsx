import { useEffect, useRef, useState } from 'react'
import Decimal from 'decimal.js'
import type { ChartOrderPlacement } from '../chart/fixed-risk-order-picker'
import { displayAmount } from '../format-amount'
import type { LiveMarketStatus } from '../market-data/live-models'
import { readNt8Accounts, sendNt8Instruction, validLimit, type Nt8Account, type Nt8Instruction } from '../market-data/nt8/trading'
import type { PositionSide } from '../simulation/models'
import { PanelToggle } from './PanelToggle'
import { OrderAccount, OrderChoices } from './TradingWorkspace'
import { WorkspaceDialog } from './WorkspaceDialog'
import { LiveStatus } from './panels'

const labels = { sim: '本机模拟', paper: 'Rithmic 模拟', live: '实盘' }
const states: Record<string, string> = {
  Initialized: '初始化', Accepted: '已接受', Submitted: '已提交', Working: '挂单中', PartFilled: '部分成交',
  CancelPending: '撤单中', CancelSubmitted: '已申请撤单', Cancelled: '已撤销', Filled: '已成交', Rejected: '已拒绝',
}
const position = (n: number) => n ? (n > 0 ? '多 ' : '空 ') + Math.abs(n) + ' 张' : '空仓'
const accountLabel = (a: Nt8Account) => labels[a.kind] + ' · ' + a.name + ' · ' + a.connection

export function Nt8Trading({ symbol, tick, status, onPick, onClose }: {
  symbol: string
  tick?: number
  status: LiveMarketStatus
  onPick(placement?: ChartOrderPlacement): void
  onClose(): void
}) {
  const [accounts, setAccounts] = useState<Nt8Account[]>([])
  const [selected, select] = useState('')
  const [notice, setNotice] = useState('正在读取 NT8 账户…')
  const [revision, refresh] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let timer: ReturnType<typeof setTimeout>
    async function poll() {
      try {
        const items = await readNt8Accounts(symbol, signal)
        if (signal.aborted) return
        setAccounts(items)
        select(current => items.some(a => a.id === current) ? current : '')
        setNotice(items.length ? '' : '没有已连接的账户，请检查 NT8。')
      } catch {
        if (signal.aborted) return
        setAccounts([])
        select('')
        setNotice('无法读取账户，正在重连。请在 NT8 核对订单状态。')
      }
      timer = setTimeout(poll, 1000)
    }
    void poll()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [symbol, revision])
  const account = accounts.find(a => a.id === selected)

  return <aside className="order-panel side-panel nt8-order" aria-label="NT8 下单面板">
    <header className="panel-heading"><h2>NT8 下单</h2><PanelToggle label="下单面板" expanded controls="workspace-order-content" direction="right" onToggle={onClose} /></header>
    <label className="panel-field">交易账户
      <select aria-label="NT8 交易账户" value={selected} onChange={e => select(e.target.value)}>
        <option value="">请选择账户</option>
        {accounts.map(a => <option key={a.id} value={a.id}>{accountLabel(a)}</option>)}
      </select>
    </label>
    {notice && <p className="muted-text" role="status">{notice}</p>}
    {account && <Ticket key={account.id} account={account} symbol={symbol} tick={tick} status={status} onPick={onPick}
      onComplete={() => refresh(n => n + 1)} />}
    <details><summary>行情状态</summary><LiveStatus status={status} trading /></details>
  </aside>
}

function Ticket({ account, symbol, tick, status, onPick, onComplete }: {
  account: Nt8Account
  symbol: string
  tick?: number
  status: LiveMarketStatus
  onPick(placement?: ChartOrderPlacement): void
  onComplete(): void
}) {
  const [direction, setDirection] = useState<PositionSide>('long')
  const [kind, setKind] = useState<'market' | 'limit'>('market')
  const [size, setSize] = useState('1')
  const [price, setPrice] = useState('')
  const [confirm, setConfirm] = useState<{ order: Nt8Instruction; net: number }>()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [uncertain, setUncertain] = useState(false)
  const lastTicket = useRef('')
  const [picking, setPicking] = useState(false)
  const live = account.kind === 'live'
  const limit = kind === 'limit'
  const buy = direction === 'long'
  const quantity = Number(size)
  const book = status.nt8
  const ready = status.connection === 'connected' && book?.mode === 'nt8' && book.upstream === 'connected' &&
    book.subscribed && !book.recovery && Number(book.bid) > 0 && Number(book.ask) > Number(book.bid)
  const problem = !tick ? '暂仅支持具体月份的期货合约。' : !account.enabled ? '当前账户不可下单。'
    : !ready ? '等待 NT8 实时买卖盘口，暂停下单。'
    : !Number.isInteger(quantity) || quantity < 1 || quantity > 2147483647 ? '合约张数必须是正整数。'
    : limit && !validLimit(price, tick) ? '限价须为 ' + tick + ' 的正整数倍。' : ''
  const order = confirm?.order
  const cancelling = order?.action === 'cancel'
  const pending = cancelling && account.orders.find(o => o.id === order.cancel)
  const blocked = busy || uncertain || lastTicket.current === account.ticket
  const stale = cancelling ? !pending || !pending.canCancel : !!problem || confirm?.net !== account.position
  const currency = account.currency === 'UsDollar' ? 'USD' : account.currency
  const estimated = !account.openingEquity || account.equity === null
  const pnl = account.openingEquity && account.equity !== null ? account.equity - account.openingEquity
    : account.realized === null || account.unrealized === null ? null : account.realized + account.unrealized
  const netAfter = order ? account.position + (order.action === 'buy' ? order.quantity : -order.quantity) : account.position

  useEffect(() => {
    if (!picking || !tick) return
    const rounded = (raw: number) => new Decimal(raw).div(tick).round().mul(tick).toString()
    onPick({
      stage: 'entry', needsStop: false, currency,
      preview: raw => ({ side: direction, price: rounded(raw) }),
      submit: raw => { setPrice(rounded(raw)); setPicking(false) },
      cancel: () => setPicking(false),
    })
    return () => onPick()
  }, [picking, tick, currency, direction, onPick])

  async function send() {
    if (!order || blocked || stale || lastTicket.current === account.ticket) return
    lastTicket.current = account.ticket
    setBusy(true)
    setMessage('')
    try {
      const error = await sendNt8Instruction(symbol, account, order)
      setMessage(error ?? (cancelling ? '撤单请求已发送，请核对状态。' : '已发送到 NT8，请核对订单状态。'))
    } catch {
      setUncertain(true)
      setMessage('未收到明确回执，订单可能已发送。请先到 NT8 核对，避免重复操作。')
    } finally {
      setBusy(false)
      setConfirm(undefined)
      onComplete()
    }
  }

  return <>
    {live && <p className="panel-warning">实盘或未识别账户 · 每笔须在 NT8 确认</p>}
    <OrderAccount currency={currency} balance={account.balance} equity={account.equity} pnl={pnl} floating={account.unrealized} estimated={estimated} />
    <div className="order-context"><span>已实现盈亏</span><span>{account.realized === null ? '—' : displayAmount(account.realized)}</span></div>
    <div className="order-context"><strong>{symbol}</strong><span>{position(account.position)}</span></div>
    {tick && <>
      <OrderChoices limit={limit} direction={direction} disabled={busy || picking} onType={setKind} onSide={setDirection} />
      <label className="panel-field">合约张数<input type="number" min="1" step="1" value={size} onChange={e => setSize(e.target.value)} /></label>
      {limit && <>
        <label className="panel-field">限价<input type="number" min={tick} step={tick} value={price} onChange={e => setPrice(e.target.value)} /></label>
        <button type="button" onClick={() => setPicking(!picking)}>{picking ? '取消选点' : '图表选价'}</button>
      </>}
      <div className="button-row"><button type="button" className={buy ? 'long-button' : 'short-button'}
        disabled={blocked || picking || !!problem} onClick={() => setConfirm({ net: account.position,
          order: { action: buy ? 'buy' : 'sell', kind, quantity, price: limit ? Number(price) : 0 } })}>
        {live ? '实盘' : '模拟'} · {limit ? '限价' : '市价'}{buy ? '买入' : '卖出'}
      </button></div>
    </>}
    {problem && <p className="muted-text">{problem}</p>}
    {message && <p role="status" className={uncertain ? 'panel-error' : 'panel-warning'}>{message}</p>}
    {uncertain && <button type="button" onClick={() => { setMessage(''); setUncertain(false) }}>已在 NT8 核对</button>}
    {account.orders.length > 0 && <section className="nt8-orders" aria-label="工作台订单"><h3>工作台订单 · {symbol}</h3>
      {account.orders.map(o => <div key={o.id}>
        <span>{o.action === 'buy' ? '买' : '卖'} {o.filled}/{o.quantity} 张 · {o.price || '市价'}</span>
        <span className={o.state === 'Rejected' ? 'loss' : ''}>{states[o.state] ?? o.state}</span>
        {o.canCancel && <button type="button" disabled={blocked || picking} onClick={() => setConfirm({ net: account.position,
          order: { action: 'cancel', cancel: o.id, quantity: 0, price: 0 } })}>撤单</button>}
      </div>)}</section>}
    <WorkspaceDialog open={!!order} title={live ? '实盘交易确认' : '模拟交易确认'} closeDisabled={busy} onClose={() => setConfirm(undefined)}
      actions={<>
        <button type="button" disabled={busy} onClick={() => setConfirm(undefined)}>返回</button>
        <button type="button" disabled={blocked || stale} onClick={() => void send()}>{busy ? '等待 NT8…' : cancelling ? '确认撤单' : live ? '请求实盘下单' : '确认模拟下单'}</button>
      </>}>
      <p>{accountLabel(account)}</p>
      <p><strong>{symbol}</strong> · Day · {cancelling ? pending && '撤销' + (pending.action === 'buy' ? '买单' : '卖单') + ' ' + pending.quantity + ' 张 @ ' + pending.price :
        order && (order.action === 'buy' ? '买入' : '卖出') + ' ' + order.quantity + ' 张 · ' + (order.kind === 'limit' ? '限价 ' + order.price : '市价')}</p>
      {!cancelling && <p>当前{position(account.position)} · 全部成交后预计{position(netAfter)}</p>}
      {live && <p className="panel-warning">可能影响真实资金。请在 NT8 本机弹窗中再次核对并确认。</p>}
      {stale && !busy && <p role="alert">交易状态已变化，请返回重新核对。</p>}
    </WorkspaceDialog>
  </>
}
