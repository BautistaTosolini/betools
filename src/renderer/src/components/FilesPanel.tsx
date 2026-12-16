import { treeFocus, treeKeyDown } from '../tree-keys'
import { Empty } from './Empty'
import { Icon } from './Icon'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { ConversationItem, FileChange, FileEntry, GitFile, GitInfo, Session } from '../../../shared/types'
import { ACT_DONE, ACT_LIVE, fileActivity, isLive, outsideTree, shortPath, type OutNode, type Touch } from '../file-activity'

const api = window.clawhip

interface Props {
  session: Session | undefined
  switcher: ReactNode
  onCollapse(): void
  // Abre el archivo como pestaña: los .md en el visor de documentos, el resto de solo lectura.
  onOpenFile(path: string): void
  // Abre el archivo (que no es Markdown) directamente en la vista de diferencias con git HEAD.
  onOpenDiff(path: string): void
  // Pedido de mostrar una ruta en el árbol (menú de las pestañas): abre las carpetas hasta ella y la deja a la
  // vista. `n` cambia con cada pedido, así que se atiende también si la ruta es la misma.
  reveal?: { path: string; n: number } | null
  // Claude está trabajando en la sesión: los cambios se buscan más seguido.
  working?: boolean
}

// Un solo formateador y un caché por instante: formatear fechas era lo más caro de dibujar el árbol (cientos de filas).
const dateFmt = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
const dateCache = new Map<number, string>()
const fmtDate = (ms: number): string => {
  if (!ms) return ''
  const key = Math.floor(ms / 60_000)
  let s = dateCache.get(key)
  if (s === undefined) {
    if (dateCache.size > 5000) dateCache.clear()
    s = dateFmt.format(ms).replace(',', '')
    dateCache.set(key, s)
  }
  return s
}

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

// Cambios de la sesión: cómo se nombra cada tipo y hace cuánto pasó.
const KIND_LABEL: Record<FileChange['kind'], string> = { created: 'New', modified: 'Edited', deleted: 'Deleted' }
const KIND_SIGN: Record<FileChange['kind'], string> = { created: '+', modified: '~', deleted: '−' }
const KINDS: FileChange['kind'][] = ['created', 'modified', 'deleted']
const FLASH_MS = 4000

function ago(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000))
  if (s < 10) return 'now'
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m`
  if (s < 86400) return `${Math.floor(s / 3600)}h`
  return fmtDate(at).slice(0, 10)
}

type Counts = Record<FileChange['kind'], number>
const noCounts = (): Counts => ({ created: 0, modified: 0, deleted: 0 })

// Resumen de cambios en color: "+2 ~1 −1" (nuevos, editados, borrados).
function CountChips({ c }: { c: Counts }) {
  const parts = KINDS.filter((k) => c[k] > 0)
  if (!parts.length) return null
  return (
    <span className="chg-counts" title={parts.map((k) => `${c[k]} ${KIND_LABEL[k].toLowerCase()}`).join(', ')}>
      {parts.map((k) => (
        <span key={k} className={`chg-count k-${k}`}>
          {KIND_SIGN[k]}
          {c[k]}
        </span>
      ))}
    </span>
  )
}

function ChangePill({ c, now }: { c: FileChange; now: number }) {
  return (
    <span className="chg-tag" title={`${KIND_LABEL[c.kind]} · ${fmtDate(c.at)}`}>
      <span className={`chg-pill k-${c.kind}`}>{KIND_LABEL[c.kind]}</span>
      <span className="chg-ago">{ago(c.at, now)}</span>
    </span>
  )
}

// Qué está haciendo Claude con la ruta: en vivo ("Reading", con un punto que late) o lo último que hizo ("Read ×3").
function ActBadge({ t, now }: { t: Touch; now: number }) {
  const all = [...t.kinds].map((k) => ACT_DONE[k].toLowerCase()).join(', ')
  if (isLive(t, now))
    return (
      <span className={`act-live k-${t.kind}`} title={`Claude: ${ACT_LIVE[t.kind].toLowerCase()} now`}>
        <i />
        {ACT_LIVE[t.kind]}
      </span>
    )
  return (
    <span className="chg-tag" title={`Claude ${all} · ${t.count} time${t.count === 1 ? '' : 's'} · last ${fmtDate(t.at)}`}>
      <span className={`act-tag k-${t.kind}`}>
        {ACT_DONE[t.kind]}
        {t.count > 1 && <small> ×{t.count}</small>}
      </span>
      <span className="chg-ago">{ago(t.at, now)}</span>
    </span>
  )
}

const home = (api as { home?: string }).home ?? ''
const followKey = 'filesFollow'
// Desde cuándo se muestra lo que hizo Claude, por sesión (Clear lo mueve a ese momento).
const activitySince = new Map<string, number>()

// Último pedido de "mostrar en el árbol" atendido (fuera del componente: al volver al panel no se repite).
let lastRevealN = 0

const coll = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })
type Row = FileEntry & { ghost?: boolean }

export function FilesPanel({ session, switcher, onCollapse, onOpenFile, onOpenDiff, reveal: revealAsk, working = false }: Props) {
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
  const [changes, setChanges] = useState<FileChange[]>([])
  const [truncated, setTruncated] = useState(false)
  const [view, setView] = useState<'tree' | 'changes'>('tree')
  const [now, setNow] = useState(() => Date.now())
  const openRef = useRef(open)
  openRef.current = open
  const lastScan = useRef(0)
  const pendingScan = useRef<ReturnType<typeof setTimeout> | null>(null)
  const reloadRef = useRef<() => void>(() => {})
  useEffect(() => () => {
    if (pendingScan.current) clearTimeout(pendingScan.current)
  }, [])
  const [items, setItems] = useState<ConversationItem[] | null>(null)
  const [since, setSince] = useState(0)
  const [follow, setFollowState] = useState(() => {
    try {
      return localStorage.getItem(followKey) !== '0'
    } catch {
      return true
    }
  })
  const setFollow = (v: boolean) => {
    setFollowState(v)
    try {
      localStorage.setItem(followKey, v ? '1' : '0')
    } catch {
      // sin storage: vale hasta cerrar la app
    }
  }
  const [outClosed, setOutClosed] = useState<Set<string>>(new Set())
  const [reveal, setReveal] = useState<string | null>(null)
  // Lo que pasó antes de abrir el panel no abre carpetas: solo lo nuevo.
  const seenAt = useRef(Date.now())
  const treeRef = useRef<HTMLUListElement>(null)

  const setOpen = (next: Set<string>) => {
    setOpenState(next)
    if (cwd) saveOpen(cwd, next)
  }

  const load = useCallback(
    (rel: string) => {
      if (!id) return
      api.listFiles(id, rel).then(
        (list) => {
          // Sin cambios, el árbol no se vuelve a dibujar.
          setDirs((d) => (d[rel] && JSON.stringify(d[rel]) === JSON.stringify(list) ? d : { ...d, [rel]: list }))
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
    api.gitInfo(id).then(
      (g) => setGit((prev) => (JSON.stringify(prev) === JSON.stringify(g) ? prev : g)),
      () => setGit(null)
    )
    // Los avisos del disco llegan seguido mientras Claude escribe: la búsqueda de cambios (que recorre toda la
    // carpeta) va como mucho cada 3 s.
    const t = Date.now()
    const wait = 3000 - (t - lastScan.current)
    if (wait > 0) {
      // Lo que llegó dentro de la pausa se busca apenas termina (una sola vez).
      if (!pendingScan.current) pendingScan.current = setTimeout(() => {
        pendingScan.current = null
        reloadRef.current()
      }, wait)
      return
    }
    lastScan.current = t
    api.fileChanges(id).then(
      (r) => {
        setChanges((prev) => (JSON.stringify(prev) === JSON.stringify(r.changes) ? prev : r.changes))
        setTruncated(r.truncated)
        setNow(Date.now())
      },
      () => setChanges([])
    )
  }, [id, load])
  reloadRef.current = reloadAll

  useEffect(() => {
    setDirs({})
    setGit(null)
    setError(null)
    setRootError(null)
    setQuery('')
    setFound(null)
    setChanges([])
    if (!id) return
    lastScan.current = 0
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

  // La conversación de la sesión: de ahí sale qué leyó, editó o buscó Claude.
  useEffect(() => {
    setItems(null)
    setOutClosed(new Set())
    setReveal(null)
    seenAt.current = Date.now()
    setSince(id ? (activitySince.get(id) ?? 0) : 0)
    if (!id) return
    let alive = true
    api.conversationFiles(id).then((list) => alive && setItems(list))
    const off = api.onConversation((sid, start, add) => {
      if (sid === id) setItems((prev) => (prev === null ? prev : [...prev.slice(0, start), ...add]))
    })
    return () => {
      alive = false
      off()
    }
  }, [id])

  // Los cambios en carpetas cerradas (que no se vigilan) se buscan cada 3 s mientras Claude trabaja y cada 15 s si
  // no: en carpetas grandes cada búsqueda recorre miles de archivos. El "hace X" se refresca con eso.
  useEffect(() => {
    if (!id) return
    const t = setInterval(
      () => {
        if (document.hasFocus()) reloadAll()
        else setNow(Date.now())
      },
      working ? 3000 : 15000
    )
    return () => clearInterval(t)
  }, [id, reloadAll, working])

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
  const byPath = useMemo(() => new Map(changes.map((c) => [c.path, c])), [changes])
  // Cambios sumados por carpeta (la raíz es ''), para las carpetas cerradas.
  const dirCounts = useMemo(() => {
    const out = new Map<string, Counts>()
    for (const c of changes) {
      const parts = c.path.split('/')
      for (let i = 0; i < parts.length; i++) {
        const dir = parts.slice(0, i).join('/')
        const n = out.get(dir) ?? noCounts()
        n[c.kind]++
        out.set(dir, n)
      }
    }
    return out
  }, [changes])
  const touches = useMemo(() => fileActivity(items, since), [items, since])
  const inCwd = (p: string) => !!cwd && (p === cwd || p.startsWith(cwd + '/'))
  const liveList = useMemo(() => [...touches.values()].filter((t) => isLive(t, now)).sort((a, b) => b.at - a.at), [touches, now])
  const lastTouch = useMemo(() => [...touches.values()].reduce<Touch | null>((m, t) => (!m || t.at > m.at ? t : m), null), [touches])
  // Carpetas con algo en vivo adentro: un punto que late aunque estén cerradas.
  const liveDirs = useMemo(() => {
    const out = new Map<string, Touch>()
    for (const t of liveList) {
      let p = t.path
      for (let i = p.lastIndexOf('/'); i > 0; i = p.lastIndexOf('/')) {
        p = p.slice(0, i)
        if (!out.has(p)) out.set(p, t)
      }
    }
    return out
  }, [liveList])
  const outside = useMemo(
    () => outsideTree([...touches.values()].filter((t) => !inCwd(t.path)).map((t) => ({ path: t.path, dir: t.dir })), home),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [touches, cwd]
  )
  const outsideCount = useMemo(() => [...touches.values()].filter((t) => !inCwd(t.path)).length, [touches, cwd]) // eslint-disable-line react-hooks/exhaustive-deps

  // Mientras hay algo en vivo, el reloj corre más rápido para que el "Reading" se apague a tiempo.
  useEffect(() => {
    if (!liveList.length) return
    const t = setTimeout(() => setNow(Date.now()), 400)
    return () => clearTimeout(t)
  }, [liveList, now])

  // Abre las carpetas hasta llegar a la ruta y la deja a la vista.
  const revealPath = useCallback(
    (path: string, user = false) => {
      if (user) {
        setView('tree')
        setQuery('')
      }
      if (inCwd(path)) {
        const rel = path.slice(cwd.length + 1)
        const parts = rel.split('/')
        const want = parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join('/'))
        const cur = openRef.current
        if (want.some((d) => !cur.has(d))) {
          const next = new Set(cur)
          for (const d of want) {
            if (!next.has(d)) load(d)
            next.add(d)
          }
          openRef.current = next
          setOpenState(next)
          if (cwd) saveOpen(cwd, next)
        }
      } else {
        setOutClosed((c) => {
          const drop = [...c].filter((d) => path.startsWith(d + '/'))
          return drop.length ? new Set([...c].filter((d) => !drop.includes(d))) : c
        })
      }
      setReveal(path)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [cwd, load]
  )

  // Pedido desde afuera (Reveal in Files panel). El panel puede montarse recién con el pedido: se atiende una vez.
  useEffect(() => {
    if (!revealAsk || revealAsk.n === lastRevealN) return
    lastRevealN = revealAsk.n
    revealPath(revealAsk.path, true)
  }, [revealAsk, revealPath])

  // Seguir a Claude: lo nuevo que toca se abre y se muestra.
  useEffect(() => {
    let newest: Touch | null = null
    for (const t of touches.values()) if (t.at > seenAt.current && (!newest || t.at > newest.at)) newest = t
    if (!newest) return
    seenAt.current = newest.at
    if (follow && view === 'tree' && !query) revealPath(newest.path)
  }, [touches, follow, view, query, revealPath])

  // Se lleva la fila a la vista cuando ya está dibujada (las carpetas recién abiertas cargan después).
  useLayoutEffect(() => {
    if (!reveal) return
    const el = treeRef.current?.querySelector<HTMLElement>(`[data-path="${CSS.escape(reveal)}"]`)
    if (!el) return
    el.scrollIntoView({ block: 'nearest' })
    setReveal(null)
  }, [reveal, dirs, open, outClosed])

  const deleted = useMemo(() => changes.filter((c) => c.kind === 'deleted').map((c) => c.path), [changes])
  // Contenido de una carpeta más lo borrado adentro (filas "fantasma", en rojo y tachadas).
  const childrenOf = (rel: string): Row[] => {
    const list: Row[] = dirs[rel] ?? []
    const names = new Set(list.map((e) => e.name))
    const ghosts = new Map<string, Row>()
    for (const p of deleted) {
      if (rel && !p.startsWith(rel + '/')) continue
      const rest = rel ? p.slice(rel.length + 1) : p
      const first = rest.split('/')[0]
      if (names.has(first) || ghosts.has(first)) continue
      ghosts.set(first, { name: first, dir: rest.includes('/'), mtime: 0, size: 0, ghost: true })
    }
    if (!ghosts.size) return list
    return [...list, ...ghosts.values()].sort((a, b) => (a.dir === b.dir ? coll.compare(a.name, b.name) : a.dir ? -1 : 1))
  }
  // Las filas de fuera de la carpeta ya traen la ruta absoluta.
  const abs = (rel: string) => (rel.startsWith('/') ? rel : rel ? `${cwd}/${rel}` : cwd)

  const toggle = (rel: string, ghost = false) => {
    const next = new Set(open)
    if (next.has(rel)) {
      // Al cerrar una carpeta se cierran también las de adentro.
      for (const p of next) if (p === rel || p.startsWith(rel + '/')) next.delete(p)
    } else {
      next.add(rel)
      // Una carpeta borrada no se lee: solo muestra lo que se borró adentro.
      if (!ghost) load(rel)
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

  const firstRow = childrenOf('')[0]?.name
  const row = (rel: string, e: Row, depth: number): ReactNode => {
    const st = look.status(rel)
    const a = e.dir ? agg.get(rel) : undefined
    const isOpen = e.dir && open.has(rel)
    const letter = e.dir ? (st?.status === 'U' ? 'U' : a ? `M:${a.n}` : undefined) : st?.status
    const chg = e.dir ? undefined : byPath.get(rel)
    const counts = e.dir ? dirCounts.get(rel) : undefined
    const kind = e.ghost ? 'deleted' : chg?.kind
    const flash = chg && now - chg.at < FLASH_MS ? `flash-${chg.kind}` : ''
    const act = touches.get(abs(rel))
    const live = act && isLive(act, now) ? act : undefined
    const inside = e.dir && !isOpen ? liveDirs.get(abs(rel)) : undefined
    return (
      <li key={rel}>
        <div
          key={chg ? `${chg.kind}:${chg.at}` : 'same'}
          role="treeitem"
          aria-level={depth + 1}
          aria-expanded={e.dir ? isOpen : undefined}
          tabIndex={rel === firstRow ? 0 : -1}
          className={`file-row ${e.dir ? 'dir' : 'file'} ${look.ignored(rel) ? 'ignored' : ''} ${st ? `s-${st.status}` : a ? 's-M' : ''} ${kind ? `c-${kind}` : counts ? 'c-inside' : ''} ${flash} ${live ? `live k-${live.kind}` : ''}`}
          data-path={abs(rel)}
          style={{ paddingLeft: 8 + depth * 14 }}
          title={`${rel}${chg ? `\n${KIND_LABEL[chg.kind]} ${fmtDate(chg.at)}` : e.mtime ? `\nModified ${fmtDate(e.mtime)}` : ''}`}
          onClick={() => (e.dir ? toggle(rel, e.ghost) : !e.ghost && openFile(rel))}
          onContextMenu={(ev) => {
            ev.preventDefault()
            setMenu({ x: ev.clientX, y: ev.clientY, rel, dir: e.dir })
          }}
        >
          <span className="file-chevron">{e.dir && <Icon name="chevron" className={isOpen ? 'open' : ''} />}</span>
          <span className={`file-icon ${e.dir ? 'dir' : ''}`} />
          <span className="file-name">
            {e.name}
            {e.link && <span className="file-link"> ↗</span>}
          </span>
          {!chg && !counts && !act && <span className="file-date">{fmtDate(e.mtime)}</span>}
          {inside && <span className={`act-dot k-${inside.kind}`} title={`Claude: ${ACT_LIVE[inside.kind].toLowerCase()} ${shortPath(inside.path, abs(rel), '')}`} />}
          {e.dir && act && <ActBadge t={act} now={now} />}
          {e.dir ? (
            counts ? (
              <CountChips c={counts} />
            ) : a && st?.status !== 'U' ? (
              <Changes add={a.add} del={a.del} letter={letter} />
            ) : (
              letter && <Changes add={0} del={0} letter={letter} />
            )
          ) : (
            <>
              {st && <Changes add={st.add} del={st.del} letter={chg ? undefined : letter} />}
              {live ? <ActBadge t={live} now={now} /> : chg ? <ChangePill c={chg} now={now} /> : act && <ActBadge t={act} now={now} />}
            </>
          )}
        </div>
        {isOpen && (
          <ul>
            {childrenOf(rel).map((c) => row(`${rel}/${c.name}`, c, depth + 1))}
            {dirs[rel]?.length === 0 && !childrenOf(rel).length && (
              <li className="file-empty" style={{ paddingLeft: 8 + (depth + 1) * 14 + 26 }}>
                Empty folder
              </li>
            )}
          </ul>
        )}
      </li>
    )
  }

  // Rutas fuera de la carpeta de la sesión que tocó Claude: solo lo que tocó, con las carpetas abiertas.
  const outRow = (n: OutNode, depth: number): ReactNode => {
    const act = touches.get(n.path)
    const live = act && isLive(act, now) ? act : undefined
    const isOpen = n.dir && !outClosed.has(n.path)
    const inside = n.dir && !isOpen ? liveDirs.get(n.path) : undefined
    return (
      <li key={n.path}>
        <div
          role="treeitem"
          aria-level={depth + 1}
          aria-expanded={n.dir ? isOpen : undefined}
          tabIndex={-1}
          className={`file-row ${n.dir ? 'dir' : 'file'} ${live ? `live k-${live.kind}` : ''}`}
          data-path={n.path}
          style={{ paddingLeft: 8 + depth * 14 }}
          title={n.path}
          onClick={() => {
            if (!n.dir) return onOpenFile(n.path)
            const next = new Set(outClosed)
            if (next.has(n.path)) next.delete(n.path)
            else next.add(n.path)
            setOutClosed(next)
          }}
          onContextMenu={(ev) => {
            ev.preventDefault()
            setMenu({ x: ev.clientX, y: ev.clientY, rel: n.path, dir: n.dir })
          }}
        >
          <span className="file-chevron">{n.dir && n.children.length > 0 && <Icon name="chevron" className={isOpen ? 'open' : ''} />}</span>
          <span className={`file-icon ${n.dir ? 'dir' : ''}`} />
          <span className="file-name">{n.name}</span>
          {inside && <span className={`act-dot k-${inside.kind}`} />}
          {act && <ActBadge t={act} now={now} />}
        </div>
        {isOpen && n.children.length > 0 && <ul>{n.children.map((c) => outRow(c, depth + 1))}</ul>}
      </li>
    )
  }

  const reads = useMemo(() => [...touches.values()].filter((t) => t.kinds.has('read') || t.kinds.has('search')).sort((a, b) => b.at - a.at), [touches])

  const total = agg.get('')
  const name = cwd.slice(cwd.lastIndexOf('/') + 1) || cwd

  return (
    <aside className="card artifacts files">
      <header className="card-header">
        {switcher}
        <span style={{ flex: 1 }} />
        <button
          className={`icon-btn follow-btn ${follow ? 'on' : ''}`}
          title={follow ? 'Following Claude: folders open to show what it reads or changes. Click to stop' : 'Follow Claude: open folders to show what it reads or changes'}
          onClick={() => setFollow(!follow)}
        >
          <Icon name="follow" />
        </button>
        <button className="icon-btn" title="Collapse all folders" disabled={!open.size} onClick={() => setOpen(new Set())}>
          <Icon name="collapse" />
        </button>
        <button className="icon-btn" title="Refresh" onClick={() => {
            lastScan.current = 0
            reloadAll()
          }}>
          <Icon name="refresh" />
        </button>
        <button className="icon-btn" title="Collapse panel" onClick={onCollapse}>
          <Icon name="right" />
        </button>
      </header>
      {session && (
        <div className="files-head">
          <div className="files-root-row">
            <span className="files-root" title={cwd}>
              {name}
            </span>
            {(changes.length > 0 || touches.size > 0) && (
              <>
                <button className={`btn-sm ghost ${view === 'changes' ? 'on' : ''}`} title={view === 'changes' ? 'Back to the folder tree' : 'What changed and what Claude read, by kind'} onClick={() => setView(view === 'changes' ? 'tree' : 'changes')}>
                  {view === 'changes' ? 'Tree' : 'Activity'}
                </button>
                <button
                  className="btn-sm ghost"
                  title="Mark everything as seen"
                  onClick={() => {
                    if (!id) return
                    setChanges([])
                    setView('tree')
                    const t = Date.now()
                    activitySince.set(id, t)
                    setSince(t)
                    void api.resetFileChanges(id).then(() => {
                      lastScan.current = 0
                      reloadAll()
                    })
                  }}
                >
                  Clear
                </button>
              </>
            )}
          </div>
          {git && (
            <div className="files-branch" title="Changes against HEAD">
              <span className="branch-name">⑂ {git.branch || '—'}</span>
              {total && <Changes add={total.add} del={total.del} letter={`M:${total.n}`} />}
            </div>
          )}
          <div className="files-summary" title="Since you opened this panel for the session (or since Clear)">
            {changes.length ? (
              KINDS.filter((k) => dirCounts.get('')?.[k]).map((k, i) => (
                <span key={k}>
                  {i > 0 && ' · '}
                  <span className={`k-${k}`}>
                    {dirCounts.get('')![k]} {KIND_LABEL[k].toLowerCase()}
                  </span>
                </span>
              ))
            ) : (
              <span className="muted">{truncated ? 'Too many files to follow changes' : 'No changes since opened'}</span>
            )}
          </div>
          {liveList.length > 0 ? (
            <div className="files-live">
              {liveList.slice(0, 3).map((t) => (
                <button key={t.path} className={`files-live-item k-${t.kind}`} title={`${t.path}\nShow it in the tree`} onClick={() => revealPath(t.path, true)}>
                  <i />
                  <b>{ACT_LIVE[t.kind]}</b>
                  <span>{shortPath(t.path, cwd, home)}</span>
                </button>
              ))}
            </div>
          ) : (
            lastTouch && (
              <div className="files-live idle">
                <button className={`files-live-item k-${lastTouch.kind}`} title={`${lastTouch.path}\nShow it in the tree`} onClick={() => revealPath(lastTouch.path, true)}>
                  <b>Last: {ACT_DONE[lastTouch.kind]}</b>
                  <span>{shortPath(lastTouch.path, cwd, home)}</span>
                  <small>{ago(lastTouch.at, now)}</small>
                </button>
              </div>
            )
          )}
          <input
            className="files-search"
            placeholder="Search files…"
            aria-label="Search files"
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
      {view === 'changes' && (changes.length > 0 || touches.size > 0) && !found ? (
        <ul className="file-tree changes-list" ref={treeRef} role="tree" aria-label="Changed files" onKeyDown={treeKeyDown} onFocus={treeFocus}>
          {KINDS.filter((k) => changes.some((c) => c.kind === k)).map((k) => (
            <li key={k}>
              <div className={`changes-head k-${k}`}>
                {KIND_LABEL[k]} · {changes.filter((c) => c.kind === k).length}
              </div>
              <ul>
                {changes
                  .filter((c) => c.kind === k)
                  .map((c) => {
                    const slash = c.path.lastIndexOf('/')
                    const st = look.status(c.path)
                    return (
                      <li key={c.path}>
                        <div
                          key={`${c.kind}:${c.at}`}
                          role="treeitem"
                          tabIndex={0}
                          className={`file-row file found c-${c.kind} ${now - c.at < FLASH_MS ? `flash-${c.kind}` : ''}`}
                          title={`${c.path}\n${KIND_LABEL[c.kind]} ${fmtDate(c.at)}`}
                          onClick={() => c.kind !== 'deleted' && openFile(c.path)}
                          onContextMenu={(ev) => {
                            ev.preventDefault()
                            if (c.kind !== 'deleted') setMenu({ x: ev.clientX, y: ev.clientY, rel: c.path, dir: false })
                          }}
                        >
                          <span className="file-icon" />
                          <span className="file-name">
                            {c.path.slice(slash + 1)}
                            {slash > 0 && <small> {c.path.slice(0, slash)}</small>}
                          </span>
                          {st && <Changes add={st.add} del={st.del} />}
                          <span className="chg-ago">{ago(c.at, now)}</span>
                        </div>
                      </li>
                    )
                  })}
              </ul>
            </li>
          ))}
          {reads.length > 0 && (
            <li>
              <div className="changes-head k-read">Read by Claude · {reads.length}</div>
              <ul>
                {reads.map((t) => {
                  const shown = shortPath(t.path, cwd, home)
                  const slash = shown.lastIndexOf('/')
                  return (
                    <li key={t.path}>
                      <div
                        role="treeitem"
                        tabIndex={-1}
                        className={`file-row ${t.dir ? 'dir' : 'file'} found ${isLive(t, now) ? `live k-${t.kind}` : ''}`}
                        title={t.path}
                        onClick={() => (t.dir ? revealPath(t.path, true) : onOpenFile(t.path))}
                        onContextMenu={(ev) => {
                          ev.preventDefault()
                          setMenu({ x: ev.clientX, y: ev.clientY, rel: t.path, dir: t.dir })
                        }}
                      >
                        <span className={`file-icon ${t.dir ? 'dir' : ''}`} />
                        <span className="file-name">
                          {slash >= 0 ? shown.slice(slash + 1) : shown}
                          {slash > 0 && <small> {shown.slice(0, slash)}</small>}
                        </span>
                        <ActBadge t={t} now={now} />
                      </div>
                    </li>
                  )
                })}
              </ul>
            </li>
          )}
        </ul>
      ) : found ? (
        <ul className="file-tree" role="tree" aria-label="Files found" onKeyDown={treeKeyDown} onFocus={treeFocus}>
          {found.map((rel) => {
            const st = look.status(rel)
            const slash = rel.lastIndexOf('/')
            return (
              <li key={rel}>
                <div
                  role="treeitem"
                  tabIndex={rel === found[0] ? 0 : -1}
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
          {found.length === 0 && <li><Empty title="No files match">Search looks at file names in the session folder.</Empty></li>}
        </ul>
      ) : (
        <ul className="file-tree" ref={treeRef} role="tree" aria-label="Files" onKeyDown={treeKeyDown} onFocus={treeFocus}>
          {childrenOf('').map((e) => row(e.name, e, 0))}
          {session && dirs['']?.length === 0 && <li><Empty title="The folder is empty">Files show up here as Claude creates them.</Empty></li>}
          {session && rootError && <li><Empty title="The session folder cannot be read">{rootError}</Empty></li>}
          {!session && <li><Empty title="No session selected">Pick one on the left to see its files.</Empty></li>}
          {session && outside.length > 0 && (
            <li className="files-outside">
              <div className="changes-head" title="Files Claude read or changed outside the session folder">
                Outside {name} · {outsideCount}
              </div>
              <ul>{outside.map((n) => outRow(n, 0))}</ul>
            </li>
          )}
        </ul>
      )}
      {menu && (
        <div className="menu file-menu" style={{ left: Math.min(menu.x, window.innerWidth - 200), top: Math.min(menu.y, window.innerHeight - 140) }} onMouseDown={(e) => e.stopPropagation()}>
          {!menu.dir && <button className="menu-item" onClick={() => run(() => openFile(menu.rel))}>Open</button>}
          {!menu.dir && git?.files[menu.rel] && git.files[menu.rel].status !== 'D' && !/\.(md|markdown|mdx)$/i.test(menu.rel) && (
            <button className="menu-item" onClick={() => run(() => onOpenDiff(abs(menu.rel)))}>Open diff</button>
          )}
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
