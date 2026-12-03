import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readImageFile } from '../../src/main/images'
import { isImagePath } from '../../src/shared/file-kinds'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'betools-img-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('isImagePath', () => {
  it('recognizes the supported types, whatever the case', () => {
    for (const n of ['a.png', 'a.JPG', 'a.jpeg', 'a.gif', 'a.webp', 'a.svg', 'a.bmp', 'a.ico', 'a.avif']) expect(isImagePath(`/x/${n}`)).toBe(true)
  })
  it('rejects the rest', () => {
    for (const n of ['a.md', 'a.tf', 'png', 'a.png.txt', 'dir.png/file']) expect(isImagePath(`/x/${n}`)).toBe(false)
  })
})

describe('readImageFile', () => {
  it('returns a data URL with the size', () => {
    const p = join(dir, 'a.svg')
    writeFileSync(p, '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="2"/>')
    const r = readImageFile(p)
    expect(r.url.startsWith('data:image/svg+xml;base64,')).toBe(true)
    expect(r.size).toBeGreaterThan(0)
  })
  it('refuses files that are not images and images over 10 MB', () => {
    const t = join(dir, 'a.txt')
    writeFileSync(t, 'x')
    expect(() => readImageFile(t)).toThrow('not an image')
    const big = join(dir, 'big.png')
    writeFileSync(big, Buffer.alloc(10 * 1024 * 1024 + 1))
    expect(() => readImageFile(big)).toThrow('over 10 MB')
  })
})
