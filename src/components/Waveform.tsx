import { useEffect, useMemo, useRef, useState } from 'react'
import { computePeaks, formatTime, type Peaks } from '../lib/audio'

type Props = {
  buffer: AudioBuffer | null
  selection: [number, number] | null
  onSelectionChange: (sel: [number, number] | null) => void
  playhead: number
  onPlayheadChange: (t: number) => void
  zoom: number // pixels per second
  onZoomChange: (z: number) => void
  // Called when user finishes dragging the selection to a new spot.
  // offsetSec is positive (rightward) or negative (leftward).
  onSelectionMove?: (offsetSec: number) => void
}

const RULER_HEIGHT = 28
// Min zoom is intentionally tiny so a multi-hour file can fit on one screen.
// 0.01 px/s = ~3.6 px per minute; a 10-hour clip fits in ~360 px.
const MIN_ZOOM = 0.01
const MAX_ZOOM = 200000

export function Waveform({
  buffer,
  selection,
  onSelectionChange,
  playhead,
  onPlayheadChange,
  zoom,
  onZoomChange,
  onSelectionMove,
}: Props) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [size, setSize] = useState({ w: 800, h: 320 })
  const [scrollX, setScrollX] = useState(0)
  const [drag, setDrag] = useState<null | { startX: number; startSec: number }>(
      null,
  )
  // When the user grabs an existing selection and drags it, this holds the
  // running offset (in seconds). On mouse-up we call onSelectionMove and let
  // the parent perform the actual cut+paste.
  const [moveDrag, setMoveDrag] = useState<null | {
      startSec: number
      offset: number
  }>(null)

  const duration = buffer?.duration ?? 0
  const totalWidth = Math.max(size.w, Math.ceil(duration * zoom))

  // Resize observer
  useEffect(() => {
    if (!wrapRef.current) return
    const el = wrapRef.current
    const ro = new ResizeObserver(() => {
      setSize({ w: el.clientWidth, h: el.clientHeight })
    })
    ro.observe(el)
    setSize({ w: el.clientWidth, h: el.clientHeight })
    return () => ro.disconnect()
  }, [])

  // Recompute peaks whenever buffer changes. Use a high bucket count so the
  // waveform stays sharp even at deep zoom; we fall back to per-sample drawing
  // for the deepest zoom levels.
  const peaks = useMemo<Peaks | null>(() => {
    if (!buffer) return null
    const buckets = Math.min(400000, Math.max(2000, Math.floor(buffer.length / 8)))
    return computePeaks(buffer, buckets)
  }, [buffer])

  // Draw
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const dpr = window.devicePixelRatio || 1
    canvas.width = size.w * dpr
    canvas.height = size.h * dpr
    canvas.style.width = `${size.w}px`
    canvas.style.height = `${size.h}px`
    const ctx = canvas.getContext('2d')!
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

    // background
    ctx.fillStyle = '#0d0f14'
    ctx.fillRect(0, 0, size.w, size.h)

    // ruler
    drawRuler(ctx, size.w, scrollX, zoom, duration)

    // waveform
    const wfTop = RULER_HEIGHT
    const wfHeight = size.h - RULER_HEIGHT
    if (peaks && buffer) drawWaveform(ctx, peaks, buffer, scrollX, size.w, wfTop, wfHeight, zoom)

    // selection
    if (selection && buffer) {
      const x0 = selection[0] * zoom - scrollX
      const x1 = selection[1] * zoom - scrollX
      // While move-dragging, render the original spot as a faded ghost and
      // draw the destination at the new offset with full color.
      const isMoving = !!moveDrag && moveDrag.offset !== 0
      ctx.fillStyle = isMoving
        ? 'rgba(255, 0, 193, 0.07)'
        : 'rgba(255, 0, 193, 0.18)'
      ctx.fillRect(Math.min(x0, x1), wfTop, Math.abs(x1 - x0), wfHeight)
      ctx.strokeStyle = isMoving
        ? 'rgba(255, 0, 193, 0.4)'
        : 'rgba(255, 0, 193, 0.9)'
      ctx.lineWidth = 1
      if (isMoving) ctx.setLineDash([4, 3])
      ctx.beginPath()
      ctx.moveTo(x0 + 0.5, wfTop)
      ctx.lineTo(x0 + 0.5, size.h)
      ctx.moveTo(x1 + 0.5, wfTop)
      ctx.lineTo(x1 + 0.5, size.h)
      ctx.stroke()
      ctx.setLineDash([])

      if (isMoving) {
        const dx = moveDrag!.offset * zoom
        ctx.fillStyle = 'rgba(120, 220, 140, 0.18)'
        ctx.fillRect(
          Math.min(x0, x1) + dx,
          wfTop,
          Math.abs(x1 - x0),
          wfHeight,
        )
        ctx.strokeStyle = 'rgba(120, 220, 140, 0.95)'
        ctx.beginPath()
        ctx.moveTo(x0 + dx + 0.5, wfTop)
        ctx.lineTo(x0 + dx + 0.5, size.h)
        ctx.moveTo(x1 + dx + 0.5, wfTop)
        ctx.lineTo(x1 + dx + 0.5, size.h)
        ctx.stroke()
      }
    }

    // playhead
    const phx = playhead * zoom - scrollX
    if (phx >= 0 && phx <= size.w) {
      ctx.strokeStyle = '#00FFF9'
      ctx.lineWidth = 1
      ctx.beginPath()
      ctx.moveTo(phx + 0.5, 0)
      ctx.lineTo(phx + 0.5, size.h)
      ctx.stroke()
      // playhead head
      ctx.fillStyle = '#00FFF9'
      ctx.beginPath()
      ctx.moveTo(phx, 0)
      ctx.lineTo(phx + 6, 0)
      ctx.lineTo(phx, 8)
      ctx.lineTo(phx - 6, 0)
      ctx.closePath()
      ctx.fill()
    }
  }, [size, peaks, buffer, scrollX, zoom, selection, playhead, duration, moveDrag])

  // Mouse interaction
  function clientToSec(e: React.MouseEvent) {
    const rect = canvasRef.current!.getBoundingClientRect()
    const x = e.clientX - rect.left + scrollX
    return Math.max(0, Math.min(duration, x / zoom))
  }

  function isInsideSelection(sec: number): boolean {
      if (!selection) return false
      // Don't treat single-pixel-wide hits as "inside" — without this the
      // edges of the selection get hijacked by move-drag instead of resize.
      const margin = 4 / zoom
      return sec > selection[0] + margin && sec < selection[1] - margin
  }

  function onMouseDown(e: React.MouseEvent) {
      if (!buffer) return
      const sec = clientToSec(e)

      // Grab-and-drag the selection if the click lands inside its body.
      if (selection && !e.shiftKey && isInsideSelection(sec)) {
          setMoveDrag({ startSec: sec, offset: 0 })
          return
      }

      if (e.shiftKey && selection) {
          // extend selection from nearest edge
          const [a, b] = selection
          const distA = Math.abs(sec - a)
          const distB = Math.abs(sec - b)
          if (distA < distB) onSelectionChange([sec, b])
          else onSelectionChange([a, sec])
          setDrag({ startX: e.clientX, startSec: sec })
          return
      }
      setDrag({ startX: e.clientX, startSec: sec })
      onSelectionChange(null)
      onPlayheadChange(sec)
  }

  function onMouseMove(e: React.MouseEvent) {
      if (!buffer) return

      if (moveDrag) {
          const sec = clientToSec(e)
          let offset = sec - moveDrag.startSec
          // Clamp so the moved selection stays in [0, duration].
          if (selection) {
              const minOff = -selection[0]
              const maxOff = duration - selection[1]
              offset = Math.max(minOff, Math.min(maxOff, offset))
          }
          setMoveDrag({ ...moveDrag, offset })
          return
      }

      if (!drag) {
          // Just hovering — update cursor based on whether we're over a
          // selection body.
          const canvas = canvasRef.current
          if (canvas) {
              const sec = clientToSec(e)
              canvas.style.cursor = isInsideSelection(sec) ? 'grab' : 'text'
          }
          return
      }

      const sec = clientToSec(e)
      if (Math.abs(e.clientX - drag.startX) < 3) return
      const a = Math.min(drag.startSec, sec)
      const b = Math.max(drag.startSec, sec)
      onSelectionChange([a, b])
  }

  function onMouseUp() {
      if (moveDrag) {
          if (Math.abs(moveDrag.offset) > 0.001 && onSelectionMove) {
              onSelectionMove(moveDrag.offset)
          }
          setMoveDrag(null)
      }
      setDrag(null)
  }

  // Native wheel listener with passive:false so preventDefault() actually
  // suppresses the browser's ⌘+wheel page-zoom and vertical page scroll.
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const handler = (e: WheelEvent) => {
      if (!buffer) return
      // We always want to handle the event ourselves over the waveform.
      e.preventDefault()
      const rect = canvas.getBoundingClientRect()
      const mouseX = e.clientX - rect.left
      if (e.ctrlKey || e.metaKey) {
        const secAtMouse = (mouseX + scrollX) / zoom
        const factor = Math.exp(-e.deltaY * 0.0025)
        const newZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom * factor))
        onZoomChange(newZoom)
        const newScroll = secAtMouse * newZoom - mouseX
        setScrollX(Math.max(0, Math.min(Math.max(0, duration * newZoom - size.w), newScroll)))
      } else {
        // Horizontal scroll: prefer deltaX (trackpad) and fall back to deltaY (vertical wheel).
        const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY
        const newScroll = scrollX + delta
        setScrollX(Math.max(0, Math.min(Math.max(0, totalWidth - size.w), newScroll)))
      }
    }
    canvas.addEventListener('wheel', handler, { passive: false })
    return () => canvas.removeEventListener('wheel', handler)
  }, [buffer, zoom, scrollX, size.w, totalWidth, duration, onZoomChange])

  // Keep playhead in view. setScrollX from inside the effect is intentional
  // — it's a viewport adjustment driven by playhead movement during playback.
  /* eslint-disable react-hooks/set-state-in-effect, react-hooks/exhaustive-deps */
  useEffect(() => {
    if (!buffer) return
    const phx = playhead * zoom - scrollX
    if (phx > size.w - 40) setScrollX(playhead * zoom - size.w * 0.7)
    else if (phx < 0) setScrollX(Math.max(0, playhead * zoom - size.w * 0.1))
  }, [playhead, zoom])
  /* eslint-enable react-hooks/set-state-in-effect, react-hooks/exhaustive-deps */

  return (
    <div className="waveform-wrap" ref={wrapRef}>
      <canvas
        ref={canvasRef}
        style={{ cursor: moveDrag ? 'grabbing' : 'text' }}
        onMouseDown={onMouseDown}
        onMouseMove={onMouseMove}
        onMouseUp={onMouseUp}
        onMouseLeave={onMouseUp}
      />
      {!buffer && (
        <div className="waveform-empty">
          <div className="waveform-empty-title">No audio loaded</div>
          <div className="waveform-empty-hint">Click "Load" to open a file (mp3, wav, m4a, ogg…)</div>
        </div>
      )}
      {buffer && (
        <div className="waveform-status">
          <span>{formatTime(playhead)}</span>
          {selection && (
            <>
              <span className="dim">·</span>
              <span>
                sel {formatTime(selection[0])} → {formatTime(selection[1])} (
                {formatTime(selection[1] - selection[0])})
              </span>
            </>
          )}
          <span className="dim">·</span>
          <span>{formatTime(duration)}</span>
          <span className="dim">·</span>
          <span>{Math.round(zoom)} px/s</span>
        </div>
      )}
    </div>
  )
}

function drawRuler(
  ctx: CanvasRenderingContext2D,
  width: number,
  scrollX: number,
  zoom: number,
  _duration: number,
) {
  ctx.fillStyle = '#15171f'
  ctx.fillRect(0, 0, width, RULER_HEIGHT)
  ctx.strokeStyle = '#262936'
  ctx.beginPath()
  ctx.moveTo(0, RULER_HEIGHT - 0.5)
  ctx.lineTo(width, RULER_HEIGHT - 0.5)
  ctx.stroke()

  // Pick a tick interval that yields ~80px between major ticks
  const target = 80
  const candidates = [
    0.00002, 0.00005, 0.0001, 0.0002, 0.0005, 0.001, 0.002, 0.005, 0.01, 0.025,
    0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 30, 60, 120, 300, 600, 900, 1800, 3600,
    7200, 10800, 21600,
  ]
  let interval = candidates[candidates.length - 1]
  for (const c of candidates) {
    if (c * zoom >= target) {
      interval = c
      break
    }
  }
  const minor = interval / 5

  ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace'
  ctx.fillStyle = '#7e8598'
  ctx.strokeStyle = '#3a3f52'

  const startSec = scrollX / zoom
  const endSec = (scrollX + width) / zoom

  // minor ticks
  ctx.beginPath()
  const firstMinor = Math.floor(startSec / minor) * minor
  for (let t = firstMinor; t <= endSec; t += minor) {
    const x = Math.round(t * zoom - scrollX) + 0.5
    ctx.moveTo(x, RULER_HEIGHT - 4)
    ctx.lineTo(x, RULER_HEIGHT)
  }
  ctx.stroke()

  // major ticks + labels
  ctx.strokeStyle = '#5b6276'
  ctx.beginPath()
  const firstMajor = Math.floor(startSec / interval) * interval
  for (let t = firstMajor; t <= endSec; t += interval) {
    const x = Math.round(t * zoom - scrollX) + 0.5
    ctx.moveTo(x, RULER_HEIGHT - 10)
    ctx.lineTo(x, RULER_HEIGHT)
  }
  ctx.stroke()
  for (let t = firstMajor; t <= endSec; t += interval) {
    const x = Math.round(t * zoom - scrollX)
    ctx.fillText(formatTime(t), x + 4, 12)
  }
}

function drawWaveform(
  ctx: CanvasRenderingContext2D,
  peaks: Peaks,
  buffer: AudioBuffer,
  scrollX: number,
  width: number,
  top: number,
  height: number,
  zoom: number,
) {
  const channels = peaks.length
  const chHeight = height / channels
  const totalSec = buffer.duration
  const bucketCount = peaks[0].min.length
  const secPerBucket = totalSec / bucketCount
  const samplesPerPixel = buffer.sampleRate / zoom
  // When zoomed past ~2 samples/pixel, draw the actual sample line for sample-level accuracy.
  const sampleMode = samplesPerPixel < 2

  for (let c = 0; c < channels; c++) {
    const yMid = top + chHeight * c + chHeight / 2
    const amp = (chHeight / 2) * 0.92

    if (c > 0) {
      ctx.strokeStyle = '#1c1f29'
      ctx.beginPath()
      ctx.moveTo(0, top + chHeight * c + 0.5)
      ctx.lineTo(width, top + chHeight * c + 0.5)
      ctx.stroke()
    }

    ctx.strokeStyle = '#1f2330'
    ctx.beginPath()
    ctx.moveTo(0, yMid + 0.5)
    ctx.lineTo(width, yMid + 0.5)
    ctx.stroke()

    if (sampleMode) {
      // Draw individual samples as a connected polyline. Useful at extreme zoom.
      const data = buffer.getChannelData(c)
      const sr = buffer.sampleRate
      const startSec = scrollX / zoom
      const endSec = (scrollX + width) / zoom
      const i0 = Math.max(0, Math.floor(startSec * sr) - 1)
      const i1 = Math.min(data.length - 1, Math.ceil(endSec * sr) + 1)

      ctx.strokeStyle = '#5fff7a'
      ctx.lineWidth = 1.2
      ctx.beginPath()
      let started = false
      for (let i = i0; i <= i1; i++) {
        const x = (i / sr) * zoom - scrollX
        const y = yMid - data[i] * amp
        if (!started) {
          ctx.moveTo(x, y)
          started = true
        } else {
          ctx.lineTo(x, y)
        }
      }
      ctx.stroke()

      // dots at samples when each sample takes more than ~6px
      if (zoom / sr > 6) {
        ctx.fillStyle = '#9bff8a'
        for (let i = i0; i <= i1; i++) {
          const x = (i / sr) * zoom - scrollX
          const y = yMid - data[i] * amp
          ctx.beginPath()
          ctx.arc(x, y, 2, 0, Math.PI * 2)
          ctx.fill()
        }
      }
      continue
    }

    // Peak mode (default). Draw each pixel column as a 1px-wide rect from
    // peak-max to peak-min — fast, accurate, and doesn't suffer from the
    // path self-intersection artifact that zig-zag fills create.
    ctx.fillStyle = '#02e027'
    for (let x = 0; x < width; x++) {
      const sec = (x + scrollX) / zoom
      if (sec < 0 || sec > totalSec) continue
      const sec2 = (x + 1 + scrollX) / zoom
      const b0 = Math.max(0, Math.min(bucketCount - 1, Math.floor(sec / secPerBucket)))
      const b1 = Math.max(b0, Math.min(bucketCount - 1, Math.floor(sec2 / secPerBucket)))
      let lo = peaks[c].min[b0]
      let hi = peaks[c].max[b0]
      for (let b = b0 + 1; b <= b1; b++) {
        if (peaks[c].min[b] < lo) lo = peaks[c].min[b]
        if (peaks[c].max[b] > hi) hi = peaks[c].max[b]
      }
      const yHi = yMid - hi * amp
      const yLo = yMid - lo * amp
      // Always at least 1px tall so silent passages still show as a thin line.
      ctx.fillRect(x, yHi, 1, Math.max(1, yLo - yHi))
    }

    // Brighter top/bottom edge highlights — drawn as separate strokes so
    // they don't cross through the body.
    ctx.strokeStyle = '#5fff7a'
    ctx.lineWidth = 1
    ctx.beginPath()
    let started = false
    for (let x = 0; x < width; x++) {
      const sec = (x + scrollX) / zoom
      if (sec < 0 || sec > totalSec) continue
      const sec2 = (x + 1 + scrollX) / zoom
      const b0 = Math.max(0, Math.min(bucketCount - 1, Math.floor(sec / secPerBucket)))
      const b1 = Math.max(b0, Math.min(bucketCount - 1, Math.floor(sec2 / secPerBucket)))
      let hi = peaks[c].max[b0]
      for (let b = b0 + 1; b <= b1; b++) if (peaks[c].max[b] > hi) hi = peaks[c].max[b]
      const yHi = yMid - hi * amp
      if (!started) {
        ctx.moveTo(x + 0.5, yHi)
        started = true
      } else {
        ctx.lineTo(x + 0.5, yHi)
      }
    }
    ctx.stroke()
  }
}
