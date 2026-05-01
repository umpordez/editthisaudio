import { useCallback, useEffect, useRef, useState } from 'react'
import { Modal, type ModalState } from './components/Modal'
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
type AudioFormat = 'mp3' | 'wav' | 'other'

const DEFAULT_FADE = 1.5 // seconds
const FSA_SUPPORTED = typeof window !== 'undefined' && 'showOpenFilePicker' in window

function detectFormat(file: File): AudioFormat {
  const ext = file.name.split('.').pop()?.toLowerCase()
  if (ext === 'mp3' || file.type === 'audio/mpeg' || file.type === 'audio/mp3') return 'mp3'
  if (ext === 'wav' || file.type === 'audio/wav' || file.type === 'audio/x-wav') return 'wav'
  return 'other'
}

type Attempt = { opts: any; label: string }

// Pick a fallback chain based on file size. Decoded PCM grows ~10× from a
// 128 kbps MP3, so big files have to start at lower SR or they OOM before
// they finish. For audiobook speech, mono 16 kHz is indistinguishable.
function pickAttempts(sizeMb: number): Attempt[] {
    if (sizeMb > 100) {
        return [
            {
                opts: { mono: true, sampleRate: 16000 },
                label: 'mono · 16 kHz',
            },
            {
                opts: { mono: true, sampleRate: 11025 },
                label: 'mono · 11 kHz',
            },
        ]
    }
    if (sizeMb > 30) {
        return [
            {
                opts: { mono: true, sampleRate: 22050 },
                label: 'mono · 22 kHz',
            },
            {
                opts: { mono: true, sampleRate: 16000 },
                label: 'mono · 16 kHz',
            },
        ]
    }
    if (sizeMb > 10) {
        return [
            { opts: {}, label: 'full quality' },
            { opts: { mono: true }, label: 'mono' },
            {
                opts: { mono: true, sampleRate: 22050 },
                label: 'mono · 22 kHz',
            },
        ]
    }
    return [{ opts: {}, label: 'full quality' }]
}

// Decode a file, either with the size-based fallback chain (forceOpts=null)
// or pinned to specific opts (used when concatenating onto an existing
// buffer — the new clip MUST match SR/channels).
async function decodeFileSmart(
    f: File,
    forceOpts: any | null,
    onLabel: (label: string, value: number | null) => void,
): Promise<AudioBuffer> {
    if (forceOpts) {
        return await decodeFile(f, forceOpts, (p) => {
            onLabel(
                p.stage === 'reading' ? 'Reading file…' : 'Decoding…',
                p.value ?? null,
            )
        })
    }
    let lastErr: Error | null = null
    for (const a of pickAttempts(f.size / 1024 / 1024)) {
        try {
            onLabel(`Decoding (${a.label})`, 0)
            return await decodeFile(f, a.opts, (p) => {
                onLabel(
                    p.stage === 'reading'
                        ? 'Reading file…'
                        : `Decoding (${a.label})`,
                    p.value ?? null,
                )
            })
        } catch (err) {
            lastErr = err as Error
            console.warn('Decode failed:', a.label, err)
        }
    }
    throw lastErr || new Error('Could not decode this file')
}

// Cap total undo memory. A 5h mono 16k buffer is ~1.15 GB; even one snapshot
// would push peak memory past Chrome's typed-array limit during the next
// edit. Keep undo "best effort" — small files get rich history, huge files
// get little or none, but never OOM.
const HISTORY_BUDGET_BYTES = 250 * 1024 * 1024
const bufferBytes = (b: AudioBuffer) =>
    b.numberOfChannels * b.length * 4

// MP3 bitrate from file size and duration, snapped to a standard CBR rate.
function estimateMp3Bitrate(fileBytes: number, durationSec: number): number {
  if (durationSec <= 0) return 192
  const kbps = (fileBytes * 8) / durationSec / 1000
  const standards = [64, 96, 128, 160, 192, 224, 256, 320]
  let best = 192
  let bestDiff = Infinity
  for (const s of standards) {
    const d = Math.abs(kbps - s)
    if (d < bestDiff) {
      best = s
      bestDiff = d
    }
  }
  return best
}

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
  const [fileHandle, setFileHandle] = useState<FileSystemFileHandle | null>(null)
  const [originalFormat, setOriginalFormat] = useState<AudioFormat | null>(null)
  const [originalBitrate, setOriginalBitrate] = useState<number | null>(null)
  const [originalName, setOriginalName] = useState<string>('')
  const [loading, setLoading] = useState<{
      label: string
      progress: number | null
  } | null>(null)
  const [modal, setModal] = useState<ModalState | null>(null)

  // Promise-returning replacements for alert/confirm/prompt — render the
  // ModalState and resolve when the user picks an action.
  const showAlert = useCallback(
      (
          title: string,
          message?: string,
          opts?: { confirmLabel?: string; danger?: boolean },
      ): Promise<void> => {
          return new Promise((resolve) => {
              setModal({
                  type: 'alert',
                  title,
                  message,
                  confirmLabel: opts?.confirmLabel,
                  danger: opts?.danger,
                  resolve: () => {
                      setModal(null)
                      resolve()
                  },
              })
          })
      },
      [],
  )

  const showPrompt = useCallback(
      (opts: {
          title: string
          message?: string
          defaultValue?: string
          placeholder?: string
          confirmLabel?: string
          cancelLabel?: string
      }): Promise<string | null> => {
          return new Promise((resolve) => {
              setModal({
                  type: 'prompt',
                  ...opts,
                  resolve: (v) => {
                      setModal(null)
                      resolve(v)
                  },
              })
          })
      },
      [],
  )

  const sourceRef = useRef<AudioBufferSourceNode | null>(null)
  const playStartCtxTime = useRef<number>(0)
  const playStartOffset = useRef<number>(0)
  const rafRef = useRef<number | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const addAudioInputRef = useRef<HTMLInputElement>(null)
  const stageRef = useRef<HTMLElement>(null)

  const MIN_Z = 0.01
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
          if (buffer) {
              const snap = buffer
              const snapSize = bufferBytes(snap)
              if (snapSize <= HISTORY_BUDGET_BYTES) {
                  setHistory((h) => {
                      const merged = [...h, snap]
                      // Drop oldest entries until total fits in the budget.
                      let total = 0
                      let cutoff = 0
                      for (let i = merged.length - 1; i >= 0; i--) {
                          total += bufferBytes(merged[i])
                          if (total > HISTORY_BUDGET_BYTES) {
                              cutoff = i + 1
                              break
                          }
                      }
                      return merged.slice(cutoff)
                  })
              } else {
                  // Buffer alone exceeds budget — clear history rather than
                  // ever holding two copies.
                  setHistory([])
              }
          }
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
      } catch { /* ignore */ }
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
        seek(0)
      } else if (e.key === 'End' && buffer) {
        seek(buffer.duration)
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
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') {
        if (buffer) {
          e.preventDefault()
          setSelection([0, buffer.duration])
        }
      } else if (e.key === 'Escape') {
        if (selection) {
          e.preventDefault()
          setSelection(null)
        }
      } else if (e.key === 'ArrowLeft' && buffer) {
        e.preventDefault()
        const step = e.shiftKey ? 10 : e.altKey ? 0.1 : 1
        seek(Math.max(0, playhead - step))
      } else if (e.key === 'ArrowRight' && buffer) {
        e.preventDefault()
        const step = e.shiftKey ? 10 : e.altKey ? 0.1 : 1
        seek(Math.min(buffer.duration, playhead + step))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPlaying, buffer, selection, clipboard, history, future, playhead])

  // Load one or more files. Multi-file loads decode each in pick order and
  // concatenate them. The first file's SR/channels become the "session"
  // settings — the rest are pinned to that during decode so the splice math
  // works out. Multi-file loads don't keep the FSA handle (saving back in
  // place to a single original file would surprise the user).
  async function loadFromFiles(
      files: File[],
      handle: FileSystemFileHandle | null,
  ) {
      if (files.length === 0) return
      setLoading({ label: 'Reading file…', progress: null })
      try {
          let combined: AudioBuffer | null = null
          for (let i = 0; i < files.length; i++) {
              const f = files[i]
              const prefix =
                  files.length > 1
                      ? `[${i + 1}/${files.length}] `
                      : ''
              const forceOpts = combined
                  ? {
                        sampleRate: combined.sampleRate,
                        mono: combined.numberOfChannels === 1,
                    }
                  : null
              const decoded = await decodeFileSmart(
                  f,
                  forceOpts,
                  (label, value) => {
                      setLoading({
                          label: prefix + label,
                          progress: value,
                      })
                  },
              )
              combined = combined
                  ? insertBuffer(combined, decoded, combined.duration)
                  : decoded
          }
          if (!combined) throw new Error('Could not decode any of the files')

          const first = files[0]
          setBuffer(combined)
          setHistory([])
          setFuture([])
          setSelection(null)
          setPlayhead(0)
          const baseName = first.name.replace(/\.[^.]+$/, '')
          setFilename(
              files.length > 1
                  ? `${baseName} +${files.length - 1}`
                  : baseName,
          )
          setFileHandle(files.length === 1 ? handle : null)
          setOriginalName(first.name)
          const fmt = detectFormat(first)
          setOriginalFormat(fmt)
          if (fmt === 'mp3' && files.length === 1) {
              const kbps = estimateMp3Bitrate(first.size, combined.duration)
              setOriginalBitrate(kbps)
              setMp3Bitrate(kbps)
          } else {
              setOriginalBitrate(null)
          }
          const wfWidth =
              (document.querySelector('.waveform-wrap') as HTMLElement)
                  ?.clientWidth || 1000
          setZoom(
              Math.max(MIN_Z, (wfWidth * 0.95) / combined.duration),
          )
      } catch (err) {
          showAlert(
              'Failed to decode audio',
              (err as Error).message,
              { danger: true },
          )
      } finally {
          setLoading(null)
      }
  }

  // When served by the jeta CLI with a file argument, the server exposes
  // /preset.json. Pick it up on first mount and load the file.
  const presetTried = useRef(false)
  useEffect(() => {
      if (presetTried.current) return
      presetTried.current = true
      ;(async () => {
          try {
              const r = await fetch('/preset.json')
              if (!r.ok) return
              const meta = await r.json()
              if (!meta?.url) return
              const audioRes = await fetch(meta.url)
              if (!audioRes.ok) return
              const blob = await audioRes.blob()
              const file = new File(
                  [blob],
                  meta.name || 'preset.audio',
                  { type: blob.type },
              )
              await loadFromFiles([file], null)
          } catch {
              // No preset, no problem.
          }
      })()
      // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function loadFile() {
      if (FSA_SUPPORTED) {
          try {
              const handles: FileSystemFileHandle[] = await (
                  window as any
              ).showOpenFilePicker({
                  multiple: true,
                  types: [
                      {
                          description: 'Audio',
                          accept: {
                              'audio/*': [
                                  '.mp3', '.wav', '.m4a', '.aac', '.ogg',
                                  '.flac', '.opus', '.webm',
                              ],
                          },
                      },
                  ],
              })
              if (!handles || handles.length === 0) return
              const files: File[] = []
              for (const h of handles) files.push(await h.getFile())
              await loadFromFiles(
                  files,
                  files.length === 1 ? handles[0] : null,
              )
              return
          } catch (err) {
              if ((err as Error).name === 'AbortError') return
          }
      }
      fileInputRef.current?.click()
  }

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
      const fs = e.target.files
      if (!fs || fs.length === 0) return
      await loadFromFiles(Array.from(fs), null)
      e.target.value = ''
  }

  // Ensure we have readwrite permission on the handle (browsers may prompt once).
  async function ensureWritePermission(handle: FileSystemFileHandle): Promise<boolean> {
    const h = handle as any
    if (!h.queryPermission) return true
    if ((await h.queryPermission({ mode: 'readwrite' })) === 'granted') return true
    return (await h.requestPermission({ mode: 'readwrite' })) === 'granted'
  }

  // Overwrite the original file in place when possible. Otherwise fall back
  // to a local download using the same name and (where possible) the same
  // format and bitrate as the original. Unsupported source formats
  // (m4a/ogg/flac/…) can't be re-encoded in the browser, so for those we
  // transcode to MP3 and keep the original basename.
  //
  // Important: requestPermission() and createWritable() both consume the
  // browser's transient user-activation token. That token only survives
  // for a few seconds after the click — long enough that we MUST acquire
  // it before the heavy encoding step (MP3 of a multi-hour audiobook can
  // take 30+ seconds). So the order is: permission → writable → encode →
  // write → close. If encoding fails, abort the writable.
  async function saveOverwrite() {
      if (!buffer || exporting) return

      const canOverwrite =
          fileHandle &&
          (originalFormat === 'mp3' || originalFormat === 'wav')

      // Decide ahead of time whether we'll save in place or download. The
      // download path needs a filename — prompt the user for it BEFORE we
      // start encoding (the modal also keeps its own activation context,
      // and we won't be holding any FSA token here either way).
      let writable: any = null
      let outName = ''
      let outFormat: 'mp3' | 'wav' = 'mp3'

      if (canOverwrite) {
          try {
              const ok = await ensureWritePermission(fileHandle!)
              if (!ok) {
                  await showAlert(
                      'Write permission denied',
                      'The browser blocked write access to the original ' +
                          'file. Try Save As instead.',
                      { danger: true },
                  )
                  return
              }
              writable = await (fileHandle as any).createWritable()
          } catch (err) {
              await showAlert(
                  'Could not open file for writing',
                  (err as Error).message,
                  { danger: true },
              )
              return
          }
          outName = originalName || `${filename}.${originalFormat}`
          outFormat = originalFormat as 'mp3' | 'wav'
      } else {
          // Download path — ask the user what to call it. Default to a
          // sensible name based on whatever we know about the input.
          const guessExt =
              originalFormat === 'wav' ? 'wav' : 'mp3'
          const defaultName = `${filename || 'untitled'}.${guessExt}`
          const picked = await showPrompt({
              title: 'Save audio',
              message:
                  'No original file is linked (multi-file load or ' +
                  'unsupported source format). Pick a filename — the ' +
                  'extension determines the format.',
              defaultValue: defaultName,
              placeholder: 'mytrack.mp3',
              confirmLabel: 'Save',
          })
          if (!picked) return
          outName = picked
          const ext = picked.split('.').pop()?.toLowerCase()
          outFormat = ext === 'wav' ? 'wav' : 'mp3'
      }

      setExporting('save')
      try {
          await new Promise((r) => setTimeout(r, 16))

          const blob =
              outFormat === 'wav'
                  ? bufferToWavBlob(buffer)
                  : await bufferToMp3Blob(
                        buffer,
                        canOverwrite && originalFormat === 'mp3'
                            ? (originalBitrate ?? 192)
                            : mp3Bitrate,
                    )

          if (writable) {
              await writable.write(blob)
              await writable.close()
              writable = null
          } else {
              downloadBlob(blob, outName)
          }
          setHistory([])
          setFuture([])
      } catch (err) {
          if (writable) {
              try {
                  await writable.abort()
              } catch { /* ignore */ }
          }
          await showAlert(
              'Save failed',
              (err as Error).message,
              { danger: true },
          )
      } finally {
          setExporting(null)
      }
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
      await showAlert(
          'Export failed',
          (err as Error).message,
          { danger: true },
      )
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

  // Move the current selection to a new position on the timeline. The audio
  // outside the selection slides to fill the gap. Implemented as cut + paste:
  // remove the selection, then insert the saved clip at the new start.
  function moveSelectionByOffset(offsetSec: number) {
      if (!buffer || !selection) return
      const [a, b] = selection
      const span = b - a
      const newStart = Math.max(
          0,
          Math.min(buffer.duration - span, a + offsetSec),
      )
      if (Math.abs(newStart - a) < 1 / buffer.sampleRate) return
      const clip = sliceBuffer(buffer, a, b)
      const after = removeRange(buffer, a, b)
      const merged = insertBuffer(after, clip, newStart)
      setBufferWithUndo(merged)
      setSelection([newStart, newStart + span])
      setPlayhead(newStart)
  }

  // Insert one or more audio files at the current playhead. New files are
  // decoded matched to the current buffer's SR/channels so insertBuffer
  // doesn't splice mismatched-rate samples. With multi-select, files are
  // appended sequentially at the playhead — first lands at the cursor,
  // each subsequent one right after the previous.
  async function addAudio() {
      if (!buffer || exporting) return
      const files: File[] = []
      if (FSA_SUPPORTED) {
          try {
              const handles: FileSystemFileHandle[] = await (
                  window as any
              ).showOpenFilePicker({
                  multiple: true,
                  types: [
                      {
                          description: 'Audio',
                          accept: {
                              'audio/*': [
                                  '.mp3', '.wav', '.m4a', '.aac', '.ogg',
                                  '.flac', '.opus', '.webm',
                              ],
                          },
                      },
                  ],
              })
              if (handles && handles.length > 0) {
                  for (const h of handles) files.push(await h.getFile())
              }
          } catch (err) {
              if ((err as Error).name === 'AbortError') return
          }
      }
      if (files.length === 0) {
          addAudioInputRef.current?.click()
          return
      }
      await insertAudioFiles(files)
  }

  async function onAddAudioInput(e: React.ChangeEvent<HTMLInputElement>) {
      const fs = e.target.files
      if (fs && fs.length > 0) await insertAudioFiles(Array.from(fs))
      e.target.value = ''
  }

  async function insertAudioFiles(files: File[]) {
      if (!buffer) return
      setLoading({ label: 'Loading audio…', progress: null })
      try {
          let current = buffer
          let pos = playhead
          const startTime = pos
          for (let i = 0; i < files.length; i++) {
              const f = files[i]
              const prefix =
                  files.length > 1
                      ? `[${i + 1}/${files.length}] `
                      : ''
              const decoded = await decodeFileSmart(
                  f,
                  {
                      sampleRate: current.sampleRate,
                      mono: current.numberOfChannels === 1,
                  },
                  (label, value) => {
                      setLoading({
                          label: prefix + label,
                          progress: value,
                      })
                  },
              )
              current = insertBuffer(current, decoded, pos)
              pos += decoded.duration
          }
          setBufferWithUndo(current)
          setSelection([startTime, pos])
          setPlayhead(startTime)
      } catch (err) {
          showAlert(
              'Failed to add audio',
              (err as Error).message,
              { danger: true },
          )
      } finally {
          setLoading(null)
      }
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
          <button
            className="btn btn-save"
            onClick={saveOverwrite}
            disabled={!buffer || !!exporting}
            title={
              !buffer
                ? 'Load a file first'
                : originalFormat === 'other'
                  ? `Original format isn't re-encodable in the browser — will save as MP3 with the same name`
                  : fileHandle
                    ? `Overwrite ${originalName} (${originalFormat?.toUpperCase()}${originalBitrate ? ` @ ${originalBitrate}kbps` : ''})`
                    : `Download as ${originalName} — browser doesn't support in-place save`
            }
          >
            <span className="kbd-icon">●</span>
            {exporting === 'save' ? 'Saving…' : 'Save'}
          </button>
          <div className="topbar-divider" />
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
          <input
              ref={fileInputRef}
              type="file"
              accept="audio/*"
              multiple
              hidden
              onChange={onFile}
          />
        </div>
      </header>

      <section className="toolbar">
        <div className="toolbar-group">
          <button className="btn-ghost" onClick={isPlaying ? stop : play} disabled={!buffer} title="Space">
            {isPlaying ? '■ Stop' : '▶ Play'}
          </button>
          <button className="btn-ghost" onClick={() => seek(0)} disabled={!buffer} title="Home">
            ⏮ Start
          </button>
        </div>
        <div className="divider" />
        <div className="toolbar-group">
          <button className="btn-ghost" onClick={cut} disabled={!hasSel} title="Cut (⌘X)">Cut</button>
          <button className="btn-ghost" onClick={copy} disabled={!hasSel} title="Copy (⌘C)">Copy</button>
          <button className="btn-ghost" onClick={paste} disabled={!buffer || !clipboard} title="Paste (⌘V)">Paste</button>
          <button className="btn-ghost danger" onClick={deleteSel} disabled={!hasSel} title="Delete selection (Del)">Delete</button>
          <button className="btn-ghost" onClick={addAudio} disabled={!buffer || !!exporting} title="Insert another audio file at the playhead">+ Add audio</button>
        </div>
        <input
          ref={addAudioInputRef}
          type="file"
          accept="audio/*"
          multiple
          hidden
          onChange={onAddAudioInput}
        />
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
          onSelectionMove={moveSelectionByOffset}
        />
      </main>

      <footer className="statusbar">
        <span className="dim">Tip:</span> drag to select · drag inside selection to move ·
        ⌘A all · esc clear · ←/→ nudge · ⌘scroll zoom
      </footer>

      {modal && <Modal state={modal} />}
      {loading && (
          <div className="loading-overlay" role="status" aria-live="polite">
              <div className="loading-card">
                  <div className="loading-spinner" />
                  <div className="loading-label">{loading.label}</div>
                  <div className="loading-bar">
                      <div
                          className="loading-bar-fill"
                          style={{
                              width:
                                  loading.progress != null
                                      ? `${Math.round(loading.progress * 100)}%`
                                      : undefined,
                          }}
                          data-indeterminate={loading.progress == null}
                      />
                  </div>
                  <div className="loading-pct">
                      {loading.progress != null
                          ? `${Math.round(loading.progress * 100)}%`
                          : 'working…'}
                  </div>
              </div>
          </div>
      )}
    </div>
  )
}
