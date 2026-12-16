import { execFile } from 'node:child_process'
import type { GitRepo, PrLink, PrState, PrView } from '../shared/types'

// Pull requests of the Git panel, only read, on GitHub, GitLab, Azure DevOps and Bitbucket: the ones noted in the
// transcript and the one of each branch, with their title, state, review and checks.
//
// Access, in this order, and nothing is ever asked or stored:
// - GitHub: the gh CLI, with any of its accounts (the active one is not changed).
// - GitLab: the glab CLI, or GITLAB_TOKEN; public projects of gitlab.com need nothing.
// - Azure DevOps: AZURE_DEVOPS_EXT_PAT, or a short-lived token of the session of the az CLI, kept in memory.
// - Bitbucket: BITBUCKET_TOKEN (with BITBUCKET_EMAIL if it is an API token of a user); public repositories need nothing.
// The variables are the ones of the betools session or of the environment. A token only goes to its own host.

export const PR_VARS = ['GITLAB_TOKEN', 'GITLAB_HOST', 'AZURE_DEVOPS_EXT_PAT', 'BITBUCKET_TOKEN', 'BITBUCKET_EMAIL'] as const
export type PrEnv = Partial<Record<(typeof PR_VARS)[number], string>>

function run(bin: string, args: string[], env: Record<string, string | undefined> = {}): Promise<string> {
  return new Promise((ok, fail) =>
    execFile(bin, args, { timeout: 10_000, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, NO_COLOR: '1', ...env } }, (e, out) => (e ? fail(e) : ok(out)))
  )
}

// null: no access, not found or not JSON (a sign-in page).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
async function getJson(url: string, authorization?: string): Promise<Json> {
  try {
    // Redirects are not followed: they would go to a sign-in page, or take the token somewhere else.
    const r = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(8000), headers: { Accept: 'application/json', ...(authorization ? { Authorization: authorization } : {}) } })
    return r.status === 200 ? await r.json() : null
  } catch {
    return null
  }
}

const basic = (user: string, pass: string) => 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64')
const enc = encodeURIComponent

interface Found {
  number: number
  pr: PrState
}

interface Host {
  repo: string // "team/api", to show
  // undefined: could not be read. null: the branch has none.
  byBranch(branch: string): Promise<Found | null | undefined>
  byNumber(n: number): Promise<PrState | undefined>
  // What to do when it cannot be read.
  hint: string
}

const sum = (states: string[], bad: RegExp, good: RegExp): PrState['checks'] =>
  !states.length ? null : states.some((s) => bad.test(s)) ? 'failing' : states.every((s) => good.test(s)) ? 'passing' : 'running'

// ---- GitHub

const GH = { GH_PROMPT_DISABLED: '1' }
const gh = (args: string[], token?: string) => run('gh', args, { ...GH, ...(token ? { GH_TOKEN: token } : {}) })
const FIELDS = 'number,title,url,state,isDraft,reviewDecision,statusCheckRollup'
const ownerToken = new Map<string, string | undefined>()
let accounts: Promise<string[]> | null = null

// With the active account and, if it has no access, with the others signed in to gh, only for that call.
export async function askGh(owner: string, args: string[]): Promise<string | null> {
  if (ownerToken.has(owner)) return gh(args, ownerToken.get(owner)).catch(() => null)
  const first = await gh(args).catch(() => null)
  if (first !== null) {
    ownerToken.set(owner, undefined)
    return first
  }
  accounts ??= gh(['auth', 'status']).then((o) => [...o.matchAll(/Logged in to github\.com account (\S+)/g)].map((m) => m[1]), () => [])
  const list = await accounts
  if (list.length < 2) return null
  for (const a of list) {
    const token = (await gh(['auth', 'token', '-u', a]).catch(() => '')).trim()
    const out = token ? await gh(args, token).catch(() => null) : null
    if (out !== null) {
      ownerToken.set(owner, token)
      return out
    }
  }
  return null
}

export function parseGithub(d: Json): PrState {
  const checks: { status?: string; conclusion?: string; state?: string }[] = d.statusCheckRollup ?? []
  return {
    url: d.url,
    title: d.title,
    state: d.state === 'MERGED' ? 'merged' : d.state === 'CLOSED' ? 'closed' : d.isDraft ? 'draft' : 'open',
    review: d.reviewDecision === 'APPROVED' ? 'approved' : d.reviewDecision === 'CHANGES_REQUESTED' ? 'changes' : null,
    checks: sum(
      checks.map((c) => (c.conclusion || c.state || c.status || '').toUpperCase()),
      /FAILURE|ERROR|TIMED_OUT|CANCELLED|ACTION_REQUIRED/,
      /SUCCESS|NEUTRAL|SKIPPED/
    )
  }
}

const github = (owner: string, name: string): Host => ({
  repo: `${owner}/${name}`,
  hint: 'Sign in with the gh CLI (gh auth login) to see the pull requests of this repository.',
  async byBranch(branch) {
    const out = await askGh(owner, ['pr', 'list', '-R', `${owner}/${name}`, '--head', branch, '--state', 'all', '--limit', '1', '--json', FIELDS])
    if (out === null) return undefined
    const d = JSON.parse(out)[0]
    return d ? { number: d.number, pr: parseGithub(d) } : null
  },
  async byNumber(n) {
    const out = await askGh(owner, ['pr', 'view', String(n), '-R', `${owner}/${name}`, '--json', FIELDS])
    return out === null ? undefined : parseGithub(JSON.parse(out))
  }
})

// ---- GitLab

export function parseGitlab(d: Json, approvals?: Json): PrState {
  const p: string | undefined = d.head_pipeline?.status
  return {
    url: d.web_url,
    title: d.title,
    state: d.state === 'merged' ? 'merged' : d.state === 'closed' ? 'closed' : d.draft ? 'draft' : 'open',
    // Without required approvals GitLab says "approved" from the start: someone has to have approved it.
    review: d.detailed_merge_status === 'requested_changes' ? 'changes' : approvals?.approved && approvals.approved_by?.length ? 'approved' : null,
    checks: p ? sum([p], /failed|canceled/, /success|skipped/) : null
  }
}

const gitlab = (host: string, path: string, env: PrEnv): Host => {
  const own = env.GITLAB_TOKEN && host === (env.GITLAB_HOST ?? 'gitlab.com').replace(/^https?:\/\//, '').replace(/\/.*$/, '')
  const get = async (rest: string): Promise<Json> => {
    const api = `projects/${enc(path)}/${rest}`
    if (own) return getJson(`https://${host}/api/v4/${api}`, `Bearer ${env.GITLAB_TOKEN}`)
    // glab sends GITLAB_TOKEN to whatever host it is given: without it, it uses the session it has for that host.
    const out = await run('glab', ['api', '--hostname', host, api], { GITLAB_TOKEN: undefined, GITLAB_ACCESS_TOKEN: undefined, OAUTH_TOKEN: undefined, GITLAB_HOST: undefined }).catch(() => null)
    if (out !== null)
      try {
        return JSON.parse(out)
      } catch {
        // not JSON: no access
      }
    return host === 'gitlab.com' ? getJson(`https://gitlab.com/api/v4/${api}`) : null
  }
  const byNumber = async (n: number) => {
    const [d, a] = await Promise.all([get(`merge_requests/${n}`), get(`merge_requests/${n}/approvals`)])
    return d?.web_url ? parseGitlab(d, a) : undefined
  }
  return {
    repo: path,
    hint: `Sign in with the glab CLI (glab auth login --hostname ${host}) or add GITLAB_TOKEN to the variables to see the merge requests of this repository.`,
    byNumber,
    async byBranch(branch) {
      const list = await get(`merge_requests?source_branch=${enc(branch)}&state=all&order_by=updated_at&per_page=1`)
      if (!Array.isArray(list)) return undefined
      if (!list.length) return null
      return { number: list[0].iid, pr: (await byNumber(list[0].iid)) ?? parseGitlab(list[0]) }
    }
  }
}

// ---- Azure DevOps

const AZURE_APP = '499b84ac-1321-427f-aa17-267ca6975798' // Azure DevOps, as `az` knows it
let azToken: { value: string; until: number } | null = null
let azAsk: Promise<string> | null = null
function azureToken(): Promise<string> {
  if (azToken && azToken.until > Date.now()) return Promise.resolve(azToken.value)
  azAsk ??= run('az', ['account', 'get-access-token', '--resource', AZURE_APP, '--output', 'json'])
    .then((out) => {
      const d = JSON.parse(out)
      const end = d.expires_on ? Number(d.expires_on) * 1000 : Date.now() + 10 * 60_000
      return { value: String(d.accessToken ?? ''), until: end - 2 * 60_000 }
    })
    // No az or no session: not asked again for a while.
    .catch(() => ({ value: '', until: Date.now() + 2 * 60_000 }))
    .then((t) => {
      azToken = t
      azAsk = null
      return t.value
    })
  return azAsk
}

export function parseAzure(d: Json, web: string, statuses?: Json): PrState {
  const votes: number[] = (d.reviewers ?? []).map((r: { vote?: number }) => r.vote ?? 0)
  // Each check posts several statuses: the last one of each counts.
  const last = new Map<string, string>()
  for (const s of statuses?.value ?? []) last.set(`${s.context?.genre}/${s.context?.name}`, s.state)
  return {
    url: `${web}/pullrequest/${d.pullRequestId}`,
    title: d.title,
    state: d.status === 'completed' ? 'merged' : d.status === 'abandoned' ? 'closed' : d.isDraft ? 'draft' : 'open',
    // -10 rejected, -5 waits for the author, 5 approved with suggestions, 10 approved
    review: votes.some((v) => v < 0) ? 'changes' : votes.some((v) => v > 0) ? 'approved' : null,
    checks: sum([...last.values()].filter((s) => s !== 'notApplicable'), /failed|error/, /succeeded/)
  }
}

// "My%20Project" in the address
function readable(s: string): string {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

const azure = (web: string, org: string, project: string, name: string, env: PrEnv): Host => {
  const api = `https://dev.azure.com/${org}/${project}/_apis/git/repositories/${name}/pullrequests`
  const get = async (rest: string): Promise<Json> => {
    const auth = env.AZURE_DEVOPS_EXT_PAT ? basic('', env.AZURE_DEVOPS_EXT_PAT) : await azureToken().then((t) => t && `Bearer ${t}`)
    return getJson(api + rest, auth || undefined)
  }
  const full = async (d: Json) => parseAzure(d, web, await get(`/${d.pullRequestId}/statuses?api-version=7.1`))
  return {
    repo: `${readable(project)}/${readable(name)}`,
    hint: 'Sign in with the az CLI (az login) or add AZURE_DEVOPS_EXT_PAT to the variables to see the pull requests of this repository.',
    async byBranch(branch) {
      const d = await get(`?searchCriteria.sourceRefName=${enc('refs/heads/' + branch)}&searchCriteria.status=all&$top=1&api-version=7.1`)
      if (!Array.isArray(d?.value)) return undefined
      return d.value.length ? { number: d.value[0].pullRequestId, pr: await full(d.value[0]) } : null
    },
    async byNumber(n) {
      const d = await get(`/${n}?api-version=7.1`)
      return d?.pullRequestId ? full(d) : undefined
    }
  }
}

// ---- Bitbucket

export function parseBitbucket(d: Json, statuses?: Json): PrState {
  const who: { approved?: boolean; state?: string }[] = d.participants ?? []
  return {
    url: d.links?.html?.href,
    title: d.title,
    state: d.state === 'MERGED' ? 'merged' : d.state === 'OPEN' ? (d.draft ? 'draft' : 'open') : 'closed',
    review: who.some((p) => p.state === 'changes_requested') ? 'changes' : who.some((p) => p.approved) ? 'approved' : null,
    checks: sum((statuses?.values ?? []).map((s: { state: string }) => s.state), /FAILED|STOPPED/, /SUCCESSFUL/)
  }
}

const bitbucket = (path: string, env: PrEnv): Host => {
  const t = env.BITBUCKET_TOKEN
  const auth = t ? (env.BITBUCKET_EMAIL ? basic(env.BITBUCKET_EMAIL, t) : `Bearer ${t}`) : undefined
  const get = (rest: string) => getJson(`https://api.bitbucket.org/2.0/repositories/${path}/pullrequests${rest}`, auth)
  const byNumber = async (n: number) => {
    const [d, s] = await Promise.all([get(`/${n}`), get(`/${n}/statuses`)])
    return d?.links?.html?.href ? parseBitbucket(d, s) : undefined
  }
  return {
    repo: path,
    hint: t
      ? 'Bitbucket did not accept BITBUCKET_TOKEN. With an API token of your user, BITBUCKET_EMAIL is needed too.'
      : 'Add BITBUCKET_TOKEN to the variables (and BITBUCKET_EMAIL if it is an API token of your user) to see the pull requests of this repository.',
    byNumber,
    async byBranch(branch) {
      const states = ['OPEN', 'MERGED', 'DECLINED', 'SUPERSEDED'].map((s) => `state="${s}"`).join(' OR ')
      const q = `source.branch.name="${branch.replace(/(["\\])/g, '\\$1')}" AND (${states})`
      const d = await get(`?q=${enc(q)}&sort=-updated_on&pagelen=1`)
      if (!Array.isArray(d?.values)) return undefined
      return d.values.length ? { number: d.values[0].id, pr: (await byNumber(d.values[0].id)) ?? parseBitbucket(d.values[0]) } : null
    }
  }
}

// ---- The panel

// Host of a repository from its web address. A GitLab of its own is recognized by its name or by GITLAB_HOST.
export function hostFor(web: string, env: PrEnv): Host | null {
  const u = /^https:\/\/([^/]+)\/(.+)$/.exec(web)
  if (!u) return null
  const [, host, path] = u
  const two = /^([^/]+)\/([^/]+)$/.exec(path)
  if (host === 'github.com') return two ? github(two[1], two[2]) : null
  if (host === 'bitbucket.org') return two ? bitbucket(path, env) : null
  if (host === 'dev.azure.com') {
    // org/project/_git/repo, or org/_git/repo when both have the same name
    const a = /^([^/]+)\/(?:([^/]+)\/)?_git\/([^/]+)$/.exec(path)
    return a ? azure(web, a[1], a[2] ?? a[3], a[3], env) : null
  }
  const mine = (env.GITLAB_HOST ?? '').replace(/^https?:\/\//, '').replace(/\/.*$/, '')
  return host === mine || /(^|[.-])gitlab([.-]|$)/.test(host) ? gitlab(host, path, env) : null
}

// Repository and number of a pull request from its address.
export function splitPr(url: string): { web: string; number: number } | null {
  const m = /^(https:\/\/[^/]+\/.+?)(?:\/-)?\/(?:pull|merge_requests|pullrequest|pull-requests)\/(\d+)/.exec(url)
  return m ? { web: m[1], number: Number(m[2]) } : null
}

const cache = new Map<string, { at: number; v: unknown }>()
async function cached<T>(key: string, ms: number, read: () => Promise<T>): Promise<T> {
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < ms) return hit.v as T
  const v = await read()
  cache.set(key, { at: Date.now(), v })
  return v
}

export async function pullRequests(links: PrLink[], repos: GitRepo[], env: PrEnv = {}, fresh = false): Promise<PrView> {
  const ms = fresh ? 3_000 : 60_000
  const all = new Map(links.map((l) => [l.url, l]))
  const known = new Map<string, PrState>()
  const hints: Record<string, string> = {}
  await Promise.all(
    repos.map(async (r) => {
      const host = r.web && r.base && !r.branch.startsWith('(') ? hostFor(r.web, env) : null
      if (!host) return
      const found = await cached(`${r.web}\0${r.branch}`, ms, () => host.byBranch(r.branch))
      // Only worth saying for a branch that is on the server.
      if (found === undefined && r.branchUrl) hints[r.root] = host.hint
      if (!found) return
      known.set(found.pr.url, found.pr)
      if (!all.has(found.pr.url)) all.set(found.pr.url, { number: found.number, url: found.pr.url, repo: host.repo, at: '' })
    })
  )
  const prs = await Promise.all(
    [...all.values()].map(async (l) => {
      const at = splitPr(l.url)
      const host = at && hostFor(at.web, env)
      const info = known.get(l.url) ?? (host ? await cached(l.url, ms, () => host.byNumber(at.number)) : undefined)
      return { ...l, info: info ?? null }
    })
  )
  return { prs, hints }
}

// For the tests: forgets answers and tokens.
export function resetPullRequests(): void {
  cache.clear()
  ownerToken.clear()
  accounts = null
  azToken = null
}
