import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { FileEntry, GitFile, GitInfo, Session } from '../../../shared/types'

const api = window.clawhip

interface Props {
  session: Session | undefined
  switcher: ReactNode
  onCollapse(): void
  // Abre el archivo como pestaña: los .md en el visor de documentos, el resto de solo lectura.
  onOpenFile(path: string): void
}

const fmtDate = (ms: number) =>
  ms ? new Date(ms).toLocaleString('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).replace(',', '') : ''

// Carpetas abiertas, por carpeta de sesión: se recuerdan entre reinicios.
const openKey = (cwd: string) => `filesOpen:${cwd}`
function loadOpen(cwd: string): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(openKey(cwd)) ?? '[]') as string[])
  } catch {
    return new Set()
  }
}
function saveOpen(cwd: string, open: Set<string>): void {
  try {
    localStorage.setItem(openKey(cwd), JSON.stringify([...open]))
  } catch {
    // sin storage: se recuerdan hasta cerrar la app
  }
}

interface Agg {
  add: number
  del: number
  n: number
}

// Cambios de git sumados por carpeta (para mostrar "+12 -3 M:2" en cada carpeta con cambios adentro).
function aggregate(git: GitInfo | null): Map<string, Agg> {
  const out = new Map<string, Agg>()
  if (!git) return out
  for (const [path, f] of Object.entries(git.files)) {
    const clean = path.replace(/\/$/, '')
    const parts = clean.split('/')
    for (let i = 0; i < parts.length - (path.endsWith('/') ? 0 : 1); i++) {
      const dir = parts.slice(0, i + 1).join('/')
      if (dir === clean && !path.endsWith('/')) continue
      const a = out.get(dir) ?? { add: 0, del: 0, n: 0 }
      a.add += f.add
      a.del += f.del
      a.n++
      out.set(dir, a)
    }
    const root = out.get('') ?? { add: 0, del: 0, n: 0 }
    root.add += f.add
    root.del += f.del
    root.n++
    out.set('', root)
  }
  return out
}

// Consultas de estado por ruta. Las carpetas nuevas e ignoradas se buscan subiendo por las carpetas de la ruta
// (no recorriendo todos los cambios del repo en cada fila).
interface Lookup {
  status(rel: string): GitFile | null
  ignored(rel: string): boolean
}
function lookup(git: GitInfo | null): Lookup {
  if (!git) return { status: () => null, ignored: () => false }
  const ignored = new Set(git.ignored)
  const ancestors = (rel: string) => {
    const parts = rel.split('/')
    return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join('/') + '/')
  }
  return {
    status(rel) {
      const own = git.files[rel] ?? git.files[rel + '/']
      if (own) return own
      for (const a of ancestors(rel)) if (git.files[a]) return git.files[a]
      return null
    },
    ignored(rel) {
      if (ignored.has(rel) || ignored.has(rel + '/')) return true
      return ancestors(rel).some((a) => ignored.has(a))
    }
  }
}

function Changes({ add, del, letter }: { add: number; del: number; letter?: string }) {
  return (
    <span className="file-changes">
      {add > 0 && <span className="add">+{add}</span>}
      {del > 0 && <span className="del">-{del}</span>}
      {letter && <span className={`letter s-${letter[0]}`}>{letter}</span>}
    </span>
  )
}

export function FilesPanel({ session, switcher, onCollapse, onOpenFile }: Props) {
  const id = session?.id
  const cwd = session?.cwd ?? ''
  const [dirs, setDirs] = useState<Record<string, FileEntry[]>>({})
  const [open, setOpenState] = useState<Set<string>>(() => (cwd ? loadOpen(cwd) : new Set()))
  const [git, setGit] = useState<GitInfo | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [rootError, setRootError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [found, setFound] = useState<string[] | null>(null)
  const [menu, setMenu] = useState<{ x: number; y: number; rel: string; dir: boolean } | null>(null)
  const openRef = useRef(open)
  openRef.current = open

  const setOpen = (next: Set<string>) => {
    setOpenState(next)
    if (cwd) saveOpen(cwd, next)
  }

  const load = useCallback(
    (rel: string) => {
      if (!id) return
      api.listFiles(id, rel).then(
        (list) => {
          setDirs((d) => ({ ...d, [rel]: list }))
          if (!rel) setRootError(null)
        },
        (e) => {
          // La carpeta de la sesión no se puede leer: se dice por qué. Una carpeta abierta que ya no existe se cierra.
          if (!rel) setRootError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e))
          else setOpenState((o) => (o.has(rel) ? new Set([...o].filter((p) => p !== rel)) : o))
        }
      )
    },
    [id]
  )
  const reloadAll = useCallback(() => {
    if (!id) return
    load('')
    for (const rel of openRef.current) load(rel)
    api.gitInfo(id).then(setGit, () => setGit(null))
  }, [id, load])

  useEffect(() => {
    setDirs({})
    setGit(null)
    setError(null)
    setRootError(null)
    setQuery('')
    setFound(null)
    if (!id) return
    const o = loadOpen(cwd)
    openRef.current = o
    setOpenState(o)
    reloadAll()
    const off = api.onFilesChanged((sid) => sid === id && reloadAll())
    window.addEventListener('focus', reloadAll)
    return () => {
      off()
      window.removeEventListener('focus', reloadAll)
      void api.watchFiles(id, [])
    }
  }, [id, cwd, reloadAll])

  // Se vigilan la raíz y las carpetas abiertas.
  useEffect(() => {
    if (id) void api.watchFiles(id, ['', ...open])
  }, [id, open])

  // Búsqueda por nombre, con una pausa corta mientras se escribe.
  useEffect(() => {
    if (!id || !query.trim()) return setFound(null)
    const t = setTimeout(() => api.findFiles(id, query).then(setFound, () => setFound([])), 150)
    return () => clearTimeout(t)
  }, [id, query])

  useEffect(() => {
    if (!menu) return
    const close = () => setMenu(null)
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close()
    window.addEventListener('mousedown', close)
    window.addEventListener('keydown', onKey)
    window.addEventListener('blur', close)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('blur', close)
    }
  }, [menu])

  const agg = useMemo(() => aggregate(git), [git])
  const look = useMemo(() => lookup(git), [git])
  const abs = (rel: string) => (rel ? `${cwd}/${rel}` : cwd)

  const toggle = (rel: string) => {
    const next = new Set(open)
    if (next.has(rel)) {
      // Al cerrar una carpeta se cierran también las de adentro.
      for (const p of next) if (p === rel || p.startsWith(rel + '/')) next.delete(p)
    } else {
      next.add(rel)
      load(rel)
    }
    setOpen(next)
  }

  const openFile = (rel: string) => {
    setError(null)
    onOpenFile(abs(rel))
  }

  const run = async (action: () => Promise<unknown> | unknown) => {
    setMenu(null)
    try {
      await action()
    } catch (e) {
      setError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e))
    }
  }

  const row = (rel: string, e: FileEntry, depth: number): ReactNode => {
    const st = look.status(rel)
    const a = e.dir ? agg.get(rel) : undefined
    const isOpen = e.dir && open.has(rel)
    const letter = e.dir ? (st?.status === 'U' ? 'U' : a ? `M:${a.n}` : undefined) : st?.status
    return (
      <li key={rel}>
        <div
          className={`file-row ${e.dir ? 'dir' : 'file'} ${look.ignored(rel) ? 'ignored' : ''} ${st ? `s-${st.status}` : a ? 's-M' : ''}`}
          style={{ paddingLeft: 8 + depth * 14 }}
          title={`${rel}${e.mtime ? `\nModified ${fmtDate(e.mtime)}` : ''}`}
          onClick={() => (e.dir ? toggle(rel) : openFile(rel))}
          onContextMenu={(ev) => {
            ev.preventDefault()
            setMenu({ x: ev.clientX, y: ev.clientY, rel, dir: e.dir })
          }}
        >
          <span className="file-chevron">{e.dir ? (isOpen ? '▾' : '▸') : ''}</span>
          <span className={`file-icon ${e.dir ? 'dir' : ''}`} />
          <span className="file-name">
            {e.name}
            {e.link && <span className="file-link"> ↗</span>}
          </span>
          <span className="file-date">{fmtDate(e.mtime)}</span>
          {e.dir ? a && st?.status !== 'U' ? <Changes add={a.add} del={a.del} letter={letter} /> : letter && <Changes add={0} del={0} letter={letter} /> : st && <Changes add={st.add} del={st.del} letter={letter} />}
        </div>
        {isOpen && (
          <ul>
            {(dirs[rel] ?? []).map((c) => row(`${rel}/${c.name}`, c, depth + 1))}
            {dirs[rel]?.length === 0 && (
              <li className="file-empty" style={{ paddingLeft: 8 + (depth + 1) * 14 + 26 }}>
                Empty folder
              </li>
            )}
          </ul>
        )}
      </li>
    )
  }

  const total = agg.get('')
  const name = cwd.slice(cwd.lastIndexOf('/') + 1) || cwd

  return (
    <aside className="card artifacts files">
      <header className="card-header">
        {switcher}
        <span style={{ flex: 1 }} />
        <button className="icon-btn" title="Collapse all folders" disabled={!open.size} onClick={() => setOpen(new Set())}>
          ⊟
        </button>
        <button className="icon-btn" title="Refresh" onClick={reloadAll}>
          ↻
        </button>
        <button className="icon-btn" title="Collapse panel" onClick={onCollapse}>
          »
        </button>
      </header>
      {session && (
        <div className="files-head">
          <div className="files-root" title={cwd}>
            {name}
          </div>
          {git && (
            <div className="files-branch" title="Changes against HEAD">
              <span className="branch-name">⑂ {git.branch || '—'}</span>
              {total && <Changes add={total.add} del={total.del} letter={`M:${total.n}`} />}
            </div>
          )}
          <input
            className="files-search"
            placeholder="Search files…"
            value={query}
            spellCheck={false}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setQuery('')
              if (e.key === 'Enter' && found?.length) openFile(found[0])
            }}
          />
        </div>
      )}
      {found ? (
        <ul className="file-tree">
          {found.map((rel) => {
            const st = look.status(rel)
            const slash = rel.lastIndexOf('/')
            return (
              <li key={rel}>
                <div
                  className={`file-row file found ${st ? `s-${st.status}` : ''}`}
                  title={rel}
                  onClick={() => openFile(rel)}
                  onContextMenu={(ev) => {
                    ev.preventDefault()
                    setMenu({ x: ev.clientX, y: ev.clientY, rel, dir: false })
                  }}
                >
                  <span className="file-icon" />
                  <span className="file-name">
                    {rel.slice(slash + 1)}
                    {slash > 0 && <small> {rel.slice(0, slash)}</small>}
                  </span>
                  {st && <Changes add={st.add} del={st.del} letter={st.status} />}
                </div>
              </li>
            )
          })}
          {found.length === 0 && <li className="empty">No files match.</li>}
        </ul>
      ) : (
        <ul className="file-tree">
          {(dirs[''] ?? []).map((e) => row(e.name, e, 0))}
          {session && dirs['']?.length === 0 && <li className="empty">The folder is empty.</li>}
          {session && rootError && <li className="empty">Cannot read the session folder: {rootError}</li>}
          {!session && <li className="empty">No session selected.</li>}
        </ul>
      )}
      {menu && (
        <div className="menu file-menu" style={{ left: Math.min(menu.x, window.innerWidth - 200), top: Math.min(menu.y, window.innerHeight - 140) }} onMouseDown={(e) => e.stopPropagation()}>
          {!menu.dir && <button className="menu-item" onClick={() => run(() => openFile(menu.rel))}>Open</button>}
          <button className="menu-item" onClick={() => run(() => api.openArtifact(abs(menu.rel)))}>{menu.dir ? 'Open folder' : 'Open in editor'}</button>
          <button className="menu-item" onClick={() => run(() => api.writeClipboard(abs(menu.rel)))}>Copy path</button>
          <button className="menu-item" onClick={() => run(() => api.writeClipboard(menu.rel))}>Copy relative path</button>
          <button className="menu-item" onClick={() => run(() => api.revealArtifact(abs(menu.rel)))}>Show in folder</button>
        </div>
      )}
      {error && (
        <div className="toast" onClick={() => setError(null)}>
          {error}
        </div>
      )}
    </aside>
  )
}
