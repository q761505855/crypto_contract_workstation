// Compare windows on the same complete NQ minutes, without mixing target
// touches from the original indicator with the long-only trade outcomes.
import { readFileSync, writeFileSync } from 'node:fs'
import { sessions, load, close } from './ivb-data.mjs'

const step = 60_000
const usdPerPoint = 20
const roundTrip = 19 // $4.50 commission + one $5 tick on each side

function* history(path) {
  if (!path) return
  for (const { day, open, ohlc } of JSON.parse(readFileSync(path, 'utf8'))) {
    if (![210, 390].includes(ohlc?.length)) throw Error('需要完整的 --minute OHLC 数据 ' + day)
    const bars = ohlc.map(([o, high, low, close], i) => ({
      timestamp: open + step * i, open: o, high, low, close,
    }))
    yield { day, cash: { open, close: open + bars.length * step }, bars }
  }
}

function evaluate(session, minutes, ivbSession) {
  const { day, cash, bars } = session
  const confirmed = ivbSession(cash.open, cash.close, step, minutes)
  const long = ivbSession(cash.open, cash.close, step, minutes, 'long1R')
  let original, trade
  for (const bar of bars) {
    original = confirmed(bar)
    trade = long(bar)
  }
  if (!original?.sessionEnded || !trade?.sessionEnded) throw Error('数据不完整 ' + day)
  const b = original.breakout
  const t1Gap = b && b.direction * (b.targets[0] - b.price)
  const { breakout, exit } = trade
  const gross = exit?.price != null ? (exit.price - breakout.price) * usdPerPoint : null
  return {
    day, minutes, side: b?.direction ?? 0, reached: original.reached,
    passedT1: b ? Number(t1Gap <= 0) : '', t1Gap,
    high: trade.high, low: trade.low, target: trade.upper[0],
    entryUTC: breakout && new Date(breakout.time).toISOString(), entry: breakout?.price,
    outcome: exit?.reason ?? 'none', exitUTC: exit && new Date(exit.time).toISOString(),
    exit: exit?.price, gross, net: gross == null ? null : gross - roundTrip,
  }
}

function summarize(rows) {
  const signals = rows.filter(r => r.side)
  const ahead = signals.filter(r => !r.passedT1)
  const gaps = ahead.map(r => r.t1Gap / (r.high - r.low)).sort((a, b) => a - b)
  const mid = Math.floor(gaps.length / 2)
  const trades = rows.filter(r => r.net != null)
  const rate = (list, predicate) => list.length ? (100 * list.filter(predicate).length / list.length).toFixed(2) + '%' : '—'
  let profit = 0, loss = 0, peak = 0, drawdown = 0
  for (const { net } of trades) {
    profit += Math.max(net, 0)
    loss += Math.max(-net, 0)
    peak = Math.max(peak, profit - loss)
    drawdown = Math.max(drawdown, peak - (profit - loss))
  }
  return {
    days: rows.length, signals: signals.length, T1: rate(signals, r => r.reached >= 1),
    T2: rate(signals, r => r.reached >= 2), T3: rate(signals, r => r.reached >= 3),
    ahead: ahead.length, freshT1: rate(ahead, r => r.reached >= 1),
    medianGapW: gaps.length ? ((gaps[mid] + gaps[gaps.length - 1 - mid]) / 2).toFixed(3) : '—',
    trades: trades.length, ambiguous: rows.filter(r => r.outcome === 'ambiguous').length,
    win: rate(trades, r => r.net > 0), PF: loss ? (profit / loss).toFixed(2) : '—',
    avgUSD: trades.length ? ((profit - loss) / trades.length).toFixed(2) : '—',
    netUSD: profit - loss, ddUSD: drawdown,
  }
}

try {
  const [folder, output, extra] = process.argv.slice(2)
  if (!folder || !output?.endsWith('.csv')) throw Error('node scripts/compare-ivb.mjs <NQ.FUT 目录> <结果.csv> [ENQ-1m.json]')
  const { ivbSession } = await load('/src/chart/ivb.ts')
  const rows = []
  for (const source of [history(extra), sessions(folder)]) {
    for (const session of source) {
      if (session.day <= rows.at(-1)?.day) throw Error('日期重复或乱序 ' + session.day)
      for (const minutes of ['15', '30', '60']) rows.push(evaluate(session, minutes, ivbSession))
    }
  }
  if (!rows.length) throw Error('无现金交易日')
  const columns = Object.keys(rows[0])
  writeFileSync(output, [columns.join(','), ...rows.map(r => columns.map(k => r[k]).join(','))].join('\n') + '\n')
  for (const [minutes, data] of Object.entries(Object.groupBy(rows, r => r.minutes))) {
    console.log(minutes + 'm')
    console.table({
      ...Object.fromEntries(Object.entries(Object.groupBy(data, r => r.day.slice(0, 4))).map(([year, t]) => [year, summarize(t)])),
      report: summarize(data.filter(r => r.day >= '2021-01-05' && r.day <= '2026-04-14')),
      later: summarize(data.filter(r => r.day > '2026-04-14')),
      all: summarize(data),
    })
  }
} finally {
  await close()
}
