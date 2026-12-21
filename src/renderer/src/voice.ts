import { useCallback, useEffect, useRef, useState } from 'react'
import workletUrl from './audio/pcm-worklet.ts?worker&url'
import { repeats, Segmenter, Stabilizer } from './audio/dictation'
import { encodeWav, RATE } from './audio/wav'

const api = window.clawhip

// A recording stops by itself after this long.
export const MAX_SECONDS = 300
// Live passes are at most this often (and never two at once): each one takes about a second on a CPU.
const LIVE_EVERY_MS = 500

export const voiceAvailable = typeof api.transcribe === 'function'

export type VoiceState = 'idle' | 'recording' | 'transcribing'
export interface LiveText {
  stable: string
  tail: string
}

const errorText = (e: unknown) => String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

interface Run {
  id: number
  ctx: AudioContext
  stream: MediaStream
  node: AudioWorkletNode
  seg: Segmenter
  stab: Stabilizer
  // Final passes run one after another, in the order the segments ended.
  finals: Promise<void>
  // Text already put in the box during this recording: the context (prompt) for the next segments.
  said: string
  heard: boolean
  live: boolean
  inFlight: boolean
  lastLive: number
  // Segment number: a live result for a segment that has ended since is dropped.
  segNo: number
  // Language detected on the first segment, when the setting is to detect it.
  lang?: string
  // Live text of segments that ended and wait for their final pass, shown until it arrives.
  waiting: Map<number, string>
  current: LiveText
}

// Dictation: while you speak, each segment (up to a pause) is transcribed again every half second and shown as live
// text; when the segment ends it gets a final, more careful pass, and that text goes to `onText` (the message box).
// `key` (the session) goes with each request.
export function useVoice(key: string, onText: (text: string) => void, onError: (msg: string) => void) {
  const [state, setState] = useState<VoiceState>('idle')
  const [seconds, setSeconds] = useState(0)
  const [live, setLive] = useState<LiveText>({ stable: '', tail: '' })
  const runRef = useRef<Run | null>(null)
  // Bumped on cancel and on unmount, so that results arriving late are dropped.
  const gen = useRef(0)
  const starting = useRef(false)
  const cb = useRef({ onText, onError })
  cb.current = { onText, onError }
  const stateRef = useRef(state)
  stateRef.current = state

  const showLive = (r: Run) => {
    const before = [...r.waiting.values()].join(' ')
    setLive({ stable: [before, r.current.stable].filter(Boolean).join(' '), tail: r.current.tail })
  }

  const release = (r: Run) => {
    r.node.port.onmessage = null
    r.node.disconnect()
    r.stream.getTracks().forEach((t) => t.stop())
    void r.ctx.close().catch(() => {})
  }

  const livePass = (r: Run) => {
    if (!r.live || r.inFlight || !r.seg.hasSpeech || Date.now() - r.lastLive < LIVE_EVERY_MS) return
    r.inFlight = true
    r.lastLive = Date.now()
    const no = r.segNo
    api
      .transcribe(key, encodeWav(r.seg.audio()), { final: false, prompt: r.said.slice(-200), language: r.lang })
      .then((res) => {
        if (gen.current !== r.id || res === null) return
        r.lang ??= res.language
        if (no !== r.segNo) return
        r.current = r.stab.update(res.text)
        showLive(r)
      })
      .catch(() => {})
      .finally(() => (r.inFlight = false))
  }

  const endSegment = (r: Run) => {
    const audio = r.seg.take()
    const no = r.segNo++
    const shown = [r.current.stable, r.current.tail].filter(Boolean).join(' ')
    r.stab.reset()
    r.current = { stable: '', tail: '' }
    if (!audio) return showLive(r)
    r.heard = true
    if (shown) r.waiting.set(no, shown)
    showLive(r)
    r.finals = r.finals.then(async () => {
      if (gen.current !== r.id) return
      try {
        const res = await api.transcribe(key, encodeWav(audio), { final: true, prompt: r.said.slice(-200), language: r.lang })
        if (gen.current !== r.id || !res) return
        r.lang ??= res.language
        const text = res.text
        if (text && !repeats(r.said, text)) {
          r.said = `${r.said} ${text}`.trim()
          cb.current.onText(text)
        }
      } catch (e) {
        if (gen.current === r.id) cb.current.onError(errorText(e))
      } finally {
        r.waiting.delete(no)
        if (gen.current === r.id) showLive(r)
      }
    })
  }

  const begin = async (id: number) => {
    const status = await api.voiceStatus()
    if (gen.current !== id) return
    if (!status.ready) {
      cb.current.onError(
        status.bin || status.live ? 'Voice input needs a Whisper model: see Settings → Voice input.' : 'Voice input needs whisper.cpp: see Settings → Voice input.'
      )
      return
    }
    if (status.live) void api.warmVoice()
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
    } catch (e) {
      if (gen.current === id) cb.current.onError(`Could not open the microphone: ${errorText(e)}`)
      return
    }
    let ctx: AudioContext | null = null
    try {
      // The context runs at 16 kHz: Chromium resamples the microphone, and the samples are what Whisper reads.
      ctx = new AudioContext({ sampleRate: RATE })
      await ctx.audioWorklet.addModule(workletUrl)
      if (gen.current !== id) throw new Error('cancelled')
      const node = new AudioWorkletNode(ctx, 'pcm-tap')
      ctx.createMediaStreamSource(stream).connect(node)
      const r: Run = {
        id, ctx, stream, node, seg: new Segmenter(), stab: new Stabilizer(), finals: Promise.resolve(), said: '', heard: false,
        live: status.live, inFlight: false, lastLive: 0, segNo: 0, waiting: new Map(), current: { stable: '', tail: '' }
      }
      runRef.current = r
      node.port.onmessage = (e: MessageEvent<Float32Array>) => {
        if (gen.current !== id) return
        if (r.seg.push(e.data)) endSegment(r)
        else livePass(r)
      }
    } catch (e) {
      stream.getTracks().forEach((t) => t.stop())
      void ctx?.close().catch(() => {})
      if (gen.current === id && (e as Error).message !== 'cancelled') cb.current.onError(`Could not record: ${errorText(e)}`)
      return
    }
    setLive({ stable: '', tail: '' })
    setSeconds(0)
    setState('recording')
  }

  const start = useCallback(async () => {
    if (stateRef.current !== 'idle' || starting.current) return
    starting.current = true
    const id = ++gen.current
    try {
      await begin(id)
    } finally {
      starting.current = false
    }
  }, [key])

  const stop = useCallback(() => {
    const r = runRef.current
    if (stateRef.current !== 'recording' || !r) return
    release(r)
    endSegment(r)
    setState('transcribing')
    void r.finals.then(() => {
      if (gen.current !== r.id) return
      runRef.current = null
      if (!r.heard) cb.current.onError('Nothing was heard. Check the microphone and try again.')
      setLive({ stable: '', tail: '' })
      setState('idle')
    })
  }, [key])

  const cancel = useCallback(() => {
    gen.current++
    const r = runRef.current
    runRef.current = null
    if (r) release(r)
    setLive({ stable: '', tail: '' })
    setState('idle')
  }, [])

  const toggle = useCallback(() => {
    if (stateRef.current === 'idle') void start()
    else if (stateRef.current === 'recording') stop()
    else cancel()
  }, [start, stop, cancel])

  useEffect(() => {
    if (state !== 'recording') return
    const t0 = Date.now()
    const t = setInterval(() => {
      const sec = Math.floor((Date.now() - t0) / 1000)
      setSeconds(sec)
      if (sec >= MAX_SECONDS) stop()
    }, 250)
    return () => clearInterval(t)
  }, [state, stop])

  // A different session, or the composer going away, drops the recording: the text belongs to where it started.
  useEffect(() => () => cancel(), [cancel])

  return { state, seconds, live, toggle, stop, cancel }
}
