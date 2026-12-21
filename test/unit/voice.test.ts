import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { cleanTranscript, languageCode, settledLanguage, looksLooped, timeoutFor, voicePrompt, findModels, findWhisper, Transcriber, voiceStatus, VOICE_DIR } from '../../src/main/voice'
import { encodeWav, rms } from '../../src/renderer/src/audio/wav'
import { repeats, Segmenter, Stabilizer } from '../../src/renderer/src/audio/dictation'

const tmp = () => mkdtempSync(join(tmpdir(), 'voice-test-'))
const script = (path: string, body: string) => {
  writeFileSync(path, `#!/bin/sh\n${body}\n`)
  chmodSync(path, 0o755)
}

describe('finding whisper.cpp and its models', () => {
  it('looks in the betools folder first, then on PATH, and skips files that cannot run', () => {
    const dir = tmp()
    const bin = tmp()
    expect(findWhisper(dir, bin)).toBeNull()
    writeFileSync(join(bin, 'whisper-cli'), 'not executable')
    expect(findWhisper(dir, bin)).toBeNull()
    script(join(bin, 'whisper-cpp'), 'true')
    expect(findWhisper(dir, bin)).toBe(join(bin, 'whisper-cpp'))
    script(join(dir, 'whisper-cli'), 'true')
    expect(findWhisper(dir, bin)).toBe(join(dir, 'whisper-cli'))
  })

  it('lists ggml models best first, ignoring other files', () => {
    const dir = tmp()
    for (const f of ['ggml-base.bin', 'ggml-large-v3-turbo-q5_0.bin', 'ggml-small.bin', 'ggml-custom.bin', 'notes.txt', 'small.bin'])
      writeFileSync(join(dir, f), '')
    expect(findModels(dir)).toEqual(['base', 'small', 'large-v3-turbo-q5_0', 'custom'])
    expect(findModels(join(dir, 'missing'))).toEqual([])
  })

  it('uses the chosen model when it is there, and the best one otherwise', () => {
    const dir = tmp()
    script(join(dir, 'whisper-cli'), 'true')
    expect(voiceStatus('', dir)).toMatchObject({ ready: false, models: [], model: null })
    writeFileSync(join(dir, 'ggml-base.bin'), '')
    writeFileSync(join(dir, 'ggml-small.bin'), '')
    expect(voiceStatus('', dir)).toMatchObject({ ready: true, model: 'base', bin: join(dir, 'whisper-cli'), live: false })
    expect(voiceStatus('small', dir).model).toBe('small')
    expect(voiceStatus('gone', dir).model).toBe('base')
  })

  it('keeps the folder under the home directory', () => {
    expect(VOICE_DIR()).toMatch(/\.local\/share\/betools\/whisper$/)
  })
})

describe('transcript text', () => {
  it('joins the lines and drops non-speech marks', () => {
    expect(cleanTranscript('\n Hello there,\n how are you?\n')).toBe('Hello there, how are you?')
    expect(cleanTranscript(' [BLANK_AUDIO]\n')).toBe('')
    expect(cleanTranscript(' >>\n')).toBe('')
    expect(cleanTranscript(' ...\n')).toBe('')
    expect(cleanTranscript('[ Silence ]\n (music playing)\n Ok.\n')).toBe('Ok.')
    // Parentheses in what was said stay.
    expect(cleanTranscript(' run the tests (the slow ones) now\n')).toBe('run the tests (the slow ones) now')
  })

  it('gives long clips more time', () => {
    const wav = (s: number) => 44 + s * 16000 * 2
    expect(timeoutFor(wav(0))).toBe(60_000)
    expect(timeoutFor(wav(10))).toBe(80_000)
    expect(timeoutFor(wav(300))).toBe(660_000)
  })
})

describe('WAV encoding', () => {
  it('writes a 16 kHz mono 16-bit header and clamps the samples', () => {
    const w = encodeWav(new Float32Array([0, 1, -1, 2]))
    const v = new DataView(w.buffer)
    expect(String.fromCharCode(...w.slice(0, 4))).toBe('RIFF')
    expect(String.fromCharCode(...w.slice(8, 12))).toBe('WAVE')
    expect(v.getUint16(22, true)).toBe(1)
    expect(v.getUint32(24, true)).toBe(16000)
    expect(v.getUint16(34, true)).toBe(16)
    expect(v.getUint32(40, true)).toBe(8)
    expect([0, 1, 2, 3].map((i) => v.getInt16(44 + i * 2, true))).toEqual([0, 32767, -32768, 32767])
  })

  it('measures loudness', () => {
    expect(rms(new Float32Array(0))).toBe(0)
    expect(rms(new Float32Array([0.5, -0.5]))).toBeCloseTo(0.5)
  })
})

describe('Transcriber', () => {
  // A fake whisper-cli in a fake home: prints its arguments to a file and a transcript to stdout.
  const setup = (body: string) => {
    const dir = VOICE_DIR()
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'ggml-small.bin'), '')
    script(join(dir, 'whisper-cli'), body)
    return dir
  }

  it('runs whisper-cli on a temporary WAV and returns the cleaned text', async () => {
    const dir = setup(`printf '%s\\n' "$@" > "${'$'}(dirname "$0")/args"; cp "$4" "${'$'}(dirname "$0")/seen.wav"; printf ' Hello world.\\n [BLANK_AUDIO]\\n'`)
    const wav = encodeWav(new Float32Array(16000))
    const text = await new Transcriber().transcribe('s1', wav, { language: 'es', final: true })
    expect(text).toEqual({ text: 'Hello world.' })
    const args = readFileSync(join(dir, 'args'), 'utf8').trim().split('\n')
    expect(args.slice(0, 2)).toEqual(['-m', join(dir, 'ggml-small.bin')])
    expect(args).toEqual(expect.arrayContaining(['-l', 'es', '-nt', '-np']))
    expect(readFileSync(join(dir, 'seen.wav')).equals(Buffer.from(wav))).toBe(true)
    // The temporary audio is gone.
    expect(existsSync(args[args.indexOf('-f') + 1])).toBe(false)
  })

  it('detects the language by default', async () => {
    const dir = setup(`printf '%s\\n' "$@" > "${'$'}(dirname "$0")/args"; echo hi`)
    await new Transcriber().transcribe('s1', encodeWav(new Float32Array(16000)), { final: true })
    const args = readFileSync(join(dir, 'args'), 'utf8').trim().split('\n')
    expect(args[args.indexOf('-l') + 1]).toBe('auto')
  })

  it('reports a failure with the last line of its errors', async () => {
    setup(`echo 'loading' >&2; echo 'error: failed to read the model' >&2; exit 3`)
    await expect(new Transcriber().transcribe('s1', encodeWav(new Float32Array(16000)), { final: true })).rejects.toThrow(/code 3\): error: failed to read the model/)
  })

  it('can be cancelled, and a new request for the same key cancels the old one', async () => {
    setup(`sleep 5; echo late`)
    const t = new Transcriber()
    const first = t.transcribe('s1', encodeWav(new Float32Array(16000)), { final: true })
    const second = t.transcribe('s1', encodeWav(new Float32Array(16000)), { final: true })
    const other = t.transcribe('s2', encodeWav(new Float32Array(16000)), { final: true })
    await expect(first).rejects.toThrow(/cancelled/)
    t.cancel('s1')
    await expect(second).rejects.toThrow(/cancelled/)
    t.cancelAll()
    await expect(other).rejects.toThrow(/cancelled/)
  })

  it('says what is missing when whisper.cpp or the model is not there', async () => {
    const dir = VOICE_DIR()
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
    const t = new Transcriber()
    const saved = process.env.PATH
    process.env.PATH = tmp()
    try {
      await expect(t.transcribe('s1', new Uint8Array(44), { final: true })).rejects.toThrow(/whisper.cpp was not found/)
      script(join(dir, 'whisper-cli'), 'true')
      await expect(t.transcribe('s1', new Uint8Array(44), { final: true })).rejects.toThrow(/No Whisper model/)
    } finally {
      process.env.PATH = saved
    }
  })
})

describe('live dictation', () => {
  const tone = (seconds: number, amp = 0.2) => {
    const a = new Float32Array(Math.round(seconds * 16000))
    for (let i = 0; i < a.length; i++) a[i] = amp * Math.sin((2 * Math.PI * 220 * i) / 16000)
    return a
  }
  const quiet = (seconds: number) => tone(seconds, 0.001)
  // Feeds audio in 100 ms blocks, as the worklet does, and returns the block indexes where a segment ended.
  const feed = (seg: Segmenter, audio: Float32Array) => {
    const ends: number[] = []
    for (let i = 0; i < audio.length; i += 1600) if (seg.push(audio.subarray(i, i + 1600))) ends.push(i / 1600)
    return ends
  }
  const join = (...parts: Float32Array[]) => {
    const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0))
    let at = 0
    for (const p of parts) {
      out.set(p, at)
      at += p.length
    }
    return out
  }

  it('ends a segment at a pause, keeping a little audio before the speech and cutting the silence after it', () => {
    const seg = new Segmenter()
    expect(feed(seg, quiet(2))).toEqual([])
    expect(seg.hasSpeech).toBe(false)
    // Only the pre-roll of the silence is kept.
    expect(seg.seconds).toBeLessThanOrEqual(0.3)
    expect(feed(seg, tone(1.5))).toEqual([])
    expect(seg.hasSpeech).toBe(true)
    const ends = feed(seg, quiet(1))
    expect(ends.length).toBeGreaterThan(0)
    const audio = seg.take()!
    // 0.3 s before + 1.5 s of speech + at most 0.3 s after.
    expect(audio.length / 16000).toBeGreaterThan(1.7)
    expect(audio.length / 16000).toBeLessThanOrEqual(2.15)
    expect(seg.seconds).toBe(0)
  })

  it('does not treat noise or a click as speech, and ends very long segments', () => {
    const seg = new Segmenter()
    feed(seg, join(quiet(1), tone(0.1), quiet(1)))
    expect(seg.take()).toBeNull()
    expect(feed(seg, tone(21)).length).toBeGreaterThan(0)
  })

  it('settles a word once two passes agree on everything up to it', () => {
    const st = new Stabilizer()
    expect(st.update('Hola cómo')).toEqual({ stable: '', tail: 'Hola cómo' })
    expect(st.update('Hola, como estás')).toEqual({ stable: 'Hola, como', tail: 'estás' })
    expect(st.update('Hola como estás hoy')).toEqual({ stable: 'Hola como estás', tail: 'hoy' })
    // A pass that changes an early word takes the settled part back to there.
    expect(st.update('Ola como estás hoy')).toEqual({ stable: '', tail: 'Ola como estás hoy' })
    st.reset()
    expect(st.update('nuevo')).toEqual({ stable: '', tail: 'nuevo' })
  })

  it('drops a segment that repeats what was just said', () => {
    const said = 'Revisa el deploy. Y después corre los tests de integración.'
    expect(repeats(said, 'y después corre los tests de integración')).toBe(true)
    expect(repeats(said, 'Y después corre los tests unitarios')).toBe(false)
    // Short answers can repeat ("sí", "ok").
    expect(repeats('Sí. Ok.', 'ok')).toBe(false)
  })

  it('drops passes that loop or say more than fits in the time', () => {
    expect(looksLooped('y además se encuentra en el mundo y además se encuentra en el mundo y además se encuentra en el mundo', 10)).toBe(true)
    expect(looksLooped(Array(40).fill('palabra').map((w, i) => w + i).join(' '), 2)).toBe(true)
    expect(looksLooped('La joven Aurelia ha sufrido mucho en el mundo', 4)).toBe(false)
  })
})

describe('whisper-server', () => {
  // A fake whisper-server: listens on the --host socket and answers with what it was sent.
  const fakeServer = (dir: string) => {
    const js = join(dir, 'fake-server.cjs')
    writeFileSync(
      js,
      `const http = require('http'); const fs = require('fs'); const a = process.argv; const sock = a[a.indexOf('--host') + 1]
let n = 0
http.createServer((req, res) => { let body = ''; req.setEncoding('latin1'); req.on('data', (d) => (body += d)); req.on('end', () => {
  n++
  const field = (k) => (new RegExp('name="' + k + '"\\\\r\\\\n\\\\r\\\\n([^\\\\r]*)').exec(body) || [])[1]
  fs.appendFileSync(${JSON.stringify(join(dir, 'requests'))}, JSON.stringify({ n, language: field('language'), format: field('response_format'), beam: field('beam_size'), prompt: field('prompt'), wav: body.includes('RIFF') }) + '\\n')
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify({ text: ' pass ' + n + ' [BLANK_AUDIO]\\n', language: 'spanish', detected_language_probability: 0.9 }))
}) }).listen(sock)
process.on('SIGTERM', () => process.exit(0))`
    )
    script(join(dir, 'whisper-server'), `exec "${process.execPath}" "${js}" "$@"`)
  }

  it('keeps one server for many passes, live ones greedy and final ones with beam search, and stops it', async () => {
    const dir = VOICE_DIR()
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'ggml-base.bin'), '')
    fakeServer(dir)
    const t = new Transcriber()
    const wav = encodeWav(new Float32Array(16000))
    const long = encodeWav(new Float32Array(32000))
    // A live pass never settles the language; a final one over 2 s with a sure detection does ("spanish" → "es").
    expect(await t.transcribe('s1', wav, { final: false })).toEqual({ text: 'pass 1', language: undefined })
    expect(await t.transcribe('s1', long, { final: true })).toEqual({ text: 'pass 2', language: 'es' })
    expect(await t.transcribe('s1', wav, { final: true, language: 'es', prompt: 'Hola.' })).toEqual({ text: 'pass 3', language: undefined })
    // Too short for a word: not sent.
    expect(await t.transcribe('s1', encodeWav(new Float32Array(1000)), { final: false })).toBeNull()
    const reqs = readFileSync(join(dir, 'requests'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    expect(reqs).toEqual([
      { n: 1, language: 'auto', format: 'verbose_json', beam: '1', wav: true },
      { n: 2, language: 'auto', format: 'verbose_json', beam: '5', wav: true },
      { n: 3, language: 'es', format: 'json', beam: '5', prompt: 'Hola.', wav: true }
    ])
    expect(t.server.running).toBe(true)
    // Warming the running model does nothing; a new server gets one silent pass to prepare it.
    t.warm()
    expect(readFileSync(join(dir, 'requests'), 'utf8').trim().split('\n')).toHaveLength(3)
    t.stopServer()
    t.warm()
    await expect.poll(() => readFileSync(join(dir, 'requests'), 'utf8').trim().split('\n').length, { timeout: 5000 }).toBe(4)
    expect(JSON.parse(readFileSync(join(dir, 'requests'), 'utf8').trim().split('\n')[3])).toMatchObject({ language: 'en', beam: '1' })
    t.stopServer()
    expect(t.server.running).toBe(false)
  })
})

describe('language and hints', () => {
  it('turns the language whisper-server detected into the code requests take', () => {
    // whisper-server says "spanish"; dropping it made every pass detect the language again (slow, and a short
    // segment could come out in another language).
    expect(languageCode('spanish')).toBe('es')
    expect(languageCode('English')).toBe('en')
    expect(languageCode('es')).toBe('es')
    expect(languageCode('klingon')).toBeUndefined()
    expect(languageCode(undefined)).toBeUndefined()
  })

  it('puts the words you use ahead of what was just said', () => {
    expect(voicePrompt('', '')).toBeUndefined()
    expect(voicePrompt('LLM,  SOC 2\n Terraform', 'Primero el plan.')).toBe('LLM, SOC 2 Terraform Primero el plan.')
    expect(voicePrompt('x'.repeat(500), 'y'.repeat(500))).toHaveLength(300 + 1 + 200)
  })
})

describe('settling the language of a dictation', () => {
  it('keeps a detected language only from a sure final pass over enough speech', () => {
    expect(settledLanguage({ language: 'spanish', probability: 0.9 }, 3, true)).toBe('es')
    // The first live pass of "El pro…" once came out as Arabic.
    expect(settledLanguage({ language: 'arabic', probability: 0.9 }, 0.8, false)).toBeUndefined()
    expect(settledLanguage({ language: 'arabic', probability: 0.9 }, 1, true)).toBeUndefined()
    expect(settledLanguage({ language: 'arabic', probability: 0.3 }, 4, true)).toBeUndefined()
  })
})
