import { useEffect, useRef, useState } from 'react'
import type { Period } from '@klinecharts/pro'
import { chartPeriodLabel, CTRADER_PERIODS } from './chart-config'
import { readPinnedPeriods, savePinnedPeriods } from './period-preferences'

interface PeriodSelectorProps {
  value: string
  onChange: (period: string) => void
  allowPinning?: boolean
  periods?: readonly Period[]
}

export function PeriodSelector({ value, onChange, allowPinning = true, periods = CTRADER_PERIODS }: PeriodSelectorProps) {
  const [pinned, setPinned] = useState(readPinnedPeriods)
  const [open, setOpen] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{ id: number; x: number; y: number; scrollLeft: number } | null>(null)
  const draggedRef = useRef(false)

  useEffect(() => {
    if (!open) return
    menuRef.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]:not(.period-pin)')?.focus()
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !containerRef.current?.contains(event.target)) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false)
        triggerRef.current?.focus()
      }
    }
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', dismiss)
      document.removeEventListener('keydown', escape)
    }
  }, [open])

  function togglePin(text: string): void {
    const next = pinned.includes(text) ? pinned.filter(period => period !== text) : [...pinned, text]
    setPinned(next)
    try {
      savePinnedPeriods(next)
    } catch {
      // Pinning still works for this visit without storage.
    }
  }

  return (
    <div className="period-controls" ref={containerRef}>
      <div
        className="pinned-periods"
        role="group"
        aria-label="快捷周期"
        onPointerDown={(event) => {
          draggedRef.current = false
          if (event.pointerType === 'mouse') return
          dragRef.current = { id: event.pointerId, x: event.clientX, y: event.clientY, scrollLeft: event.currentTarget.scrollLeft }
        }}
        onPointerMove={(event) => {
          const drag = dragRef.current
          if (drag === null || drag.id !== event.pointerId) return
          const distance = event.clientX - drag.x
          if (!draggedRef.current && Math.abs(distance) > 5 && Math.abs(distance) > Math.abs(event.clientY - drag.y)) {
            draggedRef.current = true
            event.currentTarget.setPointerCapture(event.pointerId)
          }
          if (draggedRef.current) event.currentTarget.scrollLeft = drag.scrollLeft - distance
        }}
        onPointerUp={() => { dragRef.current = null }}
        onPointerCancel={() => {
          dragRef.current = null
          draggedRef.current = false
        }}
        onClickCapture={(event) => {
          if (draggedRef.current && event.detail > 0) {
            event.preventDefault()
            event.stopPropagation()
          }
          draggedRef.current = false
        }}
      >
        {periods.filter(period => pinned.includes(period.text)).map(({ text }) => (
          <button
            aria-label={`快捷周期 ${chartPeriodLabel(text)}`}
            aria-pressed={value === text}
            key={text}
            onClick={() => onChange(text)}
            type="button"
          >{chartPeriodLabel(text)}</button>
        ))}
      </div>
      <button
        aria-label="图表周期"
        aria-expanded={open}
        aria-haspopup="dialog"
        className="period-dropdown-trigger"
        onClick={() => setOpen((current) => !current)}
        ref={triggerRef}
        type="button"
      >{chartPeriodLabel(value)}<span aria-hidden="true">▾</span></button>
      {open && (
        <div aria-label="选择图表周期" className="period-dropdown" ref={menuRef} role="dialog">
          {allowPinning && <p>选择周期 · ★ 固定到快捷栏</p>}
          <div className="period-options">
            {periods.map(({ text }) => (
              <div className="period-option" key={text}>
                <button
                  aria-label={`选择周期 ${chartPeriodLabel(text)}`}
                  aria-pressed={value === text}
                  onClick={() => {
                    onChange(text)
                    setOpen(false)
                    triggerRef.current?.focus()
                  }}
                  type="button"
                >{chartPeriodLabel(text)}</button>
                {allowPinning && <button
                  aria-label={`${pinned.includes(text) ? '取消固定' : '固定'}周期 ${chartPeriodLabel(text)}`}
                  aria-pressed={pinned.includes(text)}
                  className="period-pin"
                  onClick={() => togglePin(text)}
                  type="button"
                >{pinned.includes(text) ? '★' : '☆'}</button>}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
