import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import Decimal from 'decimal.js'
import type { MarketDataRuntime } from '../market-data/runtime'
import type { ReplayOrderSettings } from '../replay/models'
import type {
  FixedRiskOrderPreview,
  FixedRiskOrderSettings,
  LimitEntry,
  LimitOrderPreview,
  OrderPreview,
  OrderSizeInput,
  PositionSide,
  SimulationState,
} from './models'
import type {
  ReplayCandleEvent,
  ReplayController,
} from '../replay/useReplayController'
import { SimulationEngine } from './simulation-engine'
import { summarizeClosedPositions } from './review-statistics'

export interface SimulationController {
  state: SimulationState | null
  review: ReturnType<typeof summarizeClosedPositions>
  busy: boolean
  error: string
  preview(
    side: PositionSide,
    size: OrderSizeInput,
  ): Promise<OrderPreview | null>
  open(side: PositionSide, size: OrderSizeInput): Promise<void>
  previewFixedRiskOrder(settings: FixedRiskOrderSettings, stopLoss: number, entry?: LimitEntry): FixedRiskOrderPreview
  openFixedRiskOrder(settings: FixedRiskOrderSettings, stopLoss: number): void
  previewLimitEntry(price: number): LimitEntry
  previewLimitOrder(side: PositionSide, size: OrderSizeInput, price: number): LimitOrderPreview
  placeLimitOrder(order: { side: PositionSide; size: OrderSizeInput; price: number } |
    { entry: LimitEntry; settings: FixedRiskOrderSettings; stopLoss: number }): void
  cancelLimitOrder(id: string): void
  setOrderSettings(settings: ReplayOrderSettings): Promise<boolean>
  setWalletBalance(value: string): Promise<boolean>
  reduce(side: PositionSide, quantity: string): Promise<void>
  reducePercent(side: PositionSide, percent: 25 | 50 | 75): Promise<void>
  closeAll(side: PositionSide): Promise<void>
  setTakeProfit(side: PositionSide, price: string | null): void
  setStopLoss(side: PositionSide, price: string | null): void
  clearError(): void
}

export function useSimulationController(
  runtime: Pick<MarketDataRuntime, 'simulationStates'>,
  replay: ReplayController,
): SimulationController {
  const engineRef = useRef<SimulationEngine | null>(null)
  const sessionRef = useRef(replay.session)
  const saveQueueRef = useRef(Promise.resolve(true))
  const [state, setState] = useState<SimulationState | null>(null)
  // Snapshots clone all fills on every replay step, but the engine only appends trades.
  const review = useMemo(() => summarizeClosedPositions(state?.trades ?? []),
    [state?.sessionId, state?.trades.length, state?.trades.at(-1)?.tradeId])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  sessionRef.current = replay.session

  const queueSave = useCallback(
    (next: SimulationState) => {
      saveQueueRef.current = saveQueueRef.current
        .catch(() => undefined)
        .then(async () => {
          await runtime.simulationStates.save(next)
          return true
        })
        .catch((reason: unknown) => {
          setError(
            `自动保存模拟交易失败：${
              reason instanceof Error ? reason.message : String(reason)
            }`,
          )
          return false
        })
      return saveQueueRef.current
    },
    [runtime],
  )

  const publish = useCallback(
    (engine: SimulationEngine) => {
      const next = engine.snapshot()
      setState(next)
      replay.setHasTrades(next.trades.length > 0)
      return queueSave(next)
    },
    [queueSave, replay.setHasTrades],
  )

  useEffect(() => {
    const session = replay.session
    let cancelled = false
    if (session === null) {
      engineRef.current = null
      setState(null)
      setBusy(false)
      return
    }
    setBusy(true)
    setError('')
    void runtime.simulationStates.load(session.id)
      .then((saved) => {
        if (cancelled) return
        const engine =
          saved === undefined
            ? SimulationEngine.create(session)
            : SimulationEngine.restore(saved, session)
        const candle = replay.getCurrentCandle()
        if (candle !== null) engine.revalue(candle)
        engineRef.current = engine
        publish(engine)
      })
      .catch((reason: unknown) => {
        if (!cancelled) {
          setError(
            `恢复模拟账户失败：${
              reason instanceof Error ? reason.message : String(reason)
            }`,
          )
        }
      })
      .finally(() => {
        if (!cancelled) setBusy(false)
      })
    return () => {
      cancelled = true
    }
  }, [publish, replay.session?.id, runtime])

  const processReplayEvent = useCallback(
    async (event: ReplayCandleEvent) => {
      const session = sessionRef.current
      if (session === null) return
      if (event.type === 'reset') {
        const engine = SimulationEngine.create(session)
        engineRef.current = engine
        await publish(engine)
        return
      }
      const engine = engineRef.current
      if (engine === null) return
      if (event.type === 'flush') {
        await publish(engine)
        return
      }
      try {
        const { limitRejection } = engine.processCandle(event.candle, event.sameTimeTick, event.okxRisk)
        if (limitRejection) setError(limitRejection)
      } catch (reason) {
        await publish(engine)
        throw reason
      }
      if (!event.deferPublish) await publish(engine)
    },
    [publish],
  )

  useEffect(
    () => replay.subscribeCandle(processReplayEvent),
    [processReplayEvent, replay.subscribeCandle],
  )

  const currentCandle = useCallback(async () => {
    const session = sessionRef.current
    if (session === null) {
      throw new Error('请先创建历史回放会话')
    }
    const candle = replay.getCurrentCandle()
    if (candle === null) {
      throw new Error('当前回放 K 线不存在')
    }
    return candle
  }, [replay.getCurrentCandle])

  const preview = useCallback(
    async (
      side: PositionSide,
      size: OrderSizeInput,
    ): Promise<OrderPreview | null> => {
      const engine = engineRef.current
      if (engine === null) {
        setError('模拟账户尚未准备完成')
        return null
      }
      try {
        const candle = await currentCandle()
        const result = engine.previewOpen(side, size, candle.close)
        setError('')
        return result
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : String(reason))
        return null
      }
    },
    [currentCandle],
  )

  const open = useCallback(
    async (side: PositionSide, size: OrderSizeInput) => {
      const engine = engineRef.current
      if (engine === null) {
        setError('模拟账户尚未准备完成')
        return
      }
      setBusy(true)
      try {
        const candle = await currentCandle()
        engine.open(side, size, candle)
        setError('')
        publish(engine)
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : String(reason))
      } finally {
        setBusy(false)
      }
    },
    [currentCandle, publish],
  )

  const activeOrderContext = useCallback(() => {
    const engine = engineRef.current
    const candle = replay.getCurrentCandle()
    if (!engine || !candle) throw new Error('模拟账户或当前回放价格尚未准备完成')
    return { engine, candle }
  }, [replay.getCurrentCandle])

  const previewFixedRiskOrder = useCallback((settings: FixedRiskOrderSettings, stopLoss: number, entry?: LimitEntry) => {
    const { engine, candle } = activeOrderContext()
    return engine.previewFixedRiskOrder(settings, stopLoss, candle.close, entry)
  }, [activeOrderContext])

  const openFixedRiskOrder = useCallback((settings: FixedRiskOrderSettings, stopLoss: number) => {
    const { engine, candle } = activeOrderContext()
    engine.openFixedRiskOrder(settings, stopLoss, candle)
    setError('')
    void publish(engine)
  }, [publish, activeOrderContext])

  const previewLimitEntry = useCallback((price: number) => {
    const { engine, candle } = activeOrderContext()
    return engine.limitEntry(price, candle.close)
  }, [activeOrderContext])

  const previewLimitOrder = useCallback((side: PositionSide, size: OrderSizeInput, price: number) => {
    const { engine, candle } = activeOrderContext()
    return engine.previewLimitOrder(side, size, price, candle.close)
  }, [activeOrderContext])

  const placeLimitOrder = useCallback<SimulationController['placeLimitOrder']>(order => {
    const { engine, candle } = activeOrderContext()
    if ('entry' in order) engine.placeFixedRiskLimitOrder(order.entry, order.settings, order.stopLoss, candle)
    else engine.placeLimitOrder(order.side, order.size, order.price, candle)
    setError('')
    void publish(engine)
  }, [activeOrderContext, publish])

  const cancelLimitOrder = useCallback((id: string) => {
    const engine = engineRef.current
    if (!engine) return
    engine.cancelLimitOrder(id)
    setError('')
    void publish(engine)
  }, [publish])

  const setOrderSettings = useCallback(async (settings: ReplayOrderSettings): Promise<boolean> => {
    const engine = engineRef.current
    if (engine === null) return false
    setBusy(true)
    try {
      engine.setOrderSettings(settings)
      setError('')
      return await publish(engine)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
      return false
    } finally {
      setBusy(false)
    }
  }, [publish])

  const setWalletBalance = useCallback(async (value: string): Promise<boolean> => {
    const engine = engineRef.current
    if (engine === null) return false
    setBusy(true)
    try {
      const candle = await currentCandle()
      engine.setWalletBalance(value, candle.openTime)
      setError('')
      return await publish(engine)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
      return false
    } finally {
      setBusy(false)
    }
  }, [currentCandle, publish])

  const reduce = useCallback(
    async (side: PositionSide, quantity: string) => {
      const engine = engineRef.current
      if (engine === null) return
      setBusy(true)
      try {
        const candle = await currentCandle()
        engine.reduce(side, quantity, candle)
        setError('')
        publish(engine)
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : String(reason))
      } finally {
        setBusy(false)
      }
    },
    [currentCandle, publish],
  )

  const reducePercent = useCallback(
    async (side: PositionSide, percent: 25 | 50 | 75) => {
      const state = engineRef.current?.snapshot()
      const position = state?.positions.find(position => position.side === side)
      if (position === null || position === undefined) {
        setError('当前没有持仓')
        return
      }
      const requested = new Decimal(position.quantity).mul(percent).div(100)
      const terms = state?.config.ctrader
      const quantity = terms ? requested.div(terms.quantityStep).floor().mul(terms.quantityStep) : requested
      await reduce(side, quantity.toString())
    },
    [reduce],
  )

  const closeAll = useCallback(async (side: PositionSide) => {
    const engine = engineRef.current
    if (engine === null) return
    setBusy(true)
    try {
      const candle = await currentCandle()
      engine.closeAll(side, candle)
      setError('')
      publish(engine)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(false)
    }
  }, [currentCandle, publish])

  const setTakeProfit = useCallback(
    (side: PositionSide, price: string | null) => {
      const engine = engineRef.current
      const session = sessionRef.current
      if (engine === null || session === null) return
      try {
        engine.setTakeProfit(side, price, replay.getCurrentCandle()?.openTime ?? session.currentTime)
        setError('')
        publish(engine)
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : String(reason))
      }
    },
    [publish, replay.getCurrentCandle],
  )

  const setStopLoss = useCallback(
    (side: PositionSide, price: string | null) => {
      const engine = engineRef.current
      const session = sessionRef.current
      if (engine === null || session === null) return
      try {
        engine.setStopLoss(side, price, replay.getCurrentCandle()?.openTime ?? session.currentTime)
        setError('')
        publish(engine)
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : String(reason))
      }
    },
    [publish, replay.getCurrentCandle],
  )

  return {
    state,
    review,
    busy,
    error,
    preview,
    open,
    previewFixedRiskOrder,
    openFixedRiskOrder,
    previewLimitEntry,
    previewLimitOrder,
    placeLimitOrder,
    cancelLimitOrder,
    setOrderSettings,
    setWalletBalance,
    reduce,
    reducePercent,
    closeAll,
    setTakeProfit,
    setStopLoss,
    clearError: () => setError(''),
  }
}
