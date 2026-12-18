import {
  type Datafeed,
  KLineChartPro,
  type ChartPro,
  type ChartProOptions,
  type Period,
  type SymbolInfo,
} from '@klinecharts/pro'
import { DomPosition, YAxisPosition, type KLineData } from 'klinecharts'
import type {
  ActionType,
  Chart,
  Indicator,
  IndicatorCreate,
  OverlayCreate,
} from 'klinecharts'
import type {
  ChartIndicatorPreferences,
  ChartIndicatorSetting,
  JsonValue,
} from './indicator-preferences'
import {
  alignOpenTime,
  nextOpenTime,
  shiftOpenTime,
  usesNativeKlines,
} from '../market-data/intervals'
import { registerSupertrendIndicator } from './supertrend'
import { registerKeltnerIndicator } from './keltner'
import { registerRegressionChannel } from './regression-channel'
import { registerLinearRegression } from './linear-regression'
import { registerTtmSqueezeIndicator } from './ttm-squeeze'
import { registerTtmWaveIndicators } from './ttm-wave'
import { registerPivotsIndicator } from './pivots-indicator'
import { registerMarketSessionsIndicator } from './market-sessions-indicator'
import { CombinedBybitSource, type TradeDownloadReview } from '../market-data/bybit/combined-source'
import type { LocalArchiveMarket } from '../market-data/local-archive-market'
import { DATABENTO_CHART_PRICE_PRECISION } from '../market-data/models'
import { BYBIT_DAY_MS, bybitDay } from '../market-data/bybit/trades'
import { toChartCandle, type RangeChartCandle } from '../market-data/chart-candle'
import { isRangePeriod } from '../market-data/range-bars'
import type { GitHubContentsClient } from '../github-sync/github-client'
import { DEFAULT_CANDLE_GAP, OrderFlowChart } from './order-flow-chart'
import { registerOrderFlow } from './order-flow-renderers'
import { MARKET_SESSIONS, isMarketSessionTimeframe, marketSessionForecast, marketSessionReference, newYorkCashWindows } from './market-session-times'
import { marketSessionStyles } from './market-session-styles'
import { readChartHistory } from '../market-data/indicator-history'
import { replayConfirmedUntil, replayVisibleUntil, type ReplayContext } from '../replay/models'
import { validateCandleType, type CandleDirection, type ChartCandleType } from './candle-preferences'
import { candleBarColor } from './chart-config'
import { DEFAULT_TRADE_MARKER_STYLE, type TradeMarkerStyle } from './trade-overlay-preferences'
import {
  registerSimulationPriceLine, SIMULATION_BUY_COLOR, SIMULATION_SELL_COLOR,
  SIMULATION_PRICE_LINE, SIMULATION_TRADE_LABEL, type SimulationTradeLabel,
} from './simulation-price-line'
import { SimulationPriceLabels, type PriceLabel, type PriceLabelText } from './simulation-price-labels'
import { pickOrderPrice, type ChartOrderPlacement } from './fixed-risk-order-picker'
import type { SimulationLimitOrder } from '../simulation/models'
import { DrawingOverlays, type DrawingChange, type DrawingDraft, type DrawingSelection } from './drawing-overlays'
import { registerRiskRewardOverlays, type RiskRewardSide } from './risk-reward'
import type { RiskRewardSizing } from './risk-reward-sizing'
import type { DrawingStore } from './drawings'
import { CandleReadout } from './candle-readout'
import { formatDisplayTime } from '../format-display-time'
import { CANDLE_VOLUME_PROFILE, CVD, FOOTPRINT, IVB, RANGE_EFFORT, VISIBLE_VOLUME_PROFILE, VOLUME_DELTA, VWAP, type OrderFlowGroup, type OrderFlowPreferences } from './order-flow-preferences'
import { BIG_TRADES } from './order-flow'
import { CashCandleHistory } from './cash-candle-history'
import { IvbHistory } from './ivb-history'
import { candleIntersectsCash, isCashChart } from './new-york-cash'

type OrderFlowChartOptions = ChartProOptions & {
  orderFlowCloud?: GitHubContentsClient
  nt8?: import('../market-data/nt8/market').Nt8Market
  localTradeMarket?: LocalArchiveMarket
  getOrderFlowLotSize?: (ticker: string) => number | undefined
  onOrderFlowSettings?: (group: OrderFlowGroup) => void
}

type ArchiveDatafeed = Datafeed & {
  isShowingLatestArchive?(): boolean
  allowOlderArchives?(): void
}

const ON_DATA_READY = 'onDataReady' as ActionType
const ON_PANE_DRAG = 'onPaneDrag' as ActionType

export interface SimulationPositionOverlay {
  quantity?: number
  side: 'long' | 'short'
  openedAt?: number
  entryPrice: number
  takeProfitPrice: number | null
  stopLossPrice: number | null
  liquidationPrice: number
  isolatedMargin: number
  unrealizedPnl: string
  estimateRiskPnl: (price: number) => number
  previewEntryRisk?: (price: number) => 'take-profit' | 'stop-loss' | null
  onEntryPriceDrag?: (price: number) => void
  onTakeProfitPriceDrag?: (price: number) => void
  onStopLossPriceDrag?: (price: number) => void
  onClosePosition?: () => void
  onCancelTakeProfit?: () => void
  onCancelStopLoss?: () => void
}

export interface SimulationOverlayState {
  sessionId?: string
  /** Latest revealed timestamp, or null when there is no trading account. */
  currentTime: number | null
  positions: readonly SimulationPositionOverlay[]
  trades: readonly SimulationTradeLabel[]
  limitOrders?: readonly (SimulationLimitOrder & { label?: string; onCancel?: () => void })[]
}

const formatPnl = new Intl.NumberFormat('zh-CN', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
  signDisplay: 'exceptZero',
})
const formatPnlRate = new Intl.NumberFormat('zh-CN', {
  style: 'percent', minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: 'exceptZero',
})

export interface ChartAdapterPort {
  dispose?(): void
  mount(options: OrderFlowChartOptions): void
  setOrderFlowPreferences?(preferences: OrderFlowPreferences): void
  startVolumeProfile?(): boolean
  startRiskReward?(side: RiskRewardSide): boolean
  setRiskRewardSizing?(sizing: RiskRewardSizing | null): void
  cancelRiskReward?(): void
  getVisibleBybitDay?(): string
  downloadBybitDays?(start: string, end: string, report: (message: string) => void, review?: TradeDownloadReview): Promise<string>
  getPeriod(): Period
  getSymbol(): SymbolInfo
  setPeriod(period: Period): void
  setSymbol(symbol: SymbolInfo): void
  reloadData(): Promise<void>
  resize?(): void
  refreshMarketSessionTimeline?(): void
  needsMorePaneSpace?(height: number): boolean
  layoutSubPanes?(minimumHeight: number, compactBudget?: number): number
  setCompactLayout?(compact: boolean): void
  getIndicatorPaneSizes?(): { id: string; label: string; height: number }[]
  setIndicatorPaneHeight?(paneId: string, height: number): void
  setPriceRangeAuto?(auto: boolean): void
  getPriceRangeAuto?(): boolean
  getPriceAxisContainer?(): HTMLElement | null
  setIndicatorInfoVisible?(visible: boolean): void
  setCandleHoverDetailsVisible?(visible: boolean): void
  setTheme(theme: string): void
  setTimezone(timezone: string): void
  getCandleType?(): ChartCandleType
  setCandleTransparency?(transparency: number): void
  setCandleColor?(direction: CandleDirection, color: string): void
  getIndicatorPreferences?(): ChartIndicatorPreferences
  applyIndicatorPreferences?(preferences: ChartIndicatorPreferences): void
  getRightmostVisibleCandleTime?(): number | null
  jumpToTime?(timestamp: number, followLatest?: boolean): Promise<number | null>
  loadLocalArchives?(market: LocalArchiveMarket, ticker: string, days: readonly string[], append: boolean): Promise<LoadedArchiveRange | null | undefined>
  stepViewport?(direction: -1 | 1): number | null
  setSimulationOverlays(state: SimulationOverlayState, markerStyle?: TradeMarkerStyle): void
  setChartOrderPlacement?(placement: ChartOrderPlacement): () => void
  setDrawingScope?(store: DrawingStore, scope: string | null, onSelection: (selection: DrawingSelection | null) => void,
    onDraftChange?: (draft: DrawingDraft | null) => void): void
  changeSelectedDrawing?(id: string, change: DrawingChange): void
  deleteSelectedDrawing?(id: string): void
}

export interface LoadedArchiveRange {
  first: number
  last: number
  timeZone: string
}

export type ChartProFactory = (options: ChartProOptions) => ChartPro

interface ViewportRestore {
  timestamp: number
  symbol: string
  timeframe: string
  sequence: number
  started: boolean
}

const pivotHistoryReset = new WeakMap<ChartPro, () => void>()

const createProChart: ChartProFactory = (options) => {
  registerSimulationPriceLine()
  registerRiskRewardOverlays()
  registerSupertrendIndicator()
  registerKeltnerIndicator()
  registerRegressionChannel()
  registerLinearRegression()
  registerTtmSqueezeIndicator()
  registerTtmWaveIndicators()
  registerOrderFlow()
  let chart: ChartPro | undefined
  const indicatorContext = () => {
    const replay = (options.datafeed as Datafeed & {
      getReplayContext?: () => ReplayContext | null
    }).getReplayContext?.()
    return {
      symbol: chart?.getSymbol() ?? options.symbol,
      period: chart?.getPeriod() ?? options.period,
      confirmedUntil: replay ? replayConfirmedUntil(replay) : Date.now(),
      sessionKey: replay?.sessionId ?? 'live',
    }
  }
  const resetPivotHistory = registerPivotsIndicator(options.datafeed, indicatorContext)
  registerMarketSessionsIndicator(() => {
    const { period, confirmedUntil } = indicatorContext()
    return { timeframe: period.text, confirmedUntil }
  })
  chart = new KLineChartPro({ watermark: '', ...options })
  chart.getChart().setXAxisAfterCandle()
  chart.getChart().setPaneOptions({
    id: 'candle_pane',
    gap: { top: DEFAULT_CANDLE_GAP, bottom: DEFAULT_CANDLE_GAP },
  })
  pivotHistoryReset.set(chart, resetPivotHistory)
  return chart
}

export class ProChartAdapter implements ChartAdapterPort {
  private chart: ChartPro | null = null
  private coreChart: Chart | null = null
  private datafeed: ArchiveDatafeed | null = null
  private reloadSequence = 0
  private viewportRestore: ViewportRestore | null = null
  private viewportAnchor: { timestamp: number; visibleTime: number } | null = null
  private cancelPosition: (() => void) | null = null
  private historyAbort = new AbortController()
  private readonly candleOwners = new WeakMap<object, string>()
  private priceLabels?: SimulationPriceLabels
  private stopOrderPicker?: () => void
  private simulationOverlayIds = new Set<string>()
  private simulationOverlaySession?: string
  private candleReadout?: CandleReadout
  private cashHistory?: CashCandleHistory
  private ivbHistory?: IvbHistory
  private drawings?: DrawingOverlays
  private orderFlow?: OrderFlowChart
  private source?: CombinedBybitSource
  private stopCursor?: () => void
  private stopArchivePan?: () => void
  private readonly responsivePaneHeights = new Map<string, number>()
  private readonly responsiveDisplayHeights = new Map<string, number>()
  private subPaneMinimumHeight = 0
  private subPaneBudget: number | undefined
  private compactLayout: boolean | undefined

  constructor(private readonly factory: ChartProFactory = createProChart) {}

  dispose(): void {
    this.candleReadout?.dispose()
    this.candleReadout = undefined
    this.cashHistory?.reset()
    this.cashHistory = undefined
    this.drawings?.dispose()
    this.drawings = undefined
    this.orderFlow?.dispose()
    this.orderFlow = undefined
    this.source?.release()
    this.source = undefined
    this.stopCursor?.()
    this.stopCursor = undefined
    this.stopArchivePan?.()
    this.stopArchivePan = undefined
    this.cancelHistoryWork()
    this.clearPosition()
    this.stopOrderPicker?.()
    this.priceLabels?.dispose()
    this.priceLabels = undefined
    this.simulationOverlayIds.clear()
    this.simulationOverlaySession = undefined
    this.chart?.dispose?.()
    this.chart = null
    this.coreChart = null
    this.datafeed = null
  }

  mount({ orderFlowCloud, localTradeMarket, nt8, getOrderFlowLotSize, ...options }: OrderFlowChartOptions): void {
    if (this.chart !== null) {
      throw new Error('KLineChart Pro is already mounted.')
    }
    this.datafeed = options.datafeed
    // Preserve optional replay/indicator APIs and their original receiver.
    const datafeed = new Proxy(options.datafeed, {
      get: (target, property) => {
        if (property === 'getHistoryKLineData') return this.loadChartHistory.bind(this)
        if (property === 'subscribe') return this.subscribeChart.bind(this)
        const value = Reflect.get(target, property, target) as unknown
        if ((property === 'getOlderHistory' || property === 'getNewerHistory') && typeof value === 'function') {
          return async (symbol: SymbolInfo, period: Period, edge: number) => {
            const page = await value.call(target, symbol, period, edge, this.historyAbort.signal)
            if (page) this.ownLastCandle(page.candles, symbol, period)
            return page
          }
        }
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    const combinedOptions = {
      ...options, datafeed, orderFlowEnabled: !!orderFlowCloud,
      mainIndicators: orderFlowCloud ? options.mainIndicators : options.mainIndicators?.filter(name => ![FOOTPRINT, BIG_TRADES, VWAP, VISIBLE_VOLUME_PROFILE, CANDLE_VOLUME_PROFILE, IVB, RANGE_EFFORT].includes(name)),
      subIndicators: orderFlowCloud ? options.subIndicators : options.subIndicators?.filter(name => name !== CVD && name !== VOLUME_DELTA),
    }
    this.chart = this.factory(combinedOptions)
    this.coreChart = this.chart.getChart()
    if (this.coreChart.setCashCandleProjection) {
      const cash = new CashCandleHistory(this.coreChart, options.datafeed, () => this.hasCurrentCandles() ? {
        symbol: this.getSymbol(), period: this.getPeriod(), until: (this.replayHistoryEnd() ?? Date.now() - 1) + 1,
      } : undefined, () => this.orderFlow?.refreshProjectedProfiles())
      this.cashHistory = cash
      this.coreChart.setCashCandleProjection(candles => cash.project(candles, this.getPeriod(), (this.replayHistoryEnd() ?? Date.now() - 1) + 1))
      const loadCashHistory = () => cash.loadVisible()
      this.coreChart.subscribeAction(ON_DATA_READY, loadCashHistory)
      this.coreChart.subscribeAction('onVisibleRangeChange' as ActionType, loadCashHistory)
    }
    this.applySymbolDisplayPrecision(options.symbol)
    if (orderFlowCloud) {
      const feed = options.datafeed as Datafeed & {
        getReplayContext?(): ReplayContext | null
        subscribeReplayCursor?(listener: (context: ReplayContext | null) => void): () => void
      }
      this.source = new CombinedBybitSource(orderFlowCloud, (reset, affected) => this.orderFlow?.refresh(reset, affected),
        undefined, undefined, undefined, localTradeMarket, nt8)
      this.ivbHistory = new IvbHistory(feed, () => {
        const replay = feed.getReplayContext?.()
        return { symbol: this.getSymbol(), timeframe: this.getPeriod().text, sessionId: replay?.sessionId,
          until: replay ? replayConfirmedUntil(replay) : Date.now() }
      }, nt8)
      this.orderFlow = new OrderFlowChart(this.coreChart, this.source, () => this.getPeriod().text, () => this.hasCurrentCandles(),
        options.symbol.exchange === 'OKX' || !!nt8, () => getOrderFlowLotSize?.(this.getSymbol().ticker), this.ivbHistory)
      this.source.select(options.symbol, feed.getReplayContext?.() ?? null)
      this.stopCursor = feed.subscribeReplayCursor?.(context => this.source?.select(this.getSymbol(), context))
    }
    // Allow a time jump to place even the first available candle at the right edge.
    this.coreChart.setRightMinVisibleBarCount?.(0)
    this.coreChart.setCustomApi?.({
      formatDate: (formatter, timestamp) => formatDisplayTime(
        timestamp, formatter.resolvedOptions().timeZone, this.getPeriod().text === '15s' || isRangePeriod(this.getPeriod().text) ? 'second' : 'minute',
      ),
    })
    const candlePane = this.coreChart.getDom?.('candle_pane', DomPosition.Main)
    if (candlePane) this.candleReadout = new CandleReadout(this.coreChart, candlePane, () => this.getPeriod().text)
    if (candlePane && this.datafeed.allowOlderArchives) {
      let pointer: { id: number; x: number; y: number } | undefined
      const start = (event: PointerEvent) => {
        if (!this.stopOrderPicker && event.button === 0 && this.datafeed?.isShowingLatestArchive?.()) {
          pointer = { id: event.pointerId, x: event.clientX, y: event.clientY }
        }
      }
      const pan = (event: PointerEvent) => {
        if (!pointer || pointer.id !== event.pointerId || !event.buttons) return
        const dx = event.clientX - pointer.x
        if (dx > Math.max(4, Math.abs(event.clientY - pointer.y))) {
          this.datafeed?.allowOlderArchives?.()
          pointer = undefined
        }
      }
      const end = () => { pointer = undefined }
      candlePane.addEventListener('pointerdown', start, true)
      candlePane.addEventListener('pointermove', pan, true)
      window.addEventListener('pointerup', end)
      window.addEventListener('pointercancel', end)
      this.stopArchivePan = () => {
        candlePane.removeEventListener('pointerdown', start, true)
        candlePane.removeEventListener('pointermove', pan, true)
        window.removeEventListener('pointerup', end)
        window.removeEventListener('pointercancel', end)
      }
    }
    if (typeof this.coreChart.setFutureTimeAxis === 'function') {
      this.coreChart.subscribeAction?.(ON_DATA_READY, () => this.refreshMarketSessionTimeline())
    }
    this.coreChart.subscribeAction?.(ON_PANE_DRAG, () => {
      // Only an explicit separator drag changes the archived height. Responsive
      // enlargement must not overwrite a user's desktop layout in their backup.
      let changed = false
      for (const paneId of this.responsivePaneHeights.keys()) {
        const height = this.coreChart?.getSize(paneId)?.height
        const displayed = this.responsiveDisplayHeights.get(paneId)
        if (height !== undefined && Number.isFinite(height) && height !== displayed) {
          // The core permits zero-height drags while responsive minHeight is
          // zero. Archive only the same integer range supported by sliders.
          this.responsivePaneHeights.set(paneId, Math.max(60, Math.min(600, Math.round(height))))
          changed = true
        }
      }
      if (changed) this.layoutSubPanes(this.subPaneMinimumHeight, this.subPaneBudget)
    })
  }

  setTheme(theme: string): void {
    this.requireChart().setTheme(theme)
  }

  setDrawingScope(store: DrawingStore, scope: string | null, onSelection: (selection: DrawingSelection | null) => void,
    onDraftChange?: (draft: DrawingDraft | null) => void): void {
    if (!this.coreChart) return
    this.drawings ??= new DrawingOverlays(this.coreChart, store, () => this.getPeriod().text, this.orderFlow, onSelection, onDraftChange)
    this.drawings.setScope(scope)
  }

  changeSelectedDrawing(id: string, change: DrawingChange): void {
    this.drawings?.changeSelection(id, change)
  }

  deleteSelectedDrawing(id: string): void {
    this.drawings?.deleteSelection(id)
  }

  startVolumeProfile(): boolean {
    return this.drawings?.startVolumeProfile() ?? false
  }

  startRiskReward(side: RiskRewardSide): boolean {
    return this.drawings?.startRiskReward(side) ?? false
  }

  setRiskRewardSizing(sizing: RiskRewardSizing | null): void {
    this.drawings?.setRiskRewardSizing(sizing)
  }

  cancelRiskReward(): void {
    this.drawings?.cancelRiskReward()
  }

  getVisibleBybitDay(): string {
    if (!this.source?.mapping) throw new Error('当前品种暂无成交量')
    if (!this.hasCurrentCandles()) return ''
    const { from, to } = this.requireCoreChart().getVisibleRange()
    const timestamp = this.getRightmostVisibleCandleTime()
    if (to <= from || timestamp === null) return ''
    return bybitDay(timestamp)
  }

  downloadBybitDays(start: string, end: string, report: (message: string) => void, review?: TradeDownloadReview): Promise<string> {
    if (!this.source) throw new Error('当前品种暂无成交量')
    const timeframe = this.getPeriod().text
    if (isRangePeriod(timeframe)) return this.source.downloadDays(start, end, report, undefined, review)
    const context = (this.datafeed as Datafeed & { getReplayContext?(): ReplayContext | null }).getReplayContext?.()
    const replayUntil = context ? replayConfirmedUntil(context) : undefined
    const visible = this.hasCurrentCandles() ? this.getRightmostVisibleCandleTime() : null
    const candleTime = visible ?? (replayUntil === undefined ? null : alignOpenTime(replayUntil - 1, timeframe, 'floor'))
    const anchor = candleTime === null ? undefined : {
      candleTime,
      until: Math.min(nextOpenTime(candleTime, timeframe), replayUntil ?? Date.now()),
    }
    return this.source.downloadDays(start, end, report, anchor, review)
  }

  private hasCurrentCandles(): boolean {
    const last = this.requireCoreChart().getDataList().at(-1)
    return !!last && this.candleOwners.get(last) === this.selectionKey(this.getSymbol(), this.getPeriod())
  }

  resize(): void {
    this.coreChart?.resize()
  }

  refreshMarketSessionTimeline(): void {
    const chart = this.coreChart
    if (!chart?.setFutureTimeAxis) return
    const indicator = chart.getIndicatorByPaneId?.('candle_pane', MARKET_SESSIONS) as Indicator | null
    const { sessionVisibility } = marketSessionStyles(indicator?.styles)
    const timeframe = this.getPeriod().text
    const last = chart.getDataList().at(-1)
    if (!indicator?.visible || !sessionVisibility.some(Boolean) || !isMarketSessionTimeframe(timeframe) || isRangePeriod(timeframe) || !last) {
      chart.setFutureTimeAxis(0, 0)
      return
    }
    const replayEnd = this.replayHistoryEnd()
    const reference = marketSessionReference(last.timestamp, replayEnd === undefined ? Date.now() : replayEnd + 1, timeframe)
    chart.setFutureTimeAxis(nextOpenTime(last.timestamp, timeframe) - last.timestamp, marketSessionForecast(reference, sessionVisibility).end)
  }

  needsMorePaneSpace(height: number): boolean {
    const panes = this.getIndicatorPaneSizes()
    const available = this.availablePaneHeight(height, panes.length)
    const desired = panes.reduce((sum, pane) => sum + pane.height, 0)
    return desired > available
  }

  private availablePaneHeight(chartHeight: number, paneCount: number): number {
    const axisHeight = this.requireCoreChart().getSize('x_axis_pane')?.height ?? 30
    return Math.max(0, chartHeight - axisHeight - 180 - paneCount * 2)
  }

  layoutSubPanes(minimumHeight: number, compactBudget?: number): number {
    this.subPaneMinimumHeight = minimumHeight
    this.subPaneBudget = compactBudget
    const chart = this.requireCoreChart()
    const panes = chart.getIndicatorByPaneId()
    if (!(panes instanceof Map)) return 0
    let totalHeight = 0
    for (const paneId of this.responsivePaneHeights.keys()) {
      if (!panes.has(paneId)) {
        this.responsivePaneHeights.delete(paneId)
        this.responsiveDisplayHeights.delete(paneId)
      }
    }
    const subPanes: { id: string; current: number; desired: number }[] = []
    for (const [paneId, indicators] of panes) {
      if (paneId === 'candle_pane' || !(indicators instanceof Map) || indicators.size === 0) continue
      const currentHeight = chart.getSize(paneId)?.height ?? 100
      // Keep desired sizes even on desktop: the core chart clips later panes
      // when their combined height exceeds the fixed chart viewport.
      const savedHeight = this.responsivePaneHeights.get(paneId) ?? (currentHeight || 100)
      this.responsivePaneHeights.set(paneId, savedHeight)
      subPanes.push({ id: paneId, current: currentHeight, desired: Math.max(savedHeight, minimumHeight) })
    }
    const viewportHeight = chart.getSize()?.height ?? 0
    const desiredTotal = subPanes.reduce((sum, pane) => sum + pane.desired, 0)
    const available = viewportHeight > 0 ? this.availablePaneHeight(viewportHeight, subPanes.length) : desiredTotal
    // In automatic mode, keep the indicator panes compact on small screens.
    const budget = compactBudget === undefined ? available : Math.min(available, compactBudget)
    const scale = desiredTotal > budget ? budget / desiredTotal : 1
    for (const pane of subPanes) {
      // A zero minHeight lets constrained displays preserve the candle pane;
      // sliders and archives still hold the user's full desired height.
      const height = Math.max(1, Math.floor(pane.desired * scale))
      if (pane.current !== height) chart.setPaneOptions({ id: pane.id, height, minHeight: 0 })
      this.responsiveDisplayHeights.set(pane.id, height)
      totalHeight += height + 2
    }
    return totalHeight
  }

  getIndicatorPaneSizes(): { id: string; label: string; height: number }[] {
    const chart = this.requireCoreChart()
    const panes = chart.getIndicatorByPaneId()
    if (!(panes instanceof Map)) return []
    return [...panes].flatMap(([id, indicators]) => {
      if (id === 'candle_pane' || !(indicators instanceof Map) || indicators.size === 0) return []
      return [{
        id,
        label: [...indicators.values()].map((indicator: Indicator) => indicator.name).join(' / '),
        height: this.responsivePaneHeights.get(id) ?? chart.getSize(id)?.height ?? 100,
      }]
    })
  }

  setIndicatorPaneHeight(paneId: string, height: number): void {
    if (!Number.isInteger(height) || height < 60 || height > 600) {
      throw new Error('Indicator pane height must be an integer between 60 and 600.')
    }
    if (!this.getIndicatorPaneSizes().some(({ id }) => id === paneId)) return
    this.responsivePaneHeights.set(paneId, height)
    this.responsiveDisplayHeights.set(paneId, height)
    this.requireCoreChart().setPaneOptions({ id: paneId, height })
  }

  setCompactLayout(compact: boolean): void {
    if (this.compactLayout === compact) return
    this.compactLayout = compact
    this.requireCoreChart().setStyles({
      yAxis: { inside: compact, position: YAxisPosition.Right, size: compact ? 64 : 'auto', tickText: { size: compact ? 10 : 12, marginStart: compact ? 3 : 4, marginEnd: compact ? 3 : 4 } },
      xAxis: { tickText: { size: compact ? 10 : 12 } },
      candle: {
        touchVerticalDrag: compact,
        tooltip: { offsetLeft: compact ? 4 : 24, text: { size: compact ? 10 : 12, marginLeft: compact ? 0 : 8, marginRight: compact ? 6 : 8, marginTop: compact ? 2 : 4, marginBottom: compact ? 2 : 4 } },
        priceMark: { last: { text: { size: compact ? 10 : 12, paddingLeft: compact ? 3 : 4, paddingRight: compact ? 3 : 4 } } },
      },
      indicator: { tooltip: { offsetLeft: compact ? 4 : 24, text: { size: compact ? 10 : 12, marginLeft: compact ? 0 : 8, marginRight: compact ? 6 : 8, marginTop: compact ? 2 : 4, marginBottom: compact ? 2 : 4 } } },
      crosshair: { horizontal: { text: { size: compact ? 10 : 12, paddingLeft: compact ? 3 : 4, paddingRight: compact ? 3 : 4 } } },
    })
  }

  getPriceAxisContainer(): HTMLElement | null {
    return this.requireCoreChart().getDom('candle_pane', DomPosition.YAxis)
  }

  setPriceRangeAuto(auto: boolean): void {
    this.requireCoreChart().setPriceRangeAuto(auto)
  }

  getPriceRangeAuto(): boolean {
    return this.requireCoreChart().getPriceRangeAuto()
  }

  setIndicatorInfoVisible(visible: boolean): void {
    this.requireCoreChart().setStyles({
      candle: { tooltip: { showIndicator: visible } },
    })
  }

  setCandleHoverDetailsVisible(visible: boolean): void {
    this.candleReadout?.setHoverDetailsVisible(visible)
  }

  setTimezone(timezone: string): void {
    this.requireChart().setTimezone(timezone)
    this.candleReadout?.refresh()
  }

  getCandleType(): ChartCandleType {
    return validateCandleType(this.requireCoreChart().getStyles().candle.type)
  }

  setCandleTransparency(transparency: number): void {
    const chart = this.requireCoreChart()
    if (chart.getStyles().candle.transparency === transparency) return
    chart.setStyles({ candle: { transparency } })
  }

  setCandleColor(direction: CandleDirection, color: string): void {
    this.requireCoreChart().setStyles({ candle: { bar: candleBarColor(direction, color) } })
  }

  setSymbol(symbol: SymbolInfo): void {
    this.candleReadout?.clearSelection()
    this.cancelHistoryWork()
    this.reloadSequence += 1
    this.clearPosition()
    this.viewportAnchor = null
    this.requireChart().setSymbol(symbol)
    this.applySymbolDisplayPrecision(symbol)
    const feed = this.datafeed as (Datafeed & { getReplayContext?(): ReplayContext | null }) | null
    this.source?.select(symbol, feed?.getReplayContext?.() ?? null)
  }

  private applySymbolDisplayPrecision(symbol: SymbolInfo): void {
    if (symbol.exchange === 'CME') {
      this.requireCoreChart().setPriceVolumePrecision(DATABENTO_CHART_PRICE_PRECISION, symbol.volumePrecision ?? 0)
    }
  }

  setPeriod(period: Period): void {
    if (this.getPeriod().text === period.text) return
    this.candleReadout?.clearSelection()
    const current = this.getRightmostVisibleCandleTime()
    const anchor = this.viewportAnchor
    const followingLatest = current !== null && anchor === null && (this.hasLiveTail() || this.datafeed?.isShowingLatestArchive?.()) &&
      current === this.requireCoreChart().getDataList().at(-1)?.timestamp
    const timestamp = this.viewportRestore?.timestamp ??
      (anchor !== null && current === anchor.visibleTime ? anchor.timestamp : followingLatest ? null : current)
    const sequence = ++this.reloadSequence
    this.cancelHistoryWork()
    this.clearPosition()
    if (timestamp !== null) this.viewportRestore = {
      timestamp, sequence, symbol: this.getSymbol().ticker,
      timeframe: period.text, started: false,
    }
    this.requireChart().setPeriod(period)
    this.setPriceRangeAuto(true)
  }

  private clearPosition(): void {
    this.cancelPosition?.()
    this.cancelPosition = null
    this.viewportRestore = null
  }

  private cancelHistoryWork(): void {
    this.historyAbort.abort()
    this.historyAbort = new AbortController()
    this.cashHistory?.reset()
    this.ivbHistory?.reset()
  }

  private selectionKey(symbol: SymbolInfo, period: Period): string {
    return `${symbol.ticker.toUpperCase()}:${period.text}`
  }

  private ownLastCandle(candles: ReturnType<Chart['getDataList']>, symbol: SymbolInfo, period: Period): void {
    const last = candles.at(-1)
    if (last) this.candleOwners.set(last, this.selectionKey(symbol, period))
  }

  private subscribeChart(symbol: SymbolInfo, period: Period, callback: Parameters<Datafeed['subscribe']>[2]): void {
    this.datafeed!.subscribe(symbol, period, candle => {
      this.candleOwners.set(candle, this.selectionKey(symbol, period))
      callback(candle)
    })
  }

  private replayHistoryEnd(): number | undefined {
    const context = (this.datafeed as Datafeed & {
      getReplayContext?: () => ReplayContext | null
    } | null)?.getReplayContext?.()
    return context ? replayVisibleUntil(context) - 1 : undefined
  }

  private hasLiveTail(): boolean {
    const feed = this.datafeed as (Datafeed & {
      hasLiveTail?: (symbol: SymbolInfo, period: Period) => boolean
    }) | null
    return feed?.hasLiveTail?.(this.getSymbol(), this.getPeriod()) ?? false
  }

  private timeWindow(timestamp: number, period: Period, includeAdjacentMonths = false): { target: number; from: number; to: number } {
    const replayEnd = this.replayHistoryEnd()
    const latest = replayEnd ?? Date.now()
    if (isRangePeriod(period.text)) {
      const target = Math.min(timestamp, latest)
      return { target, from: 0, to: Math.min(latest, target + 5 * 60_000) }
    }
    const target = alignOpenTime(Math.min(timestamp, latest), period.text, 'floor')
    const chartStart = shiftOpenTime(target, period.text, -249)
    const chartEnd = shiftOpenTime(target, period.text, 249)
    if (replayEnd === undefined && includeAdjacentMonths) {
      return { target, from: Math.max(0, chartStart), to: Math.min(chartEnd, latest) }
    }
    const monthStart = alignOpenTime(target, '1M', 'floor')
    return {
      target,
      from: Math.max(0, chartStart, replayEnd !== undefined && usesNativeKlines(period.text) ? 0 : monthStart),
      to: Math.min(chartEnd, nextOpenTime(monthStart, '1M') - 1, latest),
    }
  }

  private isShowingCashCandles(): boolean {
    return !!this.cashHistory && !!this.coreChart && isCashChart(this.coreChart)
  }

  private async readInitialHistory(symbol: SymbolInfo, period: Period, from: number, to: number,
    notifySelection: boolean, signal?: AbortSignal, preferLatestArchive?: boolean): Promise<KLineData[]> {
    const feed = this.datafeed!
    const candles = await readChartHistory(feed, symbol, period, from, to, notifySelection, signal, preferLatestArchive)
    signal?.throwIfAborted()
    if (!notifySelection || !this.isShowingCashCandles() || isRangePeriod(period.text)) return candles
    const until = (this.replayHistoryEnd() ?? Date.now() - 1) + 1
    if (candles.some(candle => candleIntersectsCash(candle.timestamp, period.text, until))) return candles
    // A short-period history page can land entirely between cash sessions.
    const before = Math.min(candles[0]?.timestamp ?? to + 1, until)
    const session = Array.from(newYorkCashWindows(Math.max(0, before - 10 * BYBIT_DAY_MS), before)).at(-1)
    if (!session) return candles
    try {
      const earlier = await readChartHistory(feed, symbol, period, alignOpenTime(session.open, period.text, 'floor'),
        Math.min(before, session.close) - 1, true, signal, false)
      signal?.throwIfAborted()
      if (!earlier.length) return candles
      const effort = this.coreChart?.getIndicatorByPaneId('candle_pane', RANGE_EFFORT) as Indicator | null | undefined
      return effort?.visible && candles.some((candle: RangeChartCandle) => candle.nqTimeframe) ? [...earlier, ...candles] : earlier
    } catch {
      signal?.throwIfAborted()
      return candles
    }
  }

  private showCashIfViewportIsBlank(period: Period): boolean {
    if (!this.isShowingCashCandles()) return false
    const core = this.requireCoreChart()
    const rows = core.getDataList()
    const range = core.getVisibleRange()
    const effort = core.getIndicatorByPaneId('candle_pane', RANGE_EFFORT) as Indicator | null
    if (effort?.visible && effort.getCashPriceRange?.(effort, range)) return false
    const { from, to } = range
    const start = Math.max(0, Math.min(rows.length, from))
    const end = Math.max(start, Math.min(rows.length, to))
    const until = (this.replayHistoryEnd() ?? Date.now() - 1) + 1
    const hasCash = (row: RangeChartCandle) => isRangePeriod(period.text) ? !!row.range?.cash : candleIntersectsCash(row.timestamp, period.text, until)
    if (rows.slice(start, end).some(hasCash)) return false
    let row: KLineData | undefined
    for (let index = start - 1; index >= 0; index--) {
      if (hasCash(rows[index])) {
        row = rows[index]
        break
      }
    }
    row ??= rows.slice(end).find(hasCash)
    if (!row) return false
    core.scrollToTimestamp(row.timestamp, 0)
    core.scrollByDistance(core.getBarSpace(), 0)
    return true
  }

  private async loadChartHistory(symbol: SymbolInfo, period: Period, from: number, to: number, notifySelection?: boolean) {
    const restore = this.viewportRestore
    const anchored = notifySelection !== false && restore !== null && !restore.started &&
      restore.symbol === symbol.ticker && restore.timeframe === period.text
    if (anchored) {
      restore.started = true
      const range = this.timeWindow(restore.timestamp, period)
      from = range.from
      to = range.to
    }
    const signal = notifySelection === false ? undefined : this.historyAbort.signal
    let candles: ReturnType<Chart['getDataList']>
    try {
      const preferLatestArchive = anchored && this.datafeed?.allowOlderArchives ? false : undefined
      candles = await this.readInitialHistory(symbol, period, from, to, notifySelection !== false, signal, preferLatestArchive)
      signal?.throwIfAborted()
    } catch (error) {
      if (signal?.aborted) return []
      throw error
    }
    if (anchored && restore.sequence === this.reloadSequence) {
      this.positionWhenReady(candles, restore.timestamp, period, restore.sequence, false, true)
    } else if (!anchored && notifySelection !== false && this.isShowingCashCandles() && candles.length) {
      this.positionWhenReady(candles, candles.at(-1)!.timestamp, period, this.reloadSequence, true, true)
    }
    this.ownLastCandle(candles, symbol, period)
    return candles
  }

  private positionWhenReady(candles: ReturnType<Chart['getDataList']>, timestamp: number, period: Period, sequence: number,
    followLatest = false, revealCash = false): number | null {
    if (candles.length === 0) {
      this.clearPosition()
      return null
    }
    const target = this.timeWindow(timestamp, period).target
    const nearest = candles.reduce((closest, candle) => Math.abs(candle.timestamp - target) < Math.abs(closest.timestamp - target) ? candle : closest)
    const actual = nearest.timestamp
    const core = this.requireCoreChart()
    this.cancelPosition?.()
    const position = () => {
      if (sequence !== this.reloadSequence) { cleanup(); return }
      // Ignore unrelated indicator/live readiness while the replacement loads.
      if (!core.getDataList().includes(candles[0])) return
      cleanup()
      this.viewportRestore = null
      if (followLatest && this.replayHistoryEnd() === undefined) {
        this.viewportAnchor = null
        core.scrollToRealTime(0)
        if (revealCash) this.showCashIfViewportIsBlank(period)
        return
      }
      core.scrollToTimestamp(actual, 0)
      core.scrollByDistance(core.getBarSpace(), 0)
      if (revealCash && this.showCashIfViewportIsBlank(period)) {
        this.viewportAnchor = null
        return
      }
      this.viewportAnchor = {
        timestamp: actual === target ? timestamp : actual,
        visibleTime: actual,
      }
    }
    const cleanup = () => {
      core.unsubscribeAction(ON_DATA_READY, position)
      if (this.cancelPosition === cleanup) this.cancelPosition = null
    }
    this.cancelPosition = cleanup
    core.subscribeAction(ON_DATA_READY, position)
    return actual
  }

  private refreshLiveRange(core: Chart, candles: KLineData[]): void {
    // A corrected closed Range bar can change every later bar. Keep any older
    // pages and measure the view *after* the async read, in case the user panned.
    const old = core.getDataList()
    const overlap = old.findIndex(row => row.timestamp === candles[0].timestamp)
    const rows = overlap > 0 ? old.slice(0, overlap).concat(candles) : candles
    const right = this.getRightmostVisibleCandleTime()
    const margin = core.getOffsetRightDistance()
    const x = (timestamp: number) => (core.convertToPixel({ timestamp }, { paneId: 'candle_pane' }) as { x: number }).x
    const anchor = right !== null && right < old.at(-1)!.timestamp && right >= rows[0].timestamp ? right : null
    const before = anchor === null ? margin : x(anchor)
    core.applyNewData(rows, true)
    const distance = anchor === null ? core.getOffsetRightDistance() - before : before - x(anchor)
    if (distance) core.scrollByDistance(distance, 0)
  }

  async reloadData(): Promise<void> {
    const chart = this.requireChart()
    const coreChart = this.coreChart
    const datafeed = this.datafeed
    if (coreChart === null || datafeed === null) return
    const sequence = ++this.reloadSequence
    this.cancelHistoryWork()
    const signal = this.historyAbort.signal
    this.clearPosition()
    this.viewportAnchor = null
    chart.cancelHistoryRequests?.()
    pivotHistoryReset.get(chart)?.()
    const replay = (datafeed as Datafeed & { getReplayContext?: () => unknown }).getReplayContext?.()
    if (replay) coreChart.applyNewData([], false)
    let candles: ReturnType<Chart['getDataList']>
    try {
      candles = await this.readInitialHistory(chart.getSymbol(), chart.getPeriod(), Number.MIN_SAFE_INTEGER, Date.now(), true, signal)
    } catch (error) {
      if (signal.aborted) return
      throw error
    }
    if (sequence !== this.reloadSequence) return
    if (!replay && chart.getSymbol().exchange === 'NT8' && isRangePeriod(chart.getPeriod().text) &&
        candles.length && this.hasCurrentCandles()) {
      this.ownLastCandle(candles, chart.getSymbol(), chart.getPeriod())
      this.refreshLiveRange(coreChart, candles)
      return
    }
    if (this.isShowingCashCandles() && candles.length) {
      this.positionWhenReady(candles, candles.at(-1)!.timestamp, chart.getPeriod(), sequence, true, true)
    }
    this.ownLastCandle(candles, chart.getSymbol(), chart.getPeriod())
    coreChart.applyNewData(candles, candles.length > 0)
  }

  async loadLocalArchives(market: LocalArchiveMarket, ticker: string, days: readonly string[],
    append: boolean): Promise<LoadedArchiveRange | null | undefined> {
    const chart = this.requireChart()
    const core = this.requireCoreChart()
    const symbol = chart.getSymbol()
    if (symbol.ticker !== ticker) return
    const period = chart.getPeriod()
    const ordered = [...(isRangePeriod(period.text) && append ? market.activeDays(ticker) : days)].sort()
    let candles: KLineData[] = []
    if (ordered.length) {
      const signal = this.historyAbort.signal
      const firstDay = market.archiveDayStart(ordered[0])
      const from = isRangePeriod(period.text) ? firstDay : alignOpenTime(firstDay, period.text, 'floor')
      const to = market.archiveDayStart(ordered.at(-1)!) + BYBIT_DAY_MS - 1
      candles = (await market.loadCandles('trade', ticker, period.text, from, to, { signal })).map(toChartCandle)
      signal.throwIfAborted()
      if (chart.getSymbol().ticker !== ticker || chart.getPeriod().text !== period.text) return
    }
    const first = candles[0]?.timestamp
    const lastLoaded = candles.at(-1)?.timestamp
    const loaded = first === undefined || lastLoaded === undefined ? null : { first, last: lastLoaded, timeZone: core.getTimezone() }
    const anchor = append ? this.getRightmostVisibleCandleTime() : null
    if (!loaded && (append || market.source === 'databento-cme' && ordered.length)) return null
    if (append && !isRangePeriod(period.text)) {
      const merged = new Map(core.getDataList().map(bar => [bar.timestamp, bar]))
      for (const bar of candles) merged.set(bar.timestamp, bar)
      candles = [...merged.values()].sort((a, b) => a.timestamp - b.timestamp)
    }
    const sequence = ++this.reloadSequence
    this.cancelHistoryWork()
    this.clearPosition()
    this.viewportAnchor = null
    chart.cancelHistoryRequests?.()
    pivotHistoryReset.get(chart)?.()
    const last = candles.at(-1)
    if (last) this.datafeed?.allowOlderArchives?.()
    if (last) this.positionWhenReady(candles, anchor ?? last.timestamp, period, sequence, anchor === null, true)
    this.ownLastCandle(candles, symbol, period)
    core.applyNewData(candles, candles.length > 0)
    return loaded
  }

  getSymbol(): SymbolInfo {
    return this.requireChart().getSymbol()
  }

  getPeriod(): Period {
    return this.requireChart().getPeriod()
  }

  getRightmostVisibleCandleTime(): number | null {
    const chart = this.requireCoreChart()
    const data = chart.getDataList?.() ?? []
    if (data.length === 0) return null
    const visible = chart.getVisibleRange()
    const index = Math.min(
      data.length - 1,
      Math.max(0, Math.ceil(visible.to) - 1),
    )
    return data[index]?.timestamp ?? data.at(-1)?.timestamp ?? null
  }

  stepViewport(direction: -1 | 1): number | null {
    const chart = this.requireCoreChart()
    const count = chart.getDataList().length
    if (this.replayHistoryEnd() !== undefined || count === 0) return null
    if (direction === -1) this.datafeed?.allowOlderArchives?.()
    this.viewportAnchor = null
    const { to, realTo } = chart.getVisibleRange()
    const barSpace = chart.getBarSpace()
    const liveTail = this.hasLiveTail()
    if (direction === 1 && to === count) {
      if (!liveTail) {
        // Trigger forward paging at a distant time jump without advancing into the empty margin.
        if (realTo > to) chart.scrollByDistance((realTo - to) * barSpace, 0)
        chart.scrollByDistance(-barSpace, 0)
        chart.scrollByDistance(barSpace, 0)
      }
    } else {
      // Skip any empty margin or future session markers when stepping backwards.
      const bars = direction === -1 ? 1 + Math.max(0, realTo - to) : -1
      chart.scrollByDistance(bars * barSpace, 0)
    }
    if (direction === 1 && liveTail && chart.getVisibleRange().realTo === count) {
      // Restore the live margin once so later WebSocket bars extend the visible chart.
      chart.scrollToRealTime(0)
    }
    return this.getRightmostVisibleCandleTime()
  }

  async jumpToTime(timestamp: number, followLatest = false): Promise<number | null> {
    if (!Number.isFinite(timestamp)) return null
    const chart = this.requireChart()
    const coreChart = this.requireCoreChart()
    const datafeed = this.datafeed
    if (datafeed === null) return null
    const period = chart.getPeriod()
    const { from, to } = this.timeWindow(timestamp, period, true)
    const sequence = ++this.reloadSequence
    this.cancelHistoryWork()
    const signal = this.historyAbort.signal
    this.clearPosition()
    chart.cancelHistoryRequests?.()
    let candles: ReturnType<Chart['getDataList']>
    try {
      const preferLatestArchive = !followLatest && datafeed.allowOlderArchives ? false : undefined
      candles = await readChartHistory(datafeed, chart.getSymbol(), period, from, to, true, signal, preferLatestArchive)
    } catch (error) {
      signal.throwIfAborted()
      throw error
    }
    signal.throwIfAborted()
    if (sequence !== this.reloadSequence || candles.length === 0) {
      return null
    }
    const replay = (datafeed as Datafeed & { getReplayContext?: () => unknown }).getReplayContext?.()
    const liveCandle = coreChart.getDataList().at(-1)
    // Minute history contains closed minutes. Keep the current websocket bar
    // when locating live data instead of replacing it with the previous close.
    if (!isRangePeriod(period.text) && !replay && liveCandle && this.candleOwners.get(liveCandle) === this.selectionKey(chart.getSymbol(), period) &&
        liveCandle.timestamp === alignOpenTime(Date.now(), period.text, 'floor') &&
        liveCandle.timestamp >= from && liveCandle.timestamp <= to) {
      const index = candles.findIndex(candle => candle.timestamp === liveCandle.timestamp)
      if (index >= 0) candles[index] = liveCandle
      else if (liveCandle.timestamp > candles.at(-1)!.timestamp) candles.push(liveCandle)
    }
    const actual = this.positionWhenReady(candles, timestamp, period, sequence, followLatest)
    this.ownLastCandle(candles, chart.getSymbol(), period)
    pivotHistoryReset.get(chart)?.()
    coreChart.applyNewData(candles, true)
    return actual
  }

  getIndicatorPreferences(): ChartIndicatorPreferences {
    const chart = this.requireCoreChart()
    const panes = chart.getIndicatorByPaneId()
    if (!(panes instanceof Map)) {
      return { schemaVersion: 1, main: [], sub: [] }
    }
    const main = panes.get('candle_pane')
    const sub: ChartIndicatorPreferences['sub'] = []
    for (const [paneId, indicators] of panes.entries()) {
      if (
        paneId === 'candle_pane' ||
        !(indicators instanceof Map)
      ) {
        continue
      }
      sub.push({
        ...(chart.getSize(paneId)?.height === undefined
          ? {}
          : { height: this.responsivePaneHeights.get(paneId) ?? chart.getSize(paneId)!.height }),
        indicators: [...indicators.values()].map((indicator) =>
          this.indicatorSetting(indicator),
        ),
      })
    }
    const orderFlow = this.orderFlow?.preferences
    return {
      schemaVersion: 1,
      main:
        main instanceof Map
          ? [...main.values()].map((indicator) =>
              this.indicatorSetting(indicator),
            )
          : [],
      sub: sub.filter((pane) => pane.indicators.length > 0),
      ...(orderFlow === undefined ? {} : { orderFlow }),
    }
  }

  applyIndicatorPreferences(
    preferences: ChartIndicatorPreferences,
  ): void {
    const chart = this.requireCoreChart()
    this.orderFlow?.setPreferences(preferences.orderFlow)
    const panes = chart.getIndicatorByPaneId()
    if (!(panes instanceof Map)) return
    const apply = (
      setting: ChartIndicatorSetting,
      paneId: string,
    ): void => {
      chart.overrideIndicator(
        {
          name: setting.name,
          calcParams: structuredClone(setting.calcParams),
          visible: setting.visible,
          styles: structuredClone(setting.styles),
        } as IndicatorCreate,
        paneId,
      )
    }
    const main = panes.get('candle_pane')
    if (main instanceof Map) {
      for (const setting of preferences.main) {
        if (main.has(setting.name)) apply(setting, 'candle_pane')
      }
    }
    this.orderFlow?.applyBubblePreferences()
    for (const pane of preferences.sub) {
      let heightApplied = false
      for (const setting of pane.indicators) {
        for (const [paneId, indicators] of panes) {
          if (
            paneId === 'candle_pane' ||
            !(indicators instanceof Map) ||
            !indicators.has(setting.name)
          ) {
            continue
          }
          apply(setting, paneId)
          if (!heightApplied && pane.height !== undefined) {
            this.responsivePaneHeights.set(paneId, pane.height)
            chart.setPaneOptions({ id: paneId, height: pane.height })
            heightApplied = true
          }
          break
        }
      }
    }
  }

  setOrderFlowPreferences(preferences: OrderFlowPreferences): void {
    this.orderFlow?.setPreferences(preferences)
    this.orderFlow?.applyBubblePreferences()
  }

  setChartOrderPlacement(placement: ChartOrderPlacement): () => void {
    this.stopOrderPicker?.()
    const chart = this.coreChart
    const pane = chart?.getDom('candle_pane', DomPosition.Main)
    if (!chart || !pane) return () => {}
    this.cancelRiskReward()
    const dispose = pickOrderPrice(chart, pane, placement)
    const stop = () => {
      if (this.stopOrderPicker !== stop) return
      this.stopOrderPicker = undefined
      dispose()
    }
    this.stopOrderPicker = stop
    return stop
  }

  setSimulationOverlays(state: SimulationOverlayState, markerStyle: TradeMarkerStyle = DEFAULT_TRADE_MARKER_STYLE): void {
    const chart = this.coreChart
    if (chart === null) return
    if (state.sessionId !== this.simulationOverlaySession) {
      this.priceLabels?.clear()
      this.simulationOverlaySession = state.sessionId
    }
    if ((state.positions.length > 0 || state.limitOrders?.length) && !this.priceLabels) {
      const pane = chart.getDom?.('candle_pane', DomPosition.Main)
      if (pane) this.priceLabels = new SimulationPriceLabels(chart, pane)
    }
    const overlays: (OverlayCreate & { id: string })[] = []
    const timeframe = this.getPeriod().text
    const line = (label: PriceLabel) => {
      if (!Number.isFinite(label.price)) return
      overlays.push({
        id: label.id,
        groupId: 'simulation',
        name: SIMULATION_PRICE_LINE,
        lock: true,
        ...(this.priceLabels?.update(label) ?? {
          points: [{ value: label.price }], extendData: { color: label.color, active: false },
        }),
      })
    }

    if (state.currentTime !== null) {
      for (const order of state.limitOrders ?? []) {
        line({ id: `simulation-limit-${order.id}`, side: 'left', price: Number(order.price),
          name: order.label ?? (order.side === 'long' ? '待成交 · 限价买入' : '待成交 · 限价卖出'), color: '#87bbff',
          action: order.onCancel && { name: '撤销挂单', run: order.onCancel } })
      }
      for (const position of state.positions) {
        const name = position.side === 'long' ? '多仓' : '空仓'
        const id = `simulation-${position.side}`
        const riskText = (target: 'take-profit' | 'stop-loss', price: number): PriceLabelText => {
          const pnl = position.estimateRiskPnl(price)
          const margin = position.isolatedMargin
          const rate = pnl / margin
          return {
            name: `${name}${target === 'take-profit' ? '止盈' : '止损'}`,
            pnl: formatPnl.format(pnl),
            pnlRate: margin > 0 && Number.isFinite(margin) && Number.isFinite(rate) ? formatPnlRate.format(rate) : undefined,
            color: pnl >= 0 ? SIMULATION_BUY_COLOR : SIMULATION_SELL_COLOR,
          }
        }
        const entryText = {
          name: position.quantity ? name + ' ' + position.quantity + ' 张' : name,
          pnl: Number.isFinite(Number(position.unrealizedPnl)) ? formatPnl.format(Number(position.unrealizedPnl)) : '—',
          color: position.side === 'long' ? SIMULATION_BUY_COLOR : SIMULATION_SELL_COLOR,
        }
        line({
          ...entryText, id: `${id}-entry`, side: 'left', price: position.entryPrice, openedAt: position.openedAt,
          preview: price => {
            const target = position.previewEntryRisk?.(price)
            return target ? riskText(target, price) : entryText
          },
          commit: position.onEntryPriceDrag,
          action: position.onClosePosition && { name: `平${name}`, run: position.onClosePosition },
        })
        for (const [target, price, commit, cancel] of [
          ['take-profit', position.takeProfitPrice, position.onTakeProfitPriceDrag, position.onCancelTakeProfit],
          ['stop-loss', position.stopLossPrice, position.onStopLossPriceDrag, position.onCancelStopLoss],
        ] as const) {
          if (price === null) continue
          line({
            ...riskText(target, price), id: `${id}-${target}`, side: 'right', price, commit, openedAt: position.openedAt,
            preview: value => riskText(target, value),
            action: cancel && { name: `撤销${name}${target === 'take-profit' ? '止盈' : '止损'}`, run: cancel },
          })
        }
        if (position.liquidationPrice > 0) {
          line({ id: `${id}-liquidation`, side: 'left', price: position.liquidationPrice, name: `${name}预估强平价`, color: '#f5a65b' })
        }
      }
    }

    if (state.trades.length > 0) {
      const trades = [...state.trades].sort((first, second) => first.timestamp - second.timestamp)
      overlays.push({
        id: 'simulation-trade-markers',
        groupId: 'simulation',
        name: SIMULATION_TRADE_LABEL,
        lock: true,
        points: [{ dataIndex: 0 }],
        extendData: { chart, trades, timeframe, style: markerStyle },
      })
    }
    const nextIds = new Set(overlays.map(overlay => overlay.id))
    for (const id of this.simulationOverlayIds) {
      if (nextIds.has(id)) continue
      this.priceLabels?.remove(id)
      chart.removeOverlay({ id })
    }
    this.simulationOverlayIds = nextIds

    const additions: OverlayCreate[] = []
    for (const overlay of overlays) {
      const current = chart.getOverlayById(overlay.id)
      if (!current) {
        additions.push(overlay)
        continue
      }
      const before = current.points[0]
      const after = overlay.points?.[0]
      const points = before?.value !== after?.value || before?.timestamp !== after?.timestamp || before?.dataIndex !== after?.dataIndex
        ? overlay.points : undefined
      const extendData = current.extendData !== overlay.extendData ? overlay.extendData : undefined
      const zLevel = current.zLevel !== overlay.zLevel ? overlay.zLevel : undefined
      if (points || extendData !== undefined || zLevel !== undefined) {
        chart.overrideOverlay({ id: overlay.id, points, extendData, zLevel })
      }
    }
    if (additions.length > 0) chart.createOverlay(additions, 'candle_pane')
  }

  private requireChart(): ChartPro {
    if (this.chart === null) {
      throw new Error('KLineChart Pro is not mounted.')
    }
    return this.chart
  }

  private requireCoreChart(): Chart {
    if (this.coreChart === null) {
      throw new Error('KLineChart core is not mounted.')
    }
    return this.coreChart
  }

  private indicatorSetting(indicator: Indicator): ChartIndicatorSetting {
    return {
      name: indicator.name,
      calcParams: this.cloneJson(indicator.calcParams) as JsonValue[],
      visible: indicator.visible,
      styles: this.cloneJson(indicator.styles),
    }
  }

  private cloneJson(value: unknown): JsonValue {
    if (value === undefined) return null
    return JSON.parse(JSON.stringify(value)) as JsonValue
  }
}
