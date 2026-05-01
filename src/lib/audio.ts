// Audio processing utilities. All operations are pure: they take an AudioBuffer
// and return a new one, so undo/redo can stack snapshots.

let _ctx: AudioContext | null = null
export function getCtx(): AudioContext {
  if (!_ctx) _ctx = new AudioContext()
  return _ctx
}

export async function decodeFile(file: File): Promise<AudioBuffer> {
  const arrayBuffer = await file.arrayBuffer()
  const ctx = getCtx()
  return await ctx.decodeAudioData(arrayBuffer.slice(0))
}

function makeBuffer(channels: number, length: number, sampleRate: number): AudioBuffer {
  return getCtx().createBuffer(channels, Math.max(1, length), sampleRate)
}

export function sliceBuffer(buf: AudioBuffer, startSec: number, endSec: number): AudioBuffer {
  const sr = buf.sampleRate
  const start = Math.max(0, Math.floor(startSec * sr))
  const end = Math.min(buf.length, Math.floor(endSec * sr))
  const length = Math.max(0, end - start)
  const out = makeBuffer(buf.numberOfChannels, length, sr)
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const src = buf.getChannelData(c).subarray(start, end)
    out.getChannelData(c).set(src)
  }
  return out
}

export function removeRange(buf: AudioBuffer, startSec: number, endSec: number): AudioBuffer {
  const sr = buf.sampleRate
  const start = Math.max(0, Math.floor(startSec * sr))
  const end = Math.min(buf.length, Math.floor(endSec * sr))
  const newLen = buf.length - (end - start)
  const out = makeBuffer(buf.numberOfChannels, newLen, sr)
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const src = buf.getChannelData(c)
    const dst = out.getChannelData(c)
    dst.set(src.subarray(0, start), 0)
    dst.set(src.subarray(end), start)
  }
  return out
}

export function insertBuffer(target: AudioBuffer, source: AudioBuffer, atSec: number): AudioBuffer {
  const sr = target.sampleRate
  const at = Math.max(0, Math.min(target.length, Math.floor(atSec * sr)))
  const channels = Math.max(target.numberOfChannels, source.numberOfChannels)
  const out = makeBuffer(channels, target.length + source.length, sr)
  for (let c = 0; c < channels; c++) {
    const t = target.getChannelData(Math.min(c, target.numberOfChannels - 1))
    const s = source.getChannelData(Math.min(c, source.numberOfChannels - 1))
    const d = out.getChannelData(c)
    d.set(t.subarray(0, at), 0)
    d.set(s, at)
    d.set(t.subarray(at), at + s.length)
  }
  return out
}

export function applyFade(
  buf: AudioBuffer,
  startSec: number,
  endSec: number,
  direction: 'in' | 'out',
): AudioBuffer {
  const sr = buf.sampleRate
  const start = Math.max(0, Math.floor(startSec * sr))
  const end = Math.min(buf.length, Math.floor(endSec * sr))
  const out = makeBuffer(buf.numberOfChannels, buf.length, sr)
  const span = Math.max(1, end - start)
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const src = buf.getChannelData(c)
    const dst = out.getChannelData(c)
    dst.set(src)
    for (let i = start; i < end; i++) {
      const t = (i - start) / span
      // Equal-power-ish curve (smoothstep) feels nicer than linear.
      const eased = t * t * (3 - 2 * t)
      const gain = direction === 'in' ? eased : 1 - eased
      dst[i] = src[i] * gain
    }
  }
  return out
}

// Encode AudioBuffer to MP3 Blob. Uses lamejs (pure JS LAME port).
// kbps: 64 / 96 / 128 / 192 / 256 / 320. lamejs supports up to 2 channels.
export async function bufferToMp3Blob(buf: AudioBuffer, kbps = 192): Promise<Blob> {
  const { Mp3Encoder } = await import('@breezystack/lamejs')
  const numCh = Math.min(2, buf.numberOfChannels)
  const sr = buf.sampleRate
  const enc = new Mp3Encoder(numCh, sr, kbps)

  // lamejs wants 16-bit PCM Int16Arrays.
  const left = floatTo16(buf.getChannelData(0))
  const right = numCh > 1 ? floatTo16(buf.getChannelData(1)) : undefined

  const blockSize = 1152
  const chunks: Uint8Array[] = []
  for (let i = 0; i < left.length; i += blockSize) {
    const l = left.subarray(i, i + blockSize)
    const r = right ? right.subarray(i, i + blockSize) : undefined
    const mp3buf = r ? enc.encodeBuffer(l, r) : enc.encodeBuffer(l)
    if (mp3buf.length > 0) chunks.push(mp3buf)
  }
  const tail = enc.flush()
  if (tail.length > 0) chunks.push(tail)

  return new Blob(chunks as BlobPart[], { type: 'audio/mpeg' })
}

function floatTo16(input: Float32Array): Int16Array {
  const out = new Int16Array(input.length)
  for (let i = 0; i < input.length; i++) {
    const s = Math.max(-1, Math.min(1, input[i]))
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff
  }
  return out
}

// Encode AudioBuffer to a 16-bit PCM WAV Blob.
export function bufferToWavBlob(buf: AudioBuffer): Blob {
  const numCh = buf.numberOfChannels
  const sr = buf.sampleRate
  const len = buf.length
  const bytesPerSample = 2
  const dataSize = len * numCh * bytesPerSample
  const totalSize = 44 + dataSize
  const ab = new ArrayBuffer(totalSize)
  const view = new DataView(ab)

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i))
  }

  writeStr(0, 'RIFF')
  view.setUint32(4, totalSize - 8, true)
  writeStr(8, 'WAVE')
  writeStr(12, 'fmt ')
  view.setUint32(16, 16, true) // PCM chunk size
  view.setUint16(20, 1, true) // PCM format
  view.setUint16(22, numCh, true)
  view.setUint32(24, sr, true)
  view.setUint32(28, sr * numCh * bytesPerSample, true)
  view.setUint16(32, numCh * bytesPerSample, true)
  view.setUint16(34, 16, true)
  writeStr(36, 'data')
  view.setUint32(40, dataSize, true)

  // Interleave channels.
  const channels: Float32Array[] = []
  for (let c = 0; c < numCh; c++) channels.push(buf.getChannelData(c))
  let offset = 44
  for (let i = 0; i < len; i++) {
    for (let c = 0; c < numCh; c++) {
      let s = Math.max(-1, Math.min(1, channels[c][i]))
      view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true)
      offset += 2
    }
  }
  return new Blob([ab], { type: 'audio/wav' })
}

// Pre-compute peak data for fast waveform drawing at any zoom.
// Returns an array per channel of {min, max} pairs, one per "bucket" of `samplesPerBucket` samples.
export type Peaks = { min: Float32Array; max: Float32Array }[]

export function computePeaks(buf: AudioBuffer, buckets: number): Peaks {
  const result: Peaks = []
  const samplesPerBucket = Math.max(1, Math.floor(buf.length / buckets))
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const data = buf.getChannelData(c)
    const min = new Float32Array(buckets)
    const max = new Float32Array(buckets)
    for (let b = 0; b < buckets; b++) {
      const start = b * samplesPerBucket
      const end = Math.min(data.length, start + samplesPerBucket)
      let lo = 0
      let hi = 0
      for (let i = start; i < end; i++) {
        const v = data[i]
        if (v < lo) lo = v
        if (v > hi) hi = v
      }
      min[b] = lo
      max[b] = hi
    }
    result.push({ min, max })
  }
  return result
}

export function formatTime(s: number): string {
  if (!isFinite(s)) return '0:00.000'
  const m = Math.floor(s / 60)
  const sec = Math.floor(s % 60)
  const ms = Math.floor((s - Math.floor(s)) * 1000)
  return `${m}:${sec.toString().padStart(2, '0')}.${ms.toString().padStart(3, '0')}`
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 0)
}
