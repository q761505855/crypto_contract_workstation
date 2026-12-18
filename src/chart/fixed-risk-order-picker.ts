import type { Chart } from 'klinecharts'
import { displayAmount } from '../format-amount'
import type { FixedRiskOrderPreview, LimitEntry, LimitOrderPreview } from '../simulation/models'
import { SimulationPriceLabels, type PriceLabel } from './simulation-price-labels'
import { SIMULATION_BUY_COLOR, SIMULATION_PRICE_LINE, SIMULATION_SELL_COLOR } from './simulation-price-line'

export type ChartOrderPlacement = {
  currency: string
  submit(price: number): void
  cancel(): void
} & (
  { stage: 'entry'; needsStop: boolean; fillOnly?: boolean; preview(price: number): LimitEntry | LimitOrderPreview } |
  { stage: 'stop'; entry?: LimitEntry; direct?: '实盘' | '模拟'; preview(price: number): FixedRiskOrderPreview }
)

const paneId = 'candle_pane'
const stopId = 'fixed-risk-order-stop'
const profitId = 'fixed-risk-order-profit'
const entryId = 'limit-order-entry'

export function pickOrderPrice(chart: Chart, pane: HTMLElement, placement: ChartOrderPlacement): () => void {
  const events = new AbortController()
  const options = { signal: events.signal }
  const labels = new SimulationPriceLabels(chart, pane)
  const surface = document.createElement('div')
  surface.className = 'fixed-risk-order-picker'
  const isLimit = placement.stage === 'entry' || placement.entry !== undefined
  surface.dataset.testid = isLimit ? 'limit-order-picker' : 'fixed-risk-order-picker'
  const toolbar = document.createElement('div')
  toolbar.className = 'fixed-risk-order-toolbar'
  const status = document.createElement('div')
  status.className = 'fixed-risk-order-status'
  const cancel = document.createElement('button')
  cancel.type = 'button'
  cancel.textContent = '取消选点'
  const confirm = document.createElement('button')
  confirm.type = 'button'
  const fillOnly = placement.stage === 'entry' && placement.fillOnly
  const direct = placement.stage === 'stop' && placement.direct
  confirm.textContent = fillOnly ? '填入限价' : direct ? direct + '下单' :
    placement.stage === 'entry' && placement.needsStop ? '下一步' : isLimit ? '确认挂单' : '确认开仓'
  confirm.hidden = true
  toolbar.append(status, confirm, cancel)
  surface.append(toolbar)
  pane.append(surface)
  let touchPrice: number | undefined
  let pointerType = ''
  let submitted = false
  status.textContent = fillOnly ? '左键填入限价 · Esc 退出'
    : direct ? direct + ' · 左键选止损即下单 · Esc 退出'
    : placement.stage === 'entry' ? '选择入场限价 · 左键确认 · Esc 退出'
    : placement.entry ? `限价 ${placement.entry.price} · 选择止损位 · 左键挂单 · Esc 退出`
    : '选择止损位 · 左键确认 · Esc 退出'

  function priceAt(event: MouseEvent): number | undefined {
    const y = event.clientY - pane.getBoundingClientRect().top
    const converted = chart.convertFromPixel([{ y }], { paneId })
    const point = Array.isArray(converted) ? converted[0] : converted
    const value = point?.value
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value
  }

  function removeLine(id: string): void {
    labels.remove(id)
    if (chart.getOverlayById(id)) chart.removeOverlay({ id })
  }

  function drawLine(label: PriceLabel): void {
    const presentation = { ...labels.update(label), zLevel: 2 }
    if (chart.getOverlayById(label.id)) chart.overrideOverlay({ id: label.id, ...presentation })
    else chart.createOverlay({ id: label.id, name: SIMULATION_PRICE_LINE, lock: true, ...presentation }, paneId)
  }

  const amount = (value: string) => `${displayAmount(value)} ${placement.currency}`
  if (placement.stage === 'stop' && placement.entry) {
    drawLine({ id: entryId, side: 'left', price: Number(placement.entry.price), name: '已选入场限价', color: '#87bbff' })
  }

  function show(price: number): boolean {
    try {
      if (placement.stage === 'entry') {
        const entry = placement.preview(price)
        const name = entry.side === 'long' ? '买入限价' : '卖出限价'
        const size = 'count' in entry ? ` · ${entry.count} ${entry.unit} · 保证金 ${amount(entry.requiredMargin)}`
          : placement.needsStop ? ' · 点击后选择止损' : ' · 点击填入限价'
        drawLine({ id: entryId, side: 'right', price: Number(entry.price), name, color: '#87bbff' })
        status.textContent = `${name} ${entry.price}${size}`
        surface.removeAttribute('data-unavailable')
        return true
      }
      const order = placement.preview(price)
      const side = order.side === 'long' ? '做多' : '做空'
      drawLine({ id: stopId, side: 'right', price: Number(order.stopLossPrice),
        name: order.unavailable ? '无法成交' : `${side} ${order.count} ${order.unit}`,
        pnl: order.unavailable ? undefined : `亏损 ${amount(order.estimatedLoss)}`, color: SIMULATION_SELL_COLOR })
      let profit = ''
      if (order.takeProfitPrice !== null) {
        const pnl = order.estimatedProfit === null ? undefined : amount(order.estimatedProfit)
        profit = ` · 止盈 ${order.takeProfitPrice}${pnl === undefined ? '' : ` · 净盈亏 ${pnl}`}`
        drawLine({ id: profitId, side: 'right', price: Number(order.takeProfitPrice),
          name: '固定止盈', pnl, color: SIMULATION_BUY_COLOR })
      } else removeLine(profitId)
      const summary = order.unavailable ??
        `${side} ${order.count} ${order.unit}（最多 ${order.maxCount} ${order.unit}） · 止损 ${order.stopLossPrice} · 本单预计亏损 ${amount(order.estimatedLoss)}`
      const hint = direct && !order.unavailable ? direct + (pointerType === 'touch' ? ' · ' : ' · 点击即下单 · ') : ''
      status.textContent = hint + (placement.entry ? `限价 ${placement.entry.price} · ` : '') + summary + profit
      surface.toggleAttribute('data-unavailable', order.unavailable !== null)
      return order.unavailable === null
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason)
      status.textContent = message
      surface.setAttribute('data-unavailable', '')
      drawLine({ id: placement.stage === 'entry' ? entryId : stopId, side: 'right', price, name: isLimit ? '无法挂单' : '无法成交', color: SIMULATION_SELL_COLOR })
      removeLine(profitId)
      return false
    }
  }

  function submit(price: number): void {
    if (submitted || !show(price)) return
    try {
      placement.submit(price)
      submitted = true
    } catch (reason) {
      status.textContent = reason instanceof Error ? reason.message : String(reason)
    }
  }

  surface.addEventListener('pointermove', event => {
    if (event.pointerType === 'touch' || event.target !== surface || submitted) return
    const price = priceAt(event)
    if (price !== undefined) show(price)
  }, options)
  surface.addEventListener('click', event => {
    event.stopPropagation()
    if (event.target !== surface || event.button !== 0 || submitted) return
    const price = priceAt(event)
    if (price === undefined) return
    if (pointerType === 'touch') {
      touchPrice = price
      confirm.hidden = false
      confirm.disabled = !show(price)
    } else submit(price)
  }, options)
  surface.addEventListener('pointerdown', event => { pointerType = event.pointerType }, options)
  for (const name of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'touchstart', 'touchmove', 'touchend', 'dblclick']) {
    surface.addEventListener(name, event => event.stopPropagation(), options)
  }
  cancel.addEventListener('click', placement.cancel, options)
  confirm.addEventListener('click', () => { if (touchPrice !== undefined) submit(touchPrice) }, options)
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    placement.cancel()
  }, { ...options, capture: true })
  return () => {
    events.abort()
    surface.remove()
    removeLine(stopId)
    removeLine(profitId)
    removeLine(entryId)
    labels.dispose()
  }
}
