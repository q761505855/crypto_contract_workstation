import { ChartColorField } from './ChartColorField'
import type { TradeMarkerStyle } from './trade-overlay-preferences'

const colors = [
  ['entryColor', '成交编号与持平金额颜色'],
  ['profitColor', '盈利金额颜色'],
  ['lossColor', '亏损金额颜色'],
] as const

const toggles = [
  ['showNumber', '显示成交编号'],
  ['showAmount', '显示盈亏金额'],
] as const

export function TradeMarkerStyleFields({ style, onChange }: {
  style: TradeMarkerStyle
  onChange(style: TradeMarkerStyle): void
}) {
  return <details className="trade-marker-style-settings">
    <summary>交易标记样式</summary>
    <div className="chart-price-settings">
      {colors.map(([key, label]) => (
        <ChartColorField key={key} className="chart-candle-color-setting" label={label} value={style[key]}
          onChange={value => onChange({ ...style, [key]: value })} />
      ))}
      <label className="chart-candle-transparency-setting">
        <span>箭头透明度</span>
        <input type="range" min="0" max="100" value={style.transparency} aria-valuetext={`${style.transparency}%`}
          onChange={event => onChange({ ...style, transparency: event.currentTarget.valueAsNumber })} />
        <span className="chart-candle-transparency-value" aria-hidden="true">{style.transparency}%</span>
      </label>
      {toggles.map(([key, label]) => (
        <button key={key} type="button" className="chart-hover-details-setting" role="switch" aria-checked={style[key]}
          onClick={() => onChange({ ...style, [key]: !style[key] })}>
          <span>{label}</span>
          <span className={`klinecharts-pro-switch ${style[key] ? 'turn-on' : 'turn-off'}`} aria-hidden="true">
            <span className="thumb" />
          </span>
        </button>
      ))}
    </div>
  </details>
}
