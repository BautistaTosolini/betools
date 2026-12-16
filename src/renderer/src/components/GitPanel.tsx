import { Empty } from './Empty'
import { Icon } from './Icon'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { GitRepo, PrLink, PrState, Session } from '../../../shared/types'

const api = window.clawhip
type Pr = PrLink & { info: PrState | null }

interface Props {
  session: Session | undefined
  switcher: ReactNode
  onCollapse(): void
  // Opens the file in the editor, with its diff against HEAD.
  onOpenDiff(path: string): void
}

// Last reading per session: coming back to one shows it at once while it is read again.
const last = new Map<string, { repos: GitRepo[]; prs: Pr[] }>()

const LETTER: Record<string, string> = { M: 'Modified', A: 'Added', D: 'Deleted', R: 'Renamed', U: 'Not tracked yet', C: 'Conflict' }
const PR_STATE: Record<PrState['state'], string> = { open: 'Open', draft: 'Draft', merged: 'Merged', closed: 'Closed' }
const CHECKS: Record<NonNullable<PrState['checks']>, string> = { passing: 'Checks pass', failing: 'Checks fail', running: 'Checks running' }

function when(iso: string): string {
  const d = new Date(iso)
  const m = (Date.now() - d.getTime()) / 60_000
  if (m < 1) return 'now'
  if (m < 60) return `${Math.floor(m)}m`
  if (m < 1440) return `${Math.floor(m / 60)}h`
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

export function GitPanel({ session, switcher, onCollapse, onOpenDiff }: Props) {
  const id = session?.id
  const [repos, setRepos] = useState<GitRepo[] | null>(() => (id ? (last.get(id)?.repos ?? null) : null))
  const [prs, setPrs] = useState<Pr[]>(() => (id ? (last.get(id)?.prs ?? []) : []))
  const [hints, setHints] = useState<Record<string, string>>({})
  const [loading, setLoading] = useState(false)
  // Only the last reading counts: a slow one that started before must not replace it.
  const turn = useRef(0)

  const load = useCallback(
    async (fresh = false) => {
      if (!id) return
      setLoading(true)
      const n = ++turn.current
      const mine = () => turn.current === n
      try {
        // Local first; the state of the PRs comes later, from GitHub.
        const [r, links] = await Promise.all([api.gitRepos(id, fresh), api.gitPrLinks(id)])
        if (!mine()) return
        setRepos(r)
        last.set(id, { repos: r, prs: last.get(id)?.prs ?? [] })
        setPrs((prev) => [...links.map((l) => ({ ...l, info: prev.find((p) => p.url === l.url)?.info ?? null })), ...prev.filter((p) => !p.at && !links.some((l) => l.url === p.url))])
        const p = await api.gitPrs(id, fresh)
        if (!mine()) return
        setPrs(p.prs)
        setHints(p.hints)
        last.set(id, { repos: r, prs: p.prs })
      } catch {
        if (mine()) setRepos((r) => r ?? [])
      } finally {
        if (mine()) setLoading(false)
      }
    },
    [id]
  )

  useEffect(() => {
    const seen = id ? last.get(id) : undefined
    setRepos(seen?.repos ?? null)
    setPrs(seen?.prs ?? [])
    setHints({})
    void load()
    // Again after Claude does something (grouped), and when the window gets the focus.
    let t: ReturnType<typeof setTimeout> | undefined
    const soon = () => {
      t ??= setTimeout(() => {
        t = undefined
        void load()
      }, 2000)
    }
    const off = api.onConversation((sid) => sid === id && soon())
    // Commits, pushes and fetches made elsewhere, such as the Terminal tab.
    void api.gitWatch(id ?? null)
    const offGit = api.onGitChanged((sid) => sid === id && void load())
    window.addEventListener('focus', soon)
    return () => {
      off()
      offGit()
      void api.gitWatch(null)
      // Whatever is being read is of another session or of a closed panel.
      turn.current++
      window.removeEventListener('focus', soon)
      clearTimeout(t)
    }
  }, [id, load])

  const open = (url: string) => void api.openExternal(url)
  const sorted = [...prs].sort((a, b) => b.at.localeCompare(a.at))

  return (
    <aside className="card artifacts git-panel">
      <header className="card-header">
        <span className="grip">⠿</span>
        {switcher}
        <span style={{ flex: 1 }} />
        <button className={`icon-btn ${loading ? 'spinning' : ''}`} title="Refresh" aria-label="Refresh" onClick={() => void load(true)}>
          <Icon name="refresh" />
        </button>
        <button className="icon-btn" title="Collapse panel" onClick={onCollapse}>
          <Icon name="right" />
        </button>
      </header>
      <div className="git-body">
        {sorted.length > 0 && (
          <section>
            <h3 className="git-label">
              Pull requests <span>{sorted.length}</span>
            </h3>
            {sorted.map((p) => (
              <button key={p.url} className="git-row git-pr" title={`${p.url}\nOpen in the browser`} onClick={() => open(p.url)}>
                <span className="git-main">
                  <span className="git-title">{p.info?.title ?? (p.url.includes('/merge_requests/') ? `Merge request !${p.number}` : `Pull request #${p.number}`)}</span>
                  <span className="git-meta">
                    {p.url.includes('/merge_requests/') ? '!' : '#'}
                    {p.number} · {p.repo}
                  </span>
                  {p.info && (
                    <span className="git-tags">
                      <span className={`git-state ${p.info.state}`}>{PR_STATE[p.info.state]}</span>
                      {p.info.checks && p.info.state !== 'merged' && p.info.state !== 'closed' && <span className={`git-checks ${p.info.checks}`}>{CHECKS[p.info.checks]}</span>}
                      {p.info.review && <span className={`git-checks ${p.info.review === 'approved' ? 'passing' : 'review'}`}>{p.info.review === 'approved' ? 'Approved' : 'Changes requested'}</span>}
                    </span>
                  )}
                </span>
                <Icon name="external" className="git-ext" />
              </button>
            ))}
          </section>
        )}
        {repos?.map((r) => {
          const ahead = r.commits.filter((c) => !c.pushed).length
          return (
            <section key={r.root} className="git-repo">
              <div className="git-repo-head">
                <span className="git-repo-name" title={r.root}>
                  {r.root.slice(r.root.lastIndexOf('/') + 1)}
                </span>
                {(r.compareUrl ?? r.branchUrl ?? r.web) && (
                  <button className="btn-sm ghost" title={r.compareUrl ? 'Compare the branch with its base in the browser' : 'Open the repository in the browser'} onClick={() => open((r.compareUrl ?? r.branchUrl ?? r.web)!)}>
                    {r.compareUrl ? 'Compare' : 'Open'} <Icon name="external" className="git-ext" />
                  </button>
                )}
              </div>
              <div className="git-branch">
                <span title={r.base ? `${r.branch} → ${r.base}` : r.branch}>
                  {r.branch}
                  {r.base && <span className="git-base"> → {r.base}</span>}
                </span>
                {(r.add > 0 || r.del > 0) && (
                  <span className="git-count">
                    <span className="add">+{r.add}</span> <span className="del">−{r.del}</span>
                  </span>
                )}
              </div>
              {hints[r.root] && <p className="git-note plain">{hints[r.root]}</p>}
              {ahead > 0 && (
                <p className="git-note" title={r.unpushedSure ? undefined : 'According to the last fetch or push from this computer. Refresh asks the server.'}>
                  {ahead} {ahead === 1 ? 'commit' : 'commits'} not pushed{!r.unpushedSure && <span className="git-unsure">, as of the last fetch</span>}
                </p>
              )}
              {r.commits.length > 0 && (
                <>
                  <h3 className="git-label">
                    Commits <span>{r.commits.length}</span>
                  </h3>
                  {r.commits.map((c) => (
                    <button
                      key={c.sha}
                      className="git-row"
                      disabled={!c.url}
                      title={`${c.subject}\n${c.sha}${c.url ? '\nOpen in the browser' : c.pushed ? '' : '\nNot pushed yet: it has no page'}`}
                      onClick={() => c.url && open(c.url)}
                    >
                      <span className="git-main">
                        <span className="git-title">{c.subject}</span>
                        <span className="git-meta">
                          {c.short} · {when(c.at)}
                          {!c.pushed && <span className="git-local"> · not pushed</span>}
                        </span>
                      </span>
                      {c.url && <Icon name="external" className="git-ext" />}
                    </button>
                  ))}
                </>
              )}
              {r.files.length > 0 && (
                <>
                  <h3 className="git-label">
                    Changes <span>{r.files.length}</span>
                  </h3>
                  {r.files.slice(0, 100).map((f) => {
                    const openable = f.status !== 'D' && !f.path.endsWith('/')
                    return (
                      <button
                        key={f.path}
                        className="git-row git-file"
                        disabled={!openable}
                        title={`${f.path}\n${LETTER[f.status]}${openable ? '. Open the diff' : ''}`}
                        onClick={() => onOpenDiff(`${r.root}/${f.path}`)}
                      >
                        <span className={`git-letter s-${f.status}`}>{f.status}</span>
                        <span className="git-path">
                          <bdi>{f.path}</bdi>
                        </span>
                        <span className="git-count">
                          {f.add > 0 && <span className="add">+{f.add}</span>} {f.del > 0 && <span className="del">−{f.del}</span>}
                        </span>
                      </button>
                    )
                  })}
                  {r.files.length > 100 && <p className="git-note plain">{r.files.length - 100} more files</p>}
                </>
              )}
              {!r.commits.length && !r.files.length && <p className="git-note plain">No commits of this session and nothing to commit.</p>}
            </section>
          )
        })}
        {session && repos?.length === 0 && sorted.length === 0 && <Empty title="No repository yet">Pull requests, commits and changes show up here when this session works in a git repository.</Empty>}
        {session && repos === null && <p className="git-empty">Reading the repository…</p>}
      </div>
    </aside>
  )
}
