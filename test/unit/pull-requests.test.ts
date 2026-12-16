import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseAzure, parseBitbucket, parseGithub, parseGitlab, pullRequests, resetPullRequests, splitPr } from '../../src/main/pull-requests'
import type { GitRepo } from '../../src/shared/types'

const repo = (web: string, branch = 'feat/healthz', o: Partial<GitRepo> = {}): GitRepo => ({
  root: '/work/api', branch, base: 'main', web, branchUrl: web + '/x', compareUrl: null, unpushedSure: true, add: 0, del: 0, commits: [], files: [], ...o
})

// Servers: what each address answers, and every request with its Authorization.
let answers: [RegExp, unknown][] = []
let asked: { url: string; auth: string | null }[] = []
let bin = ''
const oldPath = process.env.PATH
const cli = (name: string, script: string) => {
  writeFileSync(join(bin, name), `#!/bin/sh\n${script}\n`)
  chmodSync(join(bin, name), 0o755)
}
const log = () => readFileSync(join(bin, 'log'), 'utf8')

beforeEach(() => {
  resetPullRequests()
  answers = []
  asked = []
  bin = mkdtempSync(join(tmpdir(), 'betools-cli-'))
  writeFileSync(join(bin, 'log'), '')
  // No CLI has a session unless the test says so.
  for (const c of ['gh', 'glab', 'az']) cli(c, 'exit 1')
  process.env.PATH = bin + delimiter + '/usr/bin' + delimiter + '/bin'
  vi.stubGlobal('fetch', async (url: string, o: { headers: Record<string, string>; redirect: string }) => {
    expect(o.redirect).toBe('manual')
    asked.push({ url, auth: o.headers.Authorization ?? null })
    const hit = answers.find(([re]) => re.test(decodeURIComponent(url)))
    return hit ? { status: 200, json: async () => hit[1] } : { status: 404, json: async () => ({}) }
  })
})
afterEach(() => {
  process.env.PATH = oldPath
  vi.unstubAllGlobals()
})

describe('state, review and checks of each host', () => {
  it('GitHub', () => {
    const pr = (o: object) => parseGithub({ url: 'u', title: 't', state: 'OPEN', ...o })
    expect(pr({ statusCheckRollup: [{ conclusion: 'SUCCESS' }, { conclusion: 'SKIPPED' }] }).checks).toBe('passing')
    expect(pr({ statusCheckRollup: [{ conclusion: 'SUCCESS' }, { conclusion: '', status: 'IN_PROGRESS' }] }).checks).toBe('running')
    expect(pr({ statusCheckRollup: [{ state: 'PENDING' }, { conclusion: 'FAILURE' }] }).checks).toBe('failing')
    expect(pr({ isDraft: true, statusCheckRollup: [] })).toMatchObject({ state: 'draft', checks: null, review: null })
    expect(pr({ state: 'MERGED', reviewDecision: 'APPROVED' })).toMatchObject({ state: 'merged', review: 'approved' })
  })
  it('GitLab', () => {
    const mr = (o: object, a?: object) => parseGitlab({ web_url: 'u', title: 't', state: 'opened', ...o }, a)
    expect(mr({ head_pipeline: { status: 'running' } }, { approved: true, approved_by: [] })).toMatchObject({ state: 'open', checks: 'running', review: null })
    expect(mr({ draft: true, head_pipeline: { status: 'failed' } })).toMatchObject({ state: 'draft', checks: 'failing' })
    expect(mr({ state: 'merged', head_pipeline: { status: 'success' } }, { approved: true, approved_by: [{}] })).toMatchObject({ state: 'merged', checks: 'passing', review: 'approved' })
    expect(mr({ detailed_merge_status: 'requested_changes' })).toMatchObject({ review: 'changes', checks: null })
  })
  it('Azure DevOps', () => {
    const pr = (o: object, s?: object) => parseAzure({ pullRequestId: 57, title: 't', status: 'active', ...o }, 'https://dev.azure.com/acme/Core/_git/api', s)
    const st = (name: string, state: string) => ({ context: { genre: 'ci', name }, state })
    expect(pr({ reviewers: [{ vote: 10 }, { vote: 0 }] }, { value: [st('build', 'failed'), st('build', 'succeeded')] })).toEqual({
      url: 'https://dev.azure.com/acme/Core/_git/api/pullrequest/57', title: 't', state: 'open', review: 'approved', checks: 'passing'
    })
    expect(pr({ isDraft: true, reviewers: [{ vote: 10 }, { vote: -5 }] }, { value: [st('a', 'succeeded'), st('b', 'pending')] })).toMatchObject({ state: 'draft', review: 'changes', checks: 'running' })
    expect(pr({ status: 'completed' }).state).toBe('merged')
    expect(pr({ status: 'abandoned' }).state).toBe('closed')
  })
  it('Bitbucket', () => {
    const pr = (o: object, s?: object) => parseBitbucket({ title: 't', state: 'OPEN', links: { html: { href: 'u' } }, ...o }, s)
    expect(pr({ participants: [{ approved: true }] }, { values: [{ state: 'SUCCESSFUL' }, { state: 'INPROGRESS' }] })).toMatchObject({ state: 'open', review: 'approved', checks: 'running' })
    expect(pr({ draft: true, participants: [{ approved: true }, { state: 'changes_requested' }] }, { values: [{ state: 'FAILED' }] })).toMatchObject({ state: 'draft', review: 'changes', checks: 'failing' })
    expect(pr({ state: 'SUPERSEDED' }).state).toBe('closed')
  })
})

it('finds the repository and the number in the address of each host', () => {
  expect(splitPr('https://github.com/acme/api/pull/1')).toEqual({ web: 'https://github.com/acme/api', number: 1 })
  expect(splitPr('https://gitlab.acme.example/team/sub/api/-/merge_requests/22')).toEqual({ web: 'https://gitlab.acme.example/team/sub/api', number: 22 })
  expect(splitPr('https://dev.azure.com/acme/Core/_git/api/pullrequest/57')).toEqual({ web: 'https://dev.azure.com/acme/Core/_git/api', number: 57 })
  expect(splitPr('https://bitbucket.org/acme/api/pull-requests/9/diff')).toEqual({ web: 'https://bitbucket.org/acme/api', number: 9 })
})

describe('the pull request of a branch', () => {
  it('Azure DevOps, with the session of az: one token for all, sent only there', async () => {
    const web = 'https://dev.azure.com/acme/Core/_git/api'
    cli('az', `echo "$*" >> ${bin}/log; echo '{"accessToken":"az-token","expires_on":${Math.floor(Date.now() / 1000) + 3600}}'`)
    answers = [
      [/pullrequests\?searchCriteria\.sourceRefName=refs\/heads\/feat\/healthz&/, { value: [{ pullRequestId: 57, title: 'Health check', status: 'active', reviewers: [] }] }],
      [/pullrequests\/57\/statuses/, { value: [] }],
      [/pullrequests\/12\?/, { pullRequestId: 12, title: 'Older', status: 'completed' }]
    ]
    const old = { number: 12, url: `${web}/pullrequest/12`, repo: 'Core/api', at: '2026-12-01T00:00:00Z' }
    const { prs, hints } = await pullRequests([old], [repo(web)])
    expect(prs.map((p) => [p.number, p.repo, p.info?.title, p.info?.state])).toEqual([[12, 'Core/api', 'Older', 'merged'], [57, 'Core/api', 'Health check', 'open']])
    expect(prs[1].url).toBe(`${web}/pullrequest/57`)
    expect(hints).toEqual({})
    expect(log().trim().split('\n')).toEqual(['account get-access-token --resource 499b84ac-1321-427f-aa17-267ca6975798 --output json'])
    expect(asked.every((a) => a.url.startsWith('https://dev.azure.com/acme/Core/') && a.auth === 'Bearer az-token')).toBe(true)
    // Read again soon after: from memory.
    const n = asked.length
    await pullRequests([old], [repo(web)])
    expect(asked.length).toBe(n)
  })

  it('Azure DevOps, with a PAT: az is not used', async () => {
    cli('az', `echo used >> ${bin}/log`)
    answers = [[/pullrequests\?/, { value: [] }]]
    expect(await pullRequests([], [repo('https://dev.azure.com/acme/_git/api')], { AZURE_DEVOPS_EXT_PAT: 'pat' })).toEqual({ prs: [], hints: {} })
    expect(asked).toEqual([expect.objectContaining({ auth: 'Basic ' + Buffer.from(':pat').toString('base64') })])
    expect(asked[0].url).toContain('https://dev.azure.com/acme/api/_apis/git/repositories/api/')
    expect(log()).toBe('')
  })

  it('GitLab of its own, with glab, without giving it GITLAB_TOKEN', async () => {
    process.env.GITLAB_TOKEN = 'for-gitlab-com'
    cli('glab', `echo "$* token=$GITLAB_TOKEN" >> ${bin}/log
case "$*" in
*source_branch=feat%2Fhealthz*) echo '[{"iid":22}]';;
*merge_requests/22/approvals*) echo '{"approved":true,"approved_by":[{}]}';;
*merge_requests/22*) echo '{"iid":22,"title":"Health check","state":"opened","web_url":"https://gitlab.acme.example/team/sub/api/-/merge_requests/22","head_pipeline":{"status":"success"}}';;
*) exit 1;; esac`)
    try {
      const { prs } = await pullRequests([], [repo('https://gitlab.acme.example/team/sub/api')], { GITLAB_TOKEN: 'for-gitlab-com' })
      expect(prs).toEqual([expect.objectContaining({ number: 22, repo: 'team/sub/api', info: expect.objectContaining({ state: 'open', checks: 'passing', review: 'approved' }) })])
    } finally {
      delete process.env.GITLAB_TOKEN
    }
    expect(asked).toEqual([])
    expect(log()).toContain('api --hostname gitlab.acme.example projects/team%2Fsub%2Fapi/merge_requests')
    expect(log()).not.toContain('for-gitlab-com')
  })

  it('GitLab, with GITLAB_TOKEN only for its host', async () => {
    answers = [[/merge_requests\?/, []]]
    await pullRequests([], [repo('https://gitlab.com/acme/api'), repo('https://gitlab.other.example/acme/api', 'x', { root: '/work/other' })], { GITLAB_TOKEN: 'gl' })
    expect(asked.map((a) => [new URL(a.url).host, a.auth])).toEqual([['gitlab.com', 'Bearer gl']])
    asked = []
    await pullRequests([], [repo('https://code.acme.example/acme/api', 'y')], { GITLAB_TOKEN: 'gl', GITLAB_HOST: 'https://code.acme.example' })
    expect(asked.map((a) => [new URL(a.url).host, a.auth])).toEqual([['code.acme.example', 'Bearer gl']])
  })

  it('Bitbucket, with each kind of token', async () => {
    const href = 'https://bitbucket.org/acme/api/pull-requests/9'
    answers = [
      [/pullrequests\?q=source\.branch\.name="feat\/healthz" AND/, { values: [{ id: 9 }] }],
      [/pullrequests\/9\/statuses/, { values: [{ state: 'FAILED' }] }],
      [/pullrequests\/9$/, { id: 9, title: 'Health check', state: 'OPEN', links: { html: { href } } }]
    ]
    const { prs } = await pullRequests([], [repo('https://bitbucket.org/acme/api')], { BITBUCKET_TOKEN: 'bb' })
    expect(prs).toEqual([expect.objectContaining({ number: 9, url: href, info: expect.objectContaining({ title: 'Health check', checks: 'failing' }) })])
    expect(new Set(asked.map((a) => a.auth))).toEqual(new Set(['Bearer bb']))
    resetPullRequests()
    asked = []
    await pullRequests([], [repo('https://bitbucket.org/acme/api')], { BITBUCKET_TOKEN: 'bb', BITBUCKET_EMAIL: 'me@acme.example' })
    expect(asked[0].auth).toBe('Basic ' + Buffer.from('me@acme.example:bb').toString('base64'))
  })

  it('without access it says what to do, only for branches that are on the server, and keeps the noted ones', async () => {
    const noted = { number: 57, url: 'https://dev.azure.com/acme/Core/_git/api/pullrequest/57', repo: 'Core/api', at: '' }
    const r = await pullRequests([noted], [
      repo('https://dev.azure.com/acme/Core/_git/api'),
      repo('https://bitbucket.org/acme/api', 'b', { root: '/work/bb' }),
      repo('https://gitlab.com/acme/api', 'c', { root: '/work/gl', branchUrl: null }),
      repo('https://git.acme.example/acme/api', 'd', { root: '/work/unknown' })
    ])
    expect(r.prs).toEqual([{ ...noted, info: null }])
    expect(Object.keys(r.hints).sort()).toEqual(['/work/api', '/work/bb'])
    expect(r.hints['/work/api']).toContain('az login')
    expect(r.hints['/work/bb']).toContain('BITBUCKET_TOKEN')
    expect(asked.some((a) => a.url.includes('git.acme.example'))).toBe(false)
  })
})
