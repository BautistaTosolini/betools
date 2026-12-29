import { app, BrowserWindow, clipboard, ClipboardItem, dialog, ipcMain, Menu, nativeImage, Notification, protocol, shell, Tray } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unwatchFile, watchFile, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, extname, join } from 'node:path'
import { AUTH_VARS, ClaudeAuth } from './auth'
import { choosePasswordStore, currentDesktop, readKeyring } from './keyring'
import { PtyManager } from './pty-manager'
import { MemoryWatcher, removeEmptyScopes } from './memory-scope'
import { SHELL_PREFIX, ShellManager } from './shell-manager'
import { MONITOR_PREFIX, MonitorStore, backgroundTasks, monitorKey, parseMonitorKey } from './monitors'
import { SessionStore } from './session-store'
import { CancelledStore, TranscriptWatcher } from './transcript-watcher'
import { openArtifact, revealArtifact } from './artifact-opener'
import { readImageFile } from './images'
import { mediaResponse } from './media'
import { MEDIA_SCHEME } from '../shared/file-kinds'
import { isImagePath } from '../shared/file-kinds'
import { StatusTracker } from './status-tracker'
import { NoticeBoard } from './notices'
import { SettingsStore } from './settings'
import { discoverSessions } from './discover'
import { migrateLegacyData } from './migrate'
import { TabTitles } from './titles'
import { writeResumeTitle } from './resume-title'
import { handoffFile, handoffPrompt, handoffReply, handoffRequest, handoffTitle, splitHandoff } from './handoff'
import { findTranscript } from './claude-paths'
import { DailyTokenCounter, StatusLineWatcher } from './usage'
import { INTERRUPTED } from './transcript-parser'
import { listSlashCommandsFull } from './slash-commands'
import { awsProfiles, EnvExistsError, LocalSecrets, moveEnv, resolveEnv, resolveRef, validateName } from './secrets'
import { readAny, readDoc, writeDoc, writeText } from './docs'
import { ChangeTracker, FileWatcher, findFiles, gitInfo, headContent, listDir } from './files'
import { dirsOf, GitWatcher, sessionRepos } from './git-panel'
import { PR_VARS, pullRequests, type PrEnv } from './pull-requests'
import { contextMenuTemplate } from './context-menu'
import { folderFor } from '../shared/folders'
import { claudeIdOf, type EnvScope, type EnvSource, type Folder, type FolderSuggestion, type SavedCommand, type Session, type SessionMeta, type SessionStatus, type Settings } from '../shared/types'

// Dos instancias reanudarían las mismas sesiones y escribirían el mismo transcript.
if (!app.requestSingleInstanceLock()) app.exit(0)

// Keyring for the local variables: it can only be chosen before the app is ready. A flag given by the user wins.
if (process.platform === 'linux' && !app.commandLine.hasSwitch('password-store')) {
  const keyring = choosePasswordStore(readKeyring(app.getPath('userData')), currentDesktop())
  if (keyring) app.commandLine.appendSwitch('password-store', keyring)
}

// Instalada, el ícono va fuera del asar (extraResources) para que las notificaciones puedan leerlo.
const ICON = app.isPackaged ? join(process.resourcesPath, 'icon.png') : join(__dirname, '../../resources/icon.png')
const startHidden = process.argv.includes('--hidden')

let win: BrowserWindow | null = null
let tray: Tray | null = null
let quitting = false
let store: SessionStore
let settings: SettingsStore
let ptys: PtyManager
let auth: ClaudeAuth
let shells: ShellManager
let monitors: MonitorStore
let cancelled: CancelledStore
let watcher: TranscriptWatcher
let status: StatusTracker
let titles: TabTitles
let secrets: LocalSecrets
let lines: StatusLineWatcher
let daily: DailyTokenCounter

// "claude-opus-5-5" → "Opus 5.5"; "claude-sonnet-4-5-20250929" → "Sonnet 4.5". Solo para cuando
// todavía no hay status line (sesión sin lanzar): ahí Claude Code da el nombre visible.
function prettyModel(id: string | null): string | null {
  if (!id) return null
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?(\[1m\])?$/.exec(id)
  if (!m) return id
  return `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? '.' + m[3] : ''}${m[4] ? ' (1M)' : ''}`
}

// Reinicio automático al cambiar variables. Si la sesión está trabajando o esperando una respuesta tuya
// (permiso, pregunta, selección), se espera a que termine. Debounce para que agregar varias variables
// seguidas reinicie una sola vez.
// OS notification per session, closed again when it no longer applies.
const notices = new NoticeBoard()
const pendingRestart = new Set<string>()
const restartTimers = new Map<string, NodeJS.Timeout>()

function restartNow(id: string): void {
  // Signed out: a new process could only ask to sign in.
  if (auth.signedOut()) return
  const session = store.find(id)
  if (!session) return
  const size = ptys.size(id) ?? { cols: 120, rows: 40 }
  ptys.kill(id)
  send('pty:reset', id)
  ptys.attach(session, size.cols, size.rows)
}

function setPending(id: string, on: boolean): void {
  if (on === pendingRestart.has(id)) return
  if (on) pendingRestart.add(id)
  else pendingRestart.delete(id)
  send('session:pendingRestart', id, on)
}

function applyRestart(id: string): void {
  if (!ptys.isRunning(id)) return setPending(id, false)
  const st = status.get(id)
  if (st === 'working' || st === 'waiting') return setPending(id, true)
  setPending(id, false)
  restartNow(id)
}

// Sesiones que usan las variables de un ámbito: la sesión misma, o las de la carpeta.
function sessionsUsing(scope: EnvScope): Session[] {
  if (scope.kind === 'session') return store.get().sessions.filter((s) => s.id === scope.id)
  return store.get().sessions.filter((s) => envLayers(s).some((l) => l.scope.kind === 'folder' && l.scope.id === scope.id))
}

function envChanged(scope: EnvScope): void {
  restartForEnv(sessionsUsing(scope))
}

function restartForEnv(sessions: Session[]): void {
  for (const s of sessions) {
    // Sin proceso no hay nada que reiniciar: toma las variables al arrancar.
    if (!ptys.isRunning(s.id)) continue
    clearTimeout(restartTimers.get(s.id))
    restartTimers.set(
      s.id,
      setTimeout(() => {
        restartTimers.delete(s.id)
        applyRestart(s.id)
      }, 1500)
    )
  }
}

// Visor de documentos: solo Markdown, hasta 5 MB. Cada documento abierto se vigila (polling) y se
// reenvía al renderer cuando cambia, por ejemplo si Claude lo edita.
const docWatch = new Map<string, number>()

function watchDoc(path: string): void {
  const n = docWatch.get(path) ?? 0
  docWatch.set(path, n + 1)
  if (n > 0) return
  watchFile(path, { interval: 1000 }, (cur, prev) => {
    if (cur.mtimeMs === prev.mtimeMs && cur.size === prev.size) return
    try {
      // Las imágenes no se leen aquí: el visor las pide de nuevo cuando cambian.
      send('doc:changed', path, isImagePath(path) ? { text: '', mtime: statSync(path).mtimeMs } : readAny(path))
    } catch {
      send('doc:changed', path, null) // se borró o se volvió ilegible
    }
  })
}

function unwatchDoc(path: string): void {
  const n = (docWatch.get(path) ?? 0) - 1
  if (n > 0) return void docWatch.set(path, n)
  docWatch.delete(path)
  unwatchFile(path)
}

function metaOf(id: string): SessionMeta {
  const live = lines.getMeta(id)
  return { model: live?.model ?? prettyModel(watcher.model(id)), contextPct: live?.contextPct ?? null }
}

// Capas de variables de una sesión: primero las de su carpeta, después las propias (pisan).
function envLayers(session: Session): { scope: EnvScope; vars: import('../shared/types').EnvVarMeta[] }[] {
  const folder = folderFor(session, store.get().folders)
  const layers: { scope: EnvScope; vars: import('../shared/types').EnvVarMeta[] }[] = []
  if (folder) layers.push({ scope: { kind: 'folder', id: folder.id }, vars: store.envOf({ kind: 'folder', id: folder.id }) })
  layers.push({ scope: { kind: 'session', id: session.id }, vars: store.envOf({ kind: 'session', id: session.id }) })
  return layers
}

function envMoveTargets(scope: EnvScope): { scope: EnvScope; label: string }[] {
  if (scope.kind === 'session') {
    const session = store.find(scope.id)
    const folder = session && envLayers(session).find((l) => l.scope.kind === 'folder')
    if (!folder) return []
    return [{ scope: folder.scope, label: `folder ${store.get().folders.find((f) => f.id === folder.scope.id)?.name ?? ''}` }]
  }
  return sessionsUsing(scope).map((s) => ({ scope: { kind: 'session', id: s.id }, label: `session ${displayTitle(s.id) ?? s.name}` }))
}

// Valida una referencia de AWS antes de guardarla (sin shell; perfil y región obligatorios donde aplica).
function checkSource(src: EnvSource): EnvSource {
  if (src.kind === 'local') return { kind: 'local' }
  if (src.kind === 'plain') {
    if (typeof src.value !== 'string') throw new Error('Enter the value.')
    return { kind: 'plain', value: src.value }
  }
  const profile = src.profile?.trim()
  if (!profile) throw new Error('Choose the AWS profile.')
  const region = src.region?.trim() || undefined
  if (src.kind === 'aws-sm') {
    if (!src.secretId?.trim()) throw new Error('Enter the secret name or ARN.')
    return { kind: 'aws-sm', profile, region, secretId: src.secretId.trim(), jsonKey: src.jsonKey?.trim() || undefined }
  }
  if (!src.name?.trim()) throw new Error('Enter the parameter name.')
  return { kind: 'aws-ssm', profile, region, name: src.name.trim() }
}

// Título visible: el de la pestaña (<TICKET> <resumen>) y, si no hay, el de Claude (/rename o ai-title).
const displayTitle = (id: string): string | null => titles.get(id) ?? watcher.title(id)
const labelOf = (s: Session) => displayTitle(s.id) ?? s.name
const emitTitle = (id: string) => {
  send('session:title', id, displayTitle(id))
  updateTray()
}

type HandoffJob = { focus: string; title: string; state: 'queued' | 'writing'; cancelled: boolean; error?: string }

// El título de betools va también al historial de Claude (como /rename), para que claude --resume muestre el
// mismo nombre que la barra lateral. Se repite al salir Claude: si tenía otro nombre en memoria, lo reescribe.
function syncResumeTitle(id: string): void {
  const s = store.find(id)
  const t = titles.get(id)
  if (!s || !t) return
  const cid = claudeIdOf(s)
  const file = findTranscript(s.cwd, cid)
  try {
    if (file) writeResumeTitle(file, cid, t)
  } catch (e) {
    console.error('resume title', id, e)
  }
}

// /rename en Claude cambia también el título de betools. El que ya tenía el historial al empezar a seguir la
// sesión no cuenta como cambio: no pisa el de betools (al revés, se le escribe el de betools).
const seenCustom = new Map<string, string | null>()
function onTranscriptTitle(id: string): void {
  const c = watcher.customTitle(id)
  const known = seenCustom.has(id)
  const prev = seenCustom.get(id) ?? null
  seenCustom.set(id, c)
  // El nombre que betools le pasó con --name al crearla no es un /rename (Claude lo guarda igual).
  if (known && c && c !== prev && c !== titles.get(id) && c !== store.find(id)?.name) titles.set(id, c)
  else syncResumeTitle(id)
  emitTitle(id)
}

// Empieza a seguir el historial y el título de una sesión.
function watchSession(s: Session): void {
  watcher.watch(s)
  titles.watch(s.id)
  seenCustom.set(s.id, watcher.customTitle(s.id))
  syncResumeTitle(s.id)
}

function assertDir(path: string): void {
  if (!existsSync(path) || !statSync(path).isDirectory()) throw new Error(`Folder not found: ${path}`)
}

// Paths adicionales: se normalizan, sin duplicados ni el principal. Pueden no existir ya
// (sesiones de una estructura de carpetas vieja), así que no se valida que existan.
function cleanExtra(paths: string[] | undefined, main?: string): string[] {
  const out = new Set<string>()
  for (const p of paths ?? []) {
    const t = p.trim().replace(/\/+$/, '')
    if (t && t !== main) out.add(t)
  }
  return [...out]
}

// Paths adicionales sugeridos a partir de tus sesiones: cwd con ".../clients/<nombre>".
function suggestExtraPaths(name: string, taken: string[]): string[] {
  const n = name.trim().toLowerCase()
  if (!n) return []
  const out = new Set<string>()
  for (const s of discoverSessions(new Set(), 2000)) {
    const m = /^(.*\/clients\/([^/]+))(\/|$)/.exec(s.cwd)
    if (m && m[2].toLowerCase() === n) out.add(m[1])
  }
  return [...out].filter((p) => !taken.includes(p)).sort()
}

// Sugerencias para carpetas nuevas: ~/workdir/<área>/clients/<cliente>.
function suggestFolders(): FolderSuggestion[] {
  const root = join(homedir(), 'workdir')
  const taken = new Set(store.get().folders.map((f) => f.path))
  const out: FolderSuggestion[] = []
  const dirs = (p: string) => {
    try {
      return readdirSync(p, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    } catch {
      return []
    }
  }
  for (const area of dirs(root)) {
    for (const client of dirs(join(root, area.name, 'clients'))) {
      if (client.name === 'archived') continue
      const path = join(root, area.name, 'clients', client.name)
      if (!taken.has(path)) out.push({ name: client.name, path })
    }
  }
  return out
}

const send = (channel: string, ...args: unknown[]) => {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args)
}

function showWindow(): void {
  if (!win) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1500,
    height: 920,
    title: 'betools',
    icon: ICON,
    show: !startHidden,
    backgroundColor: '#0f0f0f',
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      sandbox: false,
      contextIsolation: true
    }
  })

  // La ventana nunca navega fuera de la app (p. ej. un link en la vista Rendered): se abre afuera.
  win.webContents.on('will-navigate', (e, url) => {
    if (url !== win?.webContents.getURL()) {
      e.preventDefault()
      if (/^(https?:|mailto:)/i.test(url)) void shell.openExternal(url)
    }
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^(https?:|mailto:)/i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })

  // Click derecho: abrir o copiar un link, copiar la selección, y cortar/copiar/pegar en campos editables.
  // La terminal (xterm) maneja su propio click derecho y cancela el evento, así que acá no llega.
  win.webContents.on('context-menu', (_e, params) => {
    const template = contextMenuTemplate(params, {
      openExternal: (url) => void shell.openExternal(url),
      copyText: (text) => clipboard.writeText(text)
    })
    if (template.length && win) Menu.buildFromTemplate(template).popup({ window: win })
  })

  // Sin menú: el menú por defecto de Electron captura Ctrl+R, Ctrl+W, etc., que Claude usa.
  Menu.setApplicationMenu(null)
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.control && input.shift && input.key.toLowerCase() === 'i') {
      win?.webContents.toggleDevTools()
      event.preventDefault()
    }
  })

  // Con "cerrar a la bandeja", la X oculta la ventana y las sesiones siguen corriendo.
  win.on('close', (e) => {
    if (!quitting && tray && settings.get().closeToTray) {
      e.preventDefault()
      win?.hide()
    }
  })
  win.on('focus', () => {
    auth.checkSoon(10_000)
    const id = store.get().selectedId
    if (id) markSeen(id)
  })

  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else win.loadFile(join(__dirname, '../renderer/index.html'))
}

const TRAY_LABEL: Partial<Record<SessionStatus, string>> = {
  working: '⏳',
  waiting: '❗',
  done: '✔'
}

function updateTray(): void {
  if (!tray) return
  const sessions = store.get().sessions
  const waiting = sessions.filter((s) => status.get(s.id) === 'waiting').length
  tray.setToolTip(waiting ? `betools — ${waiting} waiting for input` : 'betools')
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Show', click: showWindow },
      { type: 'separator' },
      ...sessions.map((s) => ({
        label: `${TRAY_LABEL[status.get(s.id)] ?? '  '} ${labelOf(s)}`,
        click: () => selectFromOutside(s.id)
      })),
      { type: 'separator' },
      {
        label: 'Quit (stops the sessions)',
        click: () => {
          quitting = true
          app.quit()
        }
      }
    ])
  )
}

function createTray(): void {
  try {
    tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: 22, height: 22 }))
    tray.on('click', showWindow)
    updateTray()
  } catch {
    // Sin soporte de bandeja: la X cierra la app como antes.
    tray = null
  }
}

// The session was looked at: "done" becomes "idle" and its OS notification goes away.
function markSeen(id: string): void {
  status.seen(id)
  notices.dismiss(id)
}

function selectFromOutside(id: string): void {
  store.select(id)
  markSeen(id)
  send('ui:select', id)
  showWindow()
}

function notify(id: string, next: SessionStatus): void {
  if (!settings.get().notifications || !Notification.isSupported()) return
  const session = store.find(id)
  if (!session) return
  // No se avisa de la sesión que estás mirando.
  if (win?.isVisible() && win.isFocused() && store.get().selectedId === id) return
  showNotice(session, next === 'waiting' ? 'Needs your input' : 'Done', next === 'waiting' ? 'critical' : 'normal')
}

function notifyMemory(id: string, name: string | null): void {
  if (!settings.get().notifications || !Notification.isSupported()) return
  const session = store.find(id)
  if (!session || (win?.isVisible() && win.isFocused() && store.get().selectedId === id)) return
  showNotice(session, `${name ?? 'A process'} was stopped for using too much memory`, 'normal')
}

function showNotice(session: Session, body: string, urgency: 'critical' | 'normal'): void {
  const id = session.id
  const n = new Notification({ title: labelOf(session), body, icon: ICON, urgency })
  n.on('click', () => selectFromOutside(id))
  notices.show(id, n)
  n.show()
}

function registerIpc(): void {
  ipcMain.handle('sessions:list', () => {
    const state = store.get()
    return {
      ...state,
      status: Object.fromEntries(state.sessions.map((s) => [s.id, status.get(s.id)])),
      agents: Object.fromEntries(state.sessions.map((s) => [s.id, status.agents(s.id)])),
      titles: Object.fromEntries(state.sessions.map((s) => [s.id, displayTitle(s.id)]))
    }
  })

  const addSession = (session: Session): Session => {
    store.add(session)
    // Las sesiones importadas ya pueden tener título (session-title.sh, /rename o ai-title): se avisa enseguida.
    watchSession(session)
    emitTitle(session.id)
    return session
  }

  // title: "<TICKET> <resumen>" opcional; se guarda en ~/.claude/tab-titles (lo escribe también session-title.sh).
  ipcMain.handle('sessions:create', (_e, cwd: string, name: string, title?: string, folderId?: string): Session => {
    assertDir(cwd)
    const folder = store.get().folders.find((f) => f.id === folderId)
    const now = new Date().toISOString()
    const session = addSession({ id: randomUUID(), name: name.trim() || basename(cwd), cwd, createdAt: now, lastActiveAt: now, ...(folder ? { folderId: folder.id } : {}) })
    if (title?.trim()) titles.set(session.id, title)
    return session
  })
  ipcMain.handle('sessions:setTitle', (_e, id: string, title: string) => {
    if (store.find(id)) titles.set(id, title)
  })

  // Continuar en una sesión nueva: la actual escribe un traspaso enfocado en `focus` y la nueva (mismo
  // directorio, misma carpeta) arranca con él. El traspaso se guarda en ~/.claude/handoffs/<sesión nueva>.md.
  // Si Claude está ocupado, el pedido queda en cola hasta que termine. El estado se avisa con handoff:state
  // (queued → writing → listo o error) y se puede cancelar mientras no terminó.
  const handoffs = new Map<string, HandoffJob>()
  const emitHandoff = (fromId: string) => {
    const j = handoffs.get(fromId)
    send('handoff:state', fromId, j ? { state: j.state, focus: j.focus, error: j.error } : null)
  }
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
  const busy = (id: string) => ['working', 'waiting'].includes(status.get(id))

  async function runHandoff(fromId: string, job: HandoffJob): Promise<void> {
    const from = store.find(fromId)!
    const check = () => {
      if (job.cancelled) throw new Error('Cancelled.')
      if (!store.find(fromId)) throw new Error('The session was closed.')
    }
    // Claude sin abrir: se levanta (tamaño provisorio; la terminal lo corrige al mostrarse).
    if (!ptys.isRunning(fromId)) {
      ptys.attach(from, 120, 40)
      const until = Date.now() + 60_000
      while (!ptys.isRunning(fromId) || status.get(fromId) === 'stopped') {
        check()
        if (Date.now() > until) throw new Error('Claude did not start in this session.')
        await sleep(500)
      }
      await sleep(1500)
    }
    // En cola mientras Claude trabaja o espera una respuesta.
    while (busy(fromId)) {
      check()
      if (!ptys.isRunning(fromId)) throw new Error('Claude exited before writing the handoff.')
      await sleep(1000)
    }
    check()
    job.state = 'writing'
    emitHandoff(fromId)
    const token = randomUUID().slice(0, 8)
    ptys.write(fromId, `\x1b[200~${handoffRequest(job.focus, token)}\x1b[201~`)
    await sleep(150)
    ptys.write(fromId, '\r')
    const deadline = Date.now() + 15 * 60_000
    // Listo cuando hay respuesta, Claude no está trabajando y la respuesta no cambió desde la vuelta anterior
    // (una respuesta rápida puede terminar entre dos lecturas del estado).
    let text: string | null = null
    let prev: string | null = null
    for (;;) {
      await sleep(1000)
      check()
      if (!ptys.isRunning(fromId)) throw new Error('Claude exited before writing the handoff.')
      if (Date.now() > deadline) throw new Error('Claude took too long to write the handoff.')
      text = handoffReply(watcher.conversation(fromId), token)
      if (text && !busy(fromId) && text === prev) break
      prev = busy(fromId) ? null : text
    }
    const { summary, text: body } = splitHandoff(text)
    text = body
    const fromLabel = labelOf(from)
    const id = randomUUID()
    const dir = join(homedir(), '.claude', 'handoffs')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, `${id}.md`)
    writeFileSync(file, handoffFile({ from: fromLabel, fromId, focus: job.focus, text, at: new Date().toISOString() }))
    const now = new Date().toISOString()
    ptys.setFirstPrompt(id, handoffPrompt({ from: fromLabel, focus: job.focus, text, file }))
    const title = handoffTitle(job.title, job.focus, summary)
    const session = addSession({ id, name: title, cwd: from.cwd, createdAt: now, lastActiveAt: now, folderId: store.find(fromId)?.folderId })
    titles.set(id, title)
    handoffs.delete(fromId)
    emitHandoff(fromId)
    send('handoff:done', fromId, session)
  }

  ipcMain.handle('sessions:handoff', (_e, fromId: string, focus: string, title: string): void => {
    if (!store.find(fromId)) throw new Error('The session no longer exists.')
    if (!focus.trim()) throw new Error('Write what the new session will work on.')
    const cur = handoffs.get(fromId)
    if (cur && !cur.error) throw new Error('A handoff from this session is already in progress.')
    const job: HandoffJob = { focus, title, state: busy(fromId) ? 'queued' : 'writing', cancelled: false }
    if (!ptys.isRunning(fromId)) job.state = 'queued'
    handoffs.set(fromId, job)
    emitHandoff(fromId)
    runHandoff(fromId, job).catch((e) => {
      if (handoffs.get(fromId) !== job) return
      const msg = e instanceof Error ? e.message : String(e)
      if (msg === 'Cancelled.') handoffs.delete(fromId)
      else job.error = msg
      emitHandoff(fromId)
    })
  })
  ipcMain.handle('sessions:handoffCancel', (_e, fromId: string) => {
    const job = handoffs.get(fromId)
    if (!job) return
    job.cancelled = true
    // Un error ya mostrado se descarta; uno en curso se corta en el próximo paso.
    handoffs.delete(fromId)
    emitHandoff(fromId)
  })
  ipcMain.handle('sessions:handoffs', () =>
    Object.fromEntries([...handoffs].map(([id, j]) => [id, { state: j.state, focus: j.focus, error: j.error }]))
  )

  ipcMain.handle('folders:create', (_e, f: Omit<Folder, 'id'>): Folder => {
    assertDir(f.path)
    const folder: Folder = {
      id: randomUUID(),
      name: f.name.trim() || basename(f.path),
      color: f.color,
      path: f.path,
      extraPaths: cleanExtra(f.extraPaths, f.path)
    }
    store.addFolder(folder)
    return folder
  })
  ipcMain.handle('folders:update', (_e, id: string, patch: Partial<Omit<Folder, 'id'>>) => {
    if (patch.path) assertDir(patch.path)
    if (patch.extraPaths) patch.extraPaths = cleanExtra(patch.extraPaths, patch.path)
    return store.updateFolder(id, patch)
  })
  ipcMain.handle('folders:move', (_e, id: string, delta: -1 | 1) => store.moveFolder(id, delta))
  ipcMain.handle('sidebar:reorder', (_e, kind: 'sessions' | 'folders', ids: string[]) => {
    if ((kind === 'sessions' || kind === 'folders') && Array.isArray(ids)) store.reorder(kind, ids.map(String))
  })
  ipcMain.handle('folders:suggestExtra', (_e, name: string, taken: string[]) => suggestExtraPaths(name, taken))
  ipcMain.handle('folders:delete', (_e, id: string) => {
    secrets.deleteScope({ kind: 'folder', id })
    store.removeFolder(id)
  })

  // Variables de entorno. Ningún handler devuelve valores: solo nombre, origen y fecha.
  ipcMain.handle('env:list', (_e, scope: EnvScope) => store.envOf(scope))
  ipcMain.handle('env:layers', (_e, sessionId: string) => {
    const session = store.find(sessionId)
    if (!session) return []
    return envLayers(session).map((l) => ({
      scope: l.scope,
      label: l.scope.kind === 'folder' ? store.get().folders.find((f) => f.id === l.scope.id)?.name ?? '' : 'session',
      vars: l.vars
    }))
  })
  ipcMain.handle('env:set', (_e, scope: EnvScope, name: string, source: EnvSource, value?: string) => {
    validateName(name)
    const src = checkSource(source)
    if (src.kind === 'local') {
      // Reemplazar el origen sin valor nuevo no está permitido para "local": hace falta el valor.
      if (typeof value !== 'string' || value === '') throw new Error('Enter the value.')
      secrets.set(scope, name, value)
    } else {
      secrets.delete(scope, name) // si antes era local, se borra el valor cifrado
    }
    store.setEnv(scope, { name, source: src, updatedAt: new Date().toISOString() })
    envChanged(scope)
  })
  ipcMain.handle('env:delete', (_e, scope: EnvScope, name: string) => {
    secrets.delete(scope, name)
    store.deleteEnv(scope, name)
    envChanged(scope)
  })
  // Destinos a los que se puede mover una variable: de una sesión, su carpeta; de una carpeta,
  // sus sesiones. Solo esos pares, para no mover valores a ámbitos sin relación.
  ipcMain.handle('env:moveTargets', (_e, scope: EnvScope) => envMoveTargets(scope))
  ipcMain.handle('env:move', (_e, from: EnvScope, to: EnvScope, name: string, overwrite?: boolean) => {
    if (!envMoveTargets(from).some((t) => t.scope.kind === to.kind && t.scope.id === to.id)) {
      throw new Error('The variable can only move between a session and its folder.')
    }
    try {
      moveEnv(store, secrets, from, to, name, !!overwrite)
    } catch (e) {
      // El renderer distingue este caso por el prefijo para ofrecer reemplazar.
      if (e instanceof EnvExistsError) throw new Error(`EXISTS: ${e.message}`)
      throw e
    }
    envChanged(from)
    envChanged(to)
  })
  // Prueba una referencia de AWS: solo informa si se pudo leer y el largo, nunca el valor.
  ipcMain.handle('env:test', async (_e, source: EnvSource) => {
    const v = await resolveRef(checkSource(source))
    return { ok: true, length: v.length }
  })
  ipcMain.handle('env:awsProfiles', () => awsProfiles())
  ipcMain.handle('env:secureStorage', () => {
    try {
      secrets.assertSecureBackend()
      return { ok: true }
    } catch (e) {
      return { ok: false, reason: e instanceof Error ? e.message : String(e) }
    }
  })
  // Reinicia el proceso de la sesión para que tome las variables nuevas (retoma con --resume).
  ipcMain.handle('sessions:restart', (_e, id: string) => {
    setPending(id, false)
    restartNow(id)
  })
  ipcMain.handle('sessions:restartWhenIdle', (_e, id: string) => applyRestart(id))
  ipcMain.handle('auth:state', () => auth.state())
  ipcMain.handle('auth:step', () => auth.loginStep())
  ipcMain.handle('auth:login', (_e, useConsole: boolean) => auth.startLogin(!!useConsole))
  ipcMain.handle('auth:code', (_e, code: string) => auth.sendCode(String(code)))
  ipcMain.handle('auth:cancel', () => auth.cancelLogin())
  ipcMain.handle('sessions:pendingRestart', () => [...pendingRestart])
  ipcMain.handle('conversation:get', (_e, id: string) => {
    // A monitor's key: the chat of a subagent, followed from the first time it is opened.
    const k = parseMonitorKey(id)
    const file = k ? monitors.find(k.sessionId, k.name)?.auto?.chat : undefined
    if (file) watcher.watchAgent(id, file)
    return watcher.conversation(id)
  })
  // What the renderer reads on Claude's screen and no hook or transcript line tells.
  ipcMain.on('status:screen', (_e, id: string, state: 'idle' | 'working') => {
    if (state === 'idle' || state === 'working') status.fromScreen(id, state)
  })
  ipcMain.on('conversation:cancelled', (_e, id: string, count: number) => watcher.withdrawLast(id, count))
  // Versión liviana para el panel Files: mismo largo (los índices coinciden con conversation:changed) pero sin textos
  // ni imágenes, solo los archivos que tocó cada herramienta. La conversación entera puede pesar decenas de MB.
  ipcMain.handle('conversation:files', (_e, id: string) =>
    watcher.conversation(id).map((it) =>
      it.tool?.files?.length
        ? { kind: it.kind, text: '', at: it.at, tool: { id: it.tool.id, name: it.tool.name, input: '', done: it.tool.done, error: it.tool.error, files: it.tool.files } }
        : { kind: it.kind, text: '', at: it.at }
    )
  )
  // Links de la vista Rendered: solo http(s) y mailto, en el navegador del sistema.
  ipcMain.handle('shell:openExternal', (_e, url: string) => {
    if (/^(https?:|mailto:)/i.test(url)) return shell.openExternal(url)
  })
  ipcMain.handle('sessions:running', (_e, id: string) => ptys.isRunning(id))
  ipcMain.handle('folders:suggest', () => suggestFolders())

  ipcMain.handle('sessions:discover', () => discoverSessions(new Set(store.get().sessions.flatMap((s) => [s.id, claudeIdOf(s)]))))

  ipcMain.handle('sessions:import', (_e, id: string, cwd: string, name: string): Session => {
    if (store.find(id)) throw new Error('The session is already in the list')
    if (!existsSync(cwd)) throw new Error(`The session folder no longer exists: ${cwd}`)
    const now = new Date().toISOString()
    return addSession({ id, name: name.trim() || basename(cwd), cwd, createdAt: now, lastActiveAt: now })
  })

  ipcMain.handle('sessions:close', (_e, id: string) => {
    ptys.kill(id)
    shells.kill(SHELL_PREFIX + id)
    secrets.deleteScope({ kind: 'session', id })
    watcher.unwatch(id)
    seenCustom.delete(id)
    titles.unwatch(id)
    status.forget(id)
    notices.dismiss(id)
    lines.forget(id)
    for (const m of monitors.list(id)) {
      shells.kill(monitorKey(id, m.name))
      watcher.unwatch(monitorKey(id, m.name))
    }
    monitors.forget(id)
    cancelled.forget(id)
    clearTimeout(restartTimers.get(id))
    restartTimers.delete(id)
    pendingRestart.delete(id)
    store.remove(id)
    updateTray()
  })
  ipcMain.handle('sessions:rename', (_e, id: string, name: string) => {
    store.rename(id, name.trim())
    updateTray()
  })
  // Moves a session to another folder. Its process restarts only if the variables of either folder apply to it.
  ipcMain.handle('sessions:setFolder', (_e, id: string, folderId: string) => {
    const session = store.find(id)
    if (!session) return
    const vars = () => envLayers(session).some((l) => l.scope.kind === 'folder' && l.vars.length > 0)
    const before = folderFor(session, store.get().folders)?.id
    const had = vars()
    store.setFolder(id, folderId)
    if (folderFor(session, store.get().folders)?.id !== before && (had || vars())) restartForEnv([session])
  })
  ipcMain.handle('sessions:select', (_e, id: string) => {
    store.select(id)
    markSeen(id)
  })

  ipcMain.handle('usage:get', () => ({
    limits: lines.getLimits(),
    daily: daily.get(),
    meta: Object.fromEntries(store.get().sessions.map((s) => [s.id, metaOf(s.id)]))
  }))

  ipcMain.handle('clipboard:read', () => clipboard.readText())
  ipcMain.handle('clipboard:write', (_e, text: string) => clipboard.writeText(String(text)))
  // Imagen pegada o arrastrada en Rendered: se guarda en un archivo y su ruta se pega en Claude, que la adjunta
  // como "[Image #N]" (igual que al arrastrar una imagen a la terminal).
  ipcMain.handle('attachments:save', (_e, bytes: Uint8Array, mime: string) => {
    const ext = ({ 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' } as Record<string, string>)[mime]
    if (!ext) throw new Error(`Unsupported image type: ${mime}`)
    if (!(bytes instanceof Uint8Array) || bytes.length > 20 * 1024 * 1024) throw new Error('Image too large (max 20 MB)')
    const dir = join(app.getPath('userData'), 'attachments')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, `${randomUUID()}.${ext}`)
    writeFileSync(file, bytes)
    return file
  })
  // Imagen local de una respuesta (Markdown ![](ruta)): solo imágenes, hasta 10 MB, como data URL.
  ipcMain.on('app:home', (e) => {
    e.returnValue = homedir()
  })
  ipcMain.handle('image:read', (_e, ref: string) => {
    let path = String(ref)
    if (path.startsWith('file://')) path = decodeURIComponent(new URL(path).pathname)
    if (path.startsWith('~/')) path = join(homedir(), path.slice(2))
    return readImageFile(path).url
  })
  ipcMain.handle('file:exists', (_e, path: string) => existsSync(String(path)))
  // Visor de imágenes: lo mismo con el tamaño y la fecha, y copiar la imagen al portapapeles.
  ipcMain.handle('image:open', (_e, path: string) => {
    try {
      return readImageFile(String(path))
    } catch (e) {
      if ((e as Error).message === 'over 10 MB') throw new Error('The image is too large to show (over 10 MB). Open it externally.')
      throw e
    }
  })
  ipcMain.handle('image:copy', async (_e, path: string) => {
    const img = nativeImage.createFromPath(String(path))
    if (img.isEmpty()) throw new Error('This image cannot be copied to the clipboard.')
    // El portapapeles de Electron 45 es la API asíncrona tipo W3C: la imagen va como PNG.
    await clipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(img.toPNG())], { type: 'image/png' }) })])
  })
  ipcMain.handle('settings:get', () => settings.get())
  ipcMain.handle('settings:update', (_e, patch: Partial<Settings>) => settings.update(patch))

  ipcMain.handle('slash:list', (_e, sessionId: string, quick?: boolean) => {
    const session = store.find(sessionId)
    return session ? listSlashCommandsFull(session.cwd, !!quick) : []
  })
  ipcMain.handle('doc:read', (_e, path: string) => readDoc(path))
  ipcMain.handle('file:read', (_e, path: string) => readAny(path))
  ipcMain.handle('file:write', (_e, path: string, text: string, mtime: number | null) =>
    writeText(String(path), String(text), typeof mtime === 'number' ? mtime : null)
  )
  ipcMain.handle('file:head', (_e, path: string) => headContent(String(path)))

  // Panel Files: rutas relativas a la carpeta de la sesión.
  const cwdOf = (id: string): string => {
    const s = store.find(id)
    if (!s) throw new Error('Unknown session.')
    return s.cwd
  }
  const fileWatchers = new Map<string, FileWatcher>()
  ipcMain.handle('files:list', (_e, id: string, rel: string) => listDir(cwdOf(id), rel))
  ipcMain.handle('files:git', (_e, id: string) => gitInfo(cwdOf(id)))
  ipcMain.handle('files:find', (_e, id: string, query: string) => findFiles(cwdOf(id), query))
  // Panel Git: repos de la sesión y sus PRs (estos, aparte: consultan GitHub y tardan más).
  const reposOf = (id: string, ask = false) => {
    const t = watcher.gitTraces(id)
    return sessionRepos(dirsOf(cwdOf(id), t.cwds, t.files), store.find(id)!.createdAt, ask)
  }
  // Los repos de la sesión a la vista en el panel se vigilan; con el panel cerrado, ninguno.
  let shown: { id: string; w: GitWatcher } | null = null
  ipcMain.handle('git:watch', (_e, id: string | null) => {
    if (shown?.id === id) return
    shown?.w.close()
    shown = id ? { id, w: new GitWatcher(() => send('git:changed', id)) } : null
  })
  ipcMain.handle('git:repos', async (_e, id: string, ask?: boolean) => {
    const repos = await reposOf(id, !!ask)
    if (shown?.id === id) void shown.w.set(repos.map((r) => r.root))
    return repos
  })
  ipcMain.handle('git:links', (_e, id: string) => watcher.gitTraces(id).prs)
  // Solo las variables de acceso a los servidores de git: las demás ni se leen.
  const prEnv = async (id: string): Promise<PrEnv> => {
    const session = store.find(id)
    const names: readonly string[] = PR_VARS
    const layers = session ? envLayers(session).map((l) => ({ ...l, vars: l.vars.filter((v) => names.includes(v.name)) })) : []
    const { env } = await resolveEnv(layers, secrets)
    return Object.fromEntries(PR_VARS.flatMap((n) => (env[n] || process.env[n] ? [[n, env[n] || process.env[n]]] : [])))
  }
  ipcMain.handle('git:prs', async (_e, id: string, fresh?: boolean) => pullRequests(watcher.gitTraces(id).prs, await reposOf(id), await prEnv(id), !!fresh))
  // Cambios de la sesión desde que se abrió el panel (la foto se toma la primera vez que se piden).
  const trackers = new Map<string, ChangeTracker>()
  const trackerOf = (id: string) => {
    let t = trackers.get(id)
    if (!t) trackers.set(id, (t = new ChangeTracker(cwdOf(id))))
    return t
  }
  ipcMain.handle('files:changes', async (_e, id: string) => {
    const t = trackerOf(id)
    return { changes: await t.changes(), truncated: t.truncated }
  })
  ipcMain.handle('files:resetChanges', (_e, id: string) => trackerOf(id).reset())
  // Carpetas abiertas en el árbol; [] deja de vigilar la sesión.
  ipcMain.handle('files:watch', async (_e, id: string, rels: string[]) => {
    let w = fileWatchers.get(id)
    if (!rels.length) {
      w?.close()
      fileWatchers.delete(id)
      return
    }
    if (!w) {
      w = new FileWatcher(cwdOf(id), () => send('files:changed', id))
      fileWatchers.set(id, w)
    }
    await w.setDirs(rels)
  })
  ipcMain.handle('doc:write', (_e, path: string, text: string, mtime: number | null) =>
    writeDoc(String(path), String(text), typeof mtime === 'number' ? mtime : null)
  )
  ipcMain.handle('doc:watch', (_e, path: string) => watchDoc(path))
  ipcMain.handle('doc:unwatch', (_e, path: string) => unwatchDoc(path))

  ipcMain.handle('artifacts:list', (_e, id: string) => watcher.list(id))
  ipcMain.handle('artifacts:open', (_e, path: string) => openArtifact(path))
  ipcMain.handle('artifacts:reveal', (_e, path: string) => revealArtifact(path))

  ipcMain.handle('dialog:pickFolder', async () => {
    const res = await dialog.showOpenDialog(win!, { properties: ['openDirectory'] })
    return res.canceled ? null : res.filePaths[0]
  })

  // attach: lanza el pty si no corre; si ya corría, reenvía lo acumulado como si fuera salida nueva.
  // Va por el mismo canal pty:data para mantener el orden con la salida posterior.
  // Las claves "shell:<id>" son la terminal de la sesión; el resto, el proceso de Claude.
  // "mon:<id>:<name>" keys are the session's monitors, run by the same manager as its terminal.
  const isShell = (key: string) => key.startsWith(SHELL_PREFIX) || key.startsWith(MONITOR_PREFIX)
  const sessionOf = (key: string) =>
    store.find(key.startsWith(SHELL_PREFIX) ? key.slice(SHELL_PREFIX.length) : parseMonitorKey(key)?.sessionId ?? key)
  // A monitor's command, read when it starts (it may have changed). Null for any other key.
  const monitorCommand = (key: string) => {
    const k = parseMonitorKey(key)
    return k ? monitors.find(k.sessionId, k.name)?.command ?? '' : null
  }
  const attachShell = (session: Session, key: string, cols: number, rows: number) => {
    const command = monitorCommand(key)
    if (command === '') return null
    return key.startsWith(SHELL_PREFIX) ? shells.attach(session, cols, rows) : shells.attach(session, cols, rows, key, command ?? undefined)
  }

  // attach: lanza el pty si no corre; si ya corría, reenvía lo acumulado como si fuera salida nueva.
  // Va por el mismo canal pty:data para mantener el orden con la salida posterior.
  ipcMain.on('pty:attach', (_e, key: string, cols: number, rows: number) => {
    const session = sessionOf(key)
    if (!session || (!isShell(key) && !ptys.isRunning(key) && auth.signedOut())) return
    const buffer = isShell(key) ? attachShell(session, key, cols, rows) : ptys.attach(session, cols, rows)
    if (buffer) send('pty:data', key, buffer)
  })
  ipcMain.on('pty:restart', (_e, key: string, cols: number, rows: number) => {
    const session = sessionOf(key)
    if (!session) return
    if (isShell(key)) {
      shells.kill(key)
      attachShell(session, key, cols, rows)
    } else if (!auth.signedOut()) {
      ptys.kill(key)
      ptys.attach(session, cols, rows)
    }
  })
  ipcMain.on('pty:input', (_e, key: string, data: string) => (isShell(key) ? shells.write(key, data) : ptys.write(key, data)))
  ipcMain.on('pty:resize', (_e, key: string, cols: number, rows: number) =>
    isShell(key) ? shells.resize(key, cols, rows) : ptys.resize(key, cols, rows)
  )

  ipcMain.handle('monitors:list', (_e, id: string) => monitors.list(id))
  ipcMain.handle('monitors:remove', (_e, id: string, name: string) => {
    shells.kill(monitorKey(id, name))
    monitors.remove(id, name)
  })
  ipcMain.handle('shell:run', (_e, sessionId: string, command: string) => {
    const session = store.find(sessionId)
    if (session && command.trim()) shells.run(session, command.trim())
  })
  // Comandos guardados: los globales y los de cada carpeta que cambió, en un solo guardado.
  ipcMain.handle('commands:save', (_e, global: SavedCommand[], folders: Record<string, SavedCommand[]>) => {
    const clean = (list: SavedCommand[]) =>
      list.map((c) => ({ id: c.id || randomUUID(), name: c.name.trim(), command: c.command.trim() })).filter((c) => c.command)
    store.setCommands(clean(global), Object.fromEntries(Object.entries(folders).map(([id, l]) => [id, clean(l)])))
  })
}

app.on('second-instance', showWindow)

// Videos of the conversation (media.ts). Schemes are declared before the app is ready.
protocol.registerSchemesAsPrivileged([{ scheme: MEDIA_SCHEME, privileges: { standard: true, secure: true, stream: true } }])

app.whenReady().then(() => {
  protocol.handle(MEDIA_SCHEME, mediaResponse)
  migrateLegacyData()
  store = new SessionStore()
  settings = new SettingsStore()
  secrets = new LocalSecrets()
  status = new StatusTracker(join(app.getPath('userData'), 'status'), (id, next) => {
    send('session:status', id, next)
    updateTray()
    // Any status change makes the previous notice stale (the input was answered, a new turn started).
    notices.dismiss(id)
    // Reinicio pendiente por cambio de variables: se hace cuando Claude termina el turno.
    if (pendingRestart.has(id)) {
      if (next === 'exited') setPending(id, false)
      else if (next === 'idle' || next === 'done') setTimeout(() => applyRestart(id), 1000)
    }
    // No "done" notice while subagents still run: the session is not free yet.
    if (next === 'waiting' || (next === 'done' && status.agents(id) === 0)) notify(id, next)
  }, (id, n) => send('session:agents', id, n), (id, claudeId) => {
    // /clear (or /resume inside Claude) moved the process to another Claude session: Rendered, Files and the next
    // --resume follow the new transcript.
    const s = store.find(id)
    if (!s || claudeIdOf(s) === claudeId) return
    const updated = store.setClaudeId(id, claudeId)
    if (updated) watcher.rewatch(updated)
  })
  monitors = new MonitorStore(join(app.getPath('userData'), 'monitors'), (id, list) => {
    send('monitors:changed', id, list)
    // A monitor that left the list (removed, or a task finished long ago) stops.
    const keep = new Set(list.map((m) => monitorKey(id, m.name)))
    for (const k of shells.keys(monitorKey(id, ''))) if (!keep.has(k)) shells.kill(k)
    for (const k of watcher.agentKeys()) if (k.startsWith(monitorKey(id, '')) && !keep.has(k)) watcher.unwatch(k)
  })
  void removeEmptyScopes()
  const isolation = {
    limitGb: () => settings.get().memoryLimitGb,
    watcher: new MemoryWatcher((key, kill) => {
      const id = parseMonitorKey(key)?.sessionId ?? (key.startsWith(SHELL_PREFIX) ? key.slice(SHELL_PREFIX.length) : key)
      // Closing a shell is not the end of the session.
      send('session:memory', id, { ...kill, self: kill.self && key === id })
      notifyMemory(id, kill.name)
    })
  }
  ptys = new PtyManager({
    monitorsFile: (id) => monitors.watch(id),
    onSpawn: (id) => {
      const file = status.start(id)
      lines.watch(id, file)
      return file
    },
    onData: (id, data) => send('pty:data', id, data),
    onExit: (id, code) => {
      status.exited(id)
      send('pty:exit', id, code)
      syncResumeTitle(id)
    },
    resolveEnv: (session) => resolveEnv(envLayers(session), secrets),
    // Nombre en claude.ai/el teléfono: el título de betools (ticket + resumen). Sin título, Claude lo nombra
    // con la conversación.
    remoteControlName: (session) => (settings.get().remoteControl ? displayTitle(session.id) ?? '' : null),
    displayName: (session) => titles.get(session.id) ?? session.name
  }, isolation)
  shells = new ShellManager({
    onData: (key, data) => send('pty:data', key, data),
    onExit: (key, code) => send('pty:exit', key, code),
    resolveEnv: (session) => resolveEnv(envLayers(session), secrets)
  }, isolation)
  lines = new StatusLineWatcher(
    join(app.getPath('userData'), 'plan-limits.json'),
    (id) => send('session:meta', id, metaOf(id)),
    (limits) => send('usage:limits', limits)
  )
  cancelled = new CancelledStore(join(app.getPath('userData'), 'cancelled'))
  const updateTasks = (id: string) => monitors.setAuto(id, backgroundTasks(watcher.conversation(id), undefined, undefined, watcher.taskEnds(id)))
  watcher = new TranscriptWatcher(
    // A subagent's chat (a monitor's key) only has a conversation: no artifacts, title or model of its own.
    (id, artifacts) => parseMonitorKey(id) ?? send('artifacts:changed', id, artifacts),
    (id) => parseMonitorKey(id) ?? onTranscriptTitle(id),
    (id) => parseMonitorKey(id) ?? send('session:meta', id, metaOf(id)),
    (id, start, items) => {
      send('conversation:changed', id, start, items)
      if (parseMonitorKey(id)) return // a subagent's chat
      updateTasks(id)
      // Solo interrupciones recientes: al cargar el transcript entero aparecen también las viejas.
      if (start > 0 && items.some((it) => it.kind === 'summary' && it.text === INTERRUPTED && Date.now() - Date.parse(it.at ?? '') < 60_000))
        // With messages waiting in the queue, Claude goes on with them right after the interruption, and their lines
        // come next to this one: then it is still working.
        setTimeout(() => {
          const all = watcher.conversation(id)
          const last = [...all].reverse().find((it) => it.kind === 'user' || (it.kind === 'summary' && it.text === INTERRUPTED))
          if (last?.kind !== 'user') status.interrupted(id)
        }, 250)
    },
    cancelled,
    (id) => parseMonitorKey(id) ?? updateTasks(id)
  )
  daily = new DailyTokenCounter((t) => send('usage:daily', t))
  titles = new TabTitles((id) => {
    emitTitle(id)
    syncResumeTitle(id)
  })
  for (const s of store.get().sessions) watchSession(s)
  // Finished background tasks leave the Monitors tab after a while, even if nothing else happens.
  setInterval(() => {
    for (const s of store.get().sessions) updateTasks(s.id)
  }, 60_000).unref()

  let started = false
  auth = new ClaudeAuth({
    hasOwnAuth: () => {
      const { sessions, folders } = store.get()
      return [...sessions, ...folders].some((x) => x.env?.some((v) => AUTH_VARS.includes(v.name)))
    },
    onState: (s) => {
      send('auth:state', s)
      // Opcional: levantar todas las sesiones al iniciar (por defecto se levantan al seleccionarlas).
      // Tamaño provisorio; la terminal lo corrige al mostrarse.
      if (s === 'in' && !started) {
        started = true
        if (settings.get().eagerStart) for (const x of store.get().sessions) ptys.attach(x, 120, 40)
      }
    },
    onStep: (s) => send('auth:step', s)
  })

  registerIpc()
  createWindow()
  void auth.check()
  auth.watch()
  daily.start(10_000)
  createTray()
})

app.on('before-quit', () => {
  quitting = true
  auth?.dispose()
})

// Al salir se terminan los procesos; las sesiones siguen en sessions.json
// y se retoman con --resume en el próximo arranque.
app.on('window-all-closed', () => app.quit())
app.on('will-quit', () => {
  ptys?.killAll()
  shells?.killAll()
})

// Con SIGTERM/SIGINT/SIGHUP (apagado de la PC, kill, cierre de la terminal en desarrollo) Electron
// sale sin pasar por will-quit y los procesos de Claude quedaban huérfanos: se terminan acá.
for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
  process.on(sig, () => {
    quitting = true
    ptys?.killAll()
    shells?.killAll()
    app.quit()
  })
}
