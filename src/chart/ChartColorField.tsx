import { createChartColorPicker } from '@klinecharts/pro'
import { useLayoutEffect, useRef } from 'react'

export function ChartColorField({ className, label, value, onChange }: {
  className: string
  label: string
  value: string
  onChange(value: string): void
}) {
  const host = useRef<HTMLDivElement>(null)
  const picker = useRef<ReturnType<typeof createChartColorPicker> | null>(null)
  const latest = useRef({ value, onChange })
  latest.current = { value, onChange }

  useLayoutEffect(() => {
    const control = createChartColorPicker(label, latest.current.value, color => latest.current.onChange(color))
    host.current?.append(control)
    picker.current = control
    return () => {
      control.remove()
      picker.current = null
    }
  }, [label])

  useLayoutEffect(() => {
    if (picker.current) picker.current.value = value
  }, [value])

  return <div className={className}>
    <span>{label}</span>
    <div ref={host} />
  </div>
}
