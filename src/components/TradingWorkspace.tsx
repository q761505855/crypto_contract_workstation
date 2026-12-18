import { useEffect, useState } from 'react'
import Decimal from 'decimal.js'
import { formatDisplayTime } from '../format-display-time'
import { displayAmount, displayRate as rate } from '../format-amount'
import type { ReplaySession } from '../replay/models'
import { isFuturesSource } from '../market-data/price-source-preferences'
import { cmeContractMultiplier } from '../simulation/cme-fees'
import type { FixedRiskOrderSettings, PositionSide, OrderPreview, OrderSizeInput, SimulationPosition, SimulationState } from '../simulation/models'
import { isPositiveOrderAmount, loadFixedRiskOrderPreferences, saveFixedRiskOrderPreferences, type FixedRiskOrderPreferences } from '../simulation/fixed-risk-preferences'
import { estimateRiskPnl, riskPricePercent, riskTriggerPrice, type RiskInputMode, type RiskPnlConfig, type RiskPriceTarget } from '../simulation/risk-price'
import type { SimulationController } from '../simulation/useSimulationController'
import { PREFERENCES_RESTORED } from '../storage/preference-events'
import { WorkspaceDialog } from './WorkspaceDialog'
import { PanelToggle } from './PanelToggle'
import { ReviewStatistics } from './ReviewStatistics'
import { AccountLedger, TradeHistory } from './TradingHistory'

const sideName = (side: PositionSide) => side === 'long' ? '多仓' : '空仓'

export function OrderAccount({ currency, balance, equity, pnl, floating, replay = false, estimated = false }: {
  currency: string
  balance: string | number | null
  equity: string | number | null
  pnl: string | number | null
  floating: string | number | null
  replay?: boolean
  estimated?: boolean
}) {
  const amount = (value: typeof balance, signed = false) => <dd className={signed && Number(value) ? Number(value) > 0 ? 'profit' : 'loss' : ''}>
    {value === null ? '—' : displayAmount(value)}
  </dd>
  return <section className="order-account" aria-label={replay ? '回放临时账户' : 'NT8 账户摘要'}>
    <header><strong>{replay ? '回放临时账户' : '账户资金'}</strong><span>{currency}</span></header>
    <dl>
      <div><dt>余额</dt>{amount(balance)}</div>
      <div><dt>权益</dt>{amount(equity)}</div>
      <div title={replay ? '当前权益减去回放初始资金' : estimated ? 'NT8 已实现盈亏加浮动盈亏，重置时间取决于账户连接，可能包含隔夜浮盈' : '当前权益减去 NT8 日初权益，含出入金'}>
        <dt>{replay ? '本次盈亏' : estimated ? '当日盈亏（估）' : '当日盈亏'}</dt>{amount(pnl, true)}</div>
      <div><dt>浮动盈亏</dt>{amount(floating, true)}</div>
    </dl>
    {replay && <small>仅在回放内撮合</small>}
    {estimated && <small>未提供日初权益，按已实现＋浮动估算</small>}
  </section>
}

export function OrderChoices({ limit, direction, disabled, onType, onSide }: {
  limit: boolean
  direction: PositionSide
  disabled: boolean
  onType(type: 'market' | 'limit'): void
  onSide(side: PositionSide): void
}) {
  return <>
    <div className="segmented-control" role="group" aria-label="订单类型">
      <button type="button" aria-pressed={!limit} disabled={disabled} onClick={() => onType('market')}>市价单</button>
      <button type="button" aria-pressed={limit} disabled={disabled} onClick={() => onType('limit')}>限价单</button>
    </div>
    <div className="segmented-control" role="group" aria-label="下单方向">{(['long', 'short'] as const).map(side =>
      <button key={side} type="button" disabled={disabled} aria-pressed={direction === side} onClick={() => onSide(side)}>{side === 'long' ? '多' : '空'}</button>)}</div>
  </>
}

export function AccountStrip({ state, currency = 'USDT', onClose }: { state: SimulationState | null; currency?: string; onClose(): void }) {
  const [details, setDetails] = useState(false)
  if (state === null) return null
  const account = state.account
  return <>
    <section className="account-strip" aria-label="模拟账户摘要">
      <span>账户权益 <strong>{displayAmount(account.equity)}</strong></span>
      <span>可用余额 <strong>{displayAmount(account.availableBalance)}</strong></span>
      <span>浮动盈亏 <strong className={Number(account.unrealizedPnl) >= 0 ? 'profit' : 'loss'}>{displayAmount(account.unrealizedPnl)} {currency}</strong></span>
      <button type="button" className="text-button" onClick={() => setDetails(true)}>账户详情</button>
      <PanelToggle label="账户摘要" expanded controls="workspace-account-content" onToggle={onClose} className="panel-close" />
    </section>
    <WorkspaceDialog open={details} title="模拟账户详情" onClose={() => setDetails(false)}>
      <dl className="detail-list">{[
        ['钱包余额', account.walletBalance], ['账户权益', account.equity], ['可用余额', account.availableBalance],
        ['占用保证金', account.usedMargin], ['浮动盈亏', account.unrealizedPnl], ['已实现盈亏', account.realizedPnl], ['累计手续费', account.totalFees],
      ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{displayAmount(value)} {currency}</dd></div>)}</dl>
      {state.config.ctrader && <dl className="detail-list">
        <div><dt>保证金水平</dt><dd>{new Decimal(account.usedMargin).isZero() ? '—' : rate(new Decimal(account.equity).div(account.usedMargin).toString())}</dd></div>
        <div><dt>强平线</dt><dd>{rate(state.config.ctrader.stopOutRate)}</dd></div>
      </dl>}
    </WorkspaceDialog>
  </>
}

export function FixedRiskOrderFields({ currency, maxLoss, onMaxLossChange, disabled, active, onStart, onCancel }: {
  currency: string
  maxLoss: string
  onMaxLossChange(value: string): void
  disabled: boolean
  active: boolean
  onStart(settings: FixedRiskOrderSettings): void
  onCancel(): void
}) {
  const [preferences, setPreferences] = useState(loadFixedRiskOrderPreferences)
  const [ratio, setRatio] = useState(preferences.takeProfitRatio)
  const [error, setError] = useState('')
  useEffect(() => {
    const restore = () => {
      const restored = loadFixedRiskOrderPreferences()
      setPreferences(restored)
      setRatio(restored.takeProfitRatio)
      setError('')
    }
    window.addEventListener(PREFERENCES_RESTORED, restore)
    return () => window.removeEventListener(PREFERENCES_RESTORED, restore)
  }, [])

  function save(next: FixedRiskOrderPreferences) {
    try {
      saveFixedRiskOrderPreferences(next)
      setPreferences(next)
      setError('')
    } catch {
      setError('无法保存固定止盈设置，请检查浏览器存储。')
    }
  }

  return <div className="fixed-risk-order-fields">
    <label className="panel-field">最大风险金额{currency ? `（${currency}）` : ''}
      <input aria-label="最大风险金额" type="number" inputMode="decimal" min="0" step="any" value={maxLoss}
        disabled={active} onChange={event => onMaxLossChange(event.target.value)} />
    </label>
    <label className="fixed-risk-order-toggle">
      <input type="checkbox" checked={preferences.takeProfitEnabled} disabled={active}
        onChange={event => save({ ...preferences, takeProfitEnabled: event.target.checked })} />
      固定止盈
    </label>
    {preferences.takeProfitEnabled && <label className="panel-field">止盈比例（止损价差倍数）
      <input aria-label="固定止盈比例" type="number" inputMode="decimal" min="0" step="any" value={ratio}
        disabled={active} onChange={event => {
          const value = event.target.value
          setRatio(value)
          if (isPositiveOrderAmount(value)) save({ ...preferences, takeProfitRatio: value })
        }} />
    </label>}
    {active ? <button type="button" onClick={onCancel}>取消下单选点</button> :
      <button type="button" disabled={disabled || !isPositiveOrderAmount(maxLoss) ||
        (preferences.takeProfitEnabled && !isPositiveOrderAmount(ratio))}
        onClick={() => onStart({ maxLoss, takeProfitRatio: preferences.takeProfitEnabled ? ratio : null })}>固定风险开仓</button>}
    {error && <p className="panel-error" role="alert">{error}</p>}
  </div>
}

export function SimulationOrder({ session, simulation, requestedSide, selectingOrder = false, onFixedRiskStart, onLimitStart, onCancelSelection, onClose }: {
  session: ReplaySession | null
  simulation: SimulationController
  requestedSide?: PositionSide
  selectingOrder?: boolean
  onFixedRiskStart(settings: FixedRiskOrderSettings, limit: boolean): void
  onLimitStart(side: PositionSide, size: OrderSizeInput): void
  onCancelSelection(): void
  onClose(): void
}) {
  const [direction, setDirection] = useState<PositionSide>('long')
  const [mode, setMode] = useState<'margin' | 'quantity'>('margin')
  const [execution, setExecution] = useState<'market' | 'limit'>('market')
  const [value, setValue] = useState('100')
  const [maxLoss, setMaxLoss] = useState('')
  const [preview, setPreview] = useState<OrderPreview | null>(null)
  useEffect(() => { if (requestedSide) { setDirection(requestedSide); setPreview(null) } }, [requestedSide])
  const state = simulation.state
  const terms = session?.tradingConfig.ctrader
  const okx = session?.tradingConfig.okx
  const cmeFee = session?.tradingConfig.cmeFeePerContractSide
  const multiplier = session?.tradingConfig.cmeContractMultiplier
  const priceOnly = session?.marketSource === 'nt8' && session.symbol.market !== 'NT8-CME'
  const cme = cmeFee !== undefined
  const currency = cme ? 'USD' : terms?.accountCurrency ?? session?.symbol.priceCurrency ?? ''
  const minimumLots = cme ? '1' : okx?.minContracts ?? (terms ? new Decimal(terms.minQuantity).div(terms.lotSize).toString() : undefined)
  useEffect(() => {
    setPreview(null)
    if (minimumLots !== undefined) { setMode('quantity'); setValue(minimumLots) }
  }, [session?.id, minimumLots])
  useEffect(() => setPreview(null), [state?.config.leverage, state?.config.slippageRate])
  const canOpen = cmeFee !== null && (terms === undefined || (terms.tradingMode === 0 && (direction === 'long' || terms.canShort)))
  const size = mode === 'margin' ? { margin: value } : terms || okx ? { lots: value } : { quantity: value }
  const sizeLabel = okx || cme ? '合约张数' : terms ? '手数' : '仓位数量'
  const orderDisabled = simulation.busy || selectingOrder || !canOpen
  const limit = execution === 'limit'

  return <aside className="order-panel side-panel" aria-label="模拟下单面板">
    <header className="panel-heading"><h2>模拟下单</h2><PanelToggle label="下单面板" expanded controls="workspace-order-content" direction="right" onToggle={onClose} /></header>
    {state && session?.id === state.sessionId && !priceOnly && <OrderAccount replay currency={currency}
      balance={state.account.walletBalance} equity={state.account.equity} floating={state.account.unrealizedPnl}
      pnl={new Decimal(state.account.equity).minus(state.account.initialBalance).toString()} />}
    {priceOnly ? <p className="muted-text">该 NT8 产品仅支持行情回放。</p> : session === null || state === null ? <p className="muted-text">{simulation.busy ? '正在准备模拟账户…' : '创建历史回放会话后即可进行模拟交易。'}</p> : <>
      <div className="order-context">
        <span>{state.symbol}</span>
        <span>{terms ? '模拟杠杆' : '逐仓'} · {state.config.leverage}×</span>
      </div>
      {multiplier !== undefined ? <p className="muted-text">每张每点 {multiplier} USD</p>
        : cmeFee != null && cmeContractMultiplier(state.symbol) === undefined
          ? <p className="muted-text">未内置该合约乘数，模拟盈亏按每张每点 1 USD 估算。</p>
          : isFuturesSource(session.marketSource) && cmeContractMultiplier(state.symbol) !== undefined &&
          <p className="muted-text">旧会话沿用每张每点 1 的计算口径。新建回放可使用合约乘数。</p>}
      <OrderChoices limit={limit} direction={direction} disabled={selectingOrder}
        onType={type => { setExecution(type); setPreview(null) }} onSide={side => { setDirection(side); setPreview(null) }} />
      <label className="panel-field">下单方式<select value={mode} onChange={event => {
        const next = event.target.value as typeof mode
        setMode(next)
        if (minimumLots !== undefined) setValue(next === 'quantity' ? minimumLots : '100')
        setPreview(null)
      }}><option value="margin">保证金金额</option><option value="quantity">{sizeLabel}</option></select></label>
      <label className="panel-field">{mode === 'margin' ? `保证金${currency ? `（${currency}）` : ''}` : sizeLabel}<input aria-label={mode === 'margin' ? '保证金金额' : sizeLabel} inputMode="decimal" type="number" min={mode === 'quantity' ? minimumLots ?? '0' : '0'} step={mode === 'quantity' ? okx?.contractStep ?? (cme ? '1' : 'any') : 'any'} value={value} onChange={event => { setValue(event.target.value); setPreview(null) }} /></label>
      {mode === 'margin' && <div className="compact-actions">{[25, 50, 75, 100].map(percent => <button type="button" key={percent} onClick={() => { setValue(new Decimal(state.account.availableBalance).mul(percent).div(100).toDecimalPlaces(4).toString()); setPreview(null) }}>{percent}%</button>)}</div>}
      <p className="order-available">可用 {displayAmount(state.account.availableBalance)} {currency}</p>
      <div className="button-row">
        {!limit && <button type="button" disabled={orderDisabled} onClick={() => void simulation.preview(direction, size).then(setPreview)}>计算预估</button>}
        <button type="button" className={direction === 'long' ? 'long-button' : 'short-button'}
          disabled={orderDisabled || (limit && !isPositiveOrderAmount(value))}
          onClick={() => { if (limit) onLimitStart(direction, size); else void simulation.open(direction, size) }}>
          {limit ? direction === 'long' ? '挂限价多单' : '挂限价空单'
            : state.positions.some(position => position.side === direction) ? '同向加仓' : direction === 'long' ? '开多' : '开空'}
        </button>
      </div>
      {!canOpen && <p className="muted-text">{cmeFee === null ? '新建回放时填写单边手续费即可下单。' : '当前品种规格限制此方向开仓。'}</p>}
      {preview && <dl className="order-preview detail-list">{[
        okx ? ['预计张数', new Decimal(preview.quantity).div(okx.contractValue).toString()]
          : terms ? ['预计手数', new Decimal(preview.quantity).div(terms.lotSize).toString()] : [cme ? '预计张数' : '预计数量', preview.quantity],
        ['预计成交价', preview.fillPrice], ['所需保证金', preview.requiredMargin],
        ...(multiplier === undefined ? [] : [['名义价值', `${preview.notional} USD`]]),
        cme ? ['手续费', `${preview.fee} USD`] : ['佣金', preview.fee],
        ...(terms ? [] : [['预估强平价', preview.estimatedLiquidationPrice]]),
      ].map(([label, amount]) => <div key={label}><dt>{label}</dt><dd>{amount}</dd></div>)}</dl>}
      <FixedRiskOrderFields key={session.id} currency={currency} active={selectingOrder}
        maxLoss={maxLoss} onMaxLossChange={setMaxLoss}
        disabled={simulation.busy || state.sessionId !== session.id || cmeFee === null || (terms !== undefined && terms.tradingMode !== 0)}
        onStart={settings => onFixedRiskStart(settings, limit)} onCancel={onCancelSelection} />
    </>}
    {simulation.error && <p className="panel-error" role="alert">{simulation.error}</p>}
  </aside>
}

export type TradingTab = 'positions' | 'orders' | 'trades' | 'stats' | 'ledger'

function RiskEditor({ position, simulation, config, precision, currency }: {
  position: SimulationPosition
  simulation: SimulationController
  config: RiskPnlConfig
  precision: number
  currency: string
}) {
  const [mode, setMode] = useState<RiskInputMode>('price')
  const [values, setValues] = useState({
    'take-profit': position.takeProfitPrice ?? '', 'stop-loss': position.stopLossPrice ?? '',
  })
  const targets = ['take-profit', 'stop-loss'] as const
  const priceFor = (target: RiskPriceTarget) => riskTriggerPrice(values[target], mode, position, target, precision)

  function changeMode(next: RiskInputMode) {
    const convert = (target: RiskPriceTarget) => {
      const price = priceFor(target)
      if (price === null) return ''
      return next === 'price' ? price.toString() : riskPricePercent(price, position, target)
    }
    setValues({ 'take-profit': convert('take-profit'), 'stop-loss': convert('stop-loss') })
    setMode(next)
  }

  return <>
    <label className="panel-field">设置方式<select aria-label="设置方式" value={mode} onChange={event => changeMode(event.target.value as RiskInputMode)}>
      <option value="price">按价格</option><option value="percent">按百分比（相对开仓均价）</option>
    </select></label>
    {targets.map(target => {
      const takeProfit = target === 'take-profit'
      const label = takeProfit ? '止盈' : '止损'
      const inputLabel = `${label}${mode === 'price' ? '价格' : '百分比'}`
      const price = priceFor(target)
      const pnl = price === null ? null : estimateRiskPnl(position, price, config)
      const save = takeProfit ? simulation.setTakeProfit : simulation.setStopLoss
      return <div key={target}>
        <label className="panel-field">{inputLabel}{mode === 'percent' && '（%）'}<input aria-label={inputLabel} type="number" inputMode="decimal" step="any" value={values[target]} onChange={event => setValues({ ...values, [target]: event.target.value })} /></label>
        <p className="muted-text">预计{label}盈亏 {pnl === null ? '—' : <strong className={pnl.gte(0) ? 'profit' : 'loss'}>{pnl.gt(0) ? '+' : ''}{displayAmount(pnl.toString())} {currency}</strong>}{mode === 'percent' && price !== null && ` · 触发价 ${price.toString()}`}</p>
        <div className="compact-actions">
          <button type="button" onClick={() => { if (price !== null) save(position.side, price.toString()) }} disabled={simulation.busy || price === null}>设置{label}</button>
          <button type="button" onClick={() => { save(position.side, null); setValues({ ...values, [target]: '' }) }} disabled={simulation.busy}>取消{label}</button>
        </div>
      </div>
    })}
    <p className="muted-text" role="status">当前止盈 {position.takeProfitPrice ?? '未设置'} / 止损 {position.stopLossPrice ?? '未设置'}</p>
    <p className="muted-text">按触发价估算剩余仓位盈亏，已扣预计平仓手续费。设置从下一根 K 线生效。</p>
  </>
}

export function SimulationDock({ simulation, onClose, tab, onTabChange, pricePrecision = 8, currency = 'USDT' }: {
  simulation: SimulationController
  pricePrecision?: number
  currency?: string
  onClose(): void
  tab: TradingTab
  onTabChange(tab: TradingTab): void
}) {
  const [editing, setEditing] = useState<{ side: PositionSide; kind: 'risk' | 'reduce' | 'details' } | null>(null)
  const [quantity, setQuantity] = useState('')
  const state = simulation.state
  const terms = state?.config.ctrader
  const okx = state?.config.okx
  const cme = state?.config.cmeFeePerContractSide !== undefined
  const unitSize = okx?.contractValue ?? terms?.lotSize
  const quantityLabel = okx || cme ? '张数' : terms ? '手数' : '数量'
  const volumeText = (units: string) => unitSize ? new Decimal(units).div(unitSize).toString() : units
  const position = state?.positions.find(position => position.side === editing?.side)
  useEffect(() => { if (editing && !position) setEditing(null) }, [editing, position])
  function edit(side: PositionSide, kind: NonNullable<typeof editing>['kind']) {
    const current = state?.positions.find(position => position.side === side)
    if (!current) return
    setQuantity(volumeText(current.quantity)); simulation.clearError(); setEditing({ side, kind })
  }
  const pending = state?.pendingLimitOrders ?? []
  const labels: [TradingTab, string][] = [['positions', `持仓 (${state?.positions.length ?? 0})`],
    ['orders', `挂单 (${pending.length})`], ['trades', '成交记录'], ['stats', '复盘统计'], ['ledger', '账户流水']]
  return <section className="simulation-dock" aria-label="持仓与复盘面板">
    <header className="dock-heading"><div role="tablist" aria-label="交易记录类别">{labels.map(([key, label]) => <button key={key} type="button" role="tab" id={`trading-tab-${key}`} aria-controls={`trading-panel-${key}`} aria-selected={tab === key} onClick={() => onTabChange(key)}>{label}</button>)}</div><PanelToggle label="持仓面板" expanded controls="workspace-dock-content" direction="down" onToggle={onClose} /></header>
    <div className="dock-body" role="tabpanel" id={`trading-panel-${tab}`} aria-labelledby={`trading-tab-${tab}`}>
      {!state ? <p className="muted-text">创建回放会话后显示交易记录。</p> : <>
        {tab === 'positions' && (state.positions.length === 0 ? <p className="muted-text">当前无持仓</p> : <div className="position-rows">{state.positions.map(p => <article key={p.side} className="compact-position" data-testid={`position-${p.side}`}>
          <div className="position-summary" data-testid="position-summary">
            <div><span className={p.side === 'long' ? 'profit' : 'loss'}>{sideName(p.side)}</span><span className="muted-text">{p.symbol} · {p.leverage}×</span></div>
            <dl className="position-values">
              <div><dt>保证金</dt><dd>{displayAmount(p.isolatedMargin)} {currency}</dd></div>
              <div><dt>开仓均价</dt><dd>{p.entryPrice}</dd></div>
              <div><dt>当前价格</dt><dd>{p.lastPrice}</dd></div>
              <div><dt>浮动盈亏</dt><dd className={Number(p.unrealizedPnl) >= 0 ? 'profit' : 'loss'}>{displayAmount(p.unrealizedPnl)} {currency}</dd></div>
              <div><dt>持仓收益率</dt><dd>{rate(new Decimal(p.unrealizedPnl).div(new Decimal(p.isolatedMargin).isZero() ? 1 : p.isolatedMargin).toString())}</dd></div>
              <div><dt>止盈 / 止损</dt><dd>{p.takeProfitPrice ?? '—'} / {p.stopLossPrice ?? '—'}</dd></div>
            </dl>
          </div>
          <div className="position-actions"><button type="button" onClick={() => edit(p.side, 'risk')}>止盈止损</button><button type="button" onClick={() => edit(p.side, 'reduce')}>减仓 / 平仓</button><button type="button" className="text-button" onClick={() => edit(p.side, 'details')}>详情</button></div>
        </article>)}</div>)}
        {tab === 'orders' && (pending.length === 0 ? <p className="muted-text">当前无待成交挂单</p> :
          <div className="position-rows">{pending.map(order => <article key={order.id} className="compact-position" data-testid="pending-limit-order">
            <div className="position-summary">
              <div><span className={order.side === 'long' ? 'profit' : 'loss'}>{order.side === 'long' ? '限价买入' : '限价卖出'}</span></div>
              <dl className="position-values">
                <div><dt>限价</dt><dd>{order.price}</dd></div>
                <div><dt>{quantityLabel}</dt><dd>{volumeText(order.quantity)}</dd></div>
                <div><dt>止盈 / 止损</dt><dd>{order.takeProfitPrice ?? '—'} / {order.stopLossPrice ?? '—'}</dd></div>
              </dl>
            </div>
            <div className="position-actions"><button type="button" disabled={simulation.busy}
              onClick={() => simulation.cancelLimitOrder(order.id)}>撤单</button></div>
          </article>)}</div>)}
        {tab === 'trades' && <TradeHistory trades={state.trades} microScalpDurations={simulation.review.microScalpDurations}
          currency={currency} usesLots={terms !== undefined} volumeText={volumeText} quantityLabel={quantityLabel} />}
        {tab === 'stats' && <ReviewStatistics key={state.sessionId} state={state} outcomes={simulation.review} currency={currency} />}
        {tab === 'ledger' && <AccountLedger entries={state.ledger} currency={currency} usesLots={terms !== undefined} />}
      </>}
    </div>
    <WorkspaceDialog open={editing !== null && position !== undefined} title={editing ? `${sideName(editing.side)} · ${editing.kind === 'risk' ? '止盈止损' : editing.kind === 'reduce' ? '减仓和平仓' : '仓位详情'}` : ''} onClose={() => setEditing(null)}>
      {editing && position && state && <>
        <p className="muted-text">
          {position.symbol} · {sideName(position.side)}
          {editing.kind !== 'details' && ` · 剩余 ${volumeText(position.quantity)}${okx || cme ? ' 张' : terms ? ' 手' : ''}`}
        </p>
        {editing.kind === 'risk' && <RiskEditor key={`${state.sessionId}:${position.side}`} position={position} simulation={simulation} config={state.config} precision={pricePrecision} currency={currency} />}
        {editing.kind === 'reduce' && <>
          <label className="panel-field">减仓{quantityLabel}<input aria-label={`减仓${quantityLabel}`} type="number" inputMode="decimal" step={okx?.contractStep ?? (cme ? '1' : 'any')} value={quantity} onChange={event => setQuantity(event.target.value)} /></label>
          <div className="compact-actions">{([25, 50, 75] as const).map(value => <button key={value} type="button" disabled={simulation.busy} onClick={() => void simulation.reducePercent(editing.side, value)}>减 {value}%</button>)}</div>
          <div className="button-row"><button type="button" disabled={simulation.busy || !quantity} onClick={() => void simulation.reduce(editing.side, unitSize ? new Decimal(quantity).mul(unitSize).toString() : quantity)}>按{quantityLabel}减仓</button><button type="button" className="danger-button" disabled={simulation.busy} onClick={() => void simulation.closeAll(editing.side)}>全部平仓</button></div>
        </>}
        {editing.kind === 'details' && <dl className="detail-list">{[
          [quantityLabel, volumeText(position.quantity)],
          [terms ? '方向保证金' : '逐仓保证金', `${position.isolatedMargin} ${currency}`],
          ...(okx ? [['持仓档位维持保证金率', rate(position.maintenanceMarginRate)]] : []),
          terms ? ['账户强平线', `${new Decimal(terms.stopOutRate).mul(100).toString()}% 保证金水平`] : ['预估强平价', position.liquidationPrice],
          ['名义价值', position.notional],
          ['开仓时间', formatDisplayTime(position.openedAt)],
        ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>}
        {simulation.error && <p role="alert" className="panel-error">{simulation.error}</p>}
        <button type="button" className="dialog-done" onClick={() => setEditing(null)}>完成</button>
      </>}
    </WorkspaceDialog>
  </section>
}
