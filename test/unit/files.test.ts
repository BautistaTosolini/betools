import { describe, expect, it, beforeAll } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { findFiles, gitInfo, headContent, inside, listDir, parseNumstat, parseStatus, watchFolder } from '../../src/main/files'

describe('inside', () => {
  it('resolves paths in the folder and refuses the ones that leave it', () => {
    expect(inside('/home/user/acme', '')).toBe('/home/user/acme')
    expect(inside('/home/user/acme', 'modules/eks')).toBe('/home/user/acme/modules/eks')
    expect(() => inside('/home/user/acme', '../globex')).toThrow(/outside/)
    expect(() => inside('/home/user/acme', '/etc')).toThrow(/outside/)
    expect(() => inside('/home/user/acme', 'a/../../acme-other')).toThrow(/outside/)
  })
})

describe('parseStatus / parseNumstat', () => {
  it('reads porcelain -z, renames included', () => {
    const out = ' M main.tf\0?? new/\0R  b.tf\0a.tf\0!! .terraform/\0'
    expect(parseStatus(out)).toEqual([
      { path: 'main.tf', x: ' ', y: 'M' },
      { path: 'new/', x: '?', y: '?' },
      { path: 'b.tf', x: 'R', y: ' ' },
      { path: '.terraform/', x: '!', y: '!' }
    ])
  })
  it('reads numstat -z, with renames and binaries', () => {
    const m = parseNumstat('40\t5\tmain.tf\0' + '2\t0\t\0a.tf\0b.tf\0' + '-\t-\tlogo.png\0')
    expect(m.get('main.tf')).toEqual({ add: 40, del: 5 })
    expect(m.get('b.tf')).toEqual({ add: 2, del: 0 })
    expect(m.get('logo.png')).toEqual({ add: 0, del: 0 })
  })
})

describe('listDir, gitInfo and findFiles on a real repo', () => {
  let repo: string
  const g = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' })
  beforeAll(() => {
    repo = realpathSync(mkdtempSync(join(tmpdir(), 'betools-files-')))
    g('init', '-q', '-b', 'main')
    g('config', 'user.email', 'dev@example.com')
    g('config', 'user.name', 'Dev')
    mkdirSync(join(repo, 'infra/modules/eks'), { recursive: true })
    writeFileSync(join(repo, 'infra/modules/eks/main.tf'), 'a\nb\nc\n')
    writeFileSync(join(repo, 'infra/root.hcl'), 'x\n')
    writeFileSync(join(repo, '.gitignore'), '.terraform/\n')
    g('add', '.')
    g('commit', '-q', '-m', 'init')
    writeFileSync(join(repo, 'infra/modules/eks/main.tf'), 'a\nB\nc\nd\n')
    writeFileSync(join(repo, 'infra/modules/eks/variables.tf'), 'v1\nv2\n')
    mkdirSync(join(repo, 'infra/.terraform'))
    writeFileSync(join(repo, 'infra/.terraform/lock'), '')
  })

  it('lists a folder: folders first, without .git', () => {
    expect(listDir(repo, '').map((e) => [e.name, e.dir])).toEqual([
      ['infra', true],
      ['.gitignore', false]
    ])
    expect(listDir(repo, 'infra').map((e) => e.name)).toEqual(['.terraform', 'modules', 'root.hcl'])
  })

  it('gives branch, changes and ignored paths relative to a subfolder of the repo', async () => {
    const info = await gitInfo(join(repo, 'infra'))
    expect(info?.branch).toBe('main')
    expect(info?.files['modules/eks/main.tf']).toEqual({ status: 'M', add: 2, del: 1 })
    expect(info?.files['modules/eks/variables.tf']).toEqual({ status: 'U', add: 2, del: 0 })
    expect(info?.ignored).toContain('.terraform/')
  })

  it('reads a file at HEAD, and says why when there is none', async () => {
    expect(await headContent(join(repo, 'infra/modules/eks/main.tf'))).toEqual({ text: 'a\nb\nc\n' })
    expect(await headContent(join(repo, 'infra/modules/eks/variables.tf'))).toEqual({ text: null, reason: 'new-file' })
    const out = realpathSync(mkdtempSync(join(tmpdir(), 'betools-nogit-')))
    writeFileSync(join(out, 'a.txt'), 'x')
    expect(await headContent(join(out, 'a.txt'))).toEqual({ text: null, reason: 'not-git' })
    expect(await headContent(join(out, 'missing.txt'))).toEqual({ text: null, reason: 'not-git' })
  })

  it('returns null outside a repo', async () => {
    expect(await gitInfo(realpathSync(mkdtempSync(join(tmpdir(), 'betools-nogit-'))))).toBeNull()
  })

  it('finds by name first, then by path, without ignored files', async () => {
    expect(await findFiles(repo, 'eks')).toEqual(['infra/modules/eks/main.tf', 'infra/modules/eks/variables.tf'])
    expect(await findFiles(repo, 'ROOT')).toEqual(['infra/root.hcl'])
    expect(await findFiles(repo, 'lock')).toEqual([])
  })
})

describe('watchFolder', () => {
  const denied = (code: string) => (() => {
    throw Object.assign(new Error(code), { code })
  }) as never

  it('with no watchers left in the system, still tells what changes, and stops when closed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'betools-watch-'))
    writeFileSync(join(dir, 'a.txt'), 'a')
    const seen: (string | null)[] = []
    const w = watchFolder(dir, (n) => seen.push(n), denied('EMFILE'))
    writeFileSync(join(dir, 'b.txt'), 'b')
    await expect.poll(() => seen, { timeout: 5000 }).toEqual(['b.txt'])
    w.close()
    writeFileSync(join(dir, 'c.txt'), 'c')
    await new Promise((r) => setTimeout(r, 2300))
    expect(seen).toEqual(['b.txt'])
  }, 10_000)

  it('any other failure (the folder is gone) is the caller\'s', () => {
    expect(() => watchFolder('/nowhere', () => {}, denied('ENOENT'))).toThrow('ENOENT')
  })
})
