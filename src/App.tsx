import { useCallback, useEffect, useRef, useState } from 'react'
import { Waveform } from './components/Waveform'
import {
  applyFade,
  bufferToMp3Blob,
  bufferToWavBlob,
  decodeFile,
  downloadBlob,
  formatTime,
  getCtx,
  insertBuffer,
  removeRange,
  sliceBuffer,
} from './lib/audio'

type Selection = [number, number] | null

const DEFAULT_FADE = 1.5 // seconds

export default function App() {
  const [buffer, setBuffer] = useState<AudioBuffer | null>(null)
  const [filename, setFilename] = useState<string>('untitled')
  const [selection, setSelection] = useState<Selection>(null)
  const [clipboard, setClipboard] = useState<AudioBuffer | null>(null)
  const [zoom, setZoom] = useState(120)
  const [playhead, setPlayhead] = useState(0)
  const [isPlaying, setIsPlaying] = useState(false)
  const [history, setHistory] = useState<AudioBuffer[]>([])
  const [future, setFuture] = useState<AudioBuffer[]>([])
  const [mp3Bitrate, setMp3Bitrate] = useState<number>(192)
  const [exporting, setExporting] = useState<null | string>(null)

  const sourceRef = useRef<AudioBufferSourceNode | null>(null)
  const playStartCtxTime = useRef<number>(0)
  const playStartOffset = useRef<number>(0)
  const rafRef = useRef<number | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const stageRef = useRef<HTMLElement>(null)

  const MIN_Z = 4
  const MAX_Z = 200000
  const setZoomClamped = (z: number) => setZoom(Math.max(MIN_Z, Math.min(MAX_Z, z)))
  const zoomIn = () => setZoomClamped(zoom * 1.6)
  const zoomOut = () => setZoomClamped(zoom / 1.6)
  const zoomFit = () => {
    if (!buffer) return
    const w = (document.querySelector('.waveform-wrap') as HTMLElement)?.clientWidth || 1000
    setZoom(Math.max(MIN_Z, (w * 0.95) / buffer.duration))
  }
  const zoomToSelection = () => {
    if (!buffer || !selection) return
    const w = (document.querySelector('.waveform-wrap') as HTMLElement)?.clientWidth || 1000
    const span = Math.max(0.001, selection[1] - selection[0])
    setZoomClamped((w * 0.9) / span)
  }
  // Slider uses log scale so the wide range is usable.
  const sliderToZoom = (s: number) => MIN_Z * Math.pow(MAX_Z / MIN_Z, s / 100)
  const zoomToSlider = (z: number) => (100 * Math.log(z / MIN_Z)) / Math.log(MAX_Z / MIN_Z)

  const setBufferWithUndo = useCallback(
    (next: AudioBuffer) => {
      if (buffer) setHistory((h) => [...h.slice(-49), buffer])
      setFuture([])
      setBuffer(next)
    },
    [buffer],
  )

  const undo = useCallback(() => {
    setHistory((h) => {
      if (h.length === 0) return h
      const prev = h[h.length - 1]
      if (buffer) setFuture((f) => [...f, buffer])
      setBuffer(prev)
      return h.slice(0, -1)
    })
  }, [buffer])

  const redo = useCallback(() => {
    setFuture((f) => {
      if (f.length === 0) return f
      const next = f[f.length - 1]
      if (buffer) setHistory((h) => [...h, buffer])
      setBuffer(next)
      return f.slice(0, -1)
    })
  }, [buffer])

  const stopSource = useCallback(() => {
    if (sourceRef.current) {
      try {
        sourceRef.current.stop()
      } catch {}
      sourceRef.current.disconnect()
      sourceRef.current = null
    }
    if (rafRef.current) cancelAnimationFrame(rafRef.current)
    rafRef.current = null
  }, [])

  const stop = useCallback(() => {
    stopSource()
    setIsPlaying(false)
  }, [stopSource])

  // Start (or restart) playback at a given offset. Used by both Play and Seek-while-playing.
  const startAt = useCallback(
    (offset: number) => {
      if (!buffer) return
      stopSource()
      const ctx = getCtx()
      if (ctx.state === 'suspended') ctx.resume()
      const src = ctx.createBufferSource()
      src.buffer = buffer
      src.connect(ctx.destination)
      const safe = Math.max(0, Math.min(offset, buffer.duration - 0.001))
      playStartCtxTime.current = ctx.currentTime
      playStartOffset.current = safe
      src.start(0, safe)
      src.onended = () => {
        if (sourceRef.current === src) {
          sourceRef.current = null
          setIsPlaying(false)
        }
      }
      sourceRef.current = src
      setIsPlaying(true)
      const tick = () => {
        const elapsed = getCtx().currentTime - playStartCtxTime.current
        const t = playStartOffset.current + elapsed
        if (t >= buffer.duration) {
          setPlayhead(buffer.duration)
          stop()
          return
        }
        setPlayhead(t)
        rafRef.current = requestAnimationFrame(tick)
      }
      rafRef.current = requestAnimationFrame(tick)
    },
    [buffer, stop, stopSource],
  )

  const play = useCallback(() => {
    if (!buffer) return
    startAt(playhead)
  }, [buffer, playhead, startAt])

  // Seek: move playhead and, if currently playing, restart the source at the new position.
  const seek = useCallback(
    (t: number) => {
      setPlayhead(t)
      if (isPlaying && buffer) startAt(t)
    },
    [isPlaying, buffer, startAt],
  )

  // Pause-toggle on space.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const tag = (e.target as HTMLElement)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA') return
      if (e.code === 'Space') {
        e.preventDefault()
        if (isPlaying) stop()
        else play()
      } else if (e.key === 'Home') {
        setPlayhead(0)
      } else if (e.key === 'End' && buffer) {
        setPlayhead(buffer.duration)
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault()
        undo()
      } else if ((e.metaKey || e.ctrlKey) && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) {
        e.preventDefault()
        redo()
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'x') {
        e.preventDefault()
        cut()
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'c') {
        e.preventDefault()
        copy()
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'v') {
        e.preventDefault()
        paste()
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selection && buffer) {
          e.preventDefault()
          deleteSel()
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPlaying, buffer, selection, clipboard, history, future])

  function loadFile() {
    fileInputRef.current?.click()
  }

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0]
    if (!f) return
    try {
      const decoded = await decodeFile(f)
      setBuffer(decoded)
      setHistory([])
      setFuture([])
      setSelection(null)
      setPlayhead(0)
      setFilename(f.name.replace(/\.[^.]+$/, ''))
      // auto-fit zoom so whole clip fills ~80% of viewport
      const wfWidth = (document.querySelector('.waveform-wrap') as HTMLElement)?.clientWidth || 1000
      setZoom(Math.max(8, (wfWidth * 0.95) / decoded.duration))
    } catch (err) {
      alert('Failed to decode audio: ' + (err as Error).message)
    }
    e.target.value = ''
  }

  async function saveAs(format: 'mp3' | 'wav') {
    if (!buffer || exporting) return
    try {
      setExporting(format)
      // Yield to let the spinner paint before the heavy synchronous work.
      await new Promise((r) => setTimeout(r, 16))
      if (format === 'mp3') {
        const blob = await bufferToMp3Blob(buffer, mp3Bitrate)
        downloadBlob(blob, `${filename}-edited.mp3`)
      } else {
        const blob = bufferToWavBlob(buffer)
        downloadBlob(blob, `${filename}-edited.wav`)
      }
    } catch (err) {
      alert('Export failed: ' + (err as Error).message)
    } finally {
      setExporting(null)
    }
  }

  function copy() {
    if (!buffer || !selection) return
    setClipboard(sliceBuffer(buffer, selection[0], selection[1]))
  }

  function cut() {
    if (!buffer || !selection) return
    const clip = sliceBuffer(buffer, selection[0], selection[1])
    const next = removeRange(buffer, selection[0], selection[1])
    setClipboard(clip)
    setBufferWithUndo(next)
    setPlayhead(selection[0])
    setSelection(null)
  }

  function deleteSel() {
    if (!buffer || !selection) return
    const next = removeRange(buffer, selection[0], selection[1])
    setBufferWithUndo(next)
    setPlayhead(selection[0])
    setSelection(null)
  }

  function paste() {
    if (!buffer || !clipboard) return
    // If there is a selection, replace it; else insert at playhead.
    let target = buffer
    let at = playhead
    if (selection) {
      target = removeRange(buffer, selection[0], selection[1])
      at = selection[0]
    }
    const next = insertBuffer(target, clipboard, at)
    setBufferWithUndo(next)
    setPlayhead(at + clipboard.duration)
    setSelection(null)
  }

  function fadeIn() {
    if (!buffer) return
    const [a, b] = selection ?? [0, Math.min(DEFAULT_FADE, buffer.duration)]
    setBufferWithUndo(applyFade(buffer, a, b, 'in'))
  }

  function fadeOut() {
    if (!buffer) return
    const [a, b] = selection ?? [Math.max(0, buffer.duration - DEFAULT_FADE), buffer.duration]
    setBufferWithUndo(applyFade(buffer, a, b, 'out'))
  }

  const hasSel = !!selection && selection[1] > selection[0]
  const dur = buffer?.duration ?? 0

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark" />
          <div>
            <div className="brand-title">AudioEdit</div>
            <div className="brand-sub">{buffer ? `${filename} · ${dur.toFixed(2)}s · ${buffer.numberOfChannels}ch · ${buffer.sampleRate} Hz` : 'no file'}</div>
          </div>
        </div>
        <div className="topbar-actions">
          <button className="btn btn-primary" onClick={loadFile}>
            <span className="kbd-icon">⤓</span> Load
          </button>
          <div className="save-group">
            <button
              className="btn"
              onClick={() => saveAs('mp3')}
              disabled={!buffer || !!exporting}
              title="Export as MP3"
            >
              <span className="kbd-icon">⤒</span>
              {exporting === 'mp3' ? 'Encoding…' : 'Save MP3'}
            </button>
            <select
              className="bitrate-select"
              value={mp3Bitrate}
              onChange={(e) => setMp3Bitrate(Number(e.target.value))}
              disabled={!buffer || !!exporting}
              title="MP3 bitrate"
            >
              <option value={96}>96 kbps</option>
              <option value={128}>128 kbps</option>
              <option value={192}>192 kbps</option>
              <option value={256}>256 kbps</option>
              <option value={320}>320 kbps</option>
            </select>
          </div>
          <button
            className="btn btn-subtle"
            onClick={() => saveAs('wav')}
            disabled={!buffer || !!exporting}
            title="Export as uncompressed WAV"
          >
            {exporting === 'wav' ? 'Writing…' : 'WAV'}
          </button>
          <input ref={fileInputRef} type="file" accept="audio/*" hidden onChange={onFile} />
        </div>
      </header>

      <section className="toolbar">
        <div className="toolbar-group">
          <button className="btn-ghost" onClick={isPlaying ? stop : play} disabled={!buffer} title="Space">
            {isPlaying ? '■ Stop' : '▶ Play'}
          </button>
          <button className="btn-ghost" onClick={() => setPlayhead(0)} disabled={!buffer} title="Home">
            ⏮ Start
          </button>
        </div>
        <div className="divider" />
        <div className="toolbar-group">
          <button className="btn-ghost" onClick={cut} disabled={!hasSel} title="⌘X">Cut</button>
          <button className="btn-ghost" onClick={copy} disabled={!hasSel} title="⌘C">Copy</button>
          <button className="btn-ghost" onClick={paste} disabled={!buffer || !clipboard} title="⌘V">Paste</button>
          <button className="btn-ghost danger" onClick={deleteSel} disabled={!hasSel} title="Delete">Delete</button>
        </div>
        <div className="divider" />
        <div className="toolbar-group">
          <button className="btn-ghost" onClick={fadeIn} disabled={!buffer} title="Fade in (selection or first 1.5s)">
            ↗ Fade in
          </button>
          <button className="btn-ghost" onClick={fadeOut} disabled={!buffer} title="Fade out (selection or last 1.5s)">
            ↘ Fade out
          </button>
        </div>
        <div className="divider" />
        <div className="toolbar-group">
          <button className="btn-ghost" onClick={undo} disabled={history.length === 0}>↶ Undo</button>
          <button className="btn-ghost" onClick={redo} disabled={future.length === 0}>↷ Redo</button>
        </div>
        <div className="divider" />
        <div className="toolbar-group">
          <button className="btn-ghost icon" onClick={zoomOut} disabled={!buffer} title="Zoom out">⊖</button>
          <button className="btn-ghost icon" onClick={zoomIn} disabled={!buffer} title="Zoom in">⊕</button>
          <button className="btn-ghost" onClick={zoomFit} disabled={!buffer} title="Fit whole clip">Fit</button>
          <button className="btn-ghost" onClick={zoomToSelection} disabled={!hasSel} title="Zoom to selection">Sel</button>
          <label className="zoom-label">
            <input
              type="range"
              min={0}
              max={100}
              step={0.1}
              value={buffer ? zoomToSlider(zoom) : 0}
              onChange={(e) => setZoomClamped(sliderToZoom(Number(e.target.value)))}
              disabled={!buffer}
            />
          </label>
        </div>
        <div className="spacer" />
        <div className="hint">{hasSel ? `Selection: ${formatTime(selection![0])} → ${formatTime(selection![1])}` : 'Drag to select · Space to play'}</div>
      </section>

      <main className="stage" ref={stageRef as any}>
        <Waveform
          buffer={buffer}
          selection={selection}
          onSelectionChange={setSelection}
          playhead={playhead}
          onPlayheadChange={seek}
          zoom={zoom}
          onZoomChange={setZoomClamped}
        />
      </main>

      <footer className="statusbar">
        <span className="dim">Tip:</span> drag to select · shift+click to extend · ⌘scroll to zoom · ⌘Z undo
      </footer>
    </div>
  )
}
