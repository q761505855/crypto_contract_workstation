export type LiveConnectionState =
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'disconnected'

export interface LiveMarketStatus {
  connection: LiveConnectionState
  lastMessageTime: number | null
  latencyMs: number | null
  candleClosed: boolean | null
  lastPrice: string | null
  reconnectAttempt: number
  warning: string
  nt8?: {
    mode?: 'synthetic' | 'nt8'
    recovery?: 'delay' | 'duplicate' | 'silent' | null
    rawLagMs?: number
    transportMs?: number
    failed?: boolean
    upstream: 'waiting' | 'connected' | 'disconnected' | 'unavailable'
    subscribed: boolean
    bid?: number | null
    ask?: number | null
    bidSize?: number
    askSize?: number
    unknown: number
    count: number
    since: number | null
    tradingDay?: string
  }
}

export const INITIAL_LIVE_STATUS: LiveMarketStatus = {
  connection: 'disconnected',
  lastMessageTime: null,
  latencyMs: null,
  candleClosed: null,
  lastPrice: null,
  reconnectAttempt: 0,
  warning: '',
}
