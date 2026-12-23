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

    if (typeof OfflineAudioContext === 'undefined') {
        const resp: Resp = { ok: false, error: 'WORKER_UNAVAILABLE' }
        ;(self as any).postMessage(resp)
        return
    }

    try {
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
