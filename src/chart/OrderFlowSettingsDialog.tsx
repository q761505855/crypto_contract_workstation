import { useId, useState, type FormEvent } from 'react'
import { WorkspaceDialog } from '../components/WorkspaceDialog'
import { VWAP, bubbleThresholdFields, isVolumeProfileGroup, orderFlowFieldEntries, orderFlowFields, orderFlowSettings, ivbTitle, rangeEffortTitle, validateOrderFlowPreferences, volumeProfileColorFields, vwapBands, type OrderFlowGroup, type OrderFlowPreferences } from './order-flow-preferences'
import { VOLUME_PROFILE_ROW_SIZE_PERCENT, volumeProfileDisplayType, type BigTradeThresholdUnit } from './order-flow'
import { candleProfileTitle, cvdTitle, footprintTitle, visibleProfileTitle } from './order-flow-indicators'
import { bigTradesTitle } from './order-flow-renderers'
import { ChartColorField } from './ChartColorField'
import './order-flow-settings.css'

const titles: Record<OrderFlowGroup, string> = {
  footprint: footprintTitle, bubbles: bigTradesTitle, cvd: cvdTitle, profile: '框选成交分布（Profile）',
  visibleProfile: visibleProfileTitle, candleProfile: candleProfileTitle, ivb: ivbTitle, effort: rangeEffortTitle, vwap: VWAP,
}

type Draft = Record<string, string | number | boolean>
type SettingsSection<G extends OrderFlowGroup> = {
  title: string
  open?: boolean
  fields: readonly (keyof (typeof orderFlowFields)[G])[]
}

const thresholdFields = Object.values(bubbleThresholdFields).flat()
const profileSections = [
  { title: '关键价位', fields: ['showPoc', 'showValueArea', 'valueArea', 'showLabels'] },
  { title: '配色', fields: volumeProfileColorFields },
] as const
const sections = {
  bubbles: [
    { title: '成交筛选', open: true, fields: ['mode', 'thresholdUnit', ...thresholdFields, 'maxBubbles'] },
    { title: '气泡样式', open: true, fields: ['marker', 'hollow', 'showText', 'sizeByVolume', 'opacityByVolume', 'minRadius', 'maxRadius', 'fixedRadius'] },
    { title: '配色', fields: ['buyFillColor', 'sellFillColor', 'buyOutlineColor', 'sellOutlineColor', 'textColor'] },
  ],
  footprint: [
    { title: '显示内容', open: true, fields: ['showText', 'type', 'plotType', 'layout', 'shading', 'fontSize'] },
    { title: '价位分组与筛选', fields: ['input', 'grouping', 'targetRows', 'ticksPerRow', 'columnWidth', 'minNotional', 'maxNotional'] },
    { title: 'POC 与失衡', fields: ['showPoc', 'showImbalance', 'imbalanceRatio'] },
    { title: '配色', fields: ['bidColor', 'askColor', 'textColor', 'pocColor', 'imbalanceColor'] },
  ],
  profile: [
    { title: '分布显示', open: true, fields: ['type', 'showDelta', 'width', 'showValues'] },
    ...profileSections,
  ],
  candleProfile: [
    { title: '分布显示', open: true, fields: ['type', 'showDelta', 'width', 'columnWidth', 'showValues'] },
    { title: '顶部统计', open: true, fields: ['showDeltaPercent', 'showDeltaAmount', 'showTotalVolume'] },
    ...profileSections,
  ],
  visibleProfile: [
    { title: '位置与显示', open: true, fields: ['placement', 'offset', 'width', 'type', 'showDelta', 'showHeaders'] },
    { title: '关键价位', fields: ['showPoc', 'showValueArea', 'valueArea', 'showLabels'] },
    { title: '配色', fields: ['volumeColor', 'valueAreaColor', 'positiveColor', 'negativeColor', 'pocColor', 'levelColor'] },
  ],
  cvd: [
    { title: '累计与显示', open: true, fields: ['reset', 'plot', 'lineWidth', 'showZero'] },
    { title: '配色', fields: ['positiveColor', 'negativeColor', 'zeroColor'] },
  ],
  vwap: [
    { title: '计算与样式', open: true, fields: ['bandMode', 'lineColor', 'lineWidth', 'bandStyle', 'bandWidth'] },
    ...vwapBands.map(({ title, enabled, distance, upColor, downColor }) => ({ title, fields: [enabled, distance, upColor, downColor] })),
  ],
  ivb: [
    { title: '纽约现金时段', open: true, fields: ['rule', 'minutes', 'showLevels', 'showZone'] },
  ],
  effort: [
    { title: '力度区规则', open: true, fields: ['mode', 'percentile', 'bounds', 'extendBars'] },
  ],
} satisfies { [G in OrderFlowGroup]: readonly SettingsSection<G>[] }

const thresholdFieldSet = new Set<string>(thresholdFields)
const effectiveProfileType = (values: Draft) => volumeProfileDisplayType(String(values.type), !!values.showDelta)
const hasVolumeColumn = (values: Draft) => ['volume', 'volumeDelta'].includes(effectiveProfileType(values))
const selectionProfileVisibility = {
  valueArea: (values: Draft) => !!values.showValueArea,
  showLabels: (values: Draft) => !!(values.showPoc || values.showValueArea),
  volumeColor: hasVolumeColumn,
  valueAreaColor: (values: Draft) => !!values.showValueArea && hasVolumeColumn(values),
  bidColor: (values: Draft) => effectiveProfileType(values) !== 'volume',
  askColor: (values: Draft) => effectiveProfileType(values) !== 'volume',
  pocColor: (values: Draft) => !!values.showPoc,
}
const visibility: Record<OrderFlowGroup, Readonly<Record<string, (values: Draft) => boolean>>> = {
  bubbles: {
    fixedRadius: values => !values.sizeByVolume,
    minRadius: values => !!values.sizeByVolume,
    maxRadius: values => !!values.sizeByVolume,
    textColor: values => !!values.showText,
    buyFillColor: values => !values.hollow,
    sellFillColor: values => !values.hollow,
  },
  footprint: {
    type: values => !!values.showText || values.plotType === 'matchText',
    targetRows: values => values.grouping === 'auto',
    ticksPerRow: values => values.grouping === 'manual',
    fontSize: values => !!values.showText,
    textColor: values => !!values.showText,
    pocColor: values => !!values.showPoc,
    imbalanceRatio: values => !!values.showImbalance,
    imbalanceColor: values => !!values.showImbalance,
  },
  profile: selectionProfileVisibility,
  candleProfile: { ...selectionProfileVisibility, valueAreaColor: values => !!values.showValueArea },
  visibleProfile: {
    volumeColor: hasVolumeColumn,
    valueAreaColor: values => !!values.showValueArea && hasVolumeColumn(values),
    positiveColor: values => effectiveProfileType(values) !== 'volume',
    negativeColor: values => effectiveProfileType(values) !== 'volume',
    valueArea: values => !!values.showValueArea,
    showLabels: values => !!(values.showPoc || values.showValueArea),
    pocColor: values => !!values.showPoc,
    levelColor: values => !!values.showValueArea,
  },
  cvd: {
    lineWidth: values => values.plot === 'line',
    zeroColor: values => !!values.showZero,
  },
  vwap: {},
  ivb: {},
  effort: {},
}

export function OrderFlowSettingsDialog({ group, preferences, cme = false, nt8 = false, onClose, onSave }: {
  group: OrderFlowGroup
  preferences?: OrderFlowPreferences
  cme?: boolean
  nt8?: boolean
  onClose(): void
  onSave(preferences: OrderFlowPreferences): void
}) {
  const formId = useId()
  const isProfile = isVolumeProfileGroup(group)
  const groupSections: readonly { title: string; open?: boolean; fields: readonly string[] }[] = sections[group]
  const [expanded, setExpanded] = useState(() => Object.fromEntries(groupSections.map(section => [section.title, !!section.open])))
  const [values, setValues] = useState<Draft>(() => ({ ...orderFlowSettings(group, preferences) }))
  const [error, setError] = useState<{ message: string; field?: string }>()
  const fields = Object.fromEntries(orderFlowFieldEntries(group))
  const unit = values.thresholdUnit as BigTradeThresholdUnit
  const activeThresholdFields: readonly string[] | undefined = group === 'bubbles' ? bubbleThresholdFields[unit] : undefined

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    try {
      const patch = { ...values }
      if (group === 'candleProfile') {
        const palette = orderFlowSettings('candleProfile', preferences)
        for (const color of volumeProfileColorFields) {
          if (preferences?.candleProfile?.[color] === undefined && patch[color] === palette[color]) delete patch[color]
        }
      }
      const updates = { [group]: patch }
      if (isProfile) {
        delete patch.rows
        if (group !== 'profile') {
          if (patch.valueArea !== orderFlowSettings('profile', preferences).valueArea) {
            updates.profile = { valueArea: patch.valueArea }
          }
          delete patch.valueArea
        }
      }
      const next = validateOrderFlowPreferences(updates, preferences)
      onSave(next)
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : String(failure)
      const field = message.match(/orderFlow\.\w+\.(\w+)/)?.[1]
      const section = groupSections.find(section => field && section.fields.includes(field))
      if (section) setExpanded(current => ({ ...current, [section.title]: true }))
      setError({ message: message.replace(/（orderFlow\.[\w.]+）$/, ''), field })
    }
  }

  function renderField(key: string) {
    const field = fields[key]
    const matchesThreshold = !activeThresholdFields || !thresholdFieldSet.has(key) || activeThresholdFields.includes(key)
    const band = group === 'vwap' ? vwapBands.find(({ distance, upColor, downColor }) => key === distance || key === upColor || key === downColor) : undefined
    if (key !== error?.field && (!matchesThreshold || visibility[group][key]?.(values) === false || (band && !values[band.enabled]))) return null
    const label = key === band?.distance ? `轨道距离（${values.bandMode === 'percentage' ? '%' : 'σ'}）` : field.label
    const setValue = (value: string | number | boolean) => setValues(current => ({ ...current, [key]: value }))
    const value = values[key]
    const cmeThreshold = (cme || nt8) && key === 'thresholdUnit'
    if (field.kind === 'color') {
      return <ChartColorField key={key} className="order-flow-color-field" label={field.label} value={String(value)} onChange={setValue} />
    }
    return <label key={key} className={field.kind === 'boolean' ? 'order-flow-toggle' : undefined}>
      <span>{label}</span>
      {field.kind === 'select' ? (
        <select aria-label={field.label} value={String(value)} onChange={event => setValue(event.target.value)}>
          {Object.entries(cmeThreshold ? { ...field.options, quantity: cme ? '成交数量（张）' : '成交数量', contracts: 'CME 期货张数（张）' }
            : field.options).map(([option, label]) =>
            <option key={option} value={option} disabled={cmeThreshold && (option === 'notional' || option === 'lots' || (!cme && option === 'contracts'))}>{label}</option>)}
        </select>
      ) : field.kind === 'boolean' ? (
        <input type="checkbox" checked={value === true} onChange={event => setValue(event.target.checked)} />
      ) : (
        <input type="number" min={field.min} max={field.max} step={field.step} aria-invalid={error?.field === key || undefined}
          value={Number.isNaN(value) ? '' : String(value)} onChange={event => setValue(event.target.valueAsNumber)} />
      )}
    </label>
  }

  return <WorkspaceDialog open title={`${titles[group]}设置`} onClose={onClose} className="order-flow-dialog"
    actions={<>
      {error && <p className="order-flow-error" role="alert">{error.message}</p>}
      <div className="order-flow-actions">
        {group === 'vwap' && <button type="button" onClick={() => {
          setValues(orderFlowSettings('vwap'))
          setError(undefined)
        }}>恢复默认</button>}
        <button type="button" onClick={onClose}>取消</button>
        <button type="submit" form={formId}>保存</button></div>
    </>}>
    <form id={formId} className="order-flow-form" noValidate onSubmit={submit}>
      {group === 'profile' && <p className="order-flow-hint">适用于左侧绘图工具创建的成交分布选区。</p>}
      {isProfile && <p className="order-flow-hint">档宽固定为{group === 'candleProfile' ? '本根 K 线高低价差'
        : group === 'visibleProfile' ? '当前可见 K 线高低价差' : '框选区间成交高低价差'}的 {VOLUME_PROFILE_ROW_SIZE_PERCENT}%。三种成交分布共用价值区比例。</p>}
      {group === 'footprint' && <p className="order-flow-hint">放大图表可查看价位数值。缺少历史逐笔时，可从图表工具栏下载。</p>}
      {group === 'vwap' && <p className="order-flow-hint">按逐笔成交量加权，每个 UTC 自然日重新累计。各组上下轨的距离和配色可单独调整。</p>}
      {group === 'ivb' && <p className="order-flow-hint">NQ / MNQ 支持所有时间周期和 40／80 Range，纽约 09:30 起算。Range 等周期自动使用已收的 1 分钟线。
        {values.rule === 'long1R'
          ? '报告使用 30 分钟区间。区间结束后首次触及上沿记为入场，下沿止损，目标为上沿加一个区间宽度。纽约 15:00 或提前收市时结束。按已收柱标记，同柱顺序不明时不判输赢。仅供复盘，不下单。'
          : '首次 5 分钟收盘突破只激活该侧 T1–T3，从下一根柱开始统计到现金收盘。回中线不失效，反向突破不换边。'}
      </p>}
      {group === 'effort' && <p className="order-flow-hint">支持 NT8 和 Databento-CME 的 NQ / MNQ 时间图和 Range 图。至少需要 40 根有逐笔买卖方向的有效历史柱，默认等下一根收柱确认后画在触发柱。{nt8 && '可通过「下载成交数据」补齐历史逐笔。'}</p>}
      {groupSections.map((section, index) => {
        const open = expanded[section.title]
        const bodyId = `${formId}-${index}`
        const band = group === 'vwap' ? vwapBands.find(band => band.title === section.title) : undefined
        return <section className="order-flow-section" key={section.title}>
          <h3><button type="button" aria-expanded={open} aria-controls={bodyId}
            onClick={() => setExpanded(current => ({ ...current, [section.title]: !current[section.title] }))}>
            {section.title}
            {band && <span className="order-flow-section-summary">{values[band.enabled]
              ? `±${values[band.distance] || '—'}${values.bandMode === 'percentage' ? '%' : 'σ'}` : '已关闭'}</span>}
            <span className="order-flow-chevron" aria-hidden="true" />
          </button></h3>
          <div className="order-flow-section-body" id={bodyId} hidden={!open}>
            {open && <>
              <div className="order-flow-fields">{section.fields.map(renderField)}</div>
              {group === 'bubbles' && index === 0 && (cme || unit === 'contracts') && <p className="order-flow-hint">
                {nt8 ? '按 NT8 逐笔成交数量筛选。' : cme ? 'CME 期货张数直接使用 Databento 日档的成交张数。' : '张数筛选适用于 OKX 成交。'}
              </p>}
              {group === 'bubbles' && index === 0 && !cme && !nt8 && unit === 'lots' && <p className="order-flow-hint">手数按当前 cTrader 品种规格换算，ETF 代理成交无法换算为该品种手数。</p>}
            </>}
          </div>
        </section>
      })}
    </form>
  </WorkspaceDialog>
}
