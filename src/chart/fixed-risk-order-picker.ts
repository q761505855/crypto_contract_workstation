import type { Chart } from 'klinecharts'
import { displayAmount } from '../format-amount'
import type { FixedRiskOrderPreview } from '../simulation/models'
import { SimulationPriceLabels, type PriceLabel } from './simulation-price-labels'
import { SIMULATION_BUY_COLOR, SIMULATION_PRICE_LINE, SIMULATION_SELL_COLOR } from './simulation-price-line'

export interface FixedRiskOrderPlacement {
  currency: string
  preview(price: number): FixedRiskOrderPreview
  submit(price: number): void
  cancel(): void
}

const paneId = 'candle_pane'
const stopId = 'fixed-risk-order-stop'
const profitId = 'fixed-risk-order-profit'

export function placeFixedRiskOrder(chart: Chart, pane: HTMLElement, placement: FixedRiskOrderPlacement): () => void {
  const events = new AbortController()
  const options = { signal: events.signal }
  const labels = new SimulationPriceLabels(chart, pane)
  const surface = document.createElement('div')
  surface.className = 'fixed-risk-order-picker'
  surface.dataset.testid = 'fixed-risk-order-picker'
  const toolbar = document.createElement('div')
  toolbar.className = 'fixed-risk-order-toolbar'
  const status = document.createElement('div')
  status.className = 'fixed-risk-order-status'
  const cancel = document.createElement('button')
  cancel.type = 'button'
  cancel.textContent = '取消选点'
  const confirm = document.createElement('button')
  confirm.type = 'button'
  confirm.textContent = '确认开仓'
  confirm.hidden = true
  toolbar.append(status, confirm, cancel)
  surface.append(toolbar)
  pane.append(surface)
  let touchPrice: number | undefined
  let pointerType = ''
  let submitted = false
  status.textContent = '选择止损位 · 左键确认 · Esc 退出'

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
  function show(price: number): boolean {
    try {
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
      status.textContent = summary + profit
      surface.toggleAttribute('data-unavailable', order.unavailable !== null)
      return order.unavailable === null
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason)
      status.textContent = message
      surface.setAttribute('data-unavailable', '')
      drawLine({ id: stopId, side: 'right', price, name: '无法成交', color: SIMULATION_SELL_COLOR })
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
    labels.dispose()
  }
}
