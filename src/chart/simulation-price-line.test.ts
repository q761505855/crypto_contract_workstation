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
  { timestamp: 240_000, price: 100, side: 'short', number: 5, realizedPnl: null },
]

function draw(style: TradeMarkerStyle, fills = trades): OverlayFigure[] {
  const chart = {
    getDataList: () => trades,
    getVisibleRange: () => ({ from: 0, to: trades.length }),
    getStyles: () => ({ yAxis: {}, candle: { type: 'candle_solid' } }),
  } as unknown as Chart
  return marker.createPointFigures!({
    overlay: { extendData: { chart, trades: fills, timeframe: '1m', style } },
    bounding: { width: 540, height: 200 },
    xAxis: { convertToPixel: (index: number) => (index + 1) * 90 },
    yAxis: { convertToPixel: () => 100 },
    defaultStyles: { text: { family: 'sans-serif' } },
  } as unknown as OverlayCreateFiguresCallbackParams) as OverlayFigure[]
}

it('draws green buy and red sell arrows and colors only the closing amount by profit or loss', () => {
  const figures = draw(DEFAULT_TRADE_MARKER_STYLE)
  const arrows = figures.filter(figure => figure.type === 'polygon')
  expect(arrows.map(arrow => arrow.styles?.color)).toEqual(['#ff7f79a6', '#4fd49fa6', '#4fd49fa6', '#ff7f79a6', '#4fd49fa6'])
  expect(arrows.map(({ attrs }) => attrs.coordinates[0].y < attrs.coordinates[1].y))
    .toEqual([false, true, true, false, true])
  expect(arrows.every(({ attrs }) => attrs.coordinates[0].y === 100)).toBe(true)
  const texts = figures.filter(figure => figure.type === 'text')
  const { entryColor, profitColor, lossColor } = DEFAULT_TRADE_MARKER_STYLE
  expect(texts.map(({ attrs, styles }) => [attrs.text, styles?.color])).toEqual([
    ['#5', entryColor], ['0.00', entryColor], ['#4', entryColor], ['-2.50', lossColor],
    ['#3', entryColor], ['+12.50', profitColor], ['#2', entryColor], ['#1', entryColor],
  ])
  for (const { attrs: amount } of texts.filter(({ attrs }) => !attrs.text.startsWith('#'))) {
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
  expect(figures.find(figure => figure.attrs.text === '+12.50')?.styles?.color).toBe('rgba(1, 2, 3, .5)')
  expect(figures.filter(figure => figure.type === 'polygon').map(figure => figure.styles?.color))
    .toEqual(['#ff7f7980', '#4fd49f80', '#4fd49f80', '#ff7f7980', '#4fd49f80'])
  expect(draw({ ...style, showNumber: true, showAmount: false, transparency: 100 }).map(figure => figure.attrs.text))
    .toEqual(['#5', '#4', '#3', '#2', '#1'])
})

it('marks micro scalps next to the arrow even with numbers and amounts off, following arrow visibility', () => {
  const fills = [trades[0], { ...trades[1], microScalp: true }]
  const style = { ...DEFAULT_TRADE_MARKER_STYLE, showNumber: false, showAmount: false }
  const figures = draw(style, fills)
  expect(figures.filter(figure => figure.type === 'text')).toMatchObject([
    { attrs: { text: '微', x: 194, y: 94 }, styles: { color: '#ffda86a6' } },
  ])
  expect(draw({ ...style, transparency: 100 }, fills)).toEqual([])
})

it('packs overlapping fills close to their price and skips space for hidden arrows', () => {
  const fills = Array.from({ length: 3 }, (_, index) => ({ ...trades[1], number: index + 1 }))
  const figures = draw(DEFAULT_TRADE_MARKER_STYLE, fills)
  const arrows = figures.filter(figure => figure.type === 'polygon')
  const tips = arrows.map(({ attrs }) => attrs.coordinates[0])
  expect(tips[0]).toEqual({ x: 180, y: 100 })
  expect(tips.map(tip => tip.x)).toEqual([180, 180, 180])
  expect(tips.map(tip => tip.y).sort((a, b) => a - b)).toEqual([63, 100, 137])

  const labels = draw({ ...DEFAULT_TRADE_MARKER_STYLE, transparency: 100, showAmount: false }, fills)
  expect(labels.map(figure => figure.attrs.y).sort((a, b) => a - b)).toEqual([93, 106, 119])
})
