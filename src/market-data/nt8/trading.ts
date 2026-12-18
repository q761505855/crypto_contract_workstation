import Decimal from 'decimal.js'
import { nt8Host } from './market'

export interface Nt8Order {
  id: string
  action: 'buy' | 'sell'
  price: number
  quantity: number
  filled: number
  state: string
  canCancel: boolean
  active?: boolean
  role?: 'entry' | 'reduce' | 'stop' | 'target' | 'external'
  type?: string
  time?: number
  average?: number
  takeProfit?: number
  stopLoss?: number
}

export interface Nt8Fill {
  action: 'buy' | 'sell'
  time: number
  price: number
  quantity: number
  commission: number
  fee: number
  role: Nt8Order['role']
}

export interface Nt8Account {
  id: string
  ticket: string
  kind: 'sim' | 'paper' | 'live'
  name: string
  connection: string
  currency: string
  enabled: boolean
  balance: number | null
  equity: number | null
  openingEquity: number | null
  realized: number | null
  unrealized: number | null
  position: number
  orders: Nt8Order[]
  executions?: Nt8Fill[]
  mark?: number
  pointValue?: number
  quoteCurrency?: string
  average?: number
  openedAt?: number
  positionPnl?: number | null
  warning?: string
}

export type Protection = { takeProfit: number; stopLoss: number }
export type Nt8Management = { action: 'cancel'; cancel: string; price: 0; quantity: 0 } |
  { action: 'reduce'; kind: 'market'; price: 0; quantity: number } |
  ({ action: 'risk'; kind: 'oco'; price: 0; quantity: 0 } & Protection)
export type Nt8Entry = { action: 'buy' | 'sell'; kind: 'market' | 'limit'; price: number; quantity: number } & Partial<Protection>
export type Nt8Instruction = Nt8Management | Nt8Entry

const url = (path: string, symbol: string) => 'http://' + nt8Host + '/' + path + '?symbol=' + encodeURIComponent(symbol)
const options = { credentials: 'omit', cache: 'no-store', redirect: 'error' } as const

function validAccount(a: Nt8Account) {
  const enhanced = a?.executions !== undefined
  return a && [a.id, a.ticket, a.name, a.currency, a.connection].every(s => typeof s === 'string' && s.length > 0) &&
    ['sim', 'paper', 'live'].includes(a.kind) && typeof a.enabled === 'boolean' && Number.isSafeInteger(a.position) &&
    [a.balance, a.equity, a.openingEquity, a.realized, a.unrealized].every(v => v === null || Number.isFinite(v)) &&
    (!enhanced || (Array.isArray(a.executions) && a.executions.every((f: Nt8Fill) => f &&
      ['buy', 'sell'].includes(f.action) && [f.time, f.price, f.commission, f.fee].every(Number.isFinite) &&
      Number.isSafeInteger(f.quantity) && f.quantity > 0 && f.price > 0) &&
      [a.average, a.mark, a.pointValue, a.openedAt].every(Number.isFinite) && (a.positionPnl === null || Number.isFinite(a.positionPnl)) &&
      typeof a.warning === 'string' && typeof a.quoteCurrency === 'string' && (!a.position || Number(a.average) > 0))) &&
    Array.isArray(a.orders) && a.orders.every((o: Nt8Order) => o && typeof o.id === 'string' &&
      (!enhanced || (typeof o.active === 'boolean' && typeof o.type === 'string' && typeof o.role === 'string' &&
        [o.time, o.average, o.stopLoss, o.takeProfit].every(Number.isFinite))) &&
      typeof o.state === 'string' && ['buy', 'sell'].includes(o.action) && Number.isFinite(o.price) &&
      Number.isSafeInteger(o.quantity) && Number.isSafeInteger(o.filled) && typeof o.canCancel === 'boolean')
}

export async function readNt8Accounts(symbol: string, signal: AbortSignal): Promise<Nt8Account[]> {
  const response = await fetch(url('accounts', symbol), { ...options, signal: AbortSignal.any([signal, AbortSignal.timeout(4000)]) })
  if (!response.ok) throw new Error('账户读取失败')
  const data = await response.json()
  if (data?.symbol !== symbol || !Array.isArray(data.accounts) || !data.accounts.every(validAccount) ||
    new Set(data.accounts.map((a: Nt8Account) => a.id)).size !== data.accounts.length) throw new Error('账户数据无效')
  return data.accounts
}

export function validLimit(price: string, tick: number) {
  return Number.isFinite(Number(price)) && Number(price) > 0 &&
    new Decimal(Number(price)).eq(price) && new Decimal(price).mod(tick).isZero()
}

export async function sendNt8Instruction(symbol: string, account: Nt8Account, order: Nt8Instruction) {
  // Submission is never retried. A lost HTTP reply can still mean NT8 received the order.
  const response = await fetch(url('orders', symbol), {
    ...options, method: 'POST', headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(45000),
    body: JSON.stringify({ ...order, account: account.id, ticket: account.ticket, live: account.kind === 'live', position: account.position }),
  })
  if (!response.ok) throw new Error()
  const data = await response.json()
  if (typeof data?.error === 'string' && data.error) return data.error as string
  if (data?.id !== (order.action === 'cancel' ? order.cancel : 'CCW-' + account.ticket)) throw new Error()
  return null
}
