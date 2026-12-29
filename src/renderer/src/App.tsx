import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Folder, HandoffState, MemoryKill, Monitor, SavedCommand, SessionStatus, Session } from '../../shared/types'
import { Sidebar } from './components/Sidebar'
import { TerminalView } from './components/TerminalView'
import { MonitorsPanel } from './components/MonitorsPanel'
import { NewSessionDialog } from './components/NewSessionDialog'
import { Resizer } from './components/Resizer'
import { ArtifactsPanel } from './components/ArtifactsPanel'
import { ImportDialog } from './components/ImportDialog'
import { Kebab, type KebabItem } from './components/Kebab'
import { SessionTools } from './components/SessionTools'
import { Rail } from './components/Rail'
import { GitPanel } from './components/GitPanel'
import { StatusBar } from './components/StatusBar'
import { SettingsDialog } from './components/SettingsDialog'
import { useSettings } from './settings'
import { ConversationView } from './components/ConversationView'
import { MemoryBar } from './components/MemoryBar'
import { ZoomControl } from './components/ZoomControl'
import { DocView, dropDraft } from './components/DocView'
import { ImageViewer } from './components/ImageViewer'
import { isImagePath } from '../../shared/file-kinds'
import { nextActive, tabsToClose, type CloseKind } from './tab-close'
import { closeEditor, isDirty, requestDiff, useDirtyPaths } from './editor-dirty'
import { FilesPanel } from './components/FilesPanel'
// El editor de código (Monaco) pesa: se carga la primera vez que se abre un archivo que no es Markdown.
const CodeEditor = lazy(() => import('./components/CodeEditor').then((m) => ({ default: m.CodeEditor })))
import logo from './assets/logo.svg'
import { stepZoom, zoomKeyDir } from './zoom'
import { getDraft, setDraft } from './drafts'
import { clearPrompt, flatMessage, lastSent, typePrompt } from './send-prompt'
import { readCliInput } from './term-registry'
import { EnvDialog } from './components/EnvDialog'
import { CommandsDialog } from './components/CommandsDialog'
import type { EnvScope } from '../../shared/types'
import type { DiscoveredSession } from '../../shared/types'
import { FolderDialog } from './components/FolderDialog'
import { ask, ConfirmHost } from './components/ConfirmDialog'
import { HandoffDialog } from './components/HandoffDialog'
import { folderFor, groupSessions, NO_FOLDER_COLOR, sessionLabel, textOn } from './grouping'

const api = window.clawhip

// Ancho de los paneles laterales; se recuerda por equipo (conveniencia, no estado crítico).
function loadWidth(key: string, fallback: number): number {
  try {
    const v = Number(localStorage.getItem(key))
    return v > 0 ? v : fallback
  } catch {
    return fallback
  }
}
function loadFlag(key: string, fallback: string | null): string | null {
  try {
    const v = localStorage.getItem(key)
    return v === null ? fallback : v
  } catch {
    return fallback
  }
}
function saveFlag(key: string, v: string | null): void {
  try {
    if (v === null) localStorage.removeItem(key)
    else localStorage.setItem(key, v)
  } catch {
    // sin storage: no pasa nada
  }
}
function saveWidth(key: string, v: number): void {
  try {
    localStorage.setItem(key, String(v))
  } catch {
    // sin storage: no pasa nada
  }
}
// Pestañas fijas + documentos abiertos ("doc:<ruta>").
type BaseTab = 'rendered' | 'shell' | 'claude'
// 'monitors' shows only while the session has some, so it is not in the Ctrl+` cycle.
type Tab = BaseTab | 'monitors' | `doc:${string}`
const TAB_ORDER: BaseTab[] = ['rendered', 'shell', 'claude']
const docName = (p: string) => p.slice(p.lastIndexOf('/') + 1)
const isMarkdown = (p: string) => /\.(md|markdown|mdx)$/i.test(p)
// Etiqueta de la pestaña de un archivo: MD, o la extensión (hasta 4 letras).
const docIcon = (p: string) => {
  if (isMarkdown(p)) return 'MD'
  const n = docName(p)
  return n.includes('.') ? n.slice(n.lastIndexOf('.') + 1).slice(0, 4).toUpperCase() : 'TXT'
}

// Panel derecho: Artifacts (lo que tocó Claude) o Files (el árbol de la carpeta). Se recuerda.
type RightTab = 'artifacts' | 'files' | 'git'
const RIGHT_LABEL: Record<RightTab, string> = { artifacts: 'Artifacts', files: 'Files', git: 'Git' }
function loadRightTab(): RightTab {
  try {
    const t = localStorage.getItem('rightTab')
    return t === 'files' || t === 'git' ? t : 'artifacts'
  } catch {
    return 'artifacts'
  }
}
function loadDocs(): Record<string, string[]> {
  try {
    const v = JSON.parse(localStorage.getItem('docTabs') ?? '{}')
    return v && typeof v === 'object' ? v : {}
  } catch {
    return {}
  }
}
const clamp = (v: number) => Math.min(600, Math.max(160, v))
const RAIL_W = 44

export function App() {
  const [sessions, setSessions] = useState<Session[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [showSettings, setShowSettings] = useState(false)
  const settings = useSettings()
  const [status, setStatus] = useState<Record<string, SessionStatus>>({})
  const [agents, setAgents] = useState<Record<string, number>>({})
  const [monitors, setMonitors] = useState<Record<string, Monitor[]>>({})
  const [memoryKills, setMemoryKills] = useState<Record<string, MemoryKill | null>>({})
  useEffect(() => api.onMemoryKill?.((id, kill) => setMemoryKills((prev) => ({ ...prev, [id]: kill }))), [])
  const [folders, setFolders] = useState<Folder[]>([])
  const [titles, setTitles] = useState<Record<string, string | null>>({})
  // undefined = cerrado; null = sesión sin carpeta; Folder = sesión en esa carpeta
  const [newIn, setNewIn] = useState<Folder | null | undefined>(undefined)
  // undefined = cerrado; null = carpeta nueva; Folder = editar
  const [folderEdit, setFolderEdit] = useState<Folder | null | undefined>(undefined)
  // Pestaña activa por sesión y terminales de shell ya abiertas (quedan montadas).
  // Pestaña por defecto: Rendered. Orden: Rendered → Terminal → CLI.
  const [tabs, setTabs] = useState<Record<string, Tab>>({})
  const [pending, setPending] = useState<Set<string>>(new Set())
  // Documentos abiertos por sesión (se recuerdan por equipo).
  const [docs, setDocsRaw] = useState<Record<string, string[]>>(loadDocs)
  const setDocs = (fn: (d: Record<string, string[]>) => Record<string, string[]>) =>
    setDocsRaw((prev) => {
      const next = fn(prev)
      try {
        localStorage.setItem('docTabs', JSON.stringify(next))
      } catch {
        // sin storage: las pestañas duran hasta cerrar la app
      }
      return next
    })
  const openDoc = (id: string, path: string) => {
    setDocs((d) => ((d[id] ?? []).includes(path) ? d : { ...d, [id]: [...(d[id] ?? []), path] }))
    setTabs((t) => ({ ...t, [id]: `doc:${path}` }))
  }
  // Cierra varias pestañas de archivo. Si alguna tiene cambios sin guardar (editor de código o borrador de un
  // Markdown) se pide una sola confirmación que las lista; nunca se descartan en silencio.
  const closeDocs = async (id: string, paths: string[]) => {
    if (!paths.length) return
    const list = docs[id] ?? []
    const unsaved = paths.filter((p) => isDirty(p))
    if (unsaved.length === 1 && paths.length === 1) {
      if (!(await ask(`Close ${docName(unsaved[0])}?\n\nIts unsaved changes will be lost.`, { ok: 'Discard and close', danger: true }))) return
    } else if (unsaved.length) {
      const names = unsaved.map((p) => `• ${docName(p)}`).join('\n')
      const q = `Close ${paths.length} tabs?\n\n${unsaved.length === 1 ? 'This file has' : 'These files have'} unsaved changes that will be lost:\n${names}`
      if (!(await ask(q, { ok: 'Discard and close', danger: true }))) return
    }
    for (const p of paths) {
      closeEditor(p)
      dropDraft(p)
    }
    const cur = tabs[id]
    const active = cur?.startsWith('doc:') ? cur.slice(4) : null
    const next = nextActive(list, paths, active)
    setDocs((d) => ({ ...d, [id]: (d[id] ?? []).filter((p) => !paths.includes(p)) }))
    // Si la pestaña activa se cerró, se pasa al vecino o a Rendered.
    if (active && next !== active) setTabs((t) => ({ ...t, [id]: next ? (`doc:${next}` as Tab) : 'rendered' }))
  }
  const closeDoc = (id: string, path: string) => closeDocs(id, [path])
  // Menú del botón derecho de una pestaña de archivo (posición en pantalla y pestaña).
  const [tabMenu, setTabMenu] = useState<{ x: number; y: number; id: string; path: string } | null>(null)
  useEffect(() => {
    if (!tabMenu) return
    const close = () => setTabMenu(null)
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        close()
      }
    }
    window.addEventListener('mousedown', close)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('blur', close)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('blur', close)
    }
  }, [tabMenu])
  const closeKind = (id: string, path: string, kind: CloseKind) => {
    setTabMenu(null)
    const paths = tabsToClose(docs[id] ?? [], path, kind, isDirty)
    // "Close Others" deja la pestaña elegida a la vista.
    if (kind === 'others') showTab(id, `doc:${path}`)
    void closeDocs(id, paths)
  }
  // Pedido de mostrar un archivo en el panel Files (con un número para que se atienda cada vez).
  const [revealReq, setRevealReq] = useState<{ path: string; n: number } | null>(null)
  const dirtyDocs = useDirtyPaths()
  const [shellOpen, setShellOpen] = useState<Set<string>>(new Set())
  // Diálogo de comandos abierto, con la carpeta que muestra (null: solo los globales).
  const [commandsFor, setCommandsFor] = useState<{ folder: Folder | null } | null>(null)
  const [handoffFrom, setHandoffFrom] = useState<Session | null>(null)
  // Traspasos en curso por sesión de origen (en cola, escribiéndose o con error).
  const [handoffs, setHandoffs] = useState<Record<string, HandoffState>>({})
  const selectedRef = useRef<string | null>(null)
  selectedRef.current = selectedId
  const [globalCommands, setGlobalCommands] = useState<SavedCommand[]>([])
  // The Monitors tab goes away with its last monitor: the session is back in Rendered.
  const tabOf = (id: string): Tab => {
    const t = tabs[id] ?? 'rendered'
    return t === 'monitors' && !(monitors[id] ?? []).length ? 'rendered' : t
  }
  useEffect(() => {
    if (!selectedId) return
    let live = true
    api.listMonitors?.(selectedId).then((list) => live && setMonitors((prev) => ({ ...prev, [selectedId]: list })))
    return () => {
      live = false
    }
  }, [selectedId])
  // El borrador tiene un solo dueño para no enviarse dos veces: al ir a la CLI, lo que escribiste en Rendered
  // pasa al prompt de Claude (sin Enter); al volver, lo que quedó en el prompt vuelve a Rendered.
  const moveDraft = (id: string, from: Tab, to: Tab) => {
    if (from === to) return
    if (to === 'claude') {
      const draft = getDraft(id).replace(/\s+$/, '')
      if (!draft) return
      typePrompt(id, draft)
      setDraft(id, '')
    } else if (from === 'claude') {
      const cli = readCliInput(id)
      if (!cli?.text || cli.collapsed) return
      const prev = getDraft(id)
      // The screen wraps long lines: if it is a message sent from here (cancelled, or back from the history), its own text.
      const own = lastSent(id)?.text
      const text = own && flatMessage(own) === flatMessage(cli.text) ? own : cli.text
      setDraft(id, prev ? `${prev}\n${text}` : text)
      clearPrompt(id, cli.lines)
      // Si no se pudo vaciar (p. ej. el cursor no estaba al final), se deja el texto en la CLI.
      setTimeout(() => {
        const after = readCliInput(id)
        if (after?.text) setDraft(id, prev)
      }, 400)
    }
  }
  const showTab = (id: string, tab: Tab) => {
    moveDraft(id, tabOf(id), tab)
    setTabs((t) => ({ ...t, [id]: tab }))
    if (tab === 'shell') setShellOpen((s) => (s.has(id) ? s : new Set(s).add(id)))
  }
  const runCommand = (id: string, command: string) => {
    showTab(id, 'shell')
    api.runCommand(id, command)
  }
  const [envFor, setEnvFor] = useState<{ title: string; scope: EnvScope; sessionId?: string; children?: { id: string; label: string }[] } | null>(null)
  const [showImport, setShowImport] = useState(false)
  const [leftW, setLeftW] = useState(() => loadWidth('leftW2', 320))
  const [rightW, setRightW] = useState(() => loadWidth('rightW', 280))
  // Paneles laterales abiertos/cerrados y carpeta agrandada (se recuerdan por equipo).
  const [leftOpen, setLeftOpenRaw] = useState(() => loadFlag('leftOpen', '1') === '1')
  const [rightTab, setRightTabRaw] = useState<RightTab>(loadRightTab)
  const setRightTab = (t: RightTab) => {
    setRightTabRaw(t)
    try {
      localStorage.setItem('rightTab', t)
    } catch {
      // sin storage: se recuerda hasta cerrar la app
    }
  }
  const rightSwitcher = (
    <div className="panel-tabs" role="tablist">
      {(['artifacts', 'files', 'git'] as const).map((t) => (
        <button key={t} role="tab" aria-selected={rightTab === t} className={rightTab === t ? 'on' : ''} onClick={() => setRightTab(t)}>
          {RIGHT_LABEL[t]}
        </button>
      ))}
    </div>
  )
  const [rightOpen, setRightOpenRaw] = useState(() => loadFlag('rightOpen', '1') === '1')
  const [focusId, setFocusIdRaw] = useState<string | null>(() => loadFlag('focusFolder', null))
  const setLeftOpen = (v: boolean) => {
    setLeftOpenRaw(v)
    saveFlag('leftOpen', v ? '1' : '0')
  }
  const setRightOpen = (v: boolean) => {
    setRightOpenRaw(v)
    saveFlag('rightOpen', v ? '1' : '0')
  }
  const setFocusId = (v: string | null) => {
    setFocusIdRaw(v)
    saveFlag('focusFolder', v)
  }

  const refresh = useCallback(async () => {
    const state = await api.listSessions()
    setSessions(state.sessions)
    setFolders(state.folders)
    setGlobalCommands(state.commands ?? [])
    setSelectedId(state.selectedId)
    setStatus(state.status)
    setAgents(state.agents ?? {})
    setTitles(state.titles)
  }, [])

  useEffect(() => {
    refresh()
    const offStatus = api.onStatus((id, st) => setStatus((prev) => ({ ...prev, [id]: st })))
    const offAgents = api.onAgents?.((id, n) => setAgents((prev) => ({ ...prev, [id]: n })))
    const offMonitors = api.onMonitors?.((id, list) => setMonitors((prev) => ({ ...prev, [id]: list })))
    // Selección desde afuera (clic en una notificación o en la bandeja).
    const offSelect = api.onSelect((id) => setSelectedId(id))
    const offTitle = api.onTitle((id, t) => setTitles((prev) => ({ ...prev, [id]: t })))
    api.pendingRestarts().then((ids) => setPending(new Set(ids)))
    const offPending = api.onPendingRestart((id, on) =>
      setPending((prev) => {
        const next = new Set(prev)
        if (on) next.add(id)
        else next.delete(id)
        return next
      })
    )
    api.handoffs().then(setHandoffs)
    const offHandoff = api.onHandoff((id, st) =>
      setHandoffs((prev) => {
        const next = { ...prev }
        if (st) next[id] = st
        else delete next[id]
        return next
      })
    )
    // Traspaso listo: la sesión nueva aparece y, si seguís mirando la de origen, se abre.
    const offHandoffDone = api.onHandoffDone(async (fromId, s) => {
      await refresh()
      if (selectedRef.current === fromId) {
        setSelectedId(s.id)
        api.selectSession(s.id)
      }
    })
    return () => {
      offHandoff()
      offHandoffDone()
      offPending()
      offStatus()
      offAgents?.()
      offMonitors?.()
      offSelect()
      offTitle()
    }
  }, [refresh])

  const allGroups = useMemo(() => groupSessions(sessions, folders), [sessions, folders])
  // Si la carpeta agrandada ya no existe, se vuelve a la vista completa.
  const focused = folders.find((f) => f.id === focusId) ?? null
  const groups = useMemo(
    () => (focused ? allGroups.filter((g) => g.folder?.id === focused.id) : allGroups),
    [allGroups, focused]
  )
  // Orden visual (por carpeta), que es el que siguen Ctrl+1..9 y Ctrl+Tab.
  const ordered = useMemo(() => groups.flatMap((g) => g.sessions), [groups])
  const shortcutOf = useCallback((id: string) => {
    const i = ordered.findIndex((s) => s.id === id)
    return i >= 0 && i < 9 ? i + 1 : null
  }, [ordered])

  // Orden elegido arrastrando: se ve al instante y después se guarda.
  const reorder = useCallback((kind: 'sessions' | 'folders', ids: string[]) => {
    const place = <T extends { id: string }>(list: T[]): T[] => {
      const moved = ids.map((id) => list.find((x) => x.id === id)).filter((x): x is T => !!x)
      let n = 0
      return list.map((x) => (ids.includes(x.id) ? moved[n++] : x))
    }
    if (kind === 'sessions') setSessions(place)
    else setFolders(place)
    void api.reorder(kind, ids)
  }, [])

  const select = useCallback((id: string) => {
    setSelectedId(id)
    api.selectSession(id)
  }, [])

  // Ctrl+1..9: ir a la sesión N. Ctrl+Shift+N: nueva sesión.
  // En captura para ganarle a xterm; Ctrl+número no tiene uso en Claude Code.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Alt+Shift+↑/↓: mueve la sesión elegida dentro de su carpeta (lo mismo que arrastrarla).
      if (e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        const ids = groups.find((g) => g.sessions.some((s) => s.id === selectedId))?.sessions.map((s) => s.id) ?? []
        const i = ids.indexOf(selectedId ?? '')
        const j = i + (e.key === 'ArrowUp' ? -1 : 1)
        e.preventDefault()
        e.stopPropagation()
        if (i < 0 || j < 0 || j >= ids.length) return
        ;[ids[i], ids[j]] = [ids[j], ids[i]]
        return reorder('sessions', ids)
      }
      // Zoom: Ctrl +/−/0 toda la ventana; con Shift, solo el chat.
      const dir = zoomKeyDir(e)
      if (dir !== null) {
        e.preventDefault()
        e.stopPropagation()
        stepZoom(e.shiftKey ? 'chat' : 'app', dir)
        return
      }
      if (!e.ctrlKey || e.altKey) return
      // Ctrl+W cierra el documento activo (en las terminales, Ctrl+W sigue llegando a Claude/la shell).
      const cur = selectedId ? tabOf(selectedId) : null
      if (cur?.startsWith('doc:') && !e.shiftKey && e.key.toLowerCase() === 'w') {
        e.preventDefault()
        e.stopPropagation()
        closeDoc(selectedId!, cur.slice(4))
        return
      }
      if (e.key === '`' && selectedId) {
        e.preventDefault()
        e.stopPropagation()
        const i = TAB_ORDER.indexOf(tabOf(selectedId) as BaseTab)
        showTab(selectedId, TAB_ORDER[(i + (e.shiftKey ? TAB_ORDER.length - 1 : 1)) % TAB_ORDER.length])
        return
      }
      if (e.key === 'Tab' && ordered.length > 1) {
        e.preventDefault()
        e.stopPropagation()
        const i = ordered.findIndex((s) => s.id === selectedId)
        const next = ordered[(i + (e.shiftKey ? -1 : 1) + ordered.length) % ordered.length]
        select(next.id)
      } else if (!e.shiftKey && /^[1-9]$/.test(e.key)) {
        const s = ordered[Number(e.key) - 1]
        if (s) {
          e.preventDefault()
          e.stopPropagation()
          select(s.id)
        }
      } else if (e.shiftKey && e.key.toLowerCase() === 'n') {
        e.preventDefault()
        e.stopPropagation()
        const cur = sessions.find((x) => x.id === selectedId)
        setNewIn(cur ? (folderFor(cur, folders) ?? null) : null)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [ordered, groups, reorder, sessions, folders, selectedId, select, tabs, docs])

  // Ctrl+rueda: sobre la columna central, zoom del chat; en el resto, de toda la ventana.
  useEffect(() => {
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey || e.deltaY === 0) return
      // En el visor de imágenes, Ctrl+rueda acerca la imagen (lo atiende el propio visor).
      if ((e.target as HTMLElement | null)?.closest?.('.img-stage')) return
      e.preventDefault()
      e.stopPropagation()
      const inChat = (e.target as HTMLElement | null)?.closest?.('.terminals')
      stepZoom(inChat ? 'chat' : 'app', e.deltaY < 0 ? 1 : -1)
    }
    window.addEventListener('wheel', onWheel, { capture: true, passive: false })
    return () => window.removeEventListener('wheel', onWheel, { capture: true })
  }, [])

  const create = async (cwd: string, name: string, title: string) => {
    const s = await api.createSession(cwd, name, title, newIn?.id)
    setNewIn(undefined)
    setSessions((prev) => [...prev, s])
    setSelectedId(s.id)
  }

  const importSession = async (d: DiscoveredSession) => {
    const name = d.title.length > 40 ? d.title.slice(0, 40) + '…' : d.title
    const s = await api.importSession(d.id, d.cwd, name)
    setShowImport(false)
    setSessions((prev) => [...prev, s])
    select(s.id)
  }

  const close = async (id: string) => {
    const s = sessions.find((x) => x.id === id)
    if (!s) return
    const l = sessionLabel(titles[id], s.name)
    const ok = await ask(
      `Close the session "${[...l.tickets, l.summary ?? s.name].join(' ')}"?\n\nThe process stops and the session leaves the list. Claude's history is not deleted; you can resume it with claude --resume ${s.id}.`,
      { ok: 'Close session', danger: true }
    )
    if (!ok) return
    await api.closeSession(id)
    await refresh()
  }

  const saveFolder = async (data: Omit<Folder, 'id'>) => {
    if (folderEdit) await api.updateFolder(folderEdit.id, data)
    else await api.createFolder(data)
    setFolderEdit(undefined)
    await refresh()
  }

  const toggleFolder = async (f: Folder) => {
    setFolders((prev) => prev.map((x) => (x.id === f.id ? { ...x, collapsed: !x.collapsed } : x)))
    await api.updateFolder(f.id, { collapsed: !f.collapsed })
  }

  const selected = sessions.find((s) => s.id === selectedId)
  const selFolder = selected ? folderFor(selected, folders) : undefined
  const selColor = selFolder?.color ?? NO_FOLDER_COLOR
  const selTitle = sessionLabel(selected ? titles[selected.id] : null, selected?.name ?? '')

  // Variables / Commands of the selected session: chips in the composer (Rendered), icon buttons in the tab bar.
  const tools = (variant: 'chip' | 'icon') =>
    selected ? (
      <SessionTools
        variant={variant}
        sessionId={selected.id}
        refreshKey={envFor}
        commandItems={[
          ...commandItems(selFolder?.name ?? null, selFolder?.commands ?? [], (c) => runCommand(selected.id, c)),
          ...commandItems('Global', globalCommands, (c) => runCommand(selected.id, c)),
          { label: 'Edit commands…', onClick: () => setCommandsFor({ folder: selFolder ?? null }) }
        ]}
        onVariables={() =>
          setEnvFor({
            title: `Variables for ${selTitle.tickets.join(' ') || selTitle.summary || selected.name}`,
            scope: { kind: 'session', id: selected.id },
            sessionId: selected.id
          })
        }
      />
    ) : null

  const waitingCount = sessions.filter((x) => status[x.id] === 'waiting').length
  const workingCount = sessions.filter((x) => status[x.id] === 'working').length

  return (
    <div className="app">
      <header className="page-header">
        <div className="brand">
          <img className="brand-mark" src={logo} alt="" />
          <h1>betools</h1>
          <span className="brand-version" title="Installed build">v{__APP_VERSION__}</span>
        </div>
        {workingCount > 0 && <span className="pill working">{workingCount} working</span>}
        {waitingCount > 0 && <span className="pill waiting">{waitingCount} need input</span>}
        <div className="page-actions">
          <ZoomControl />
          <button className="ghost" data-testid="open-settings" onClick={() => setShowSettings(true)} title="Settings">
            Settings
          </button>
          <button className="ghost" onClick={() => setShowImport(true)}>Import session</button>
          <button className="ghost" onClick={() => setFolderEdit(null)}>
            <span className="plus">+</span> New folder
          </button>
        </div>
      </header>

      <div className="layout" style={{
          gridTemplateColumns: `${leftOpen ? leftW : RAIL_W}px 1px minmax(0, 1fr) 1px ${rightOpen ? rightW : RAIL_W}px`
        }}>
        {leftOpen ? (
          <Sidebar
            groups={groups}
            folders={folders}
            selectedId={selectedId}
            status={status}
            agents={agents}
            titles={titles}
            handoffs={handoffs}
            shortcutOf={shortcutOf}
            onSelect={select}
            onNew={(f) => setNewIn(f ?? null)}
            onNewFolder={() => setFolderEdit(null)}
            onEditFolder={(f) => setFolderEdit(f)}
            onToggleFolder={toggleFolder}
            onImport={() => setShowImport(true)}
            onClose={close}
            onSetTitle={(id, t) => api.setTitle(id, t)}
            focused={focused}
            onFocus={(f) => setFocusId(f?.id ?? null)}
            onCollapse={() => setLeftOpen(false)}
            onSettings={() => setShowSettings(true)}
            onReorder={reorder}
            onMoveSession={async (id, f) => {
              await api.setSessionFolder(id, f.id)
              await refresh()
            }}
            onMoveFolder={async (f, d) => {
              await api.moveFolder(f.id, d)
              await refresh()
            }}
            onFolderCommands={(f) => setCommandsFor({ folder: f })}
            onFolderEnv={(f) =>
              setEnvFor({
                title: `Variables for folder ${f.name}`,
                scope: { kind: 'folder', id: f.id },
                // Las sesiones de la carpeta, para mostrar también sus variables propias.
                children: sessions
                  .filter((s) => folderFor(s, folders)?.id === f.id)
                  .map((s) => {
                    const l = sessionLabel(titles[s.id], s.name)
                    return { id: s.id, label: [...l.tickets, l.summary ?? s.name].join(' ') }
                  })
              })
            }
            onDeleteFolder={async (f) => {
              if (!(await ask(`Delete the folder "${f.name}"?\n\nIts sessions stay open and move to "No folder".`, { ok: 'Delete folder', danger: true }))) return
              await api.deleteFolder(f.id)
              if (focusId === f.id) setFocusId(null)
              await refresh()
            }}
          />
        ) : (
          <Rail
            side="left"
            label={focused ? focused.name : 'Sessions'}
            onOpen={() => setLeftOpen(true)}
            sessions={ordered}
            folders={folders}
            selectedId={selectedId}
            status={status}
            titles={titles}
            onSelect={select}
          />
        )}
        {leftOpen ? (
          <Resizer
            onDrag={(dx) =>
              setLeftW((w) => {
                const v = clamp(w + dx)
                saveWidth('leftW2', v)
                return v
              })
            }
          />
        ) : (
          <div />
        )}
        <main className="card center" style={{ ['--fc' as string]: selColor }}>
          {selected ? (
            <header className="card-header center-header">
              <span className="grip">⠿</span>
              <div className="center-title">
                <div className="center-line">
                  {selTitle.tickets.map((k) => (
                    <span key={k} className="ticket">
                      {k}
                    </span>
                  ))}
                  <h2 className="center-summary" title={selTitle.summary ?? selected.name}>{selTitle.summary ?? selected.name}</h2>
                </div>
                <div className="center-meta">
                  {selFolder && <span className="folder-tag" title={selFolder.name}>{selFolder.name}</span>}
                  <span className="center-cwd" title={selected.cwd}>{selected.cwd.replace(/^\/home\/[^/]+/, '~')}</span>
                  {handoffs[selected.id] && <HandoffChip id={selected.id} h={handoffs[selected.id]} />}
                  {pending.has(selected.id) && (
                    <span className="txt-waiting" title="Environment variables changed while Claude was busy">
                      ⟳ restarts when Claude finishes
                    </span>
                  )}
                </div>
              </div>
              <Kebab
                title="Session actions"
                items={[
                  { label: 'Continue in new session…', onClick: () => setHandoffFrom(selected) },
                  {
                    label: 'Restart session',
                    onClick: async () => {
                      if (await ask('Restart the session?\n\nIt resumes with --resume; if Claude was working, that task is interrupted.', { ok: 'Restart' }))
                        api.restartSession(selected.id)
                    }
                  },
                  { label: 'Open working directory', onClick: () => api.openArtifact(selected.cwd) },
                  { label: 'Copy session ID', onClick: () => api.writeClipboard(selected.id) },
                  { label: 'Copy resume command', onClick: () => api.writeClipboard(`claude --resume ${selected.id}`) },
                  { label: 'Close session', onClick: () => close(selected.id), danger: true }
                ]}
              />
            </header>
          ) : (
            <header className="card-header">
              <span className="grip">⠿</span>
              <h2>Session</h2>
            </header>
          )}
          {selected && (
            <div className="tabbar">
              {TAB_ORDER.map((t) => (
                <button key={t} className={`tab ${tabOf(selected.id) === t ? 'on' : ''}`} onClick={() => showTab(selected.id, t)} title="Ctrl+` cycles tabs">
                  {t === 'rendered' ? 'Rendered' : t === 'shell' ? 'Terminal' : 'CLI'}
                </button>
              ))}
              {(monitors[selected.id] ?? []).length > 0 && (
                <button
                  className={`tab ${tabOf(selected.id) === 'monitors' ? 'on' : ''}`}
                  onClick={() => showTab(selected.id, 'monitors')}
                  title="Live monitors Claude registered for this session"
                >
                  Monitors <span className="tab-count">{monitors[selected.id].length}</span>
                </button>
              )}
              {(docs[selected.id] ?? []).length > 0 && <span className="tab-sep" />}
              <div className="doc-tabs">
                {(docs[selected.id] ?? []).map((p) => (
                  <div
                    key={p}
                    className={`tab doc-tab ${tabOf(selected.id) === `doc:${p}` ? 'on' : ''}`}
                    title={`${p}\nMiddle-click or Ctrl+W to close`}
                    onClick={() => showTab(selected.id, `doc:${p}`)}
                    onAuxClick={(e) => e.button === 1 && closeDoc(selected.id, p)}
                    onContextMenu={(e) => {
                      e.preventDefault()
                      setTabMenu({ x: e.clientX, y: e.clientY, id: selected.id, path: p })
                    }}
                  >
                    <span className="doc-icon">{docIcon(p)}</span>
                    <span className="doc-tab-name">{docName(p)}</span>
                    {dirtyDocs.has(p) && <span className="doc-dirty" title="Unsaved changes">●</span>}
                    <button
                      className="doc-close"
                      title="Close (Ctrl+W)"
                      onClick={(e) => {
                        e.stopPropagation()
                        closeDoc(selected.id, p)
                      }}
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
              <span style={{ flex: 1 }} />
              {tabOf(selected.id) !== 'rendered' && tools('icon')}
            </div>
          )}
          {selected && memoryKills[selected.id] && (
            <MemoryBar kill={memoryKills[selected.id]!} onClose={() => setMemoryKills((prev) => ({ ...prev, [selected.id]: null }))} />
          )}
          <div className="terminals">
            {sessions.map((s) => (
              <TerminalView key={s.id} id={s.id} visible={s.id === selectedId && tabOf(s.id) === 'claude'} active={s.id === selectedId} />
            ))}
            {sessions
              .filter((s) => shellOpen.has(s.id))
              .map((s) => (
                <TerminalView key={'shell:' + s.id} id={'shell:' + s.id} visible={s.id === selectedId && tabOf(s.id) === 'shell'} />
              ))}
            {selected && (monitors[selected.id] ?? []).length > 0 && (
              <MonitorsPanel key={'mon:' + selected.id} id={selected.id} monitors={monitors[selected.id]} visible={tabOf(selected.id) === 'monitors'} />
            )}
            {selected &&
              (docs[selected.id] ?? []).map((p) => (
                isMarkdown(p) ? (
                  <DocView
                    key={selected.id + p}
                    path={p}
                    cwd={selected.cwd}
                    visible={tabOf(selected.id) === `doc:${p}`}
                    onOpenDoc={(np) => openDoc(selected.id, np)}
                    sessionId={selected.id}
                    status={status[selected.id] ?? 'stopped'}
                    onGoToSession={() => showTab(selected.id, 'rendered')}
                  />
                ) : isImagePath(p) ? (
                  <ImageViewer key={selected.id + p} path={p} cwd={selected.cwd} visible={tabOf(selected.id) === `doc:${p}`} />
                ) : (
                  <Suspense key={selected.id + p} fallback={null}>
                    <CodeEditor path={p} cwd={selected.cwd} visible={tabOf(selected.id) === `doc:${p}`} />
                  </Suspense>
                )
              ))}
            {selected && (
              <ConversationView
                key={selected.id}
                id={selected.id}
                active
                visible={tabOf(selected.id) === 'rendered'}
                status={status[selected.id] ?? 'stopped'}
                onReply={() => showTab(selected.id, 'claude')}
                onOpenFile={async (p) => (isMarkdown(p) || isImagePath(p) ? openDoc(selected.id, p) : api.openArtifact(p))}
                tools={tools('chip')}
              />
            )}
            {!selected && (
              <div className="placeholder">
                <p>No session selected.</p>
                <button className="primary" onClick={() => setFolderEdit(null)}>
                  <span className="plus">+</span> Create a client folder
                </button>
              </div>
            )}
          </div>
          {/* Uso de Claude al pie de la columna de la sesión, debajo de la caja de mensaje. */}
        </main>
        {rightOpen ? (
          <Resizer
            onDrag={(dx) =>
              setRightW((w) => {
                const v = clamp(w - dx)
                saveWidth('rightW', v)
                return v
              })
            }
          />
        ) : (
          <div />
        )}
        {rightOpen ? (
          rightTab === 'files' ? (
            <FilesPanel
              session={selected}
              switcher={rightSwitcher}
              onCollapse={() => setRightOpen(false)}
              onOpenFile={(p) => selected && openDoc(selected.id, p)}
              reveal={revealReq}
              working={!!selected && status[selected.id] === 'working'}
              onOpenDiff={(p) => {
                if (!selected) return
                openDoc(selected.id, p)
                requestDiff(p)
              }}
            />
          ) : rightTab === 'git' ? (
            <GitPanel
              session={selected}
              switcher={rightSwitcher}
              onCollapse={() => setRightOpen(false)}
              onOpenDiff={(p) => {
                if (!selected) return
                openDoc(selected.id, p)
                requestDiff(p)
              }}
            />
          ) : (
            <ArtifactsPanel
              session={selected}
              switcher={rightSwitcher}
              onCollapse={() => setRightOpen(false)}
              onOpenDoc={(p) => selected && openDoc(selected.id, p)}
            />
          )
        ) : (
          <Rail side="right" label={RIGHT_LABEL[rightTab]} onOpen={() => setRightOpen(true)} />
        )}
      </div>
      {settings && (
        <StatusBar
          sessionId={selectedId}
          working={Object.values(status).filter((x) => x === 'working').length}
          show={{ session: settings.usageSession, limits: settings.usageLimits, today: settings.usageToday }}
        />
      )}
      {tabMenu && (() => {
        const list = docs[tabMenu.id] ?? []
        const cwd = sessions.find((x) => x.id === tabMenu.id)?.cwd ?? ''
        const path = tabMenu.path
        const rel = cwd && path.startsWith(cwd + '/') ? path.slice(cwd.length + 1) : path
        const n = (k: CloseKind) => tabsToClose(list, path, k, isDirty).length
        const run = (fn: () => unknown) => {
          setTabMenu(null)
          void Promise.resolve(fn()).catch(() => {})
        }
        const item = (label: string, onClick: () => void, disabled = false) => (
          <button className="menu-item" disabled={disabled} onClick={onClick}>
            {label}
          </button>
        )
        return (
          <div
            className="menu tab-menu"
            role="menu"
            style={{ left: Math.min(tabMenu.x, window.innerWidth - 230), top: Math.min(tabMenu.y, window.innerHeight - 290) }}
            onMouseDown={(e) => e.stopPropagation()}
            onContextMenu={(e) => e.preventDefault()}
          >
            {item('Close', () => closeKind(tabMenu.id, path, 'self'))}
            {item('Close Others', () => closeKind(tabMenu.id, path, 'others'), n('others') === 0)}
            {item('Close to the Right', () => closeKind(tabMenu.id, path, 'right'), n('right') === 0)}
            {item('Close Saved', () => closeKind(tabMenu.id, path, 'saved'), n('saved') === 0)}
            {item('Close All', () => closeKind(tabMenu.id, path, 'all'))}
            <hr />
            {item('Copy Path', () => run(() => api.writeClipboard(path)))}
            {item('Copy Relative Path', () => run(() => api.writeClipboard(rel)))}
            {item('Reveal in Files panel', () =>
              run(() => {
                setRightTab('files')
                setRightOpen(true)
                setRevealReq((r) => ({ path, n: (r?.n ?? 0) + 1 }))
              })
            )}
            {item('Show in folder', () => run(() => api.revealArtifact(path)))}
            {item('Open externally', () => run(() => api.openArtifact(path)))}
          </div>
        )
      })()}
      {showImport && <ImportDialog onImport={importSession} onCancel={() => setShowImport(false)} />}
      {newIn !== undefined && (
        <NewSessionDialog folder={newIn ?? undefined} onCreate={create} onCancel={() => setNewIn(undefined)} />
      )}
      {commandsFor && (
        <CommandsDialog
          folder={commandsFor.folder}
          folders={folders}
          global={globalCommands}
          onSaved={refresh}
          onClose={() => setCommandsFor(null)}
        />
      )}
      {envFor && <EnvDialog {...envFor} onClose={() => setEnvFor(null)} />}
      {showSettings && <SettingsDialog onClose={() => setShowSettings(false)} />}
      {folderEdit !== undefined && (
        <FolderDialog
          folder={folderEdit ?? undefined}
          usedColors={folders.map((f) => f.color)}
          onSave={saveFolder}
          onDelete={
            folderEdit
              ? async () => {
                  await api.deleteFolder(folderEdit.id)
                  setFolderEdit(undefined)
                  await refresh()
                }
              : undefined
          }
          onCancel={() => setFolderEdit(undefined)}
        />
      )}
      {handoffFrom && (
        <HandoffDialog
          session={handoffFrom}
          tickets={sessionLabel(titles[handoffFrom.id], handoffFrom.name).tickets}
          summary={sessionLabel(titles[handoffFrom.id], handoffFrom.name).summary ?? handoffFrom.name}
          busy={status[handoffFrom.id] === 'working' || status[handoffFrom.id] === 'waiting'}
          onClose={() => setHandoffFrom(null)}
        />
      )}
      <ConfirmHost />
    </div>
  )
}

// Ítems del menú Commands de un grupo (carpeta o globales), con su título si tiene comandos.
function commandItems(title: string | null, list: SavedCommand[], run: (command: string) => void): KebabItem[] {
  if (!list.length) return []
  return [
    ...(title ? [{ label: title, heading: true, onClick: () => {} }] : []),
    ...list.map((c) => ({ label: c.name ? `${c.name}  ·  ${c.command}` : c.command, onClick: () => run(c.command) }))
  ]
}

// Estado del traspaso de una sesión (en cola, escribiéndose o con error), con cancelar o descartar.
function HandoffChip({ id, h }: { id: string; h: HandoffState }) {
  const kind = h.error ? 'error' : h.state
  const label = h.error ? 'Handoff failed' : h.state === 'queued' ? 'Handoff queued' : 'Writing handoff'
  const detail = h.error ?? (h.state === 'queued' ? 'sent when Claude finishes' : `“${h.focus.trim()}”`)
  return (
    <span className={`handoff-chip ${kind}`} title={`New session will work on: ${h.focus}`} role="status">
      <span className={kind === 'writing' ? 'handoff-spin' : kind === 'queued' ? 'handoff-dot' : 'handoff-bang'}>
        {kind === 'error' ? '!' : ''}
      </span>
      <b>{label}</b>
      <span className="handoff-detail">{detail}</span>
      <button className="handoff-x" onClick={() => window.clawhip.cancelHandoff(id)} title={h.error ? 'Dismiss' : 'Cancel the handoff'}>
        {h.error ? 'Dismiss' : 'Cancel'}
      </button>
    </span>
  )
}
