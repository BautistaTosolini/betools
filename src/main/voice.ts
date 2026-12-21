import { spawn, type ChildProcess } from 'node:child_process'
import { accessSync, constants, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir, cpus } from 'node:os'
import { basename, delimiter, join } from 'node:path'
import type { VoiceStatus } from '../shared/types'
import { WhisperServer } from './whisper-server'

// Voice input runs whisper.cpp on this machine: the audio never leaves it. betools looks for the program and the
// models in one folder, and for the program on PATH too.
export const VOICE_DIR = () => join(homedir(), '.local', 'share', 'betools', 'whisper')
const BIN_NAMES = ['whisper-cli', 'whisper-cpp']
// When more than one model is there and none was chosen, the first of these that is present is used. On a CPU,
// base keeps up with live dictation (about a second per pass); small is more accurate but several times slower
// unless whisper.cpp runs on a GPU; the large ones take a minute per sentence.
const PREFERENCE = ['base', 'small', 'medium', 'large-v3-turbo-q5_0', 'large-v3-turbo', 'tiny']

function executable(p: string): boolean {
  try {
    accessSync(p, constants.X_OK)
    return statSync(p).isFile()
  } catch {
    return false
  }
}

export function findWhisper(dir = VOICE_DIR(), path = process.env.PATH ?? '', names = BIN_NAMES): string | null {
  for (const name of names) if (executable(join(dir, name))) return join(dir, name)
  for (const d of path.split(delimiter).filter(Boolean))
    for (const name of names) if (executable(join(d, name))) return join(d, name)
  return null
}

// whisper.cpp's HTTP server keeps the model loaded, which live dictation needs (a new whisper-cli per pass would load
// it every time).
export const findWhisperServer = (dir = VOICE_DIR(), path = process.env.PATH ?? '') => findWhisper(dir, path, ['whisper-server'])

// Model names without the ggml- prefix and .bin suffix ("small", "large-v3-turbo-q5_0"), best first.
export function findModels(dir = VOICE_DIR()): string[] {
  let files: string[] = []
  try {
    files = readdirSync(dir)
  } catch {
    return []
  }
  const names = files.map((f) => /^ggml-(.+)\.bin$/.exec(f)?.[1]).filter((n): n is string => !!n)
  const rank = (n: string) => {
    const i = PREFERENCE.indexOf(n)
    return i < 0 ? PREFERENCE.length : i
  }
  return names.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
}

export function voiceStatus(chosen = '', dir = VOICE_DIR()): VoiceStatus {
  const bin = findWhisper(dir)
  const models = findModels(dir)
  const model = models.includes(chosen) ? chosen : (models[0] ?? null)
  const live = !!findWhisperServer(dir)
  return { ready: (!!bin || live) && !!model, bin, models, model, dir, live }
}

// whisper.cpp prints one line per segment; with no timestamps they are just text. Non-speech marks
// ("[BLANK_AUDIO]", "(music)", "[ Silence ]") are dropped.
export function cleanTranscript(out: string): string {
  const text = out
    .split('\n')
    .map((l) => l.replace(/\[[^\]]*\]|\((?:[^)]*\b(?:music|silence|applause|laughter|noise|inaudible)\b[^)]*)\)/gi, '').trim())
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
  // Marks alone (">>", "...", "-") are what it writes for breath or noise.
  return /[\p{L}\p{N}]/u.test(text) ? text : ''
}

// Whisper sometimes loops on a phrase, or writes more than anyone can say in the time. Such a pass is dropped.
export function looksLooped(text: string, seconds: number): boolean {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length > Math.max(8, seconds * 6)) return true
  const seen = new Map<string, number>()
  for (let i = 0; i + 3 <= words.length; i++) {
    const g = words.slice(i, i + 3).join(' ')
    const n = (seen.get(g) ?? 0) + 1
    if (n >= 3) return true
    seen.set(g, n)
  }
  return false
}

// whisper-server names the detected language in full ("spanish"); requests take the code.
const CODES: Record<string, string> = {
  english: 'en', spanish: 'es', portuguese: 'pt', french: 'fr', german: 'de', italian: 'it', dutch: 'nl', catalan: 'ca',
  galician: 'gl', basque: 'eu', polish: 'pl', russian: 'ru', ukrainian: 'uk', turkish: 'tr', japanese: 'ja', chinese: 'zh',
  korean: 'ko', arabic: 'ar', hindi: 'hi', swedish: 'sv', norwegian: 'no', danish: 'da', finnish: 'fi', czech: 'cs',
  romanian: 'ro', hungarian: 'hu', greek: 'el', hebrew: 'he'
}
export function languageCode(name: string | undefined): string | undefined {
  if (!name) return undefined
  const n = name.toLowerCase().trim()
  return /^[a-z]{2,3}$/.test(n) ? n : CODES[n]
}

// The language to keep for the rest of a dictation. Only from a final pass over enough speech and a sure detection:
// the first live pass hears half a word, and once took Spanish for Arabic, which then held for every segment.
export function settledLanguage(r: { language?: string; probability?: number }, seconds: number, final: boolean): string | undefined {
  if (!final || seconds < 1.5 || (r.probability ?? 0) < 0.6) return undefined
  return languageCode(r.language)
}

// Words Whisper should spell as you do (product names, acronyms, English terms), sent ahead of the context.
export function voicePrompt(vocabulary: string, said?: string): string | undefined {
  const words = vocabulary.replace(/\s+/g, ' ').trim().slice(0, 300)
  const p = [words, (said ?? '').slice(-200)].filter(Boolean).join(' ')
  return p || undefined
}

export interface VoiceResult {
  text: string
  // The language whisper detected, when it was asked to detect it.
  language?: string
}

export interface VoiceOptions {
  model?: string
  language?: string
  prompt?: string
  // A live pass while you speak (may be skipped) or the final one of a segment.
  final?: boolean
}

// Time allowed for a clip: whisper.cpp on a CPU takes a few seconds per 30 s window.
export function timeoutFor(wavBytes: number): number {
  const seconds = Math.max(0, wavBytes - 44) / 2 / 16000
  return 60_000 + Math.ceil(seconds) * 2_000
}

export class Transcriber {
  private running = new Map<string, ChildProcess>()
  readonly server = new WhisperServer(() => findWhisperServer())

  // `key` identifies who asked (the session), so that a new request or a cancel stops only its own run. With
  // whisper-server every pass goes there; without it, live passes are skipped (null) and final ones run whisper-cli.
  async transcribe(key: string, wav: Uint8Array, opts: VoiceOptions): Promise<VoiceResult | null> {
    const st = voiceStatus(opts.model)
    if (!st.bin && !st.live) throw new Error(`whisper.cpp was not found: put whisper-cli on PATH or in ${st.dir}`)
    if (!st.model) throw new Error(`No Whisper model in ${st.dir}`)
    const seconds = Math.max(0, wav.length - 44) / 32000
    // Too short to hold a word (whisper-server rejects some of these).
    if (seconds < 0.2) return opts.final ? { text: '' } : null
    if (st.live) {
      const r = await this.server.transcribe(join(st.dir, `ggml-${st.model}.bin`), wav, opts)
      const text = cleanTranscript(r.text)
      if (looksLooped(text, seconds)) return opts.final ? { text: '' } : null
      return { text, language: (opts.language || 'auto') === 'auto' ? settledLanguage(r, seconds, !!opts.final) : undefined }
    }
    if (!opts.final) return null
    const text = await this.cli(key, st, wav, opts)
    return { text: looksLooped(text, seconds) ? '' : text }
  }

  private cli(key: string, st: VoiceStatus, wav: Uint8Array, opts: VoiceOptions): Promise<string> {
    this.cancel(key)
    const tmp = mkdtempSync(join(tmpdir(), 'betools-voice-'))
    const file = join(tmp, 'audio.wav')
    writeFileSync(file, wav)
    const threads = Math.max(1, Math.min(8, cpus().length - 2))
    const args = ['-m', join(st.dir, `ggml-${st.model}.bin`), '-f', file, '-l', opts.language || 'auto', '-nt', '-np', '-t', String(threads)]
    if (opts.prompt) args.push('--prompt', opts.prompt)
    return new Promise((resolve, reject) => {
      const child = spawn(st.bin!, args, { stdio: ['ignore', 'pipe', 'pipe'] })
      this.running.set(key, child)
      let out = ''
      let err = ''
      child.stdout.on('data', (d: Buffer) => (out += d.toString()))
      child.stderr.on('data', (d: Buffer) => (err += d.toString()))
      const timer = setTimeout(() => child.kill('SIGKILL'), timeoutFor(wav.length))
      const done = () => {
        clearTimeout(timer)
        if (this.running.get(key) === child) this.running.delete(key)
        rmSync(tmp, { recursive: true, force: true })
      }
      child.on('error', (e) => {
        done()
        reject(new Error(`Could not run ${basename(st.bin!)}: ${e.message}`))
      })
      child.on('close', (code, signal) => {
        done()
        if (signal) return reject(new Error(signal === 'SIGKILL' ? 'Transcription took too long' : 'Transcription cancelled'))
        if (code !== 0) return reject(new Error(`${basename(st.bin!)} failed (code ${code}): ${err.trim().split('\n').pop() ?? ''}`))
        resolve(cleanTranscript(out))
      })
    })
  }

  cancel(key: string): void {
    const child = this.running.get(key)
    if (!child) return
    this.running.delete(key)
    child.kill('SIGTERM')
  }

  cancelAll(): void {
    for (const k of [...this.running.keys()]) this.cancel(k)
  }

  warm(model?: string): void {
    const st = voiceStatus(model)
    if (st.live && st.model) this.server.warm(join(st.dir, `ggml-${st.model}.bin`))
  }

  // On quit, and when the model changes.
  stopServer(): void {
    this.server.stop()
  }
}
