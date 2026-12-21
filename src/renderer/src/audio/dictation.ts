import { RATE } from './wav'

// Splits the microphone stream into spoken segments at pauses, so that each one is transcribed from a word boundary
// (Whisper gets the first word wrong when a clip starts mid-word) and silence is never sent (it invents words for it).
const FRAME = 320 // 20 ms
const PRE_ROLL = 0.3 * RATE // kept before the first loud frame, so the first syllable is not cut
const END_SILENCE = 0.6 * RATE // a pause this long ends the segment
const MAX_SEGMENT = 20 * RATE // longer ones end at the next frame
const MIN_SPEECH = 0.25 * RATE // less speech than this is noise (a click, a cough)

export class Segmenter {
  private frames: Float32Array[] = []
  private pending = new Float32Array(0)
  private noise = 0.003
  private speech = 0
  private silence = 0
  private total = 0

  get hasSpeech(): boolean {
    return this.speech >= MIN_SPEECH
  }

  get seconds(): number {
    return this.total / RATE
  }

  // Adds samples; true when the segment just ended (take it with take()).
  push(samples: Float32Array): boolean {
    const all = new Float32Array(this.pending.length + samples.length)
    all.set(this.pending)
    all.set(samples, this.pending.length)
    let i = 0
    let ended = false
    for (; i + FRAME <= all.length; i += FRAME) {
      const f = all.slice(i, i + FRAME)
      let sum = 0
      for (let k = 0; k < FRAME; k++) sum += f[k] * f[k]
      const r = Math.sqrt(sum / FRAME)
      const loud = r > Math.max(0.008, this.noise * 3)
      if (!loud) this.noise = this.noise * 0.95 + r * 0.05
      this.frames.push(f)
      this.total += FRAME
      if (loud) {
        this.speech += FRAME
        this.silence = 0
      } else if (this.speech) this.silence += FRAME
      if (!this.speech) {
        // Nothing said yet: keep only the pre-roll.
        while (this.total > PRE_ROLL) this.total -= this.frames.shift()!.length
      }
      if (this.speech && (this.silence >= END_SILENCE || this.total >= MAX_SEGMENT)) ended = true
    }
    this.pending = all.slice(i)
    return ended
  }

  // The audio of the open segment (for a live pass).
  audio(): Float32Array {
    const out = new Float32Array(this.total)
    let at = 0
    for (const f of this.frames) {
      out.set(f, at)
      at += f.length
    }
    return out
  }

  // Ends the segment: its audio with the trailing silence cut to the pre-roll length, or null if it was only noise.
  take(): Float32Array | null {
    const had = this.hasSpeech
    const cut = Math.max(0, this.silence - PRE_ROLL)
    const a = this.audio()
    this.frames = []
    this.speech = 0
    this.silence = 0
    this.total = 0
    return had ? a.subarray(0, a.length - cut) : null
  }
}

// Case, punctuation and accents aside ("cómo" and "como" are the same word changing its mind).
const norm = (w: string) => w.normalize('NFD').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')

// Live passes of a growing segment change their last words as more audio comes in. A word is shown as settled once two
// passes in a row agree on everything up to it; the rest shows as tentative.
export class Stabilizer {
  private prev: string[] = []
  private stable = 0

  update(text: string): { stable: string; tail: string } {
    const words = text.split(/\s+/).filter(Boolean)
    let n = 0
    while (n < words.length && n < this.prev.length && norm(words[n]) === norm(this.prev[n])) n++
    this.stable = n
    this.prev = words
    return { stable: words.slice(0, this.stable).join(' '), tail: words.slice(this.stable).join(' ') }
  }

  reset(): void {
    this.prev = []
    this.stable = 0
  }
}

// With the text said before as context, Whisper sometimes writes the last sentence again for a short or unclear
// segment. A segment whose text is already at the end of what was said is dropped.
export function repeats(said: string, text: string): boolean {
  const n = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
  const t = n(text)
  return t.split(' ').length >= 3 && n(said.slice(-400)).includes(t)
}
