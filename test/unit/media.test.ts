import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { byteRange, mediaResponse } from '../../src/main/media'
import { isVideoPath, mediaUrl } from '../../src/shared/file-kinds'

let dir: string
let file: string
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'betools-media-'))
  file = join(dir, 'a walk #1 100%?.mp4')
  writeFileSync(file, '0123456789')
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const get = (url: string, range?: string) => mediaResponse({ url, headers: new Headers(range ? { range } : {}) })

describe('byteRange', () => {
  it.each([
    ['bytes=0-', { start: 0, end: 9 }],
    ['bytes=4-6', { start: 4, end: 6 }],
    ['bytes=4-99', { start: 4, end: 9 }],
    ['bytes=-3', { start: 7, end: 9 }],
    ['bytes=-99', { start: 0, end: 9 }],
    ['bytes=10-', null],
    ['bytes=6-4', null],
    ['bytes=-', null],
    ['bytes=0-1,4-5', null],
    ['items=0-1', null]
  ])('%s', (h, want) => expect(byteRange(h, 10)).toEqual(want))
})

describe('mediaResponse', () => {
  it('serves the whole video, whatever its name', async () => {
    const r = get(mediaUrl(file))
    expect(r.status).toBe(200)
    expect(r.headers.get('content-type')).toBe('video/mp4')
    expect(r.headers.get('content-length')).toBe('10')
    expect(await r.text()).toBe('0123456789')
  })
  it('serves a piece', async () => {
    const r = get(mediaUrl(file), 'bytes=3-5')
    expect(r.status).toBe(206)
    expect(r.headers.get('content-range')).toBe('bytes 3-5/10')
    expect(await r.text()).toBe('345')
  })
  it('refuses a piece past the end, missing files, folders and anything that is not a video', () => {
    expect(get(mediaUrl(file), 'bytes=10-').status).toBe(416)
    expect(get(mediaUrl(join(dir, 'gone.mp4'))).status).toBe(404)
    expect(get(mediaUrl('/etc/passwd')).status).toBe(403)
    expect(get(`https://local${file}`).status).toBe(403)
    expect(get('betools-media://local/%E0%A4%A.mp4').status).toBe(400)
  })
  it('knows which videos play inside', () => {
    expect(['a.mp4', 'a.MOV', 'a.webm'].every(isVideoPath)).toBe(true)
    expect(['a.mkv', 'a.gif', 'mp4'].some(isVideoPath)).toBe(false)
  })
})
