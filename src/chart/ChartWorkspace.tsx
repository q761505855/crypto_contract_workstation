import { useCallback, useEffect, useImperativeHandle, useRef, useState, useSyncExternalStore, type Ref } from 'react'
import { createPortal } from 'react-dom'
import type { Datafeed, Period, SymbolInfo } from '@klinecharts/pro'
import {
  createChartOptions,
  DEFAULT_CTRADER_SYMBOL,
  DEFAULT_CTRADER_PERIOD,
  chartPeriods,
  chartPeriodForSymbol,
} from './chart-config'
import { DemoDatafeed } from './demo-datafeed'
import {
  loadChartIndicatorPreferences,
  saveChartIndicatorPreferences,
  type ChartIndicatorPreferences,
} from './indicator-preferences'
import type { GitHubContentsClient } from '../github-sync/github-client'
import type { TradeDownloadChoice, TradeDownloadDay } from '../market-data/bybit/combined-source'
import { bybitDay } from '../market-data/bybit/trades'
import { tickDay, type TickStatus } from '../market-data/nt8/ticks'
import { orderFlowLabel, orderFlowMapping } from '../market-data/okx/trades'
import type { OkxLocalMarket } from '../market-data/okx/local-market'
import type { DatabentoMarket } from '../market-data/databento/market'
import { DatabentoDataDialog } from '../components/DatabentoDataDialog'
import type { OkxLocalDownloads } from '../market-data/okx/local-downloads'
import {
  ProChartAdapter,
  type ChartAdapterPort,
  type LoadedArchiveRange,
  type SimulationOverlayState,
} from './pro-chart-adapter'
import type { ChartOrderPlacement } from './fixed-risk-order-picker'
import { SymbolPicker } from './SymbolPicker'
import { PeriodSelector } from './PeriodSelector'
import {
  DEFAULT_CANDLE_COLORS, DEFAULT_CANDLE_TRANSPARENCY, readCandleColor,
  readCandleTransparency, saveCandleColor, saveCandleTransparency, saveCandleType, type CandleDirection,
} from './candle-preferences'
import { ChartColorField } from './ChartColorField'
import { TradeMarkerStyleFields } from './TradeMarkerStyleFields'
import { DEFAULT_TRADE_MARKER_STYLE, readTradeMarkerStyle, saveTradeMarkerStyle, type TradeMarkerStyle } from './trade-overlay-preferences'
import { DEFAULT_SHOW_CANDLE_HOVER_DETAILS, readShowCandleHoverDetails, saveShowCandleHoverDetails } from './candle-hover-preferences'
import type { DrawingStore } from './drawings'
import type { DrawingDraft, DrawingSelection } from './drawing-overlays'
import { DrawingSelectionToolbar } from './DrawingSelectionToolbar'
import { RiskRewardToolbar } from './RiskRewardToolbar'
import { RiskRewardSettingsDialog } from './RiskRewardSettingsDialog'
import { readRiskRewardPreferences, saveRiskRewardPreferences } from './risk-reward-preferences'
import { percentageLossAmount, type RiskRewardContract } from './risk-reward-sizing'
import { WorkspaceDialog } from '../components/WorkspaceDialog'
import { OkxLocalDataDialog } from '../components/OkxLocalDataDialog'
import { resolveDayDownloadRange, TradeDownloadRange, type DayDownloadSelection } from '../components/TradeDownloadRange'
import { OrderFlowSettingsDialog } from './OrderFlowSettingsDialog'
import { bubblePreferenceDefaults, type OrderFlowGroup } from './order-flow-preferences'
import { BIG_TRADES, VOLUME_PROFILE_TOOL } from './order-flow'
import { PREFERENCES_RESTORED } from '../storage/preference-events'
import './chart-size-controls.css'

export interface ChartWorkspaceProps {
  createAdapter?: () => ChartAdapterPort
  datafeed?: Datafeed
  symbol?: SymbolInfo
  symbolLocked?: boolean
  period?: Period
  reloadKey?: number
  onSelectionChange?: (selection: {
    symbol: SymbolInfo
    period: Period
  }, userSelectedSymbol?: boolean) => void
  simulationOverlays?: SimulationOverlayState
  chartOrderPlacement?: ChartOrderPlacement
  showTradeOverlays?: boolean
  jumpRequest?: ChartJumpRequest | null
  onJumpComplete?: (timestamp: number | null) => void
  onReplayStartTimeChange?: (timestamp: number | null) => void
  viewportRef?: Ref<ChartViewportActions>
  layoutSettingsOpen?: boolean
  onCloseLayoutSettings?: () => void
  chartHeight?: number | null
  onChartHeightChange?: (height: number | null) => void
  auxiliary?: boolean
  drawingStore?: DrawingStore
  drawingScope?: string | null
  orderFlowCloud?: GitHubContentsClient
  nt8?: import('../market-data/nt8/market').Nt8Market
  localTradeMarket?: OkxLocalMarket | DatabentoMarket
  localDownloads?: OkxLocalDownloads
  onLocalFolderChange?: (replaced: boolean) => void
  onLoadLocalArchives?: (symbol: string, days: readonly string[], append: boolean) => Promise<void>
  getOrderFlowLotSize?: (ticker: string) => number | undefined
  loadRiskRewardContract?: (signal: AbortSignal) => Promise<RiskRewardContract | undefined>
}

export interface ChartJumpRequest {
  id: string
  timestamp: number
  followLatest: boolean
}

export interface ChartViewportActions {
  step(direction: -1 | 1): number | null
  loadLocalArchives(ticker: string, days: readonly string[], append: boolean): Promise<LoadedArchiveRange | null | undefined>
}

const noDownloadSubscription = () => () => {}
const noDownloadSnapshot = () => undefined
const demoDatafeed = new DemoDatafeed()

interface DayDownloadReview {
  days: readonly TradeDownloadDay[]
  choose(choice: TradeDownloadChoice): void
}

const tradeDownloadStatus: Record<TradeDownloadDay['status'], string> = {
  unarchived: '平台未归档',
  uncached: 'Git 未缓存',
  cached: 'Git 已缓存',
  loaded: '已加载',
  error: '检查失败',
}

function tradeDownloadDetail(day: TradeDownloadDay, today: string): string | undefined {
  switch (day.status) {
    case 'loaded':
      return day.through === undefined ? day.source : `${day.source} · 已加载至 ${new Date(day.through).toISOString().slice(11, 19)} UTC`
    case 'cached':
      return day.source
    case 'uncached':
      return day.canCache ? 'OKX 日档可下载' : '需要可写的云端缓存连接'
    case 'unarchived': {
      const history = day.canUseHistory ? '可用 OKX 接口补齐' : day.day < today ? '超出 OKX 接口覆盖范围' : '当前暂无可读取的成交'
      return day.bybitFallback ? `${history} · 可尝试 Bybit 日档` : history
    }
    case 'error':
      return day.message
  }
}

export function ChartWorkspace({
  createAdapter = () => new ProChartAdapter(),
  datafeed = demoDatafeed,
  symbol = DEFAULT_CTRADER_SYMBOL,
  symbolLocked = false,
  period = DEFAULT_CTRADER_PERIOD,
  reloadKey = 0,
  onSelectionChange,
  simulationOverlays,
  chartOrderPlacement,
  showTradeOverlays = true,
  jumpRequest = null,
  onJumpComplete,
  onReplayStartTimeChange,
  viewportRef,
  layoutSettingsOpen = false,
  onCloseLayoutSettings,
  chartHeight = null,
  onChartHeightChange,
  auxiliary = false,
  drawingStore,
  drawingScope = null,
  orderFlowCloud,
  localTradeMarket, nt8,
  localDownloads,
  onLocalFolderChange,
  onLoadLocalArchives,
  getOrderFlowLotSize,
  loadRiskRewardContract,
}: ChartWorkspaceProps) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const scrollPortRef = useRef<HTMLDivElement | null>(null)
  const [canExpand, setCanExpand] = useState(false)
  const synchronizeLayoutRef = useRef<(() => void) | null>(null)
  const [periodToolbar, setPeriodToolbar] = useState<HTMLElement | null>(null)
  const [symbolPickerOpen, setSymbolPickerOpen] = useState(false)
  const [drawingToolbar, setDrawingToolbar] = useState<HTMLElement | null>(null)
  const [riskRewardToolbar, setRiskRewardToolbar] = useState<HTMLElement | null>(null)
  const [riskRewardSettingsSlot, setRiskRewardSettingsSlot] = useState<HTMLElement | null>(null)
  const [riskRewardSettingsOpen, setRiskRewardSettingsOpen] = useState(false)
  const [riskRewardPreferences, setRiskRewardPreferences] = useState(readRiskRewardPreferences)
  const [riskRewardMarket, setRiskRewardMarket] = useState<{
    loader: ChartWorkspaceProps['loadRiskRewardContract']
    contract?: RiskRewardContract
  }>()
  const riskRewardContract = riskRewardMarket?.loader === loadRiskRewardContract ? riskRewardMarket?.contract : undefined
  const needsRiskRewardContract = riskRewardSettingsOpen || riskRewardPreferences.mode !== 'ratio'
  const [drawingDraft, setDrawingDraft] = useState<DrawingDraft | null>(null)
  const [drawingSelection, setDrawingSelection] = useState<DrawingSelection | null>(null)
  const [localDownload, setLocalDownload] = useState<{ anchor: string | undefined; symbol: string } | null>(null)
  const localJob = useSyncExternalStore(localDownloads?.subscribe ?? noDownloadSubscription, localDownloads?.snapshot ?? noDownloadSnapshot)
  const [dayDownloadMessage, setDayDownloadMessage] = useState('')
  const [dayDownloadSelection, setDayDownloadSelection] = useState<DayDownloadSelection | null>(null)
  const [dayDownloadReview, setDayDownloadReview] = useState<DayDownloadReview | 'checking' | null>(null)
  const dayDownloadReviewAbort = useRef<AbortController | null>(null)
  const dayDownloadRequest = useRef(0)
  const [ticks, setTicks] = useState<TickStatus>()
  const cmeTicks = !!nt8 && symbol.market === 'NT8-CME'
  useEffect(() => {
    if (!nt8 || !symbol.ticker) return
    dayDownloadRequest.current++
    setDayDownloadSelection(null)
    setDayDownloadMessage('')
    setTicks(undefined)
    return nt8.watchTicks(symbol.ticker, status => {
      setTicks(status)
      setDayDownloadMessage(status.message)
    })
  }, [nt8, symbol.ticker])
  const symbolLockedRef = useRef(symbolLocked)
  symbolLockedRef.current = symbolLocked
  const [priceRangeAuto, setPriceRangeAuto] = useState(true)
  const [chartSettingsContainer, setChartSettingsContainer] = useState<HTMLElement | null>(null)
  const [candleTransparency, setCandleTransparency] = useState(readCandleTransparency)
  const [candleColors, setCandleColors] = useState(() => ({ up: readCandleColor('up'), down: readCandleColor('down') }))
  const [tradeMarkerStyle, setTradeMarkerStyle] = useState(readTradeMarkerStyle)
  const changeTradeMarkerStyle = useCallback((value: TradeMarkerStyle) => {
    if (!auxiliary) saveTradeMarkerStyle(value)
    setTradeMarkerStyle(value)
  }, [auxiliary])
  const [showCandleHoverDetails, setShowCandleHoverDetails] = useState(readShowCandleHoverDetails)
  const changeCandleHoverDetails = useCallback((visible: boolean) => {
    if (!auxiliary) saveShowCandleHoverDetails(visible)
    setShowCandleHoverDetails(visible)
  }, [auxiliary])
  const [orderFlowDialog, setOrderFlowDialog] = useState<OrderFlowGroup | null>(null)
  const indicatorSavingPaused = useRef(false)
  const [indicatorInfoVisible, setIndicatorInfoVisible] = useState(() => !(window.matchMedia?.('(max-width: 767px), (max-width: 1023px) and (max-height: 520px)').matches ?? false))
  const [paneSizes, setPaneSizes] = useState<{ id: string; label: string; height: number }[]>([])
  const dialogRef = useRef<HTMLDivElement | null>(null)
  const closeSizeSettingsRef = useRef<HTMLButtonElement | null>(null)
  const onCloseLayoutSettingsRef = useRef(onCloseLayoutSettings)
  onCloseLayoutSettingsRef.current = onCloseLayoutSettings
  const heightDragRef = useRef<{ pointerId: number; startY: number; height: number } | null>(null)
  const adapterRef = useRef<ChartAdapterPort | null>(null)
  const cancelRiskReward = useCallback(() => adapterRef.current?.cancelRiskReward?.(), [])
  const changeCandleTransparency = useCallback((value: number) => {
    if (!auxiliary) saveCandleTransparency(value)
    setCandleTransparency(value)
    adapterRef.current?.setCandleTransparency?.(value)
  }, [auxiliary])
  const applyCandleColor = useCallback((direction: CandleDirection, color: string) => {
    setCandleColors(current => ({ ...current, [direction]: color }))
    adapterRef.current?.setCandleColor?.(direction, color)
  }, [])
  const changeCandleColor = useCallback((direction: CandleDirection, color: string) => {
    if (!auxiliary) saveCandleColor(direction, color)
    applyCandleColor(direction, color)
  }, [applyCandleColor, auxiliary])
  const symbolRef = useRef(symbol)
  const periodRef = useRef(period)
  const reloadKeyRef = useRef(reloadKey)
  const mapping = orderFlowCloud && orderFlowMapping(symbol)
  const volumeProfilePressed = Boolean(mapping) && drawingDraft?.name === VOLUME_PROFILE_TOOL
  const initialIndicatorPreferencesRef = useRef<
    ChartIndicatorPreferences | null | undefined
  >(undefined)

  if (initialIndicatorPreferencesRef.current === undefined) {
    initialIndicatorPreferencesRef.current = loadChartIndicatorPreferences()
  }

  if (adapterRef.current === null) {
    adapterRef.current = createAdapter()
  }

  useImperativeHandle(viewportRef, () => ({
    step: direction => adapterRef.current?.stepViewport?.(direction) ?? null,
    async loadLocalArchives(ticker, days, append) {
      if (localTradeMarket) return adapterRef.current?.loadLocalArchives?.(localTradeMarket, ticker, days, append)
    },
  }), [localTradeMarket])

  useEffect(() => {
    if (hostRef.current === null) {
      throw new Error('Chart host was not mounted.')
    }
    const adapter = adapterRef.current
    const initialIndicatorPreferences =
      initialIndicatorPreferencesRef.current ?? null
    adapter?.mount({
      ...createChartOptions(
        hostRef.current,
        datafeed,
        symbol,
        period,
        initialIndicatorPreferences,
      ), orderFlowCloud, localTradeMarket, nt8, getOrderFlowLotSize, onOrderFlowSettings: setOrderFlowDialog,
    })
    if (initialIndicatorPreferences !== null) {
      adapter?.applyIndicatorPreferences?.(
        initialIndicatorPreferences,
      )
    }
    const host = hostRef.current
    const scrollPort = scrollPortRef.current
    const toolbar = host.querySelector<HTMLElement>('.klinecharts-pro-period-bar')
    setPeriodToolbar(toolbar)
    const drawingBar = host.querySelector<HTMLElement>('.klinecharts-pro-drawing-bar')
    const drawingSlot = orderFlowCloud && drawingBar ? document.createElement('div') : null
    if (drawingSlot) {
      drawingSlot.className = 'item'
      drawingBar?.prepend(drawingSlot)
    }
    setDrawingToolbar(drawingSlot ?? toolbar)
    const drawingContainer = host.querySelector('.klinecharts-pro-content')
    const riskRewardSlot = drawingContainer && document.createElement('div')
    const mountRiskRewardTool = () => {
      const bar = drawingContainer?.querySelector('.klinecharts-pro-drawing-bar')
      if (riskRewardSlot && bar && riskRewardSlot.parentElement !== bar) bar.prepend(riskRewardSlot)
    }
    if (riskRewardSlot) riskRewardSlot.className = 'item'
    mountRiskRewardTool()
    // The chart recreates the sidebar when it is reopened, including on phones.
    const drawingBarObserver = new MutationObserver(mountRiskRewardTool)
    if (drawingContainer) drawingBarObserver.observe(drawingContainer, { childList: true })
    setRiskRewardToolbar(riskRewardSlot)
    const priceAxis = adapter?.getPriceAxisContainer?.() ?? null
    priceAxis?.classList.add('chart-price-axis')
    const synchronizePriceControl = () => {
      if (priceAxis === null) return
      const top = priceAxis.getBoundingClientRect().top - host.getBoundingClientRect().top
      host.parentElement?.style.setProperty('--price-axis-top', `${top}px`)
    }
    const measurePeriodMenu = () => {
      const height = scrollPort && toolbar ? scrollPort.clientHeight - toolbar.offsetHeight : 0
      toolbar?.style.setProperty('--period-menu-height', `${Math.max(0, height - 4)}px`)
    }
    const synchronizeLayout = (resized = false) => {
      // Core dimensions are refreshed synchronously by resize; pane sizing
      // must use those dimensions in this observer notification.
      if (resized) adapter?.resize?.()
      const narrow = window.matchMedia?.('(max-width: 767px), (max-width: 1023px) and (max-height: 520px)').matches ?? false
      adapter?.setCompactLayout?.(narrow)
      const budget = narrow ? Math.round(window.innerHeight * 0.22) : undefined
      const fitHeight = (scrollPort?.clientHeight ?? host.clientHeight) - (toolbar?.offsetHeight ?? 0)
      const crowded = adapter?.needsMorePaneSpace?.(fitHeight) ?? false
      setCanExpand(crowded)
      const expanded = scrollPort?.hasAttribute('data-resized') && host.clientHeight > scrollPort.clientHeight
      adapter?.layoutSubPanes?.(narrow ? 60 : 0, expanded ? undefined : budget)
      measurePeriodMenu()
      synchronizePriceControl()
    }
    synchronizeLayoutRef.current = synchronizeLayout
    synchronizeLayout()
    const resizeObserver = typeof ResizeObserver === 'undefined'
      ? null
      : new ResizeObserver(() => synchronizeLayout(true))
    resizeObserver?.observe(host)
    if (scrollPort) resizeObserver?.observe(scrollPort)
    if (toolbar) resizeObserver?.observe(toolbar)
    const scrollChart = (event: WheelEvent) => {
      if (!scrollPort?.hasAttribute('data-resized') || host.clientHeight <= scrollPort.clientHeight ||
          event.ctrlKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY) ||
          !(event.target instanceof Element) ||
          !event.target.closest('[k-line-chart-id]') ||
          event.target.closest('.chart-price-axis')) return
      // The chart consumes wheel events for zoom. Plain vertical wheel scrolls
      // the expanded surface, while Ctrl+wheel still zooms the time scale.
      event.preventDefault()
      event.stopPropagation()
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? scrollPort.clientHeight : 1
      scrollPort.scrollTop += event.deltaY * unit
    }
    scrollPort?.addEventListener('wheel', scrollChart, { capture: true, passive: false })
    const axisResizeObserver = priceAxis !== null && typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(synchronizePriceControl) : null
    if (priceAxis !== null) axisResizeObserver?.observe(priceAxis)
    const openSymbolPicker = (event: MouseEvent) => {
      const target = event.target
      if (
        target instanceof Element &&
        target.closest('.klinecharts-pro-period-bar .symbol') !== null
      ) {
        event.preventDefault()
        event.stopImmediatePropagation()
        if (!auxiliary && !symbolLockedRef.current) setSymbolPickerOpen(true)
      }
    }
    host.addEventListener('click', openSymbolPicker, true)
    return () => {
      resizeObserver?.disconnect()
      axisResizeObserver?.disconnect()
      scrollPort?.removeEventListener('wheel', scrollChart, true)
      synchronizeLayoutRef.current = null
      host.removeEventListener('click', openSymbolPicker, true)
      drawingSlot?.remove()
      drawingBarObserver.disconnect()
      riskRewardSlot?.remove()
      dayDownloadRequest.current++
      dayDownloadReviewAbort.current?.abort()
      adapter?.dispose?.()
    }
  }, [])

  useEffect(() => {
    if (!layoutSettingsOpen) return
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    closeSizeSettingsRef.current?.focus()
    const synchronizePanes = () => {
      const panes = adapterRef.current?.getIndicatorPaneSizes?.() ?? []
      setPaneSizes((current) => JSON.stringify(current) === JSON.stringify(panes) ? current : panes)
    }
    synchronizePanes()
    const interval = window.setInterval(synchronizePanes, 250)
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopImmediatePropagation()
        onCloseLayoutSettingsRef.current?.()
      }
      if (event.key === 'Tab') {
        const controls = dialogRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)')
        const first = controls?.[0]
        const last = controls?.[controls.length - 1]
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault()
          last?.focus()
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault()
          first?.focus()
        }
      }
    }
    window.addEventListener('keydown', handleKeyDown, true)
    return () => {
      window.clearInterval(interval)
      window.removeEventListener('keydown', handleKeyDown, true)
      if (opener?.isConnected) opener.focus()
    }
  }, [layoutSettingsOpen])

  useEffect(() => {
    adapterRef.current?.setIndicatorInfoVisible?.(indicatorInfoVisible)
  }, [indicatorInfoVisible])

  useEffect(() => {
    adapterRef.current?.setCandleHoverDetailsVisible?.(showCandleHoverDetails)
  }, [showCandleHoverDetails])

  useEffect(() => {
    if (auxiliary) return
    const restored = () => {
      applyCandleColor('up', readCandleColor('up'))
      applyCandleColor('down', readCandleColor('down'))
      setTradeMarkerStyle(readTradeMarkerStyle())
      setRiskRewardPreferences(readRiskRewardPreferences())
      setRiskRewardSettingsOpen(false)
    }
    window.addEventListener(PREFERENCES_RESTORED, restored)
    return () => window.removeEventListener(PREFERENCES_RESTORED, restored)
  }, [applyCandleColor, auxiliary])

  useEffect(() => {
    const host = hostRef.current
    if (!host || !drawingStore) return
    const selector = '.klinecharts-pro-indicator-modal-list'
    const slot = document.createElement('li')
    slot.className = 'order-flow-indicator-row'
    const synchronize = () => {
      const list = host.querySelector(selector)
      if (list && slot.parentElement !== list) list.prepend(slot)
      if (!list) slot.remove()
      setRiskRewardSettingsSlot(list ? slot : null)
    }
    const observer = new MutationObserver(records => {
      if (records.some(({ addedNodes, removedNodes }) =>
        [...addedNodes, ...removedNodes].some(node =>
          node instanceof Element && (node.matches(selector) || node.querySelector(selector))))) synchronize()
    })
    observer.observe(host, { childList: true, subtree: true })
    synchronize()
    return () => { observer.disconnect(); slot.remove() }
  }, [drawingStore])

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const selector = '.klinecharts-pro-setting-modal-content'
    const synchronize = () => setChartSettingsContainer(host.querySelector(selector)?.parentElement ?? null)
    const observer = new MutationObserver(records => {
      const settingsChanged = records.some(({ addedNodes, removedNodes }) =>
        [...addedNodes, ...removedNodes].some(node =>
          node instanceof Element && (node.matches(selector) || node.querySelector(selector))))
      if (settingsChanged) synchronize()
    })
    const restore = (event: MouseEvent) => {
      const target = event.target
      const button = target instanceof Element && target.closest('.button-container > button')
      if (button && button.closest('.klinecharts-pro-modal')?.querySelector(selector)) {
        changeCandleColor('up', DEFAULT_CANDLE_COLORS.up)
        changeCandleColor('down', DEFAULT_CANDLE_COLORS.down)
        changeCandleTransparency(DEFAULT_CANDLE_TRANSPARENCY)
        changeCandleHoverDetails(DEFAULT_SHOW_CANDLE_HOVER_DETAILS)
        changeTradeMarkerStyle(DEFAULT_TRADE_MARKER_STYLE)
      }
    }
    synchronize()
    observer.observe(host, { childList: true, subtree: true })
    host.addEventListener('click', restore, true)
    return () => {
      observer.disconnect()
      host.removeEventListener('click', restore, true)
    }
  }, [changeCandleColor, changeCandleHoverDetails, changeCandleTransparency, changeTradeMarkerStyle])

  useEffect(() => {
    const query = window.matchMedia?.('(max-width: 767px), (max-width: 1023px) and (max-height: 520px)')
    if (!query) return
    const change = () => setIndicatorInfoVisible(!query.matches)
    query.addEventListener('change', change)
    return () => query.removeEventListener('change', change)
  }, [])

  useEffect(() => {
    if (symbolRef.current.ticker !== symbol.ticker ||
        symbolRef.current.pricePrecision !== symbol.pricePrecision || symbolRef.current.volumePrecision !== symbol.volumePrecision) {
      symbolRef.current = symbol
      adapterRef.current?.setSymbol(symbol)
    }
  }, [symbol])

  useEffect(() => {
    const adapter = adapterRef.current
    if (adapter?.getPriceRangeAuto === undefined) return
    const synchronize = () => {
      setPriceRangeAuto(adapter.getPriceRangeAuto?.() ?? true)
      adapter.refreshMarketSessionTimeline?.()
    }
    synchronize()
    const interval = window.setInterval(synchronize, 100)
    return () => window.clearInterval(interval)
  }, [])

  useEffect(() => {
    if (periodRef.current.text !== period.text) {
      periodRef.current = period
      adapterRef.current?.setPeriod(period)
    }
  }, [period])

  useEffect(() => {
    if (drawingStore) adapterRef.current?.setDrawingScope?.(drawingStore, drawingScope, setDrawingSelection, setDrawingDraft)
  }, [drawingStore, drawingScope])

  useEffect(() => {
    if (!loadRiskRewardContract || !needsRiskRewardContract) return
    const request = new AbortController()
    const loaded = (contract?: RiskRewardContract) => {
      if (!request.signal.aborted) setRiskRewardMarket({ loader: loadRiskRewardContract, contract })
    }
    void loadRiskRewardContract(request.signal).then(loaded, () => loaded())
    return () => request.abort()
  }, [loadRiskRewardContract, needsRiskRewardContract])

  useEffect(() => {
    const preferences = riskRewardPreferences
    adapterRef.current?.setRiskRewardSizing?.(preferences.mode === 'ratio' ? null : {
      ...(preferences.mode === 'fixed-loss-percent'
        ? { lossAmount: percentageLossAmount(preferences.percentage), lossPercent: preferences.percentage.percent }
        : { lossAmount: preferences.lossAmount }),
      contract: riskRewardContract,
      loading: loadRiskRewardContract !== undefined && riskRewardMarket?.loader !== loadRiskRewardContract,
    })
  }, [drawingStore, loadRiskRewardContract, riskRewardContract, riskRewardMarket, riskRewardPreferences])

  useEffect(() => {
    if (reloadKeyRef.current !== reloadKey) {
      reloadKeyRef.current = reloadKey
      void adapterRef.current?.reloadData()
    }
  }, [period, reloadKey, symbol])

  useEffect(() => {
    if (onSelectionChange === undefined) {
      return
    }
    let lastSymbol = symbol.ticker
    let lastPeriod = period.text
    const synchronize = () => {
      const adapter = adapterRef.current
      if (adapter === null) return
      const currentSymbol = adapter.getSymbol()
      const currentPeriod = adapter.getPeriod()
      if (
        currentSymbol.ticker !== lastSymbol ||
        currentPeriod.text !== lastPeriod
      ) {
        lastSymbol = currentSymbol.ticker
        lastPeriod = currentPeriod.text
        onSelectionChange({
          symbol: currentSymbol,
          period: currentPeriod,
        })
      }
    }
    const interval = window.setInterval(synchronize, 250)
    return () => window.clearInterval(interval)
  }, [onSelectionChange, period.text, symbol.ticker])

  useEffect(() => {
    if (simulationOverlays !== undefined) {
      adapterRef.current?.setSimulationOverlays(showTradeOverlays
        ? simulationOverlays
        : { ...simulationOverlays, positions: [], trades: [], limitOrders: [] }, tradeMarkerStyle)
    }
  }, [period.text, showTradeOverlays, simulationOverlays, tradeMarkerStyle])

  useEffect(() => {
    if (chartOrderPlacement) return adapterRef.current?.setChartOrderPlacement?.(chartOrderPlacement)
  }, [chartOrderPlacement])

  useEffect(() => {
    if (jumpRequest === null) return
    const jump = adapterRef.current?.jumpToTime
    if (jump === undefined) {
      onJumpComplete?.(null)
      return
    }
    let active = true
    const adapter = adapterRef.current!
    const symbolAtJump = adapter.getSymbol().ticker
    const periodAtJump = adapter.getPeriod().text
    const isCurrent = () => active && adapter.getSymbol().ticker === symbolAtJump && adapter.getPeriod().text === periodAtJump
    void jump
      .call(adapter, jumpRequest.timestamp, jumpRequest.followLatest)
      .then((timestamp) => {
        if (isCurrent()) onJumpComplete?.(timestamp)
      })
      .catch((reason: unknown) => {
        if (reason instanceof DOMException && reason.name === 'AbortError') return
        if (isCurrent()) onJumpComplete?.(null)
      })
    return () => {
      active = false
    }
  }, [jumpRequest?.id, onJumpComplete])

  useEffect(() => {
    if (onReplayStartTimeChange === undefined) return
    const adapter = adapterRef.current
    if (adapter?.getRightmostVisibleCandleTime === undefined) return
    let previous: number | null | undefined
    const synchronize = () => {
      const timestamp = adapter.getRightmostVisibleCandleTime?.() ?? null
      if (timestamp === previous) return
      previous = timestamp
      onReplayStartTimeChange(timestamp)
    }
    synchronize()
    const interval = window.setInterval(synchronize, 250)
    return () => window.clearInterval(interval)
  }, [onReplayStartTimeChange])

  useEffect(() => {
    if (auxiliary) return
    const adapter = adapterRef.current
    if (adapter?.getIndicatorPreferences === undefined) return
    let previous = JSON.stringify(adapter.getIndicatorPreferences())
    const restored = () => { indicatorSavingPaused.current = true }
    const synchronize = () => {
      synchronizeLayoutRef.current?.()
      if (indicatorSavingPaused.current) return
      const preferences = adapter.getIndicatorPreferences?.()
      if (preferences === undefined) return
      const serialized = JSON.stringify(preferences)
      if (serialized === previous) return
      previous = serialized
      saveChartIndicatorPreferences(preferences)
    }
    const interval = window.setInterval(synchronize, 250)
    window.addEventListener('beforeunload', synchronize)
    window.addEventListener(PREFERENCES_RESTORED, restored)
    return () => {
      window.clearInterval(interval)
      window.removeEventListener('beforeunload', synchronize)
      window.removeEventListener(PREFERENCES_RESTORED, restored)
    }
  }, [])

  useEffect(() => {
    if (auxiliary) return
    const adapter = adapterRef.current
    if (adapter?.getCandleType === undefined) return
    let previous = adapter.getCandleType()
    const synchronize = () => {
      const current = adapter.getCandleType?.()
      if (current === undefined || current === previous) return
      previous = current
      saveCandleType(current)
    }
    const interval = window.setInterval(synchronize, 100)
    window.addEventListener('beforeunload', synchronize)
    return () => {
      window.clearInterval(interval)
      window.removeEventListener('beforeunload', synchronize)
    }
  }, [])

  function selectCompactPeriod(periodText: string): void {
    const nextPeriod = chartPeriods(symbolRef.current).find(
      (candidate) => candidate.text === periodText,
    )
    if (nextPeriod === undefined) return
    periodRef.current = nextPeriod
    adapterRef.current?.setPeriod(nextPeriod)
    onSelectionChange?.({
      symbol: symbolRef.current,
      period: nextPeriod,
    })
  }

  function selectSymbol(nextSymbol: SymbolInfo): void {
    symbolRef.current = nextSymbol
    const nextPeriod = chartPeriodForSymbol(nextSymbol, periodRef.current)
    if (nextPeriod !== periodRef.current) {
      periodRef.current = nextPeriod
      adapterRef.current?.setPeriod(nextPeriod)
    }
    adapterRef.current?.setSymbol(nextSymbol)
    setSymbolPickerOpen(false)
    onSelectionChange?.({
      symbol: nextSymbol,
      period: periodRef.current,
    }, true)
  }

  function changePriceRangeMode(auto: boolean): void {
    adapterRef.current?.setPriceRangeAuto?.(auto)
    setPriceRangeAuto(auto)
  }

  function toggleIndicatorInfo(): void {
    const visible = !indicatorInfoVisible
    adapterRef.current?.setIndicatorInfoVisible?.(visible)
    setIndicatorInfoVisible(visible)
  }

  function currentChartHeight(): number {
    return chartHeight ?? (scrollPortRef.current?.clientHeight || 600)
  }

  function changeChartHeight(height: number): void {
    onChartHeightChange?.(Math.max(280, Math.min(1600, Math.round(height))))
  }

  function changePaneHeight(paneId: string, height: number): void {
    const adapter = adapterRef.current
    adapter?.setIndicatorPaneHeight?.(paneId, height)
    const preferences = adapter?.getIndicatorPreferences?.()
    if (!auxiliary && !indicatorSavingPaused.current && preferences !== undefined) saveChartIndicatorPreferences(preferences)
    setPaneSizes(adapter?.getIndicatorPaneSizes?.() ?? [])
    synchronizeLayoutRef.current?.()
    adapter?.resize?.()
  }

  function openTradeDownload(): void {
    if (localTradeMarket) {
      const today = localTradeMarket.archiveDay(Date.now())
      const visible = adapterRef.current?.getRightmostVisibleCandleTime?.()
      const day = visible == null ? today : localTradeMarket.archiveDay(visible)
      const anchor = localTradeMarket.source === 'databento-cme' && visible == null ? undefined : day > today ? today : day
      setLocalDownload({ anchor, symbol: symbol.ticker })
      return
    }
    try {
      const day = nt8 ? tickDay(adapterRef.current?.getRightmostVisibleCandleTime?.() ?? Date.now(), cmeTicks)
        : adapterRef.current?.getVisibleBybitDay?.() ?? ''
      setDayDownloadSelection({ anchor: day, before: '0', after: '0' })
    } catch (error) {
      setDayDownloadMessage(error instanceof Error ? error.message : '当前图表暂无可见 K 线')
    }
  }

  function downloadBybitDays(): void {
    if (!dayDownloadSelection) return
    const range = resolveDayDownloadRange(dayDownloadSelection, today)
    if (range.error !== undefined) {
      setDayDownloadSelection({ ...dayDownloadSelection, error: range.error })
      return
    }
    const request = ++dayDownloadRequest.current
    const report = (message: string) => {
      if (dayDownloadRequest.current === request) setDayDownloadMessage(message)
    }
    const abort = mapping && mapping.okx ? new AbortController() : undefined
    try {
      const download = adapterRef.current?.downloadBybitDays?.(range.start, range.end, report, abort && {
        signal: abort.signal,
        choose: days => new Promise<TradeDownloadChoice>(resolve => {
          if (abort.signal.aborted) { resolve('cancel'); return }
          const cancel = () => resolve('cancel')
          abort.signal.addEventListener('abort', cancel, { once: true })
          setDayDownloadReview({ days, choose: choice => {
            abort.signal.removeEventListener('abort', cancel)
            resolve(choice)
          } })
        }),
      })
      if (!download) return
      if (abort) {
        dayDownloadReviewAbort.current = abort
        setDayDownloadReview('checking')
      }
      setDayDownloadSelection(null)
      void download.then(message => { if (message) report(message) }, error => {
        if (abort?.signal.aborted) return
        if (abort && dayDownloadReviewAbort.current === abort) {
          dayDownloadReviewAbort.current = null
          setDayDownloadReview(null)
        }
        report(error instanceof Error ? error.message : '无法加载逐笔成交')
      })
    } catch (error) {
      setDayDownloadSelection({ ...dayDownloadSelection, error: error instanceof Error ? error.message : '无法加载逐笔成交' })
    }
  }

  const reviewedDays = dayDownloadReview && dayDownloadReview !== 'checking' ? dayDownloadReview.days : null
  const canDownloadArchives = reviewedDays?.some(day => day.status === 'cached' ||
    (day.status === 'uncached' && day.canCache) || (day.status === 'unarchived' && day.bybitFallback))
  const canDownloadHistory = reviewedDays?.some(day =>
    (day.status === 'unarchived' && day.canUseHistory) || (day.status === 'loaded' && day.canExtendHistory))

  function finishDayDownloadReview(choice: TradeDownloadChoice): void {
    if (dayDownloadReview && dayDownloadReview !== 'checking') {
      dayDownloadReview.choose(choice)
    } else {
      dayDownloadReviewAbort.current?.abort()
    }
    dayDownloadReviewAbort.current = null
    setDayDownloadReview(null)
    setDayDownloadSelection(null)
  }

  const today = tickDay(Date.now(), cmeTicks)
  const databento = localTradeMarket?.source === 'databento-cme' ? localTradeMarket : undefined
  const dayDownload = (
    <>
      <button className="chart-day-download" type="button" disabled={(!localTradeMarket && !mapping) || ticks?.busy}
        title={ticks?.summary ? 'NT8 历史逐笔 · ' + ticks.summary : databento ? '按锚点日期加载磁盘里的 Databento 日档'
          : localTradeMarket ? `下载 ${symbol.ticker} 官方逐笔归档到本地目录`
          : mapping ? `选择 ${orderFlowLabel(mapping)} 逐笔成交的下载日期` : '当前品种暂无成交量'}
        onClick={openTradeDownload}>
        {databento ? '按锚点加载' : '下载成交数据'}
      </button>
      {localJob && (localJob.status === 'running' || localJob.status === 'stopping') && (
        <div className="chart-day-download-status" role="status">下载成交数据 {localJob.results.length} / {localJob.total}</div>
      )}
      {dayDownloadMessage && (
        <div className="chart-day-download-status">
          <span role="status">{dayDownloadMessage}</span>
          <button type="button" aria-label={ticks?.busy ? '取消逐笔下载' : '关闭下载提示'} title={ticks?.busy ? '取消逐笔下载' : '关闭下载提示'} onClick={() => {
            if (ticks?.busy) { nt8?.ticks(symbol.ticker)?.cancel(); return }
            dayDownloadRequest.current++
            setDayDownloadMessage('')
          }}>×</button>
        </div>
      )}
    </>
  )

  const indicatorInfoToggle = (
    <button
      aria-label={indicatorInfoVisible ? '隐藏主图指标信息' : '显示主图指标信息'}
      aria-expanded={indicatorInfoVisible}
      className="indicator-info-toggle"
      onClick={toggleIndicatorInfo}
      title={indicatorInfoVisible ? '隐藏主图指标信息' : '显示主图指标信息'}
      type="button"
    >
      <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12">
        <path d={indicatorInfoVisible ? 'M2 8 L6 4 L10 8' : 'M2 4 L6 8 L10 4'} />
      </svg>
    </button>
  )

  // Keep controls outside the native gesture surface; measure the candle axis boundary.
  const priceRangeMode = (
    <div
      className="price-range-mode"
      role="group"
      aria-label="价格范围模式"
      onMouseDown={event => event.stopPropagation()}
      onTouchStart={event => event.stopPropagation()}
      onClick={event => event.stopPropagation()}
      onDoubleClick={event => event.stopPropagation()}
      onWheel={event => event.stopPropagation()}
    >
      <span className="price-axis-unit" aria-label="计价单位">{symbol.priceCurrency?.toUpperCase() ?? '—'}</span>
      <button
        aria-label="自动价格范围"
        aria-pressed={priceRangeAuto}
        onClick={() => changePriceRangeMode(!(adapterRef.current?.getPriceRangeAuto?.() ?? priceRangeAuto))}
        title={priceRangeAuto ? '自动适配已开启 · 点击切换手动' : '手动模式 · 点击恢复自动适配'}
        type="button"
      ><span aria-hidden="true">A</span></button>
    </div>
  )

  const periodSelector = <PeriodSelector value={period.text} onChange={selectCompactPeriod} allowPinning={!auxiliary} periods={chartPeriods(symbol)} />
  const expanded = chartHeight !== null && canExpand
  const settingsSnapshot = orderFlowDialog ? adapterRef.current?.getIndicatorPreferences?.() : undefined
  const bubble = settingsSnapshot?.main.find(setting => setting.name === BIG_TRADES)
  const orderFlowSettings = bubble ? {
    ...settingsSnapshot?.orderFlow,
    bubbles: { ...settingsSnapshot?.orderFlow?.bubbles, ...bubblePreferenceDefaults(bubble.calcParams, bubble.styles) },
  } : settingsSnapshot?.orderFlow

  return (
    <section className="chart-workspace" aria-label="行情图表" data-price-range-auto={priceRangeAuto}>
      <div className="chart-scroll-port" data-resized={expanded || undefined} ref={scrollPortRef}>
        <div className="chart-surface" style={{ height: expanded ? `${chartHeight}px` : undefined }}>
          <div className="chart-host" data-testid="chart-host" ref={hostRef} />
          {chartSettingsContainer && createPortal(
            <div className="chart-price-settings">
              <ChartColorField className="chart-candle-color-setting" label="阳线颜色" value={candleColors.up}
                onChange={color => changeCandleColor('up', color)} />
              <ChartColorField className="chart-candle-color-setting" label="阴线颜色" value={candleColors.down}
                onChange={color => changeCandleColor('down', color)} />
              <label className="chart-candle-transparency-setting">
                <span>K 线透明度</span>
                <input type="range" min="0" max="100" value={candleTransparency} aria-valuetext={`${candleTransparency}%`}
                  onChange={event => changeCandleTransparency(event.currentTarget.valueAsNumber)} />
                <span className="chart-candle-transparency-value" aria-hidden="true">{candleTransparency}%</span>
              </label>
              <button type="button" className="chart-hover-details-setting" role="switch" aria-checked={showCandleHoverDetails}
                onClick={() => changeCandleHoverDetails(!showCandleHoverDetails)}>
                <span>悬浮 K 线详情</span>
                <span className={`klinecharts-pro-switch ${showCandleHoverDetails ? 'turn-on' : 'turn-off'}`} aria-hidden="true">
                  <span className="thumb" />
                </span>
              </button>
              <TradeMarkerStyleFields style={tradeMarkerStyle} onChange={changeTradeMarkerStyle} />
            </div>, chartSettingsContainer,
          )}
          {periodToolbar === null ? indicatorInfoToggle : createPortal(indicatorInfoToggle, periodToolbar)}
          {priceRangeMode}
          {drawingSelection && <DrawingSelectionToolbar selection={drawingSelection}
            onChange={change => adapterRef.current?.changeSelectedDrawing?.(drawingSelection.id, change)}
            onDelete={() => adapterRef.current?.deleteSelectedDrawing?.(drawingSelection.id)} />}
          {orderFlowCloud && periodToolbar && createPortal(dayDownload, periodToolbar)}
          {periodToolbar === null ? periodSelector : createPortal(periodSelector, periodToolbar)}
        </div>
      </div>
      {symbolPickerOpen && !symbolLocked ? (
        <SymbolPicker
          currentSymbol={symbolRef.current}
          datafeed={datafeed}
          orderFlowAvailable={!!orderFlowCloud}
          onClose={() => setSymbolPickerOpen(false)}
          onSelect={selectSymbol}
        />
      ) : null}
      {orderFlowDialog && <OrderFlowSettingsDialog key={orderFlowDialog} group={orderFlowDialog}
        preferences={orderFlowSettings} cme={symbol.exchange === 'CME' || symbol.market === 'NT8-CME'} nt8={!!nt8}
        onClose={() => setOrderFlowDialog(null)} onSave={preferences => {
          const adapter = adapterRef.current
          adapter?.setOrderFlowPreferences?.(preferences)
          const snapshot = adapter?.getIndicatorPreferences?.()
          if (!auxiliary && !indicatorSavingPaused.current && snapshot) saveChartIndicatorPreferences(snapshot)
          setOrderFlowDialog(null)
        }} />}
      {orderFlowCloud && drawingToolbar && createPortal(
        <button type="button" className="chart-drawing-tool-button" aria-label="框选成交分布"
          title={mapping ? `框选成交分布 · ${orderFlowLabel(mapping)}` : '当前品种暂无成交量'} disabled={!mapping}
          aria-pressed={volumeProfilePressed} onClick={() => adapterRef.current?.startVolumeProfile?.()}>
          <svg className={volumeProfilePressed ? 'icon-overlay selected' : 'icon-overlay'}
            width="32" height="32" viewBox="0 0 22 22" aria-hidden="true">
            <path d="M4 4h1v14H4z M6 5h9v2H6z M6 10h12v2H6z M6 15h6v2H6z" fill="inherit" stroke="none" />
          </svg>
        </button>, drawingToolbar,
      )}
      {drawingStore && riskRewardToolbar && createPortal(
        <RiskRewardToolbar draft={drawingDraft} onCancel={cancelRiskReward}
          onStart={side => adapterRef.current?.startRiskReward?.(side) ?? false} />, riskRewardToolbar,
      )}
      {riskRewardSettingsSlot && createPortal(<>
        <span>盈亏比</span>
        <button type="button" className="order-flow-indicator-gear" aria-label="盈亏比设置" title="盈亏比设置"
          onClick={() => setRiskRewardSettingsOpen(true)}>⚙</button>
      </>, riskRewardSettingsSlot)}
      {riskRewardSettingsOpen && <RiskRewardSettingsDialog preferences={riskRewardPreferences} currency={riskRewardContract?.currency}
        onClose={() => setRiskRewardSettingsOpen(false)} onSave={preferences => {
          setRiskRewardPreferences(saveRiskRewardPreferences(preferences))
          setRiskRewardSettingsOpen(false)
        }} />}
      <WorkspaceDialog open={dayDownloadSelection !== null || dayDownloadReview !== null} title="下载成交数据"
        onClose={() => finishDayDownloadReview(canDownloadHistory ? 'archives' : 'cancel')}
        className="bybit-download-dialog">
        {dayDownloadSelection && <form className="bybit-download-form" noValidate onSubmit={event => {
          event.preventDefault()
          downloadBybitDays()
        }}>
          <p>{mapping && orderFlowLabel(mapping)} · {cmeTicks ? 'CME 交易日（芝加哥时间 17 点换日）' : 'UTC 日期'}</p>
          {nt8 && <>
            <p>默认加载 1 天。可选任意日期范围，每批下载 1 天，完成后自动继续。切换品种或刷新后释放。</p>
            {ticks?.summary && <p>已加载 {ticks.summary}</p>}
          </>}
          <TradeDownloadRange selection={dayDownloadSelection} onChange={setDayDownloadSelection} today={today} />
          {mapping && mapping.okx && <p>选择范围后可查看逐日归档状态。</p>}
          {dayDownloadSelection.error && <p role="alert">{dayDownloadSelection.error}</p>}
          <button type="submit">下载</button>
        </form>}
        {dayDownloadReview === 'checking' && <p role="status">正在检查日期状态…</p>}
        {reviewedDays && (
          <div className="bybit-download-form day-download-review">
            <div className="day-download-table" tabIndex={0}>
              <table aria-label="成交数据日期状态">
                <thead><tr><th scope="col">UTC 日期</th><th scope="col">状态</th></tr></thead>
                <tbody>{reviewedDays.map(day => (
                  <tr key={day.day}>
                    <th scope="row">{day.day}</th>
                    <td>
                      <span data-download-status={day.status}>{tradeDownloadStatus[day.status]}</span>
                      <small>{tradeDownloadDetail(day, today)}</small>
                    </td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
            <div className="day-download-actions">
              {canDownloadArchives || canDownloadHistory ? (
                <button type="button" autoFocus onClick={() => finishDayDownloadReview('archives')}>只下载归档</button>
              ) : <button type="button" autoFocus onClick={() => finishDayDownloadReview('cancel')}>完成</button>}
              {canDownloadHistory && (
                <button type="button" onClick={() => finishDayDownloadReview('includeHistory')}>下载归档并补齐近期数据</button>
              )}
            </div>
          </div>
        )}
      </WorkspaceDialog>
      {localDownload && localTradeMarket?.source === 'okx-local' && localDownloads && onLoadLocalArchives && <OkxLocalDataDialog
        files={localTradeMarket.files} downloads={localDownloads}
        symbol={localDownload.symbol} anchor={localDownload.anchor} onClose={() => setLocalDownload(null)}
        onFolderChange={replaced => onLocalFolderChange?.(replaced)} onLoad={onLoadLocalArchives} />}
      {localDownload && databento && onLoadLocalArchives && <DatabentoDataDialog files={databento.files}
        revision={databento.files.revision} symbol={symbol.ticker} loadedDays={databento.activeDays(symbol.ticker)}
        anchor={localDownload.anchor ?? null} onClose={() => setLocalDownload(null)}
        onFolderChange={replaced => onLocalFolderChange?.(replaced)} onLoad={onLoadLocalArchives} />}
      {onChartHeightChange !== undefined ? (
        <div
          aria-label="图表高度"
          aria-orientation="horizontal"
          aria-valuemin={280}
          aria-valuemax={1600}
          aria-valuenow={Math.max(280, Math.min(1600, Math.round(currentChartHeight())))}
          aria-disabled={!canExpand}
          className="chart-height-handle"
          role="separator"
          tabIndex={canExpand ? 0 : -1}
          onPointerDown={(event) => {
            if (!canExpand || event.button !== 0 || heightDragRef.current !== null) return
            event.preventDefault()
            event.currentTarget.focus()
            heightDragRef.current = { pointerId: event.pointerId, startY: event.clientY, height: currentChartHeight() }
            event.currentTarget.setPointerCapture(event.pointerId)
          }}
          onPointerMove={(event) => {
            const drag = heightDragRef.current
            if (drag?.pointerId === event.pointerId) changeChartHeight(drag.height + event.clientY - drag.startY)
          }}
          onPointerUp={(event) => {
            if (heightDragRef.current?.pointerId !== event.pointerId) return
            heightDragRef.current = null
            if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
          }}
          onPointerCancel={() => { heightDragRef.current = null }}
          onLostPointerCapture={() => { heightDragRef.current = null }}
          onKeyDown={(event) => {
            if (!canExpand) return
            const delta = event.shiftKey ? 100 : 20
            const next = event.key === 'ArrowUp' ? currentChartHeight() - delta
              : event.key === 'ArrowDown' ? currentChartHeight() + delta
              : event.key === 'Home' ? 280 : event.key === 'End' ? 1600 : null
            if (next === null) return
            event.preventDefault()
            changeChartHeight(next)
          }}
        ><span aria-hidden="true" /></div>
      ) : null}
      {layoutSettingsOpen ? createPortal(
        <div className="chart-size-backdrop" onPointerDown={(event) => {
          if (event.target === event.currentTarget) onCloseLayoutSettings?.()
        }}>
          <div aria-label="图表尺寸设置" aria-modal="true" className="chart-size-dialog" ref={dialogRef} role="dialog">
            <header><strong>图表尺寸设置</strong><button aria-label="关闭图表尺寸设置" onClick={onCloseLayoutSettings} ref={closeSizeSettingsRef} type="button">×</button></header>
            <div className="chart-size-fields">
              <label>
                <span>图表区域高度 <output>{expanded ? `${chartHeight} px` : '自动适配'}</output></span>
                <input aria-label="图表区域高度" disabled={onChartHeightChange === undefined || !canExpand} max={1600} min={280} onChange={(event) => changeChartHeight(Number(event.target.value))} step={1} type="range" value={Math.round(currentChartHeight())} />
              </label>
              <button disabled={onChartHeightChange === undefined} onClick={() => onChartHeightChange?.(null)} type="button">自动适配</button>
              <p>图表默认填满可用空间。副图放不下时，可拖动图表底边增高，并在图表区域内滚动。各副图高度随指标设置保存。</p>
              {paneSizes.length === 0 ? <p>当前没有副图指标。</p> : paneSizes.map((pane) => (
                <label key={pane.id}>
                  <span>{pane.label}<output>{pane.height} px</output></span>
                  <input aria-label={`${pane.label} 高度`} max={600} min={60} onChange={(event) => changePaneHeight(pane.id, Number(event.target.value))} step={1} type="range" value={pane.height} />
                </label>
              ))}
            </div>
            <footer><button onClick={onCloseLayoutSettings} type="button">完成</button></footer>
          </div>
        </div>, document.body,
      ) : null}
    </section>
  )
}
