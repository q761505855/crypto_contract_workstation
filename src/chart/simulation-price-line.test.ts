import { registerOverlay, type Chart, type OverlayCreateFiguresCallbackParams, type OverlayFigure } from 'klinecharts'
import { expect, it, vi } from 'vitest'
import { registerSimulationPriceLine, SIMULATION_TRADE_LABEL, type SimulationTradeLabel } from './simulation-price-line'
import { DEFAULT_TRADE_MARKER_STYLE, type TradeMarkerStyle } from './trade-overlay-preferences'

vi.mock('klinecharts', () => ({
  registerOverlay: vi.fn(),
  utils: { calcTextWidth: (text: string) => text.length * 6 },
}))

registerSimulationPriceLine()
const marker = vi.mocked(registerOverlay).mock.calls.find(([template]) => template.name === SIMULATION_TRADE_LABEL)![0]

const trades: SimulationTradeLabel[] = [
  { timestamp: 0, price: 100, side: 'long', number: 1, realizedPnl: null },
  { timestamp: 60_000, price: 100, side: 'long', number: 2, realizedPnl: 12.5 },
  { timestamp: 120_000, price: 100, side: 'short', number: 3, realizedPnl: -2.5 },
  { timestamp: 180_000, price: 100, side: 'short', number: 4, realizedPnl: 0 },
]

function draw(style: TradeMarkerStyle): OverlayFigure[] {
  const chart = {
    getDataList: () => trades,
    getVisibleRange: () => ({ from: 0, to: 4 }),
    getStyles: () => ({ yAxis: {}, candle: { type: 'candle_solid' } }),
  } as unknown as Chart
  return marker.createPointFigures!({
    overlay: { extendData: { chart, trades, timeframe: '1m', style } },
    bounding: { width: 440, height: 200 },
    xAxis: { convertToPixel: (index: number) => (index + 1) * 90 },
    yAxis: { convertToPixel: () => 100 },
    defaultStyles: { text: { family: 'sans-serif' } },
  } as unknown as OverlayCreateFiguresCallbackParams) as OverlayFigure[]
}

it('draws translucent arrows in position direction and puts signed closing amounts above them', () => {
  const figures = draw(DEFAULT_TRADE_MARKER_STYLE)
  const arrows = figures.filter(figure => figure.type === 'polygon')
  expect(arrows.map(arrow => arrow.styles?.color)).toEqual(['#a6b5c9a6', '#ff7f79a6', '#4fd49fa6', '#a6b5c9a6'])
  expect(arrows.map(({ attrs }) => attrs.coordinates[0].y < attrs.coordinates[1].y))
    .toEqual([false, false, true, true])
  expect(arrows.every(({ attrs }) => attrs.coordinates[0].y === 100)).toBe(true)
  const texts = figures.filter(figure => figure.type === 'text').map(figure => figure.attrs)
  expect(texts.map(text => text.text)).toEqual(['0.00', '#4', '-2.50', '#3', '+12.50', '#2', '#1'])
  for (const amount of texts.filter(text => !text.text.startsWith('#'))) {
    const arrow = arrows.find(figure => figure.attrs.coordinates[0].x === amount.x)!
    expect(amount.y).toBeLessThan(Math.min(...arrow.attrs.coordinates.map((point: { y: number }) => point.y)))
  }
})

it('applies custom colors and independently hides numbers, amounts and arrows', () => {
  const style = {
    ...DEFAULT_TRADE_MARKER_STYLE, profitColor: 'rgba(1, 2, 3, .5)',
    showNumber: false, transparency: 50,
  }
  const figures = draw(style)
  expect(figures.filter(figure => figure.type === 'text').map(figure => figure.attrs.text)).toEqual(['0.00', '-2.50', '+12.50'])
  expect(figures.find(figure => figure.styles?.color === 'rgba(1, 2, 3, 0.25)')?.type).toBe('polygon')
  expect(draw({ ...style, showNumber: true, showAmount: false, transparency: 100 }).map(figure => figure.attrs.text))
    .toEqual(['#4', '#3', '#2', '#1'])
})
