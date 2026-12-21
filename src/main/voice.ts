import { spawn, type ChildProcess } from 'node:child_process'
import { accessSync, constants, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir, cpus } from 'node:os'
import { basename, delimiter, join } from 'node:path'
import type { VoiceStatus } from '../shared/types'

// Voice input runs whisper.cpp on this machine: the audio never leaves it. betools looks for the program and the
// models in one folder, and for the program on PATH too.
export const VOICE_DIR = () => join(homedir(), '.local', 'share', 'betools', 'whisper')
const BIN_NAMES = ['whisper-cli', 'whisper-cpp']
// When more than one model is there and none was chosen, the first of these that is present is used. On a CPU,
// small is a fair balance for languages other than English; the large ones take a minute per sentence.
const PREFERENCE = ['small', 'base', 'medium', 'large-v3-turbo-q5_0', 'large-v3-turbo', 'tiny']
const TIMEOUT_MS = 120_000

function executable(p: string): boolean {
  try {
    accessSync(p, constants.X_OK)
    return statSync(p).isFile()
  } catch {
    return false
  }
}

export function findWhisper(dir = VOICE_DIR(), path = process.env.PATH ?? ''): string | null {
  for (const name of BIN_NAMES) if (executable(join(dir, name))) return join(dir, name)
  for (const d of path.split(delimiter).filter(Boolean))
    for (const name of BIN_NAMES) if (executable(join(d, name))) return join(d, name)
  return null
}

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
  return { ready: !!bin && !!model, bin, models, model, dir }
}

// whisper.cpp prints one line per segment; with no timestamps they are just text. Non-speech marks
// ("[BLANK_AUDIO]", "(music)", "[ Silence ]") are dropped.
export function cleanTranscript(out: string): string {
  return out
    .split('\n')
    .map((l) => l.replace(/\[[^\]]*\]|\((?:[^)]*\b(?:music|silence|applause|laughter|noise|inaudible)\b[^)]*)\)/gi, '').trim())
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
}

// Whisper encodes 30 s windows (1500 frames) even for a short clip; a smaller audio context for short dictation is
// several times faster. 50 frames a second of 16 kHz 16-bit audio, plus a margin.
export function audioContext(wavBytes: number): number {
  const seconds = Math.max(0, wavBytes - 44) / 2 / 16000
  return Math.min(1500, Math.max(512, Math.ceil(seconds * 50) + 256))
}

export class Transcriber {
  private running = new Map<string, ChildProcess>()

  // `key` identifies who asked (the session), so that a new request or a cancel stops only its own run.
  transcribe(key: string, wav: Uint8Array, opts: { model?: string; language?: string }): Promise<string> {
    const st = voiceStatus(opts.model)
    if (!st.bin) return Promise.reject(new Error(`whisper.cpp was not found: put whisper-cli on PATH or in ${st.dir}`))
    if (!st.model) return Promise.reject(new Error(`No Whisper model in ${st.dir}`))
    this.cancel(key)
    const tmp = mkdtempSync(join(tmpdir(), 'betools-voice-'))
    const file = join(tmp, 'audio.wav')
    writeFileSync(file, wav)
    const threads = Math.max(1, Math.min(8, cpus().length - 2))
    const args = ['-m', join(st.dir, `ggml-${st.model}.bin`), '-f', file, '-l', opts.language || 'auto', '-nt', '-np', '-t', String(threads),
      '-ac', String(audioContext(wav.length))]
    return new Promise((resolve, reject) => {
      const child = spawn(st.bin!, args, { stdio: ['ignore', 'pipe', 'pipe'] })
      this.running.set(key, child)
      let out = ''
      let err = ''
      child.stdout.on('data', (d: Buffer) => (out += d.toString()))
      child.stderr.on('data', (d: Buffer) => (err += d.toString()))
      const timer = setTimeout(() => child.kill('SIGKILL'), TIMEOUT_MS)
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
}
