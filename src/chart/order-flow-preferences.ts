import { isChartColor } from './colors'
import { bigTradeColors, bigTradeMode, bigTradeThresholdUnits, DEFAULT_BIG_TRADE_NOTIONAL, type BigTradeThreshold } from './order-flow'

export const FOOTPRINT = 'FOOTPRINT'
export const VOLUME_DELTA = 'VOLUME_DELTA'
export const CVD = 'CVD'
export const VWAP = 'VWAP'
export const VISIBLE_VOLUME_PROFILE = 'VISIBLE_VOLUME_PROFILE'
export const CANDLE_VOLUME_PROFILE = 'CANDLE_VOLUME_PROFILE'
export const IVB = 'IVB'
export const ivbTitle = 'NQ / MNQ 开盘突破（IVB）'
export const RANGE_EFFORT = 'RANGE_EFFORT'
export const rangeEffortTitle = 'NQ / MNQ 成交力度区'
export const PROFILE = 'VOLUME_PROFILE_SETTINGS'
export const MAX_VISIBLE_BUBBLES = 1000

const number = (label: string, fallback: number, min: number, max: number, step: number | 'any' = 1) =>
  ({ kind: 'number' as const, label, fallback, min, max, step })
const toggle = (label: string, fallback: boolean) => ({ kind: 'boolean' as const, label, fallback })
const color = (label: string, fallback: string) => ({ kind: 'color' as const, label, fallback })
const defaultBubbleColors = bigTradeColors(undefined)
function select<K extends string>(label: string, fallback: NoInfer<K>, options: Record<K, string>) {
  return { kind: 'select' as const, label, fallback, options }
}

const footprintTypes = { bidAsk: 'Bid / Ask', volume: '总成交量', delta: 'Delta', volumeDelta: 'Delta / 总成交量' }
export type FootprintType = keyof typeof footprintTypes

const profilePriceFields = {
  valueArea: number('价值区（%）', 70, 1, 100),
  showPoc: toggle('显示 POC', true),
  showValueArea: toggle('显示 VAH / VAL', true),
  showLabels: toggle('显示价格线标签', true),
  pocColor: color('POC 线色', '#ffcc70'),
  levelColor: color('VAH / VAL 线色', '#aabcda'),
}

const showProfileDelta = toggle('显示 Delta', true)
const candleSpacing = (fallback: number) => number('开启时 K 线间距', fallback, 48, 240)
const selectionProfileFields = {
  type: select('显示数据', 'volumeDelta', { volumeDelta: 'Delta / 总成交量', volume: '总成交量', bidAsk: 'Bid / Ask', delta: 'Delta' }),
  showDelta: showProfileDelta,
  rows: number('价位档数', 48, 4, 200),
  ...profilePriceFields,
  showValues: toggle('显示各档成交量', false),
  volumeColor: color('成交量色', '#3b54766b'),
  valueAreaColor: color('价值区成交量色', '#5e93d67a'),
  bidColor: color('Bid 主动卖出色', '#ff827e66'),
  askColor: color('Ask 主动买入色', '#49d4ae66'),
}
export const volumeProfileColorFields = ['volumeColor', 'valueAreaColor', 'bidColor', 'askColor', 'pocColor', 'levelColor'] as const

const vwapBandDistance = (level: number) => number('距离', level, 0.01, 100, 'any')
export const vwapBands = [
  { title: '第一组轨道', enabled: 'showBand1', distance: 'band1Distance', upColor: 'band1UpColor', downColor: 'band1DownColor', upper: 'upper1', lower: 'lower1' },
  { title: '第二组轨道', enabled: 'showBand2', distance: 'band2Distance', upColor: 'band2UpColor', downColor: 'band2DownColor', upper: 'upper2', lower: 'lower2' },
  { title: '第三组轨道', enabled: 'showBand3', distance: 'band3Distance', upColor: 'band3UpColor', downColor: 'band3DownColor', upper: 'upper3', lower: 'lower3' },
] as const

export const orderFlowFields = {
  footprint: {
    type: select('数值内容', 'bidAsk', footprintTypes),
    plotType: select('图形内容', 'matchText', { matchText: '跟随数值内容', ...footprintTypes }),
    layout: select('显示样式', 'box', { box: '色块', histogram: '横条' }),
    input: select('统计单位', 'volume', { volume: '成交量', count: '成交笔数' }),
    grouping: select('价位分组', 'auto', { auto: '自动', manual: '手动' }),
    targetRows: number('自动目标档数', 22, 4, 96),
    ticksPerRow: number('手动每档 ticks', 1, 1, 100_000),
    columnWidth: candleSpacing(110),
    minNotional: number('最低成交额（USDT）', 0, 0, 1e12, 0.01),
    maxNotional: number('最高成交额（0 为不限）', 0, 0, 1e12, 0.01),
    shading: select('颜色强度', 'fade', { fade: '随数值变化', fixed: '固定' }),
    showText: toggle('显示数值', true),
    fontSize: number('字号', 10, 8, 18),
    showPoc: toggle('标记总量 POC', true),
    showImbalance: toggle('标记对角失衡', true),
    imbalanceRatio: number('失衡倍数', 3, 1, 20, 0.1),
    bidColor: color('Bid 主动卖出色', '#e66a73'),
    askColor: color('Ask 主动买入色', '#33b99a'),
    textColor: color('文字色', '#e7eef8'),
    pocColor: color('POC 色', '#ffcc70'),
    imbalanceColor: color('失衡色', '#eaa9ff'),
  },
  bubbles: {
    mode: select('大单模式', 'volume', { volume: 'Volume（逐笔）', aggregate: 'Aggregate（聚合）' }),
    thresholdUnit: select('阈值单位', 'notional', { ...bigTradeThresholdUnits, notional: '名义成交额（USDT）',
      quantity: '成交数量（枚 / 标的单位）', contracts: 'OKX 合约张数（张）', lots: 'cTrader 等效手数（手）' }),
    minNotional: number('最低成交额（USDT）', DEFAULT_BIG_TRADE_NOTIONAL, 0, Number.MAX_VALUE, 0.01),
    maxNotional: number('最高成交额（USDT，0 为不限）', 0, 0, 1e12, 0.01),
    minQuantity: number('最低成交数量', 1, 0, Number.MAX_VALUE, 'any'),
    maxQuantity: number('最高成交数量（0 为不限）', 0, 0, Number.MAX_VALUE, 'any'),
    minContracts: number('最低成交张数', 1, 0, Number.MAX_VALUE, 'any'),
    maxContracts: number('最高成交张数（0 为不限）', 0, 0, Number.MAX_VALUE, 'any'),
    minLots: number('最低成交手数', 1, 0, Number.MAX_VALUE, 'any'),
    maxLots: number('最高成交手数（0 为不限）', 0, 0, Number.MAX_VALUE, 'any'),
    maxBubbles: number('最大显示数量', MAX_VISIBLE_BUBBLES, 1, MAX_VISIBLE_BUBBLES),
    marker: select('标记形状', 'circle', { circle: '圆形', square: '方形', diamond: '菱形' }),
    sizeByVolume: toggle('按成交量调整大小', true),
    opacityByVolume: toggle('按成交量调整透明度', false),
    fixedRadius: number('固定半径', 8, 1, 40),
    minRadius: number('最小半径', 0, 0, 40),
    maxRadius: number('最大半径', 20, 1, 80),
    hollow: toggle('空心标记', false),
    showText: toggle('显示成交量', false),
    buyFillColor: color('主动买入填充色', defaultBubbleColors.buy.fill),
    sellFillColor: color('主动卖出填充色', defaultBubbleColors.sell.fill),
    buyOutlineColor: color('主动买入描边色', defaultBubbleColors.buy.outline),
    sellOutlineColor: color('主动卖出描边色', defaultBubbleColors.sell.outline),
    textColor: color('文字色', '#f2f5fa'),
  },
  profile: {
    ...selectionProfileFields,
    width: number('每侧最大宽度（占选区 %）', 42, 5, 100),
  },
  candleProfile: {
    ...selectionProfileFields,
    rows: number('价位档数', 24, 4, 200),
    showLabels: toggle('显示价格线标签', false),
    showDeltaPercent: toggle('显示 Delta 百分比', true),
    showDeltaAmount: toggle('显示 Delta 数量', true),
    showTotalVolume: toggle('显示总成交量', true),
    width: number('最大宽度（占 K 线左侧 %）', 95, 5, 100),
    columnWidth: candleSpacing(120),
  },
  visibleProfile: {
    placement: select('位置', 'right', { right: '靠右 · 价格轴左侧', left: '靠主图左侧' }),
    offset: number('距边缘偏移（%）', 0, 0, 40),
    width: number('总宽度（占主图 %）', 26, 5, 50),
    rows: number('价位档数', 48, 4, 200),
    type: select('显示内容', 'volumeDelta', { volumeDelta: '成交量 / Delta', volume: '仅成交量', delta: '仅 Delta' }),
    showDelta: showProfileDelta,
    showHeaders: toggle('显示列标题', true),
    ...profilePriceFields,
    volumeColor: color('成交量颜色', '#769ce2a6'),
    valueAreaColor: color('价值区成交量色', '#a8c6ffdb'),
    positiveColor: color('正 Delta 颜色', '#49d4aeae'),
    negativeColor: color('负 Delta 颜色', '#ff827eae'),
  },
  cvd: {
    reset: select('累计方式', 'daily', { daily: 'UTC 日切', continuous: '连续累计' }),
    plot: select('显示样式', 'candlestick', { candlestick: '蜡烛图', line: '折线', histogram: '柱形' }),
    showZero: toggle('显示零线', true),
    lineWidth: number('线宽', 2, 1, 5),
    positiveColor: color('正值色', '#35c6a1'),
    negativeColor: color('负值色', '#ef7881'),
    zeroColor: color('零线色', '#8493a8'),
  },
  vwap: {
    bandMode: select('轨道计算方式', 'deviation', { deviation: '成交量加权标准差', percentage: '价格百分比' }),
    lineColor: color('中线颜色', '#f4bc58'),
    lineWidth: number('中线宽度', 1.5, 0.5, 5, 'any'),
    bandWidth: number('轨道线宽', 1, 0.5, 5, 'any'),
    bandStyle: select('轨道线型', 'dashed', { solid: '实线', dashed: '虚线', dotted: '点线' }),
    showBand1: toggle('显示第一组上下轨', true),
    band1Distance: vwapBandDistance(1),
    band1UpColor: color('第一组上轨颜色', '#f4bc58bb'),
    band1DownColor: color('第一组下轨颜色', '#f4bc58bb'),
    showBand2: toggle('显示第二组上下轨', true),
    band2Distance: vwapBandDistance(2),
    band2UpColor: color('第二组上轨颜色', '#5abeb5bb'),
    band2DownColor: color('第二组下轨颜色', '#5abeb5bb'),
    showBand3: toggle('显示第三组上下轨', false),
    band3Distance: vwapBandDistance(3),
    band3UpColor: color('第三组上轨颜色', '#9daeeeaa'),
    band3DownColor: color('第三组下轨颜色', '#9daeeeaa'),
  },
  ivb: {
    rule: select('突破规则', 'confirmed', { confirmed: '双向收盘确认 · T1–T3', long1R: '触及上沿 · 仅多 1R' }),
    minutes: select('开盘区间', '15', { '15': '15 分钟', '30': '30 分钟', '60': '60 分钟' }),
    showLevels: toggle('显示目标位', true),
    showZone: toggle('显示目标附近区域（±0.1 倍区间宽度）', true),
  },
  effort: {
    mode: select('定色方式', 'confirmed', { confirmed: '成交力度与价格反应', pressure: '仅主动成交方向' }),
    percentile: number('异常力度分位（%）', 82, 70, 99),
    bounds: select('区域边界', 'candle', { candle: '触发柱高低价', poc: '主动力度 POC 周围' }),
    extendBars: number('向右延伸（根）', 20, 0, 80),
  },
}

type Schema = typeof orderFlowFields
export type OrderFlowGroup = keyof Schema
export function isVolumeProfileGroup(group: OrderFlowGroup): group is 'profile' | 'candleProfile' | 'visibleProfile' {
  return group === 'profile' || group === 'candleProfile' || group === 'visibleProfile'
}
type Field = { [G in OrderFlowGroup]: Schema[G][keyof Schema[G]] }[OrderFlowGroup]
type GroupValues<G extends OrderFlowGroup> = {
  [K in keyof Schema[G]]: Schema[G][K] extends { fallback: infer T } ? T : never
}
export type OrderFlowPreferences = { [G in OrderFlowGroup]?: Partial<GroupValues<G>> }

export const bubbleThresholdFields = {
  notional: ['minNotional', 'maxNotional'], quantity: ['minQuantity', 'maxQuantity'],
  contracts: ['minContracts', 'maxContracts'], lots: ['minLots', 'maxLots'],
} as const

export function bigTradeThreshold(settings: GroupValues<'bubbles'>, minimumNotional: number): BigTradeThreshold {
  const unit = settings.thresholdUnit
  const [min, max] = bubbleThresholdFields[unit]
  return { unit, minimum: unit === 'notional' ? minimumNotional : settings[min], maximum: settings[max] }
}

export function bubblePreferenceDefaults(calcParams: unknown[], styles: unknown) {
  const { buy, sell } = bigTradeColors(styles)
  return {
    mode: bigTradeMode(styles),
    minNotional: typeof calcParams[0] === 'number' ? calcParams[0] : DEFAULT_BIG_TRADE_NOTIONAL,
    buyFillColor: buy.fill, sellFillColor: sell.fill,
    buyOutlineColor: buy.outline, sellOutlineColor: sell.outline,
  }
}

export function withoutBubbleDefaults(preferences: OrderFlowPreferences | undefined): OrderFlowPreferences | undefined {
  if (!preferences?.bubbles) return preferences
  const { bubbles, ...other } = preferences
  const defaults = bubblePreferenceDefaults([], undefined)
  const appearance = Object.fromEntries(Object.entries(bubbles).filter(([key]) => !Object.hasOwn(defaults, key)))
  if (Object.keys(appearance).length) return { ...other, bubbles: appearance }
  return Object.keys(other).length ? other : undefined
}

export function orderFlowSettings<G extends OrderFlowGroup>(group: G, preferences?: OrderFlowPreferences): GroupValues<G> {
  const defaults = Object.fromEntries(orderFlowFieldEntries(group).map(([key, field]) => [key, field.fallback]))
  if (group === 'candleProfile') {
    for (const field of volumeProfileColorFields) {
      defaults[field] = preferences?.profile?.[field] ?? defaults[field]
    }
  }
  if (group === 'bubbles' && preferences?.bubbles?.maxRadius === undefined) {
    defaults.maxRadius = Math.max(orderFlowFields.bubbles.maxRadius.fallback, preferences?.bubbles?.minRadius ?? 0)
  }
  const settings: Record<string, unknown> = { ...defaults, ...preferences?.[group] }
  if (isVolumeProfileGroup(group)) {
    const { profile, candleProfile, visibleProfile } = preferences ?? {}
    settings.valueArea = profile?.valueArea ?? candleProfile?.valueArea ?? visibleProfile?.valueArea ?? profilePriceFields.valueArea.fallback
  }
  return settings as GroupValues<G>
}

export function orderFlowFieldEntries(group: OrderFlowGroup): [string, Field][] {
  return Object.entries(orderFlowFields[group])
}

function record(value: unknown, path: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${path} 格式无效`)
  return value as Record<string, unknown>
}

export function validateOrderFlowPreferences(value: unknown, previous?: OrderFlowPreferences): OrderFlowPreferences {
  const result = { ...previous }
  for (const [group, patch] of Object.entries(record(value, 'orderFlow'))) {
    if (!Object.hasOwn(orderFlowFields, group)) throw new Error(`orderFlow.${group} 未知`)
    const key = group as OrderFlowGroup
    const fields: Record<string, Field> = orderFlowFields[key]
    const next: Record<string, unknown> = { ...result[key] }
    for (const [name, input] of Object.entries(record(patch, `orderFlow.${group}`))) {
      // Validate retired selectors before discarding them from local and archived settings.
      if (key === 'ivb' && name === 'model') {
        if (input !== 'classic' && input !== 'edge' && input !== 'locations') throw new Error('orderFlow.ivb.model 无效')
        continue
      }
      if (key === 'profile' && name === 'rowSizePercent') {
        // Validate older archives before discarding their retired row size.
        if (typeof input !== 'number' || !Number.isFinite(input) || input < 0.000001 || input > 100) {
          throw new Error('档宽比例（%） 无效（orderFlow.profile.rowSizePercent）')
        }
        continue
      }
      const field = Object.hasOwn(fields, name) ? fields[name] : undefined
      if (!field) throw new Error(`orderFlow.${group}.${name} 未知`)
      const valid = field.kind === 'number'
        ? typeof input === 'number' && Number.isFinite(input) && input >= field.min && input <= field.max && (field.step !== 1 || Number.isInteger(input))
        : field.kind === 'boolean' ? typeof input === 'boolean'
          : field.kind === 'color' ? isChartColor(input) : typeof input === 'string' && Object.hasOwn(field.options, input)
      if (!valid) throw new Error(`${field.label} 无效（orderFlow.${group}.${name}）`)
      next[name] = input
    }
    if (key === 'profile' && !Object.keys(next).length) continue
    Object.assign(result, { [key]: next })
  }
  const footprint = orderFlowSettings('footprint', result)
  if (footprint.maxNotional > 0 && footprint.maxNotional < footprint.minNotional) throw new Error('最高成交额低于最低成交额（orderFlow.footprint.maxNotional）')
  const bubbles = orderFlowSettings('bubbles', result)
  if (bubbles.minRadius > bubbles.maxRadius) throw new Error('最大半径低于最小半径（orderFlow.bubbles.maxRadius）')
  for (const unit of ['quantity', 'contracts', 'lots'] as const) {
    const [min, max] = bubbleThresholdFields[unit]
    if (bubbles[max] > 0 && bubbles[max] < bubbles[min]) {
      throw new Error(`${orderFlowFields.bubbles[max].label}低于下限（orderFlow.bubbles.${max}）`)
    }
  }
  return result
}
