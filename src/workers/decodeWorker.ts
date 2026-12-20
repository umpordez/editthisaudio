// Decodes an audio file off the main thread using OfflineAudioContext.
// Returns plain Float32Array channels — AudioBuffer isn't structured-cloneable,
// so we copy the data and transfer the underlying ArrayBuffers back.

type Req = {
    arrayBuffer: ArrayBuffer
    sampleRate: number
    mono: boolean
}

type Resp =
    | {
          ok: true
          channels: Float32Array[]
          sampleRate: number
          length: number
          numChannels: number
      }
    | { ok: false; error: string }

self.onmessage = async (e: MessageEvent<Req>) => {
    const { arrayBuffer, sampleRate, mono } = e.data

    // Chrome has no OfflineAudioContext in a worker. The page decodes then.
    if (typeof OfflineAudioContext === 'undefined') {
        const resp: Resp = { ok: false, error: 'WORKER_UNAVAILABLE' }
        ;(self as any).postMessage(resp)
        return
    }

    try {
        // OfflineAudioContext args don't matter for decodeAudioData — we
        // never render. The sampleRate, however, IS the rate the file gets
        // resampled to on decode, which is how we cut memory for big files.
        const ctx = new OfflineAudioContext({
            numberOfChannels: 1,
            length: 1,
            sampleRate,
        })
        const buffer = await ctx.decodeAudioData(arrayBuffer)

        let channels: Float32Array[]
        let numChannels = buffer.numberOfChannels
        if (mono && numChannels > 1) {
            const mixed = new Float32Array(buffer.length)
            const inv = 1 / numChannels
            for (let c = 0; c < numChannels; c++) {
                const ch = buffer.getChannelData(c)
                for (let i = 0; i < buffer.length; i++) {
                    mixed[i] += ch[i] * inv
                }
            }
            channels = [mixed]
            numChannels = 1
        } else {
            channels = []
            for (let c = 0; c < numChannels; c++) {
                // Copy so we own the ArrayBuffer and can transfer it.
                channels.push(new Float32Array(buffer.getChannelData(c)))
            }
        }

        const transfer = channels.map((c) => c.buffer)
        const resp: Resp = {
            ok: true,
            channels,
            sampleRate: buffer.sampleRate,
            length: buffer.length,
            numChannels,
        }
        ;(self as any).postMessage(resp, transfer)
    } catch (err) {
        const resp: Resp = {
            ok: false,
            error: (err as Error)?.message || String(err),
        }
        ;(self as any).postMessage(resp)
    }
}

export {}
