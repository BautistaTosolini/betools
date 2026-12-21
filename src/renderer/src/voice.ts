import { useCallback, useEffect, useRef, useState } from 'react'
import { encodeWav, rms, RATE } from './wav'

const api = window.clawhip

// Clips shorter than this, or quieter, are not sent: Whisper tends to invent words for silence.
const MIN_SECONDS = 0.4
const MIN_RMS = 0.004
// A recording stops by itself after this long.
export const MAX_SECONDS = 300

export const voiceAvailable = typeof api.transcribe === 'function'

// Recorded audio (webm/opus) to 16 kHz mono samples.
async function toSamples(blob: Blob): Promise<Float32Array> {
  const ctx = new AudioContext()
  try {
    const decoded = await ctx.decodeAudioData(await blob.arrayBuffer())
    const off = new OfflineAudioContext(1, Math.max(1, Math.ceil(decoded.duration * RATE)), RATE)
    const src = off.createBufferSource()
    src.buffer = decoded
    src.connect(off.destination)
    src.start()
    return (await off.startRendering()).getChannelData(0)
  } finally {
    void ctx.close()
  }
}

export type VoiceState = 'idle' | 'recording' | 'transcribing'

// Records from the microphone and hands the transcript to `onText`. `key` (the session) is sent with each request,
// so that cancelling stops only this one. Errors and "nothing heard" go to `onError`.
export function useVoice(key: string, onText: (text: string) => void, onError: (msg: string) => void) {
  const [state, setState] = useState<VoiceState>('idle')
  const [seconds, setSeconds] = useState(0)
  const rec = useRef<{ recorder: MediaRecorder; stream: MediaStream; chunks: Blob[]; cancelled: boolean } | null>(null)
  // Bumped on cancel and on unmount, so that a transcript arriving late is dropped.
  const run = useRef(0)
  const starting = useRef(false)
  const cb = useRef({ onText, onError })
  cb.current = { onText, onError }
  const stateRef = useRef(state)
  stateRef.current = state

  const release = () => {
    rec.current?.stream.getTracks().forEach((t) => t.stop())
    rec.current = null
  }

  const start = useCallback(async () => {
    if (stateRef.current !== 'idle' || starting.current) return
    starting.current = true
    const mine = ++run.current
    try {
      await begin(mine)
    } finally {
      starting.current = false
    }
  }, [key])

  const begin = async (mine: number) => {
    const status = await api.voiceStatus()
    if (run.current !== mine) return
    if (!status.ready) {
      cb.current.onError(
        status.bin ? 'Voice input needs a Whisper model: see Settings → Voice input.' : 'Voice input needs whisper.cpp: see Settings → Voice input.'
      )
      return
    }
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } })
    } catch (e) {
      if (run.current === mine) cb.current.onError(`Could not open the microphone: ${(e as Error).message}`)
      return
    }
    // Cancelled (or another session selected) while the microphone was opening.
    if (run.current !== mine) {
      stream.getTracks().forEach((t) => t.stop())
      return
    }
    const recorder = new MediaRecorder(stream)
    const r = { recorder, stream, chunks: [] as Blob[], cancelled: false }
    rec.current = r
    recorder.ondataavailable = (e) => e.data.size && r.chunks.push(e.data)
    recorder.onstop = async () => {
      r.stream.getTracks().forEach((t) => t.stop())
      if (r.cancelled || run.current !== mine) return
      setState('transcribing')
      try {
        const samples = await toSamples(new Blob(r.chunks, { type: recorder.mimeType }))
        if (samples.length < MIN_SECONDS * RATE || rms(samples) < MIN_RMS) {
          if (run.current === mine) cb.current.onError('Nothing was heard. Check the microphone and try again.')
          return
        }
        const text = await api.transcribe(key, encodeWav(samples))
        if (run.current !== mine) return
        if (text) cb.current.onText(text)
        else cb.current.onError('Nothing was understood. Try again, closer to the microphone.')
      } catch (e) {
        if (run.current === mine) cb.current.onError(String((e as Error).message).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
      } finally {
        if (run.current === mine) setState('idle')
      }
    }
    recorder.start()
    setSeconds(0)
    setState('recording')
  }

  const stop = useCallback(() => {
    if (stateRef.current === 'recording' && rec.current?.recorder.state === 'recording') rec.current.recorder.stop()
  }, [])

  const cancel = useCallback(() => {
    run.current++
    if (rec.current) {
      rec.current.cancelled = true
      if (rec.current.recorder.state !== 'inactive') rec.current.recorder.stop()
      release()
    }
    if (stateRef.current === 'transcribing') void api.cancelTranscribe(key)
    setState('idle')
  }, [key])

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

  return { state, seconds, toggle, cancel }
}
