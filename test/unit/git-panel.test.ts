import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { branchUrl, commitUrl, compareUrl, GitWatcher, sessionRepos, webUrl } from '../../src/main/git-panel'

it.each([
  ['git@github.com:acme/api.git', 'https://github.com/acme/api'],
  ['https://github.com/acme/api.git', 'https://github.com/acme/api'],
  ['https://user:secret@github.com/acme/api.git', 'https://github.com/acme/api'],
  ['ssh://git@gitlab.acme.example:2222/team/sub/api.git', 'https://gitlab.acme.example/team/sub/api'],
  ['https://git.acme.example:8443/team/api', 'https://git.acme.example:8443/team/api'],
  ['git@ssh.dev.azure.com:v3/acme/Core/api', 'https://dev.azure.com/acme/Core/_git/api'],
  ['https://acme@dev.azure.com/acme/Core/_git/api', 'https://dev.azure.com/acme/Core/_git/api'],
  ['https://acme.visualstudio.com/DefaultCollection/Core/_git/api', 'https://dev.azure.com/acme/Core/_git/api'],
  ['acme@vs-ssh.visualstudio.com:v3/acme/Core/api', 'https://dev.azure.com/acme/Core/_git/api'],
  ['ssh://git@altssh.bitbucket.org:443/acme/api.git', 'https://bitbucket.org/acme/api'],
  ['git@bitbucket.org:acme/api.git', 'https://bitbucket.org/acme/api'],
  ['/srv/git/api.git', null],
  ['../api', null],
  ['file:///srv/git/api.git', null]
])('webUrl %s', (remote, web) => expect(webUrl(remote)).toBe(web))

it('builds the pages of each host', () => {
  const gh = 'https://github.com/acme/api', az = 'https://dev.azure.com/acme/Core/_git/api', gl = 'https://gitlab.com/acme/api'
  expect(commitUrl(gh, 'abc')).toBe(`${gh}/commit/abc`)
  expect(commitUrl(gl, 'abc')).toBe(`${gl}/-/commit/abc`)
  expect(branchUrl(gh, 'feat/a#1')).toBe(`${gh}/tree/feat/a%231`)
  expect(branchUrl(az, 'feat/a')).toBe(`${az}?version=GBfeat%2Fa`)
  expect(compareUrl(gh, 'main', 'feat/a')).toBe(`${gh}/compare/main...feat/a`)
  expect(compareUrl(az, 'main', 'feat/a')).toContain('baseVersion=GBmain&targetVersion=GBfeat%2Fa')
})

describe('sessionRepos', () => {
  const root = mkdtempSync(join(tmpdir(), 'betools-git-'))
  const git = (cwd: string, ...a: string[]) =>
    execFileSync('git', ['-c', 'user.email=me@acme.example', '-c', 'user.name=Me', '-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  const commit = (cwd: string, file: string, msg: string) => {
    writeFileSync(join(cwd, file), msg + '\n')
    git(cwd, 'add', '-A')
    git(cwd, 'commit', '-qm', msg)
  }
  const repo = (name: string) => {
    const bare = join(root, name + '.git')
    const work = join(root, name)
    mkdirSync(work)
    git(root, 'init', '-q', '--bare', '-b', 'main', bare)
    git(work, 'init', '-q', '-b', 'main')
    git(work, 'config', 'user.email', 'me@acme.example')
    git(work, 'remote', 'add', 'origin', bare)
    commit(work, 'README.md', 'First')
    git(work, 'push', '-q', '-u', 'origin', 'main')
    return work
  }
  const LONG_AGO = '2020-01-01T00:00:00Z'

  it('lists the commits of the branch, which ones are pushed, and the changes', async () => {
    const work = repo('api')
    git(work, 'switch', '-qc', 'feat/healthz')
    commit(work, 'a.ts', 'Add route')
    git(work, 'push', '-q', '-u', 'origin', 'feat/healthz')
    // Once pushed, the remote gets a web address (only its URL changes).
    git(work, 'remote', 'set-url', 'origin', 'git@github.com:acme/api.git')
    commit(work, 'b.ts', 'Add tests')
    writeFileSync(join(work, 'a.ts'), 'one\ntwo\n')
    mkdirSync(join(work, 'sub'))
    const [r, ...rest] = await sessionRepos([join(work, 'sub'), work, join(root, 'gone')], LONG_AGO)
    expect(rest).toEqual([])
    expect(r).toMatchObject({ branch: 'feat/healthz', base: 'main', web: 'https://github.com/acme/api', compareUrl: 'https://github.com/acme/api/compare/main...feat/healthz' })
    expect(r.commits.map((c) => [c.subject, c.pushed])).toEqual([['Add tests', false], ['Add route', true]])
    expect(r.commits[0].url).toBeNull()
    expect(r.commits[1].url).toBe(`https://github.com/acme/api/commit/${r.commits[1].sha}`)
    expect(r.files).toEqual([{ path: 'a.ts', status: 'M', add: 2, del: 1 }])
    expect(r.add).toBe(3)
  })

  it('on the base branch shows your commits since the session started, and skips other repos without changes', async () => {
    const a = repo('web')
    const b = repo('infra')
    commit(a, 'x.ts', 'Straight to main')
    git(a, '-c', 'user.email=other@acme.example', 'commit', '-q', '--allow-empty', '-m', 'Not mine')
    const list = await sessionRepos([a, b], LONG_AGO)
    expect(list.map((r) => r.root.split('/').pop())).toContain('web')
    expect(list[0]).toMatchObject({ base: '', compareUrl: null })
    expect(list[0].commits.map((c) => c.subject)).toEqual(['Straight to main', 'First'])
    expect((await sessionRepos([a, b], '2099-01-01T00:00:00Z')).map((r) => r.root.split('/').pop())).toEqual(['web'])
  })

  it('a push to a URL: only the server knows, and it is asked on refresh', async () => {
    const work = repo('urlpush')
    const bare = join(root, 'urlpush.git')
    commit(work, 'a.ts', 'Second')
    git(work, 'push', '-q', bare, 'main')
    const read = async (ask: boolean) => {
      const [r] = await sessionRepos([work], LONG_AGO, ask)
      return { pushed: r.commits.map((c) => c.pushed), sure: r.unpushedSure }
    }
    expect(await read(false)).toEqual({ pushed: [false, true], sure: false })
    expect(await read(true)).toEqual({ pushed: [true, true], sure: true })
    // What the server said is remembered by the next readings, which do not ask.
    expect((await read(false)).pushed).toEqual([true, true])
    commit(work, 'b.ts', 'Third')
    expect(await read(true)).toEqual({ pushed: [false, true, true], sure: true })
    // The server has a commit that is not here: nothing is claimed.
    const other = join(root, 'other-clone')
    git(root, 'clone', '-q', bare, other)
    commit(other, 'c.ts', 'From another computer')
    git(other, 'push', '-q', 'origin', 'main')
    expect(await read(true)).toEqual({ pushed: [false, true, true], sure: false })
    // No way to reach it.
    git(work, 'remote', 'set-url', 'origin', join(root, 'gone.git'))
    expect((await read(true)).sure).toBe(false)
  })

  it('a folder outside git gives nothing', async () => expect(await sessionRepos([tmpdir()], LONG_AGO)).toEqual([]))
})

describe('GitWatcher', () => {
  // The inotify limits are per user and shared by every program, so any watch can be refused.
  const denied = (() => {
    throw Object.assign(new Error('EMFILE'), { code: 'EMFILE' })
  }) as never

  it('with no watchers left in the system, still notices commits, also on a nested branch, and stops when closed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'betools-gitwatch-'))
    const g = (...a: string[]) =>
      execFileSync('git', ['-c', 'user.email=me@acme.example', '-c', 'user.name=Me', '-c', 'commit.gpgsign=false', ...a], { cwd: dir, stdio: 'pipe' }).toString().trim()
    g('init', '-q', '-b', 'main')
    g('commit', '-q', '--allow-empty', '-m', 'First')
    let changes = 0
    const w = new GitWatcher(() => changes++, denied)
    await w.set([dir])
    g('commit', '-q', '--allow-empty', '-m', 'Second')
    await expect.poll(() => changes, { timeout: 5000 }).toBeGreaterThan(0)
    // Only a file inside refs/ changes here, two folders down.
    await new Promise((r) => setTimeout(r, 2600))
    changes = 0
    g('update-ref', 'refs/remotes/origin/main', 'HEAD')
    await expect.poll(() => changes, { timeout: 5000 }).toBeGreaterThan(0)
    w.close()
    changes = 0
    g('commit', '-q', '--allow-empty', '-m', 'Third')
    await new Promise((r) => setTimeout(r, 2700))
    expect(changes).toBe(0)
    rmSync(dir, { recursive: true, force: true })
  }, 20_000)
})
