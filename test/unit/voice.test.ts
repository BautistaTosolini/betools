import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { audioContext, cleanTranscript, findModels, findWhisper, Transcriber, voiceStatus, VOICE_DIR } from '../../src/main/voice'
import { encodeWav, rms } from '../../src/renderer/src/wav'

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
    expect(findModels(dir)).toEqual(['small', 'base', 'large-v3-turbo-q5_0', 'custom'])
    expect(findModels(join(dir, 'missing'))).toEqual([])
  })

  it('uses the chosen model when it is there, and the best one otherwise', () => {
    const dir = tmp()
    script(join(dir, 'whisper-cli'), 'true')
    expect(voiceStatus('', dir)).toMatchObject({ ready: false, models: [], model: null })
    writeFileSync(join(dir, 'ggml-base.bin'), '')
    writeFileSync(join(dir, 'ggml-small.bin'), '')
    expect(voiceStatus('', dir)).toMatchObject({ ready: true, model: 'small', bin: join(dir, 'whisper-cli') })
    expect(voiceStatus('base', dir).model).toBe('base')
    expect(voiceStatus('gone', dir).model).toBe('small')
  })

  it('keeps the folder under the home directory', () => {
    expect(VOICE_DIR()).toMatch(/\.local\/share\/betools\/whisper$/)
  })
})

describe('transcript text', () => {
  it('joins the lines and drops non-speech marks', () => {
    expect(cleanTranscript('\n Hello there,\n how are you?\n')).toBe('Hello there, how are you?')
    expect(cleanTranscript(' [BLANK_AUDIO]\n')).toBe('')
    expect(cleanTranscript('[ Silence ]\n (music playing)\n Ok.\n')).toBe('Ok.')
    // Parentheses in what was said stay.
    expect(cleanTranscript(' run the tests (the slow ones) now\n')).toBe('run the tests (the slow ones) now')
  })

  it('shrinks the audio context for short clips, within bounds', () => {
    const wav = (s: number) => 44 + s * 16000 * 2
    expect(audioContext(wav(1))).toBe(512)
    expect(audioContext(wav(10))).toBe(756)
    expect(audioContext(wav(60))).toBe(1500)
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
    const text = await new Transcriber().transcribe('s1', wav, { language: 'es' })
    expect(text).toBe('Hello world.')
    const args = readFileSync(join(dir, 'args'), 'utf8').trim().split('\n')
    expect(args.slice(0, 2)).toEqual(['-m', join(dir, 'ggml-small.bin')])
    expect(args).toEqual(expect.arrayContaining(['-l', 'es', '-nt', '-np', '-ac', '512']))
    expect(readFileSync(join(dir, 'seen.wav')).equals(Buffer.from(wav))).toBe(true)
    // The temporary audio is gone.
    expect(existsSync(args[args.indexOf('-f') + 1])).toBe(false)
  })

  it('detects the language by default', async () => {
    const dir = setup(`printf '%s\\n' "$@" > "${'$'}(dirname "$0")/args"; echo hi`)
    await new Transcriber().transcribe('s1', encodeWav(new Float32Array(10)), {})
    const args = readFileSync(join(dir, 'args'), 'utf8').trim().split('\n')
    expect(args[args.indexOf('-l') + 1]).toBe('auto')
  })

  it('reports a failure with the last line of its errors', async () => {
    setup(`echo 'loading' >&2; echo 'error: failed to read the model' >&2; exit 3`)
    await expect(new Transcriber().transcribe('s1', encodeWav(new Float32Array(10)), {})).rejects.toThrow(/code 3\): error: failed to read the model/)
  })

  it('can be cancelled, and a new request for the same key cancels the old one', async () => {
    setup(`sleep 5; echo late`)
    const t = new Transcriber()
    const first = t.transcribe('s1', encodeWav(new Float32Array(10)), {})
    const second = t.transcribe('s1', encodeWav(new Float32Array(10)), {})
    const other = t.transcribe('s2', encodeWav(new Float32Array(10)), {})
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
      await expect(t.transcribe('s1', new Uint8Array(44), {})).rejects.toThrow(/whisper.cpp was not found/)
      script(join(dir, 'whisper-cli'), 'true')
      await expect(t.transcribe('s1', new Uint8Array(44), {})).rejects.toThrow(/No Whisper model/)
    } finally {
      process.env.PATH = saved
    }
  })
})
