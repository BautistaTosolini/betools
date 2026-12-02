import { beforeAll, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bashFiles, toolFiles } from '../../src/main/tool-files'
import { fileActivity, outsideTree, shortPath } from '../../src/renderer/src/file-activity'
import type { ConversationItem } from '../../src/shared/types'

let root: string
beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'betools-toolfiles-')))
  mkdirSync(join(root, 'acme/infra/modules'), { recursive: true })
  writeFileSync(join(root, 'acme/infra/main.tf'), 'x\n')
  writeFileSync(join(root, 'acme/README.md'), '# Acme\n')
  mkdirSync(join(root, 'globex'))
  writeFileSync(join(root, 'globex/notes.md'), 'n\n')
})

describe('toolFiles', () => {
  it('Read, Edit, Write with absolute or relative paths', () => {
    const cwd = join(root, 'acme')
    expect(toolFiles('Read', { file_path: 'infra/main.tf' }, cwd)).toEqual([{ path: join(cwd, 'infra/main.tf'), kind: 'read' }])
    expect(toolFiles('Edit', { file_path: join(root, 'globex/notes.md') }, cwd)).toEqual([{ path: join(root, 'globex/notes.md'), kind: 'edit' }])
    expect(toolFiles('Write', { file_path: 'new.md' }, cwd)).toEqual([{ path: join(cwd, 'new.md'), kind: 'write' }])
    expect(toolFiles('Read', { file_path: 'x' }, undefined)).toEqual([])
  })
  it('Grep and Glob search a folder (the session folder by default)', () => {
    const cwd = join(root, 'acme')
    expect(toolFiles('Grep', { pattern: 'x' }, cwd)).toEqual([{ path: cwd, kind: 'search', dir: true }])
    expect(toolFiles('Glob', { pattern: '*', path: 'infra' }, cwd)).toEqual([{ path: join(cwd, 'infra'), kind: 'search', dir: true }])
    expect(toolFiles('Grep', { pattern: 'x', path: 'README.md' }, cwd)).toEqual([{ path: join(cwd, 'README.md'), kind: 'read' }])
  })
})

describe('bashFiles', () => {
  it('reads existing paths, follows cd, and skips patterns, flags and missing files', () => {
    const cwd = join(root, 'acme')
    expect(bashFiles(`cd infra && cat main.tf ../README.md missing.txt; grep -rn "main.tf" modules 2>/dev/null`, cwd)).toEqual([
      { path: join(cwd, 'infra/main.tf'), kind: 'read' },
      { path: join(cwd, 'README.md'), kind: 'read' },
      { path: join(cwd, 'infra/modules'), kind: 'search', dir: true }
    ])
  })
  it('outside the folder, quoted paths and ~', () => {
    expect(bashFiles(`sed -n 1,20p "${root}/globex/notes.md"`, join(root, 'acme'))).toEqual([{ path: join(root, 'globex/notes.md'), kind: 'read' }])
  })
  it('writes: redirections, tee, sed -i, cp target; heredoc bodies are not commands', () => {
    const cwd = join(root, 'acme')
    const out = bashFiles(`cat > out.md <<'EOF'\ncat README.md\nEOF\nsed -i s/x/y/ infra/main.tf && echo hi | tee log.txt && cp README.md copy.md`, cwd)
    expect(out).toEqual([
      { path: join(cwd, 'out.md'), kind: 'edit' },
      { path: join(cwd, 'infra/main.tf'), kind: 'edit' },
      { path: join(cwd, 'log.txt'), kind: 'edit' },
      { path: join(cwd, 'README.md'), kind: 'read' },
      { path: join(cwd, 'copy.md'), kind: 'edit' }
    ])
  })
  it('ignores commands that are not about files, like git or npm', () => {
    expect(bashFiles('git status && npm test README.md', join(root, 'acme'))).toEqual([])
  })
})

describe('fileActivity', () => {
  const tool = (at: string, files: { path: string; kind: 'read' | 'edit' }[], done = true, error = false): ConversationItem => ({
    kind: 'tool',
    text: '',
    at,
    tool: { id: at, name: 'Read', input: '', done, error, files }
  })
  it('keeps the last kind, all kinds, counts and whether it is still running; failed tools do not count', () => {
    const now = Date.parse('2026-01-01T10:00:10Z')
    const m = fileActivity(
      [
        tool('2026-01-01T10:00:00Z', [{ path: '/w/acme/a.tf', kind: 'read' }]),
        tool('2026-01-01T10:00:05Z', [{ path: '/w/acme/a.tf', kind: 'edit' }], false),
        tool('2026-01-01T10:00:06Z', [{ path: '/w/acme/b.tf', kind: 'read' }], true, true)
      ],
      0,
      now
    )
    const a = m.get('/w/acme/a.tf')!
    expect([a.kind, [...a.kinds], a.count, a.active]).toEqual(['edit', ['read', 'edit'], 2, true])
    expect(m.has('/w/acme/b.tf')).toBe(false)
    // Desde Clear: lo anterior no cuenta.
    expect(fileActivity([tool('2026-01-01T10:00:00Z', [{ path: '/w/x', kind: 'read' }])], now, now).size).toBe(0)
  })
})

describe('outsideTree / shortPath', () => {
  it('joins single-folder chains and uses ~ for the home folder', () => {
    const t = outsideTree(
      [
        { path: '/home/user/workdir/globex/notes.md', dir: false },
        { path: '/home/user/workdir/globex/infra/main.tf', dir: false },
        { path: '/etc/hosts', dir: false }
      ],
      '/home/user'
    )
    expect(t.map((n) => n.name)).toEqual(['~/workdir/globex', '/etc'])
    expect(t[0].children.map((n) => n.name)).toEqual(['infra', 'notes.md'])
    expect(t[0].path).toBe('/home/user/workdir/globex')
    expect(shortPath('/home/user/acme/a.tf', '/home/user/acme', '/home/user')).toBe('a.tf')
    expect(shortPath('/home/user/globex/a.tf', '/home/user/acme', '/home/user')).toBe('~/globex/a.tf')
  })
})
