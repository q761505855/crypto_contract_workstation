import { expect, it } from 'vitest'
import { DEFAULT_REPLAY_TRADING_DEFAULTS, REPLAY_TRADING_DEFAULTS_KEY, readReplayTradingDefaults, saveReplayTradingDefaults, validateReplayTradingDefaults } from './trading-defaults'

it('keeps per-source values and symbol overrides, including zero fee and clearing an override', () => {
  const values = new Map<string, string>()
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value) } }
  expect(readReplayTradingDefaults(storage)).toBeUndefined()
  storage.setItem(REPLAY_TRADING_DEFAULTS_KEY, '{malformed')
  expect(readReplayTradingDefaults(storage)).toBeUndefined()
  saveReplayTradingDefaults('ctrader', 'eurusd', { initialBalance: '50000', leverage: 150, slippageRate: '0.0005' }, storage)
  saveReplayTradingDefaults('ctrader', 'XAUUSD', { leverage: 80 }, storage)
  saveReplayTradingDefaults('okx', 'BTC-USDT-SWAP', { leverage: 20, slippageRate: '0' }, storage)
  saveReplayTradingDefaults('databento-cme', 'CB.FUT', { cmeFee: '0' }, storage)
  expect(readReplayTradingDefaults(storage)).toMatchObject({
    sources: {
      ctrader: { initialBalance: '50000', slippageRate: '0.0005', leverageOverrides: [
        { symbol: 'EURUSD', value: 150 }, { symbol: 'XAUUSD', value: 80 },
      ] },
      okx: { initialBalance: '10000', slippageRate: '0', leverageOverrides: [{ symbol: 'BTC-USDT-SWAP', value: 20 }] },
      'okx-local': DEFAULT_REPLAY_TRADING_DEFAULTS.sources['okx-local'],
    },
    cmeFeeOverrides: [{ symbol: 'CB.FUT', value: '0' }],
  })
  const saved = saveReplayTradingDefaults('ctrader', 'EURUSD', { leverage: null }, storage)
  expect(saved.sources.ctrader.leverageOverrides).toEqual([{ symbol: 'XAUUSD', value: 80 }])
  expect(() => saveReplayTradingDefaults('ctrader', 'EURUSD', { slippageRate: '' }, storage)).toThrow('slippageRate')
  expect(() => saveReplayTradingDefaults('ctrader', 'EURUSD', { initialBalance: '0' }, storage)).toThrow('initialBalance')
  expect(() => saveReplayTradingDefaults('databento-cme', 'CB.FUT', { leverage: 126 }, storage)).toThrow('leverageOverrides')
  expect(() => saveReplayTradingDefaults('databento-cme', 'CB.FUT', { cmeFee: '-0.25' }, storage)).toThrow('cmeFeeOverrides')
  expect(readReplayTradingDefaults(storage)).toEqual(saved)
})

it('rejects missing profiles, null overrides and repeated symbol entries', () => {
  const defaults = structuredClone(DEFAULT_REPLAY_TRADING_DEFAULTS)
  expect(() => validateReplayTradingDefaults({ ...defaults, sources: { ctrader: defaults.sources.ctrader } })).toThrow('sources')
  expect(() => validateReplayTradingDefaults({ ...defaults, cmeFeeOverrides: null })).toThrow('cmeFeeOverrides')
  defaults.sources.ctrader = { ...defaults.sources.ctrader, leverageOverrides: [{ symbol: 'EURUSD', value: 100 }, { symbol: 'eurusd', value: 200 }] }
  expect(() => validateReplayTradingDefaults(defaults)).toThrow('重复品种')
})
