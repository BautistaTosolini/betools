import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync, lstatSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readDoc, readText, writeDoc, writeText } from '../../src/main/docs'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'betools-docs-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('writeDoc', () => {
  it('saves and returns the new version', () => {
    const p = join(dir, 'notes.md')
    writeFileSync(p, '# old\n')
    const before = readDoc(p)
    const after = writeDoc(p, '# new\nñ 日本\n', before.mtime)
    expect(after.text).toBe('# new\nñ 日本\n')
    expect(readFileSync(p, 'utf8')).toBe('# new\nñ 日本\n')
    expect(after.mtime).toBe(readDoc(p).mtime)
  })

  it('refuses to overwrite a file changed on disk, unless told to', () => {
    const p = join(dir, 'plan.md')
    writeFileSync(p, 'v1')
    const stale = readDoc(p).mtime
    // Otro proceso (p. ej. Claude) lo cambia después de abrirlo.
    writeFileSync(p, 'v2 from claude')
    utimesSync(p, new Date(), new Date(Date.now() + 5000))
    expect(() => writeDoc(p, 'mine', stale)).toThrow(/^CONFLICT:/)
    expect(readFileSync(p, 'utf8')).toBe('v2 from claude')
    writeDoc(p, 'mine', null)
    expect(readFileSync(p, 'utf8')).toBe('mine')
  })

  it('keeps permissions and symlinks, and leaves no temp files', () => {
    const real = join(dir, 'real.md')
    const link = join(dir, 'link.md')
    writeFileSync(real, 'a')
    chmodSync(real, 0o640)
    symlinkSync(real, link)
    writeDoc(link, 'b', null)
    expect(lstatSync(link).isSymbolicLink()).toBe(true)
    expect(readFileSync(real, 'utf8')).toBe('b')
    expect(statSync(real).mode & 0o777).toBe(0o640)
    expect(readdirSync(dir).sort()).toEqual(['link.md', 'real.md'])
  })

  it('only edits existing Markdown files', () => {
    const txt = join(dir, 'a.txt')
    writeFileSync(txt, 'x')
    expect(() => writeDoc(txt, 'y', null)).toThrow('Only Markdown files can be edited in betools.')
    expect(readFileSync(txt, 'utf8')).toBe('x')
    expect(() => writeDoc(join(dir, 'missing.md'), 'y', null)).toThrow(/ENOENT/)
    expect(readdirSync(dir)).toEqual(['a.txt'])
  })
})

describe('writeText', () => {
  it('saves any extension and returns the new version', () => {
    const p = join(dir, 'main.tf')
    writeFileSync(p, 'a = 1\n')
    const after = writeText(p, 'a = 2\n# ñ\n', readText(p).mtime)
    expect(readFileSync(p, 'utf8')).toBe('a = 2\n# ñ\n')
    expect(after).toEqual(readText(p))
  })

  it('refuses to overwrite a file changed on disk, unless told to', () => {
    const p = join(dir, 'values.yaml')
    writeFileSync(p, 'v: 1\n')
    const stale = readText(p).mtime
    writeFileSync(p, 'v: 2 # claude\n')
    utimesSync(p, new Date(), new Date(Date.now() + 5000))
    expect(() => writeText(p, 'mine', stale)).toThrow(/^CONFLICT:/)
    expect(readFileSync(p, 'utf8')).toBe('v: 2 # claude\n')
    writeText(p, 'mine', null)
    expect(readFileSync(p, 'utf8')).toBe('mine')
  })

  it('keeps permissions and symlinks, and leaves no temp files', () => {
    const real = join(dir, 'real.sh')
    const link = join(dir, 'link.sh')
    writeFileSync(real, 'a')
    chmodSync(real, 0o750)
    symlinkSync(real, link)
    writeText(link, 'b', null)
    expect(lstatSync(link).isSymbolicLink()).toBe(true)
    expect(readFileSync(real, 'utf8')).toBe('b')
    expect(statSync(real).mode & 0o777).toBe(0o750)
    expect(readdirSync(dir).sort()).toEqual(['link.sh', 'real.sh'])
  })

  it('recreates a deleted file only when overwriting explicitly', () => {
    const p = join(dir, 'gone.py')
    expect(() => writeText(p, 'x', 123)).toThrow(/^CONFLICT:/)
    expect(readdirSync(dir)).toEqual([])
    writeText(p, 'x', null)
    expect(readFileSync(p, 'utf8')).toBe('x')
  })

  it('refuses files over 2 MB', () => {
    const p = join(dir, 'big.txt')
    writeFileSync(p, 'a')
    expect(() => writeText(p, 'a'.repeat(2 * 1024 * 1024 + 1), null)).toThrow(/too large/)
    expect(readFileSync(p, 'utf8')).toBe('a')
  })
})
