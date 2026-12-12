// Node 24. DBN minute bars and optional historical 5m bars use the same chart state.
import { readFileSync, writeFileSync } from 'node:fs'
import { sessions, load, close } from './ivb-data.mjs'

const { ivbSession } = await load('/src/chart/ivb.ts')
function* history(path) {
  if (!path) return
  for (const { day, open, prices } of JSON.parse(readFileSync(path, 'utf8'))) {
    const step = 300_000
    const bars = prices.map(([high, low, close], i) => ({ timestamp: open + i * step, high, low, close }))
    yield { day, contract: 'ENQ', cash: { open, close: open + bars.length * step }, step, bars }
  }
}

function evaluate({ day, contract, bars, cash, step }, minutes) {
  const update = ivbSession(cash.open, cash.close, step, minutes)
  let point
  for (const bar of bars) point = update(bar)
  if (!point?.sessionEnded) throw Error('缺少完整开盘区间或收市数据 ' + day)
  const b = point.breakout
  const row = { day, contract, minutes, side: b?.direction ?? 0,
    timeUTC: b ? new Date(b.time).toISOString() : '', price: b?.price ?? '',
    high: point.high, low: point.low, mid: point.mid }
  for (const k of [0, 1, 2]) {
    const key = 'T' + (k + 1)
    row[key] = b?.targets[k] ?? ''
    row[key + 'hit'] = b ? Number(point.reached > k) : ''
    row[key + 'passedAtClose'] = b ? Number(b.direction * (b.price - b.targets[k]) >= 0) : ''
  }
  return row
}

function summary(rows) {
  const signals = rows.filter(r => r.side)
  const rates = { sessions: rows.length, signals: signals.length }
  for (const key of ['T1', 'T2', 'T3']) {
    const count = signals.filter(r => r[key + 'hit']).length
    rates[key] = signals.length ? count + ' (' + (100 * count / signals.length).toFixed(2) + '%)' : '—'
  }
  return rates
}

try {
  const [folder, output, extra] = process.argv.slice(2)
  if (!folder || !output?.endsWith('.csv')) throw Error('node scripts/backtest-ivb.mjs <NQ.FUT 目录> <结果.csv> [ENQ.json]')
  const rows = []
  const dates = new Set()
  for (const input of [history(extra), sessions(folder)]) {
    for (const day of input) {
      if (dates.has(day.day)) throw Error('重复交易日 ' + day.day)
      dates.add(day.day)
      for (const minutes of ['15', '30', '60']) rows.push(evaluate(day, minutes))
    }
  }
  if (!rows.length) throw Error('无现金交易日')
  const columns = Object.keys(rows[0])
  writeFileSync(output, [columns.join(','), ...rows.map(row => columns.map(key => row[key]).join(','))].join('\n') + '\n')
  for (const [duration, data] of Object.entries(Object.groupBy(rows, row => row.minutes))) {
    const years = Object.groupBy(data, row => row.day.slice(0, 4))
    console.log(duration + 'm')
    console.table({ ...Object.fromEntries(Object.entries(years).map(([year, t]) => [year, summary(t)])), all: summary(data) })
  }
} finally {
  await close()
}
