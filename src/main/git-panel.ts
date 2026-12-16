import { execFile } from 'node:child_process'
import { watch, type FSWatcher } from 'node:fs'
import { dirname, join } from 'node:path'
import type { GitRepo } from '../shared/types'
import { git, gitInfo } from './files'
import { askGh } from './pull-requests'

// Git panel: what a session did in its repositories, only to look at it and open it in the browser. Everything is read
// from the local repositories and the transcript; the network is only used for pull requests (pull-requests.ts) and, on refresh, to ask
// the server about commits that look unpushed.

const MAX_REPOS = 8
const MAX_COMMITS = 50

// Web address of a repository from its remote, without credentials. Null if the remote is not a web host.
export function webUrl(remote: string): string | null {
  const r = remote.trim().replace(/\/+$/, '').replace(/\.git$/, '')
  const clean = (host: string, path: string): string | null => {
    const p = path.replace(/^\/+/, '')
    if (!host.includes('.') || !p) return null
    // Azure DevOps over SSH: v3/org/project/repo
    const az = /^v3\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(p)
    if (az && /(^|\.)ssh\.dev\.azure\.com$|^vs-ssh\.visualstudio\.com$/.test(host)) return `https://dev.azure.com/${az[1]}/${az[2]}/_git/${az[3]}`
    // Its old address: org.visualstudio.com/[DefaultCollection/]project/_git/repo
    const vs = /^([\w-]+)\.visualstudio\.com$/.exec(host)
    if (vs) return `https://dev.azure.com/${vs[1]}/${p.replace(/^DefaultCollection\//i, '')}`
    // SSH through port 443.
    host = host.replace(/^(?:alt)?ssh\.(github\.com|gitlab\.com|bitbucket\.org)$/, '$1')
    return `https://${host}/${p}`
  }
  const url = /^(https?|ssh|git):\/\/(?:[^@/]*@)?([^:/]+)(?::(\d+))?\/(.+)$/.exec(r)
  if (url) {
    const port = /^http/.test(url[1]) && url[3] ? `:${url[3]}` : ''
    const base = clean(url[2], url[4])
    return base && port ? base.replace(url[2], url[2] + port) : base
  }
  const scp = /^(?:[^@/\s]+@)?([^:/\s]+):(?!\/\/)(.+)$/.exec(r)
  return scp ? clean(scp[1], scp[2]) : null
}

type Host = 'azure' | 'gitlab' | 'bitbucket' | 'github'
const hostOf = (web: string): Host =>
  /dev\.azure\.com|visualstudio\.com/.test(web) ? 'azure' : /\/\/[^/]*gitlab/.test(web) ? 'gitlab' : /\/\/bitbucket\.org/.test(web) ? 'bitbucket' : 'github'
const ref = (b: string) => b.split('/').map(encodeURIComponent).join('/')

export const commitUrl = (web: string, sha: string) => web + { azure: '/commit/', gitlab: '/-/commit/', bitbucket: '/commits/', github: '/commit/' }[hostOf(web)] + sha

export function branchUrl(web: string, branch: string): string {
  return { azure: `${web}?version=GB${encodeURIComponent(branch)}`, gitlab: `${web}/-/tree/${ref(branch)}`, bitbucket: `${web}/branch/${ref(branch)}`, github: `${web}/tree/${ref(branch)}` }[hostOf(web)]
}

// Page that compares the branch with its base (where a PR can be opened).
export function compareUrl(web: string, base: string, branch: string): string {
  const q = encodeURIComponent
  return {
    azure: `${web}/branchCompare?baseVersion=GB${q(base)}&targetVersion=GB${q(branch)}`,
    gitlab: `${web}/-/compare/${ref(base)}...${ref(branch)}`,
    bitbucket: `${web}/branches/compare/${ref(branch)}%0D${ref(base)}`,
    github: `${web}/compare/${ref(base)}...${ref(branch)}`
  }[hostOf(web)]
}

const tryGit = (cwd: string, args: string[]) => git(cwd, args).then((o) => o.trim(), () => '')

// "git@work:org/repo" uses an alias of ~/.ssh/config: its real host is asked to ssh (it does not connect).
const aliases = new Map<string, Promise<string>>()
async function realRemote(remote: string): Promise<string> {
  // Also with a dot: "git@bitbucket.org-work:team/api".
  const m = /^((?:[^@/\s]+@)?)([^:/\s]+):(?!\/\/)(.+)$/.exec(remote)
  if (!m || /^(github\.com|gitlab\.com|bitbucket\.org|ssh\.dev\.azure\.com)$/.test(m[2])) return remote
  if (!aliases.has(m[2]))
    aliases.set(
      m[2],
      new Promise((ok) => execFile('ssh', ['-G', '--', m[2]], { timeout: 3000 }, (_e, out) => ok(/^hostname (\S+)/m.exec(out ?? '')?.[1] ?? m[2])))
    )
  return `${m[1]}${await aliases.get(m[2])}:${m[3]}`
}

// Branch the work goes to: the remote's default one, or main/master.
async function baseRef(top: string, remote: string): Promise<string> {
  const head = remote ? await tryGit(top, ['symbolic-ref', '--short', `refs/remotes/${remote}/HEAD`]) : ''
  if (head) return head
  const list = (remote ? [`${remote}/main`, `${remote}/master`] : []).concat('main', 'master')
  for (const b of list) if (await tryGit(top, ['rev-parse', '--verify', '--quiet', `${b}^{commit}`])) return b
  return ''
}

// What the server has in a branch, asked only when the user refreshes and there are commits that look unpushed: a push to
// a URL (not to the remote's name) does not update the local record of the remote. Never asks for credentials.
function lsRemote(top: string, remote: string, branch: string): Promise<string | null> {
  return new Promise((ok) =>
    execFile(
      'git',
      ['-C', top, 'ls-remote', '--exit-code', '--', remote, `refs/heads/${branch}`],
      { timeout: 6000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'true', SSH_ASKPASS_REQUIRE: 'never', GIT_SSH_COMMAND: 'ssh -o BatchMode=yes -o ConnectTimeout=5' } },
      // Exit code 2: the server answered and the branch is not there.
      (e, out) => ok(e ? ((e as { code?: unknown }).code === 2 ? '' : null) : (/^[0-9a-f]{40,64}/.exec(out)?.[0] ?? null))
    )
  )
}

// GitHub repositories that git cannot read with its own credentials: through gh, with any of its accounts.
async function ghBranch(web: string | null, branch: string): Promise<string | null> {
  const m = /^https:\/\/github\.com\/([^/]+)\/([^/]+)$/.exec(web ?? '')
  const out = m ? await askGh(m[1], ['api', `repos/${m[1]}/${m[2]}/branches/${encodeURIComponent(branch)}`, '--jq', '.commit.sha']) : null
  return out && /^[0-9a-f]{40,64}$/.test(out.trim()) ? out.trim() : null
}

// Last commit the server confirmed for a branch, by repository and branch.
const confirmed = new Map<string, string>()

async function readRepo(top: string, since: string, ask: boolean): Promise<GitRepo | null> {
  const info = await gitInfo(top)
  if (!info) return null
  const detached = info.branch.startsWith('(')
  const remotes = (await tryGit(top, ['remote'])).split('\n').filter(Boolean)
  const tracked = detached ? '' : await tryGit(top, ['config', `branch.${info.branch}.remote`])
  const remote = remotes.includes(tracked) ? tracked : remotes.includes('origin') ? 'origin' : (remotes[0] ?? '')
  const web = remote ? webUrl(await realRemote(await tryGit(top, ['remote', 'get-url', remote]))) : null
  const base = await baseRef(top, remote)
  const baseName = remote && base.startsWith(remote + '/') ? base.slice(remote.length + 1) : base
  const onBase = info.branch === baseName || !base

  // On a branch: what is not in the base. On the base itself: your own commits since the session was created.
  const me = onBase ? await tryGit(top, ['config', 'user.email']) : ''
  const range = onBase ? [`--since=${since}`, ...(me ? [`--author=<${me}>`, '--fixed-strings'] : []), 'HEAD'] : [`${base}..HEAD`]
  const key = `${top}\0${remote}\0${info.branch}`
  const missing = async (): Promise<string> => {
    const known = confirmed.get(key)
    return remote
      ? tryGit(top, ['rev-list', '-n500', 'HEAD', '--not', `--remotes=${remote}`, ...(known ? [known] : []), '--'])
      : tryGit(top, ['rev-list', '-n500', 'HEAD', '--'])
  }
  let local = await missing()
  let asked = false
  if (ask && local && remote && !detached) {
    const sha = (await lsRemote(top, remote, info.branch)) ?? (await ghBranch(web, info.branch))
    if (sha === '') {
      confirmed.delete(key)
      asked = true
    } else if (sha && (await tryGit(top, ['cat-file', '-t', sha])) === 'commit') {
      // A commit that is not here says nothing about ours: it stays as the last fetch left it.
      confirmed.set(key, sha)
      asked = true
    }
    local = await missing()
  }
  const [log, stat] = await Promise.all([
    tryGit(top, ['log', `-n${MAX_COMMITS}`, '--format=%H%x1f%h%x1f%aI%x1f%s', ...range, '--']),
    onBase ? '' : tryGit(top, ['diff', '--shortstat', '--merge-base', base, '--'])
  ])
  const unpushed = new Set(local.split('\n'))
  const pushedBranch = !detached && !!remote && (confirmed.has(key) || !!(await tryGit(top, ['rev-parse', '--verify', '--quiet', `refs/remotes/${remote}/${info.branch}`])))
  return {
    root: top,
    branch: info.branch,
    base: onBase ? '' : baseName,
    web,
    branchUrl: web && pushedBranch ? branchUrl(web, info.branch) : null,
    unpushedSure: asked || !remote,
    compareUrl: web && pushedBranch && !onBase ? compareUrl(web, baseName, info.branch) : null,
    add: Number(/(\d+) insertion/.exec(stat)?.[1] ?? 0),
    del: Number(/(\d+) deletion/.exec(stat)?.[1] ?? 0),
    commits: log
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        const [sha, short, at, subject] = l.split('\x1f')
        const pushed = !unpushed.has(sha)
        return { sha, short, at, subject, pushed, url: web && pushed ? commitUrl(web, sha) : null }
      }),
    files: Object.entries(info.files)
      .map(([path, f]) => ({ path, ...f }))
      .sort((a, b) => a.path.localeCompare(b.path))
  }
}

// Repositories of a session: the one of its folder and those of the files Claude touched or folders it moved to.
export async function sessionRepos(dirs: string[], since: string, ask = false): Promise<GitRepo[]> {
  const tops: string[] = []
  const seen = new Set<string>()
  for (const d of dirs) {
    if (tops.length >= MAX_REPOS) break
    if (seen.has(d)) continue
    seen.add(d)
    // A deleted folder: its closest existing parent is covered by the others.
    const top = await tryGit(d, ['rev-parse', '--show-toplevel'])
    if (top && !tops.includes(top)) tops.push(top)
  }
  const repos = await Promise.all(tops.map((t) => readRepo(t, since, ask).catch(() => null)))
  // Besides the session's own repo, only those with something to show.
  return repos.filter((r, i): r is GitRepo => !!r && (i === 0 || r.commits.length > 0 || r.files.length > 0))
}

export const dirsOf = (cwd: string, cwds: string[], files: string[]): string[] => [...new Set([cwd, ...cwds, ...files.map((f) => dirname(f))])]

// Watches the git folders of some repositories (commits, pushes, fetches and checkouts made anywhere, such as the
// Terminal tab). The files of the working tree are not watched.
export class GitWatcher {
  private readonly repos = new Map<string, FSWatcher[]>()
  private timer: NodeJS.Timeout | undefined

  constructor(private readonly onChange: () => void) {}

  private ping = (_ev: string, name: string | Buffer | null): void => {
    // Locks come and go while git works: the final file counts.
    if (name && String(name).endsWith('.lock')) return
    clearTimeout(this.timer)
    this.timer = setTimeout(this.onChange, 500)
  }

  async set(tops: string[]): Promise<void> {
    for (const [top, ws] of this.repos)
      if (!tops.includes(top)) {
        ws.forEach((w) => w.close())
        this.repos.delete(top)
      }
    for (const top of tops) {
      if (this.repos.has(top)) continue
      const ws: FSWatcher[] = []
      this.repos.set(top, ws)
      // In a worktree, HEAD and the index are its own and the branches belong to the main repository.
      const [own, common] = (await tryGit(top, ['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir'])).split('\n')
      if (this.repos.get(top) !== ws || !own) continue
      for (const [dir, recursive] of [[own, false], ...(common !== own ? [[common, false] as const] : []), [join(common, 'refs'), true]] as const) {
        try {
          const w = watch(dir, { recursive }, this.ping)
          w.on('error', () => w.close())
          ws.push(w)
        } catch {
          // not there, or no more watches available: the panel still reads on focus and after Claude works
        }
      }
    }
  }

  close(): void {
    clearTimeout(this.timer)
    void this.set([])
  }
}
