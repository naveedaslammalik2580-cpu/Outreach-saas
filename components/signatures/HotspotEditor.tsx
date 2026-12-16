'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { HOTSPOT_KINDS, hotspotAltLabel, type Hotspot, type HotspotKind } from '@/lib/templates/signatureValidation'

/**
 * Manual hotspot editor for Phase A. The user draws rectangles over the banner
 * to mark exactly the areas that should become clickable. Auto-detection is
 * Phase B; nothing here calls it, and none of these hotspots are "confirmed"
 * on the server side unless the user submits them.
 *
 * All rectangles are stored in ORIGINAL image pixel coordinates, so a change
 * of preview size doesn't shift them. Client-side snapping (integer pixels,
 * min 8x8, contained in the image) is a UX aid; the slicer validates all of
 * this again on the server.
 */
type Props = {
  imageSrc: string
  originalWidth: number
  originalHeight: number
  hotspots: Hotspot[]
  onChange: (hotspots: Hotspot[]) => void
  /** Reason strings shown under the editor. Includes both live UI issues
   * (overlaps, links missing) and server-returned warnings from the preview
   * endpoint. */
  warnings: string[]
}

type DragState =
  | { type: 'draw'; startX: number; startY: number; id: string }
  | { type: 'move'; id: string; offsetX: number; offsetY: number }
  | { type: 'resize'; id: string; corner: 'nw' | 'ne' | 'sw' | 'se'; anchorX: number; anchorY: number }
  | null

const HANDLE = 10 // px in preview space

function clampRect(x: number, y: number, w: number, h: number, W: number, H: number): { x: number; y: number; w: number; h: number } {
  const nx = Math.max(0, Math.min(W - 8, Math.round(x)))
  const ny = Math.max(0, Math.min(H - 8, Math.round(y)))
  const nw = Math.max(8, Math.min(W - nx, Math.round(w)))
  const nh = Math.max(8, Math.min(H - ny, Math.round(h)))
  return { x: nx, y: ny, w: nw, h: nh }
}

function rectsOverlap(a: Hotspot, b: Hotspot): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
}

function nextKind(existing: Hotspot[]): HotspotKind {
  const used = new Set(existing.map(h => h.kind))
  return HOTSPOT_KINDS.find(k => !used.has(k)) ?? 'logo'
}

export function HotspotEditor({ imageSrc, originalWidth, originalHeight, hotspots, onChange, warnings }: Props) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [containerWidth, setContainerWidth] = useState(0)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [drawMode, setDrawMode] = useState(false)
  const [drag, setDrag] = useState<DragState>(null)

  useEffect(() => {
    if (!containerRef.current) return
    const observer = new ResizeObserver(entries => {
      const width = entries[0]?.contentRect.width
      if (width) setContainerWidth(width)
    })
    observer.observe(containerRef.current)
    return () => observer.disconnect()
  }, [])

  const scale = containerWidth && originalWidth ? containerWidth / originalWidth : 1
  const previewHeight = Math.round(originalHeight * scale)

  // Map preview-pixel coords back to original-pixel coords.
  const toOriginal = useCallback((clientX: number, clientY: number) => {
    const rect = containerRef.current?.getBoundingClientRect()
    if (!rect) return { x: 0, y: 0 }
    return {
      x: Math.round((clientX - rect.left) / Math.max(scale, 0.0001)),
      y: Math.round((clientY - rect.top) / Math.max(scale, 0.0001)),
    }
  }, [scale])

  const overlapIds = useMemo(() => {
    const ids = new Set<string>()
    for (let i = 0; i < hotspots.length; i++) {
      for (let j = i + 1; j < hotspots.length; j++) {
        if (rectsOverlap(hotspots[i]!, hotspots[j]!)) {
          ids.add(hotspots[i]!.id); ids.add(hotspots[j]!.id)
        }
      }
    }
    return ids
  }, [hotspots])

  function updateHotspot(id: string, patch: Partial<Hotspot>) {
    onChange(hotspots.map(h => h.id === id ? { ...h, ...patch } : h))
  }
  function removeHotspot(id: string) {
    onChange(hotspots.filter(h => h.id !== id))
    if (selectedId === id) setSelectedId(null)
  }

  function onMouseDownContainer(event: React.MouseEvent) {
    if (!drawMode) return
    if (hotspots.length >= 7) return
    const point = toOriginal(event.clientX, event.clientY)
    const id = 'h_' + Math.random().toString(36).slice(2, 10)
    const kind = nextKind(hotspots)
    const rect = clampRect(point.x, point.y, 16, 16, originalWidth, originalHeight)
    onChange([...hotspots, { id, kind, source: 'manual', ...rect }])
    setSelectedId(id)
    setDrag({ type: 'draw', startX: point.x, startY: point.y, id })
  }

  function onMouseMoveContainer(event: React.MouseEvent) {
    if (!drag) return
    const point = toOriginal(event.clientX, event.clientY)
    if (drag.type === 'draw') {
      const x = Math.min(drag.startX, point.x)
      const y = Math.min(drag.startY, point.y)
      const w = Math.abs(point.x - drag.startX) || 16
      const h = Math.abs(point.y - drag.startY) || 16
      const rect = clampRect(x, y, w, h, originalWidth, originalHeight)
      updateHotspot(drag.id, rect)
    } else if (drag.type === 'move') {
      const target = hotspots.find(h => h.id === drag.id)
      if (!target) return
      const rect = clampRect(point.x - drag.offsetX, point.y - drag.offsetY, target.w, target.h, originalWidth, originalHeight)
      updateHotspot(drag.id, rect)
    } else if (drag.type === 'resize') {
      const x = Math.min(drag.anchorX, point.x)
      const y = Math.min(drag.anchorY, point.y)
      const w = Math.abs(point.x - drag.anchorX)
      const h = Math.abs(point.y - drag.anchorY)
      const rect = clampRect(x, y, w, h, originalWidth, originalHeight)
      updateHotspot(drag.id, rect)
    }
  }

  function onMouseUp() {
    setDrag(null)
    setDrawMode(false)
  }

  useEffect(() => {
    if (!drag) return
    const up = () => setDrag(null)
    window.addEventListener('mouseup', up)
    return () => window.removeEventListener('mouseup', up)
  }, [drag])

  function onKeyDown(event: React.KeyboardEvent, h: Hotspot) {
    // Keyboard-only nudge: arrow keys move by 1px, shift-arrows resize.
    const step = event.shiftKey ? 8 : 1
    let patch: Partial<Hotspot> | null = null
    if (event.key === 'ArrowLeft') patch = event.altKey ? { w: Math.max(8, h.w - step) } : { x: Math.max(0, h.x - step) }
    else if (event.key === 'ArrowRight') patch = event.altKey ? { w: Math.min(originalWidth - h.x, h.w + step) } : { x: Math.min(originalWidth - h.w, h.x + step) }
    else if (event.key === 'ArrowUp') patch = event.altKey ? { h: Math.max(8, h.h - step) } : { y: Math.max(0, h.y - step) }
    else if (event.key === 'ArrowDown') patch = event.altKey ? { h: Math.min(originalHeight - h.y, h.h + step) } : { y: Math.min(originalHeight - h.h, h.y + step) }
    else if (event.key === 'Delete' || event.key === 'Backspace') { removeHotspot(h.id); event.preventDefault(); return }
    else return
    updateHotspot(h.id, patch)
    event.preventDefault()
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <div className="text-xs text-muted">
          {hotspots.length === 0
            ? 'No clickable areas yet. Click "Add clickable area", then draw a box over an icon or the logo.'
            : `${hotspots.length} clickable area${hotspots.length === 1 ? '' : 's'}`}
        </div>
        <Button type="button" size="sm" variant={drawMode ? 'primary' : 'secondary'} onClick={() => setDrawMode(m => !m)} disabled={hotspots.length >= 7}>
          {drawMode ? 'Drawing… click on the banner' : 'Add clickable area'}
        </Button>
      </div>

      <div
        ref={containerRef}
        role="application"
        aria-label="Signature hotspot editor"
        className="relative border border-border bg-bg3 select-none touch-none"
        style={{ height: previewHeight || 'auto', cursor: drawMode ? 'crosshair' : 'default' }}
        onMouseDown={onMouseDownContainer}
        onMouseMove={onMouseMoveContainer}
        onMouseUp={onMouseUp}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={imageSrc} alt="" draggable={false} className="absolute inset-0 w-full h-full pointer-events-none" />
        {hotspots.map(h => {
          const isSelected = selectedId === h.id
          const isOverlap = overlapIds.has(h.id)
          const px = h.x * scale, py = h.y * scale, pw = h.w * scale, ph = h.h * scale
          return (
            <div key={h.id}
              role="button"
              tabIndex={0}
              aria-label={`${hotspotAltLabel(h.kind)} hotspot`}
              onKeyDown={e => onKeyDown(e, h)}
              onMouseDown={e => {
                e.stopPropagation()
                setSelectedId(h.id)
                const point = toOriginal(e.clientX, e.clientY)
                setDrag({ type: 'move', id: h.id, offsetX: point.x - h.x, offsetY: point.y - h.y })
              }}
              className="absolute cursor-move"
              style={{
                left: px, top: py, width: pw, height: ph,
                outline: `2px solid ${isOverlap ? '#dc2626' : isSelected ? '#2563eb' : '#0ea5e9'}`,
                background: isSelected ? 'rgba(37,99,235,0.15)' : 'rgba(14,165,233,0.08)',
              }}
            >
              <span className="absolute -top-5 left-0 text-[10px] font-semibold uppercase tracking-wide px-1 rounded"
                style={{ background: '#111', color: '#fff' }}>
                {hotspotAltLabel(h.kind)}
              </span>
              {isSelected && (['nw', 'ne', 'sw', 'se'] as const).map(corner => {
                const cx = corner.includes('w') ? -HANDLE / 2 : pw - HANDLE / 2
                const cy = corner.includes('n') ? -HANDLE / 2 : ph - HANDLE / 2
                return <div key={corner}
                  onMouseDown={e => {
                    e.stopPropagation()
                    const anchorX = corner.includes('w') ? h.x + h.w : h.x
                    const anchorY = corner.includes('n') ? h.y + h.h : h.y
                    setDrag({ type: 'resize', id: h.id, corner, anchorX, anchorY })
                  }}
                  className="absolute bg-white border border-blue-600"
                  style={{ left: cx, top: cy, width: HANDLE, height: HANDLE, cursor: `${corner}-resize` }}
                />
              })}
            </div>
          )
        })}
      </div>

      {hotspots.length > 0 && (
        <ul className="space-y-2 text-sm">
          {hotspots.map(h => (
            <li key={h.id} className="flex flex-wrap items-center gap-2 rounded border border-border bg-bg2 p-2">
              <select value={h.kind}
                onChange={e => {
                  const nextKindValue = e.target.value as HotspotKind
                  if (hotspots.some(other => other.id !== h.id && other.kind === nextKindValue)) return
                  updateHotspot(h.id, { kind: nextKindValue })
                }}
                className="text-sm border rounded px-2 py-1 bg-bg1 text-ink">
                {HOTSPOT_KINDS.map(kind => (
                  <option key={kind} value={kind} disabled={hotspots.some(o => o.id !== h.id && o.kind === kind)}>
                    {hotspotAltLabel(kind)}
                  </option>
                ))}
              </select>
              <span className="text-xs text-muted">{h.w}×{h.h} at ({h.x}, {h.y})</span>
              <Button type="button" size="sm" variant="ghost" onClick={() => removeHotspot(h.id)}>Remove</Button>
            </li>
          ))}
        </ul>
      )}

      {warnings.length > 0 && (
        <ul role="alert" className="text-xs text-warning space-y-1">
          {warnings.map((warning, i) => <li key={i}>• {warning}</li>)}
        </ul>
      )}
    </div>
  )
}
