import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { SimulationOverlayState } from '../chart/pro-chart-adapter'
import { activeOrder, cancelOrder, fixedRiskPreview, levels, nt8Overlays, positionRevision, quoteUnit, roundTick } from '../market-data/nt8/positions'
import { Nt8Dock, orderStates, type DockProps } from './Nt8Dock'
import type { ChartOrderPlacement } from '../chart/fixed-risk-order-picker'
import { displayAmount } from '../format-amount'
import type { LiveMarketStatus } from '../market-data/live-models'
import { readNt8Accounts, sendNt8Instruction, validLimit, type Nt8Account, type Nt8Entry, type Nt8Instruction, type Nt8Management } from '../market-data/nt8/trading'
import type { FixedRiskOrderSettings, LimitEntry, PositionSide } from '../simulation/models'
import { PanelToggle } from './PanelToggle'
import { FixedRiskOrderFields, OrderAccount, OrderChoices } from './TradingWorkspace'
import { WorkspaceDialog } from './WorkspaceDialog'
import { LiveStatus } from './panels'
import { PREFERENCES_RESTORED } from '../storage/preference-events'

const labels = { sim: '本机模拟', paper: 'Rithmic 模拟', live: '实盘' }
const position = (n: number) => n ? (n > 0 ? '多 ' : '空 ') + Math.abs(n) + ' 张' : '空仓'
const accountLabel = (a: Nt8Account) => labels[a.kind] + ' · ' + a.name + ' · ' + a.connection

export function Nt8Trading({ symbol, tick, status, onPick, onClose, ...workspace }: Workspace & {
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
    {!account && workspace.dock && createPortal(<Nt8Dock {...workspace.dockProps} symbol={symbol} />, workspace.dock)}
    {account && <Ticket {...workspace} key={account.id} account={account} symbol={symbol} tick={tick} status={status} onPick={onPick}
      onComplete={() => refresh(n => n + 1)} />}
    <details><summary>行情状态</summary><LiveStatus status={status} trading /></details>
  </aside>
}

interface Workspace {
  dock: HTMLElement | null
  dockProps: DockProps
  onOverlays(value?: SimulationOverlayState): void
  showMarkers: boolean
  toggleMarkers(): void
}
function Ticket({ account, symbol, tick, status, onPick, onComplete, dock, dockProps, onOverlays, showMarkers, toggleMarkers }: Workspace & {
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
  // The risk form unmounts while a position is open. The ticket lasts until the account changes.
  const [maxLoss, setMaxLoss] = useState('')
  const [price, setPrice] = useState('')
  const [take, setTake] = useState('')
  const [stop, setStop] = useState('')
  const [confirm, setConfirm] = useState<{ order: Nt8Management; revision: string }>()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [uncertain, setUncertain] = useState(false)
  const [feedback, setFeedback] = useState('')
  const lastTicket = useRef('')
  const [picker, pick] = useState<'price' | { settings: FixedRiskOrderSettings; entry?: LimitEntry }>()
  const live = account.kind === 'live'
  const limit = kind === 'limit'
  const buy = direction === 'long'
  const quantity = Number(size)
  const book = status.nt8
  const ready = status.connection === 'connected' && book?.mode === 'nt8' && book.upstream === 'connected' &&
    book.subscribed && !book.recovery && Number(book.bid) > 0 && Number(book.ask) > Number(book.bid)
  const enhanced = !!account.executions && !!tick && !!account.pointValue
  const prices = levels(account)
  const attached = !!(take || stop) && !account.position && enhanced
  const problem = !tick ? '暂仅支持具体月份的期货合约。' : !account.enabled ? '当前账户不可下单。'
    : !ready ? '等待 NT8 实时买卖盘口，暂停下单。'
    : !Number.isInteger(quantity) || quantity < 1 || quantity > 2147483647 ? '合约张数必须是正整数。'
    : limit && !validLimit(price, tick) ? '限价须为 ' + tick + ' 的正整数倍。'
    : attached && [take, stop].some(v => v && !validLimit(v, tick)) ? '止盈止损须为 ' + tick + ' 的正整数倍。' : ''
  const order = confirm?.order
  const cancelling = order?.action === 'cancel'
  const pending = cancelling && account.orders.find(o => o.id === order.cancel)
  const blocked = busy || uncertain || lastTicket.current === account.ticket
  const removing = order?.action === 'risk' && !order.takeProfit && !order.stopLoss
  const stale = cancelling ? !pending || !pending.canCancel :
    (!removing && (!ready || !account.enabled)) || confirm?.revision !== positionRevision(account)
  const currency = account.currency === 'UsDollar' ? 'USD' : account.currency
  const estimated = !account.openingEquity || account.equity === null
  const pnl = account.openingEquity && account.equity !== null ? account.equity - account.openingEquity
    : account.realized === null || account.unrealized === null ? null : account.realized + account.unrealized
  const netAfter = account.position - (order?.action === 'reduce' ? Math.sign(account.position) * order.quantity : 0)
  const revision = positionRevision(account)
  const request = useCallback((instruction: Nt8Management) => {
    if (busy) return
    pick(undefined)
    setConfirm({ order: instruction, revision })
  }, [revision, busy])
  const canPickRisk = enhanced && ready && account.enabled && !account.position && !account.orders.some(activeOrder)
  // Chart handlers outlive individual account polls. Use the latest ticket and eligibility at the final click.
  const sendPicked = useEffectEvent((entry: Nt8Entry) => {
    if (picker && picker !== 'price' && canPickRisk) void send(entry)
  })
  const quotes = useRef(book)
  quotes.current = book

  useEffect(() => {
    const cancel = () => pick(undefined)
    window.addEventListener(PREFERENCES_RESTORED, cancel)
    return () => window.removeEventListener(PREFERENCES_RESTORED, cancel)
  }, [])

  useEffect(() => {
    if (enhanced) onOverlays(nt8Overlays(account, symbol, tick!, request))
  }, [account, symbol, tick, enhanced, request, onOverlays])
  useEffect(() => () => onOverlays(), [onOverlays])
  useEffect(() => {
    if (!picker || !tick) return
    if (picker !== 'price' && !canPickRisk) { pick(undefined); return }
    const rounded = (raw: number) => String(roundTick(raw, tick))
    const cancel = () => pick(undefined)
    if (picker === 'price') {
      onPick({ stage: 'entry', needsStop: false, fillOnly: true, currency, cancel, preview: raw => ({ side: direction, price: rounded(raw) }),
        submit: raw => { setPrice(rounded(raw)); cancel() } })
    } else if (limit && !picker.entry) {
      const preview = (raw: number): LimitEntry => {
        const value = roundTick(raw, tick)
        const q = quotes.current
        if (!q?.ask || !q.bid) throw new Error('等待盘口')
        return { price: String(value), side: value <= q.bid ? 'long' : 'short' }
      }
      onPick({ stage: 'entry', needsStop: true, currency, cancel, preview, submit: raw => pick({ ...picker, entry: preview(raw) }) })
    } else {
      const preview = (raw: number) => {
        const q = quotes.current
        if (!q?.ask || !q.bid) throw new Error('等待盘口')
        const basis = picker.entry ? Number(picker.entry.price) : raw < q.bid ? q.ask : q.bid
        const result = fixedRiskPreview(picker.settings, basis, raw, tick, account.pointValue!)
        if (picker.entry && picker.entry.side !== result.side) throw new Error('止损方向与限价单不符')
        return result
      }
      onPick({ stage: 'stop', entry: picker.entry, direct: live ? '实盘' : '模拟', currency, cancel, preview, submit: raw => {
        const result = preview(raw)
        if (result.unavailable) return
        sendPicked({ action: result.side === 'long' ? 'buy' : 'sell', kind, quantity: Number(result.count),
          price: Number(picker.entry?.price ?? 0), stopLoss: Number(result.stopLossPrice), takeProfit: Number(result.takeProfitPrice) })
        cancel()
      } })
    }
    return () => onPick()
  }, [picker, tick, currency, direction, onPick, kind, limit, account.pointValue, canPickRisk, live])

  async function send(instruction: Nt8Instruction) {
    if (blocked || lastTicket.current === account.ticket) return
    const entry = instruction.action === 'buy' || instruction.action === 'sell'
    if (entry ? !!confirm || !ready || !account.enabled : stale) return
    lastTicket.current = account.ticket
    setBusy(true)
    setMessage('')
    try {
      const error = await sendNt8Instruction(symbol, account, instruction)
      setMessage(error ?? (instruction.action === 'cancel' ? '撤单请求已发送，请核对状态。' : '已发送到 NT8，请核对订单状态。'))
      if (error && !entry) setFeedback(error)
      if (!error) { setTake(''); setStop('') }
    } catch {
      setUncertain(true)
      setFeedback('未收到明确回执。请立即核对 NT8 仓位、保护单和成交，避免重复下单。')
      setMessage('未收到明确回执，订单可能已发送。请先到 NT8 核对，避免重复操作。')
    } finally {
      setBusy(false)
      setConfirm(undefined)
      onComplete()
    }
  }

  const currentOrders = account.orders.filter(o => o.role !== 'external' && o.state !== 'Initialized')
  const mismatch = account.orders.some(o => o.active && (o.role === 'stop' || o.role === 'target') &&
    (o.quantity - o.filled !== Math.abs(account.position) || (o.action === 'buy') !== (account.position < 0)))
  return <>
    {dock && createPortal(<Nt8Dock {...dockProps} symbol={symbol} tick={tick} account={account} request={request} />, dock)}
    <WorkspaceDialog title="请核对 NT8 交易状态" open={!!feedback} onClose={() => setFeedback('')}>
      <p>{account.name} · {symbol}</p><p role="alert">{feedback}</p>
    </WorkspaceDialog>
    {live && <p className="panel-warning">实盘或未识别账户 · 点击即下单，可能影响真实资金</p>}
    <OrderAccount currency={currency} balance={account.balance} equity={account.equity} pnl={pnl} floating={account.unrealized} estimated={estimated} />
    <div className="order-context"><span>已实现盈亏</span><span>{account.realized === null ? '—' : displayAmount(account.realized)}</span></div>
    <div className="order-context"><strong>{symbol}</strong><span>{position(account.position)}</span></div>
    {account.warning && <p role="alert" className="panel-error">{account.warning}</p>}
    {mismatch && <p role="alert" className="panel-error">保护单与当前净仓不符，请立即核对 NT8。</p>}
    {!!account.position && enhanced && !prices.stopLoss && <p className="panel-warning">当前持仓没有工作台止损单</p>}
    {tick && <>
      <OrderChoices limit={limit} direction={direction} disabled={busy || !!picker} onType={setKind} onSide={setDirection} />
      <label className="panel-field">合约张数<input disabled={busy} type="number" min="1" step="1" value={size} onChange={e => setSize(e.target.value)} /></label>
      {limit && <>
        <label className="panel-field">限价<input disabled={busy} type="number" min={tick} step={tick} value={price} onChange={e => setPrice(e.target.value)} /></label>
        <button type="button" disabled={busy || (!!picker && picker !== 'price')} onClick={() => pick(picker ? undefined : 'price')}>{picker === 'price' ? '取消选点' : '图表选价'}</button>
      </>}
      {enhanced && !account.position && <div className="nt8-bracket">
        <label className="panel-field">止盈价<input disabled={busy} type="number" min={tick} step={tick} placeholder="可选" value={take} onChange={e => setTake(e.target.value)} /></label>
        <label className="panel-field">止损价<input disabled={busy} type="number" min={tick} step={tick} placeholder="可选" value={stop} onChange={e => setStop(e.target.value)} /></label>
      </div>}
      {!problem && !picker && !!account.position && <div className="order-context"><span>全部成交后预计</span><strong>{position(account.position + (buy ? quantity : -quantity))}</strong></div>}
      <div className="button-row"><button type="button" className={buy ? 'long-button' : 'short-button'}
        disabled={blocked || !!picker || !!problem} onClick={event => event.detail <= 1 && void send({ action: buy ? 'buy' : 'sell', kind, quantity, price: limit ? Number(price) : 0,
          ...(attached ? { takeProfit: Number(take), stopLoss: Number(stop) } : {}) })}>
        {live ? '实盘' : '模拟'} · {limit ? '限价' : '市价'}{buy ? '买入' : '卖出'}
      </button></div>
    </>}
    {problem && <p className="muted-text">{problem}</p>}
    {busy && !order && <p role="status">正在发送到 NT8…</p>}
    {message && <p role="status" className={uncertain ? 'panel-error' : 'panel-warning'}>{message}</p>}
    {uncertain && <button type="button" onClick={() => { setMessage(''); setUncertain(false) }}>已在 NT8 核对</button>}
    {enhanced && <>
      {!account.position && <FixedRiskOrderFields currency={quoteUnit(account)} active={!!picker && picker !== 'price'}
        maxLoss={maxLoss} onMaxLossChange={setMaxLoss}
        disabled={blocked || !canPickRisk || !!picker}
        onStart={settings => pick({ settings })} onCancel={() => pick(undefined)} />}
      <p className="muted-text">保护单按净仓张数调整。风险估算未含费用和滑点。</p>
      <button type="button" className="trade-overlays-toggle" aria-pressed={showMarkers} onClick={toggleMarkers}>交易标记</button>
    </>}
    {currentOrders.length > 0 && <section className="nt8-orders" aria-label="工作台订单"><h3>工作台订单 · {symbol}</h3>
      {currentOrders.filter((o, i) => i < 5 || activeOrder(o)).map(o => <div key={o.id}>
        <span>{o.role === 'stop' ? '止损' : o.role === 'target' ? '止盈' : o.action === 'buy' ? '买' : '卖'} {o.filled}/{o.quantity} 张 · {o.price || '市价'}</span>
        <span className={o.state === 'Rejected' ? 'loss' : ''}>{orderStates[o.state] ?? o.state}</span>
        {o.canCancel && <button type="button" disabled={blocked || !!picker} onClick={() => request(cancelOrder(o))}>撤单</button>}
      </div>)}</section>}
    <WorkspaceDialog open={!!order} title={live ? '实盘交易确认' : '模拟交易确认'} closeDisabled={busy} onClose={() => setConfirm(undefined)}
      actions={<>
        <button type="button" disabled={busy} onClick={() => setConfirm(undefined)}>返回</button>
        <button type="button" disabled={blocked || stale} onClick={() => order && void send(order)}>{busy ? '等待 NT8…' : cancelling ? '确认撤单'
          : order?.action === 'risk' ? '确认调整保护' : '确认减仓 / 平仓'}</button>
      </>}>
      <p>{accountLabel(account)}</p>
      <p><strong>{symbol}</strong> · {cancelling ? pending && '撤销' + (pending.action === 'buy' ? '买单' : '卖单') + ' ' + pending.quantity + ' 张 @ ' + pending.price :
        order?.action === 'risk' ? '调整当前净仓保护' : order && '市价减仓 ' + order.quantity + ' 张'}</p>
      {!cancelling && <p>当前{position(account.position)} · 全部成交后预计{position(netAfter)}</p>}
      {order?.action === 'risk' && <p>止盈 {order.takeProfit || '无'} · 止损 {order.stopLoss || '无'} · GTC<br />
        增删保护腿时会先撤后挂，期间可能没有保护。
        两单同时设置时使用 OCO，数量跟随净仓。</p>}
      {order?.action === 'reduce' && !netAfter && <p>先撤工作台保护单，再市价平仓。其余挂单继续有效。</p>}
      {live && <p className="panel-warning">可能影响真实资金。请在 NT8 本机弹窗中再次核对并确认。</p>}
      {stale && !busy && <p role="alert">交易状态已变化，请返回重新核对。</p>}
      {uncertain && <p role="alert">请先在下单面板确认已核对上一笔指令。</p>}
    </WorkspaceDialog>
  </>
}
