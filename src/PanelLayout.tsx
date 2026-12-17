import { useEffect, useRef, useState, type ReactNode } from 'react'

const minLeft = 186
const minRight = 320
const minReader = 400
const storageKey = 'ask-code.panel-widths'
type Widths = { left?: number; right?: number }

function readWidths(): Widths {
  try {
    const sizes = JSON.parse(localStorage.getItem(storageKey) ?? '{}')
    return {
      left: Number.isFinite(sizes.left) ? sizes.left : undefined,
      right: Number.isFinite(sizes.right) ? sizes.right : undefined,
    }
  } catch {
    return {}
  }
}

const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, Math.round(n)))

function Divider({
  side,
  size,
  max,
  resize,
}: {
  side: 'left' | 'right'
  size: number
  max: number
  resize: (size: number) => void
}) {
  const left = side === 'left'
  const min = left ? minLeft : minRight
  const direction = left ? 1 : -1
  const drag = useRef<{ id: number; x: number; initial: number } | null>(null)
  const label = left ? '탐색기 너비 조절' : '대화 패널 너비 조절'
  return (
    <div
      className={'divider ' + side}
      style={{ [side]: size }}
      role="separator"
      aria-orientation="vertical"
      aria-controls={left ? 'explorer' : 'chat'}
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={size}
      aria-valuetext={size + 'px'}
      title={label}
      tabIndex={0}
      onPointerDown={(e) => {
        if (e.button !== 0 || drag.current) return
        e.currentTarget.setPointerCapture(e.pointerId)
        drag.current = { id: e.pointerId, x: e.clientX, initial: size }
      }}
      onPointerMove={(e) => {
        const start = drag.current
        if (start?.id === e.pointerId)
          resize(clamp(start.initial + direction * (e.clientX - start.x), min, max))
      }}
      onLostPointerCapture={() => {
        drag.current = null
      }}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 50 : 10
        if (e.key === 'Home') resize(min)
        else if (e.key === 'End') resize(max)
        else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight')
          resize(clamp(size + direction * (e.key === 'ArrowRight' ? step : -step), min, max))
        else return
        e.preventDefault()
      }}
    />
  )
}

// Resizing only updates the grid, leaving the editor and conversation mounted.
export function PanelLayout({
  leftOpen,
  rightOpen,
  children,
}: {
  leftOpen: boolean
  rightOpen: boolean
  children: ReactNode
}) {
  const [width, setWidth] = useState(window.innerWidth)
  const [preferred, setPreferred] = useState(readWidths)
  useEffect(() => {
    const sync = () => setWidth(window.innerWidth)
    window.addEventListener('resize', sync)
    return () => window.removeEventListener('resize', sync)
  }, [])
  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        localStorage.setItem(storageKey, JSON.stringify(preferred))
      } catch {
        // Continue resizing even when webview storage is unavailable.
      }
    }, 150)
    return () => window.clearTimeout(timer)
  }, [preferred])

  const space = width - minReader
  const left = leftOpen
    ? clamp(
        preferred.left ?? clamp(width * 0.17, minLeft, 310),
        minLeft,
        space - (rightOpen ? minRight : 0),
      )
    : 0
  const right = rightOpen
    ? clamp(preferred.right ?? clamp(width * 0.3, minRight, 545), minRight, space - left)
    : 0
  return (
    <main className="workspace" style={{ gridTemplateColumns: `${left}px minmax(0, 1fr) ${right}px` }}>
      {children}
      {leftOpen && (
        <Divider
          side="left"
          size={left}
          max={space - right}
          resize={(value) => setPreferred({ left: value, right: right || preferred.right })}
        />
      )}
      {rightOpen && (
        <Divider
          side="right"
          size={right}
          max={space - left}
          resize={(value) => setPreferred({ left: left || preferred.left, right: value })}
        />
      )}
    </main>
  )
}
