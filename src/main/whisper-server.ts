import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { request } from 'node:http'
import { cpus, tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

// One whisper-server per model, on a Unix socket in a private temporary folder (no TCP port, nothing else can reach
// it). It starts on first use and stops after IDLE_MS without requests, on quit and when the model changes.
const IDLE_MS = 10 * 60_000
const START_MS = 30_000
const REQUEST_MS = 60_000

export interface PassOptions {
  language?: string
  // Text said just before, so that the words of a new segment follow on (spelling, names, punctuation).
  prompt?: string
  // A final pass searches harder (beam search); a live one is greedy and quicker.
  final?: boolean
}

// multipart/form-data body by hand: the server takes the audio and every option as form fields.
export function multipart(fields: Record<string, string>, wav: Uint8Array): { body: Buffer; type: string } {
  const b = `----betools${randomUUID().replace(/-/g, '')}`
  const parts: Buffer[] = []
  for (const [k, v] of Object.entries(fields)) parts.push(Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`))
  parts.push(Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="file"; filename="audio.wav"\r\nContent-Type: audio/wav\r\n\r\n`))
  parts.push(Buffer.from(wav))
  parts.push(Buffer.from(`\r\n--${b}--\r\n`))
  return { body: Buffer.concat(parts), type: `multipart/form-data; boundary=${b}` }
}

export interface ServerResult {
  text: string
  // With language "auto": what was detected ("spanish") and how sure it is (0 to 1).
  language?: string
  probability?: number
}

export class WhisperServer {
  private child: ChildProcess | null = null
  private dir: string | null = null
  private socket = ''
  private key = ''
  private ready: Promise<void> | null = null
  private idle: NodeJS.Timeout | null = null
  // The server answers one request at a time: requests wait their turn here.
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly bin: () => string | null) {}

  private start(model: string): Promise<void> {
    const bin = this.bin()
    if (!bin) return Promise.reject(new Error('whisper-server was not found'))
    if (this.ready && this.key === `${bin}\n${model}`) return this.ready
    this.stop()
    this.key = `${bin}\n${model}`
    this.dir = mkdtempSync(join(tmpdir(), 'betools-whisper-'))
    this.socket = join(this.dir, 'whisper.sock')
    // One thread per physical core was fastest (logical cores share them).
    const threads = Math.max(2, Math.min(8, Math.floor(cpus().length / 2)))
    const child = spawn(bin, ['-m', model, '--host', this.socket, '-t', String(threads), '-nt', '-bs', '5', '-bo', '5'], {
      stdio: ['ignore', 'ignore', 'pipe']
    })
    this.child = child
    let err = ''
    child.stderr?.on('data', (d: Buffer) => (err = (err + d.toString()).slice(-4000)))
    const ready = new Promise<void>((resolve, reject) => {
      const t0 = Date.now()
      const poll = () => {
        if (this.child !== child) return reject(new Error('whisper-server stopped'))
        if (child.exitCode !== null) return reject(new Error(`whisper-server exited: ${err.trim().split('\n').pop() ?? ''}`))
        if (existsSync(this.socket)) return resolve()
        if (Date.now() - t0 > START_MS) return reject(new Error('whisper-server did not start'))
        setTimeout(poll, 100)
      }
      poll()
    })
    child.on('exit', () => {
      if (this.child === child) this.stop()
    })
    this.ready = ready
    ready.catch(() => this.stop())
    return ready
  }

  stop(): void {
    if (this.idle) clearTimeout(this.idle)
    this.idle = null
    const child = this.child
    this.child = null
    this.ready = null
    this.key = ''
    if (child && child.exitCode === null) child.kill('SIGTERM')
    if (this.dir) rmSync(this.dir, { recursive: true, force: true })
    this.dir = null
  }

  // Loads the model ahead of the first pass (when recording starts), so the first words show up sooner.
  // A first pass over half a second of silence too: on a GPU the first one also prepares its shaders, which took
  // seconds off the first phrase.
  warm(model: string): void {
    if (this.ready && this.key.endsWith(`\n${model}`)) return
    const silence = new Uint8Array(44 + 16000)
    silence.set(Buffer.from('RIFF'), 0)
    const v = new DataView(silence.buffer)
    v.setUint32(4, 36 + 16000, true)
    silence.set(Buffer.from('WAVEfmt '), 8)
    v.setUint32(16, 16, true)
    v.setUint16(20, 1, true)
    v.setUint16(22, 1, true)
    v.setUint32(24, 16000, true)
    v.setUint32(28, 32000, true)
    v.setUint16(32, 2, true)
    v.setUint16(34, 16, true)
    silence.set(Buffer.from('data'), 36)
    v.setUint32(40, 16000, true)
    this.transcribe(model, silence, { language: 'en' }).catch(() => {})
  }

  get running(): boolean {
    return !!this.child
  }

  transcribe(model: string, wav: Uint8Array, opts: PassOptions): Promise<ServerResult> {
    const run = async () => {
      await this.start(model)
      if (this.idle) clearTimeout(this.idle)
      try {
        return await this.post(wav, opts)
      } finally {
        this.idle = setTimeout(() => this.stop(), IDLE_MS)
      }
    }
    const p = this.queue.then(run, run)
    this.queue = p.catch(() => {})
    return p
  }

  private post(wav: Uint8Array, opts: PassOptions): Promise<ServerResult> {
    const fields: Record<string, string> = {
      language: opts.language || 'auto',
      // verbose_json also says which language was detected (so that it is detected only once per dictation), but it
      // makes a pass about three times slower: only while detecting.
      response_format: (opts.language || 'auto') === 'auto' ? 'verbose_json' : 'json',
      temperature: '0',
      no_timestamps: 'true',
      beam_size: opts.final ? '5' : '1',
      best_of: opts.final ? '5' : '1'
    }
    if (opts.prompt) fields.prompt = opts.prompt
    const { body, type } = multipart(fields, wav)
    return new Promise((resolve, reject) => {
      const req = request(
        { socketPath: this.socket, path: '/inference', method: 'POST', headers: { 'Content-Type': type, 'Content-Length': body.length }, timeout: REQUEST_MS },
        (res) => {
          let data = ''
          res.setEncoding('utf8')
          res.on('data', (d: string) => (data += d))
          res.on('end', () => {
            try {
              const j = JSON.parse(data) as { text?: string; language?: string; detected_language_probability?: number; error?: string }
              if (res.statusCode !== 200 || j.error) return reject(new Error(`whisper-server: ${j.error ?? res.statusCode}`))
              resolve({ text: j.text ?? '', language: j.language, probability: j.detected_language_probability })
            } catch {
              reject(new Error(`whisper-server answered ${res.statusCode}`))
            }
          })
        }
      )
      req.on('timeout', () => req.destroy(new Error('Transcription took too long')))
      req.on('error', reject)
      req.end(body)
    })
  }
}
