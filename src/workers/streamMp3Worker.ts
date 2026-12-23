// Streaming MP3 decoder. Reads the file in 64KB chunks, decodes each through
// mpg123 (WASM), and immediately applies mono-mix + linear resampling on each
// decoded chunk. Resampled chunks land in a per-channel list: we never
// allocate a single contiguous "native rate" buffer, which is what lets long
// files (multi-hour audiobooks) survive without OOM. The main thread copies
// the chunks into an AudioBuffer at the end, releasing chunk refs as it goes.

import { MPEGDecoder } from 'mpg123-decoder'

type Req = {
    arrayBuffer: ArrayBuffer
    sampleRate: number
    mono: boolean
}

type Progress = { type: 'progress'; value: number }
type Done = {
    type: 'done'
    chunks: Float32Array[][]
    sampleRate: number
    length: number
    numChannels: number
}
type Err = { type: 'error'; error: string }

self.onmessage = async (e: MessageEvent<Req>) => {
    const { arrayBuffer, sampleRate, mono } = e.data
    const post = (m: Progress | Done | Err, t?: Transferable[]) =>
        (self as any).postMessage(m, t || [])

    const decoder = new MPEGDecoder()
    try {
        await decoder.ready

        const data = new Uint8Array(arrayBuffer)
        const totalBytes = data.length
        const CHUNK_SIZE = 64 * 1024
        const outSR = sampleRate

        let nativeSR = 0
        let outChannelCount = 0
        let perChannel: Float32Array[][] = []
        let totalOutSamples = 0
        let lastProgressPost = 0

        for (let off = 0; off < totalBytes; off += CHUNK_SIZE) {
            const end = Math.min(totalBytes, off + CHUNK_SIZE)
            const r = decoder.decode(data.subarray(off, end))

            if (r.errors.length === 0 && r.samplesDecoded > 0) {
                if (!nativeSR) {
                    nativeSR = r.sampleRate
                    outChannelCount = mono ? 1 : r.channelData.length
                    perChannel = Array.from(
                        { length: outChannelCount },
                        () => [],
                    )
                }

                // 1) Mono-mix.
                let working: Float32Array[]
                const inLen = r.channelData[0].length
                if (mono && r.channelData.length > 1) {
                    const mixed = new Float32Array(inLen)
                    const inv = 1 / r.channelData.length
                    for (let c = 0; c < r.channelData.length; c++) {
                        const ch = r.channelData[c]
                        for (let i = 0; i < inLen; i++) {
                            mixed[i] += ch[i] * inv
                        }
                    }
                    working = [mixed]
                } else {
                    // Copy because we want to own the underlying buffer for
                    // transfer back to main.
                    working = r.channelData.map((c) => new Float32Array(c))
                }

                // 2) Resample (linear). Per-chunk independence costs us
                // sub-sample accuracy at boundaries, inaudible for speech.
                if (nativeSR === outSR) {
                    for (let c = 0; c < outChannelCount; c++) {
                        perChannel[c].push(working[c])
                    }
                    totalOutSamples += inLen
                } else {
                    const ratio = nativeSR / outSR
                    const outLen = Math.floor(inLen / ratio)
                    if (outLen > 0) {
                        for (let c = 0; c < outChannelCount; c++) {
                            const src = working[c]
                            const dst = new Float32Array(outLen)
                            for (let i = 0; i < outLen; i++) {
                                const pos = i * ratio
                                const i0 = Math.floor(pos)
                                const i1 = Math.min(inLen - 1, i0 + 1)
                                const t = pos - i0
                                dst[i] = src[i0] + (src[i1] - src[i0]) * t
                            }
                            perChannel[c].push(dst)
                        }
                        totalOutSamples += outLen
                    }
                }
            }

            // Throttle progress messages so we don't flood the channel.
            const now = (self as any).performance?.now?.() ?? Date.now()
            if (now - lastProgressPost > 60 || end === totalBytes) {
                post({ type: 'progress', value: end / totalBytes })
                lastProgressPost = now
                // Yield so progress paints.
                await Promise.resolve()
            }
        }

        decoder.free()

        if (totalOutSamples === 0) {
            throw new Error('No audio decoded: the file may be invalid')
        }

        // Build the transfer list: every chunk's underlying ArrayBuffer.
        const transfer: Transferable[] = []
        for (let c = 0; c < outChannelCount; c++) {
            for (const chunk of perChannel[c]) {
                transfer.push(chunk.buffer as ArrayBuffer)
            }
        }

        post(
            {
                type: 'done',
                chunks: perChannel,
                sampleRate: outSR,
                length: totalOutSamples,
                numChannels: outChannelCount,
            },
            transfer,
        )
    } catch (err) {
        try {
            decoder.free()
        } catch { /* ignore */ }
        post({
            type: 'error',
            error: (err as Error)?.message || String(err),
        })
    }
}

export {}
