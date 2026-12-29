import { contextBridge, ipcRenderer, webFrame, type IpcRendererEvent } from 'electron'
import type { MemoryKill, Monitor, Artifact, ConversationItem, SlashCommand, DailyTokens, PlanLimits, SessionMeta, DiscoveredSession, SavedCommand, EnvScope, EnvSource, EnvVarMeta, Folder, FolderSuggestion, SessionStatus, AuthState, LoginStep, Session, Settings, StoreState, HandoffState, FileEntry, GitInfo, GitRepo, PrLink, PrView, FileChange } from '../shared/types'

function on<T extends unknown[]>(channel: string, cb: (...args: T) => void): () => void {
  const listener = (_e: IpcRendererEvent, ...args: unknown[]) => cb(...(args as T))
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const api = {
  // Al cambiar variables, el proceso principal reinicia las sesiones afectadas (ver envChanged).
  autoRestart: true,
  listSessions: (): Promise<
    StoreState & { status: Record<string, SessionStatus>; agents?: Record<string, number>; titles: Record<string, string | null> }
  > => ipcRenderer.invoke('sessions:list'),
  createSession: (cwd: string, name: string, title?: string, folderId?: string): Promise<Session> =>
    ipcRenderer.invoke('sessions:create', cwd, name, title, folderId),
  setTitle: (id: string, title: string): Promise<void> => ipcRenderer.invoke('sessions:setTitle', id, title),
  handoff: (fromId: string, focus: string, title: string): Promise<void> => ipcRenderer.invoke('sessions:handoff', fromId, focus, title),
  cancelHandoff: (fromId: string): Promise<void> => ipcRenderer.invoke('sessions:handoffCancel', fromId),
  handoffs: (): Promise<Record<string, HandoffState>> => ipcRenderer.invoke('sessions:handoffs'),
  onHandoff: (cb: (fromId: string, st: HandoffState | null) => void) => on('handoff:state', cb),
  onHandoffDone: (cb: (fromId: string, session: Session) => void) => on('handoff:done', cb),
  onTitle: (cb: (id: string, title: string | null) => void) => on('session:title', cb),
  createFolder: (f: Omit<Folder, 'id'>): Promise<Folder> => ipcRenderer.invoke('folders:create', f),
  updateFolder: (id: string, patch: Partial<Omit<Folder, 'id'>>): Promise<Folder> =>
    ipcRenderer.invoke('folders:update', id, patch),
  deleteFolder: (id: string): Promise<void> => ipcRenderer.invoke('folders:delete', id),
  suggestFolders: (): Promise<FolderSuggestion[]> => ipcRenderer.invoke('folders:suggest'),
  suggestExtraPaths: (name: string, taken: string[]): Promise<string[]> =>
    ipcRenderer.invoke('folders:suggestExtra', name, taken),
  // New order of some sessions or folders among themselves.
  reorder: (kind: 'sessions' | 'folders', ids: string[]): Promise<void> => ipcRenderer.invoke('sidebar:reorder', kind, ids),
  // ask: also asks the server about the commits that look unpushed.
  gitRepos: (id: string, ask?: boolean): Promise<GitRepo[]> => ipcRenderer.invoke('git:repos', id, ask),
  gitWatch: (id: string | null): Promise<void> => ipcRenderer.invoke('git:watch', id),
  onGitChanged: (cb: (id: string) => void) => on('git:changed', cb),
  gitPrLinks: (id: string): Promise<PrLink[]> => ipcRenderer.invoke('git:links', id),
  gitPrs: (id: string, fresh?: boolean): Promise<PrView> => ipcRenderer.invoke('git:prs', id, fresh),
  moveFolder: (id: string, delta: -1 | 1): Promise<void> => ipcRenderer.invoke('folders:move', id, delta),
  closeSession: (id: string): Promise<void> => ipcRenderer.invoke('sessions:close', id),
  renameSession: (id: string, name: string): Promise<void> => ipcRenderer.invoke('sessions:rename', id, name),
  setSessionFolder: (id: string, folderId: string): Promise<void> => ipcRenderer.invoke('sessions:setFolder', id, folderId),
  selectSession: (id: string): Promise<void> => ipcRenderer.invoke('sessions:select', id),
  discoverSessions: (): Promise<DiscoveredSession[]> => ipcRenderer.invoke('sessions:discover'),
  importSession: (id: string, cwd: string, name: string): Promise<Session> =>
    ipcRenderer.invoke('sessions:import', id, cwd, name),
  getSettings: (): Promise<Settings> => ipcRenderer.invoke('settings:get'),
  updateSettings: (patch: Partial<Settings>): Promise<Settings> => ipcRenderer.invoke('settings:update', patch),
  onSelect: (cb: (id: string) => void) => on('ui:select', cb),
  pickFolder: (): Promise<string | null> => ipcRenderer.invoke('dialog:pickFolder'),

  attach: (id: string, cols: number, rows: number) => ipcRenderer.send('pty:attach', id, cols, rows),
  restart: (id: string, cols: number, rows: number) => ipcRenderer.send('pty:restart', id, cols, rows),
  input: (id: string, data: string) => ipcRenderer.send('pty:input', id, data),
  resize: (id: string, cols: number, rows: number) => ipcRenderer.send('pty:resize', id, cols, rows),
  onData: (cb: (id: string, data: string) => void) => on('pty:data', cb),
  onExit: (cb: (id: string, code: number) => void) => on('pty:exit', cb),
  // The kernel killed a process of the session for lack of memory.
  onMemoryKill: (cb: (id: string, kill: MemoryKill) => void) => on('session:memory', cb),
  onStatus: (cb: (id: string, status: SessionStatus) => void) => on('session:status', cb),
  // Subagents still running in the session.
  listMonitors: (id: string): Promise<Monitor[]> => ipcRenderer.invoke('monitors:list', id),
  removeMonitor: (id: string, name: string): Promise<void> => ipcRenderer.invoke('monitors:remove', id, name),
  onMonitors: (cb: (id: string, list: Monitor[]) => void) => on('monitors:changed', cb),
  onAgents: (cb: (id: string, count: number) => void) => on('session:agents', cb),

  listArtifacts: (id: string): Promise<Artifact[]> => ipcRenderer.invoke('artifacts:list', id),
  openArtifact: (path: string): Promise<void> => ipcRenderer.invoke('artifacts:open', path),
  revealArtifact: (path: string): Promise<void> => ipcRenderer.invoke('artifacts:reveal', path),
  onArtifacts: (cb: (id: string, artifacts: Artifact[]) => void) => on('artifacts:changed', cb),

  listEnv: (scope: EnvScope): Promise<EnvVarMeta[]> => ipcRenderer.invoke('env:list', scope),
  envLayers: (sessionId: string): Promise<{ scope: EnvScope; label: string; vars: EnvVarMeta[] }[]> =>
    ipcRenderer.invoke('env:layers', sessionId),
  setEnv: (scope: EnvScope, name: string, source: EnvSource, value?: string): Promise<void> =>
    ipcRenderer.invoke('env:set', scope, name, source, value),
  deleteEnv: (scope: EnvScope, name: string): Promise<void> => ipcRenderer.invoke('env:delete', scope, name),
  envMoveTargets: (scope: EnvScope): Promise<{ scope: EnvScope; label: string }[]> => ipcRenderer.invoke('env:moveTargets', scope),
  moveEnv: (from: EnvScope, to: EnvScope, name: string, overwrite?: boolean): Promise<void> =>
    ipcRenderer.invoke('env:move', from, to, name, overwrite),
  testEnvRef: (source: EnvSource): Promise<{ ok: boolean; length: number }> => ipcRenderer.invoke('env:test', source),
  awsProfiles: (): Promise<string[]> => ipcRenderer.invoke('env:awsProfiles'),
  secureStorage: (): Promise<{ ok: boolean; reason?: string }> => ipcRenderer.invoke('env:secureStorage'),
  restartSession: (id: string): Promise<void> => ipcRenderer.invoke('sessions:restart', id),
  isRunning: (id: string): Promise<boolean> => ipcRenderer.invoke('sessions:running', id),
  onReset: (cb: (id: string) => void) => on('pty:reset', cb),

  runCommand: (sessionId: string, command: string): Promise<void> => ipcRenderer.invoke('shell:run', sessionId, command),
  saveCommands: (global: SavedCommand[], folders: Record<string, SavedCommand[]>): Promise<void> =>
    ipcRenderer.invoke('commands:save', global, folders),

  getUsage: (): Promise<{ limits: PlanLimits | null; daily: DailyTokens; meta: Record<string, SessionMeta> }> =>
    ipcRenderer.invoke('usage:get'),
  onMeta: (cb: (id: string, meta: SessionMeta) => void) => on('session:meta', cb),
  onLimits: (cb: (limits: PlanLimits) => void) => on('usage:limits', cb),
  onDaily: (cb: (daily: DailyTokens) => void) => on('usage:daily', cb),

  getConversation: (id: string): Promise<ConversationItem[]> => ipcRenderer.invoke('conversation:get', id),
  // What Claude's screen shows and no hook tells: whether it works, and a message cancelled before any reply.
  screenStatus: (id: string, state: 'idle' | 'working') => ipcRenderer.send('status:screen', id, state),
  cancelledMessage: (id: string, count: number) => ipcRenderer.send('conversation:cancelled', id, count),
  conversationFiles: (id: string): Promise<ConversationItem[]> => ipcRenderer.invoke('conversation:files', id),
  onConversation: (cb: (id: string, start: number, items: ConversationItem[]) => void) => on('conversation:changed', cb),
  openExternal: (url: string): Promise<void> => ipcRenderer.invoke('shell:openExternal', url),
  pendingRestarts: (): Promise<string[]> => ipcRenderer.invoke('sessions:pendingRestart'),
  // Restart now, or when Claude finishes if the session is busy.
  restartWhenIdle: (id: string): Promise<void> => ipcRenderer.invoke('sessions:restartWhenIdle', id),
  authState: (): Promise<AuthState> => ipcRenderer.invoke('auth:state'),
  onAuth: (cb: (s: AuthState) => void) => on('auth:state', cb),
  loginStep: (): Promise<LoginStep> => ipcRenderer.invoke('auth:step'),
  onLoginStep: (cb: (s: LoginStep) => void) => on('auth:step', cb),
  login: (console: boolean): Promise<void> => ipcRenderer.invoke('auth:login', console),
  loginCode: (code: string): Promise<void> => ipcRenderer.invoke('auth:code', code),
  cancelLogin: (): Promise<void> => ipcRenderer.invoke('auth:cancel'),
  onPendingRestart: (cb: (id: string, on: boolean) => void) => on('session:pendingRestart', cb),

  listSlashCommands: (sessionId: string, quick?: boolean): Promise<SlashCommand[]> => ipcRenderer.invoke('slash:list', sessionId, quick),

  // Visor de Markdown dentro de betools.
  readDoc: (path: string): Promise<{ text: string; mtime: number }> => ipcRenderer.invoke('doc:read', path),
  watchDoc: (path: string): Promise<void> => ipcRenderer.invoke('doc:watch', path),
  unwatchDoc: (path: string): Promise<void> => ipcRenderer.invoke('doc:unwatch', path),
  // Guarda un .md editado en el visor. mtime = versión que se editaba (null = pisar); si cambió en disco, el
  // error empieza con CONFLICT:.
  writeDoc: (path: string, text: string, mtime: number | null): Promise<{ text: string; mtime: number }> =>
    ipcRenderer.invoke('doc:write', path, text, mtime),
  onDocChanged: (cb: (path: string, doc: { text: string; mtime: number } | null) => void) => on('doc:changed', cb),
  // Cualquier archivo de texto, para el visor de solo lectura (vigilado con watchDoc, como los .md).
  readFile: (path: string): Promise<{ text: string; mtime: number }> => ipcRenderer.invoke('file:read', path),
  // Guarda un archivo de texto editado en el editor de código; mtime y CONFLICT: como en writeDoc.
  writeFile: (path: string, text: string, mtime: number | null): Promise<{ text: string; mtime: number }> =>
    ipcRenderer.invoke('file:write', path, text, mtime),
  // El archivo en git HEAD (text null: 'not-git' o 'new-file').
  fileHead: (path: string): Promise<{ text: string | null; reason?: 'not-git' | 'new-file' }> => ipcRenderer.invoke('file:head', path),

  // Panel Files: árbol de la carpeta de la sesión (rutas relativas a ella).
  listFiles: (id: string, rel: string): Promise<FileEntry[]> => ipcRenderer.invoke('files:list', id, rel),
  gitInfo: (id: string): Promise<GitInfo | null> => ipcRenderer.invoke('files:git', id),
  findFiles: (id: string, query: string): Promise<string[]> => ipcRenderer.invoke('files:find', id, query),
  watchFiles: (id: string, rels: string[]): Promise<void> => ipcRenderer.invoke('files:watch', id, rels),
  onFilesChanged: (cb: (id: string) => void) => on('files:changed', cb),
  fileChanges: (id: string): Promise<{ changes: FileChange[]; truncated: boolean }> => ipcRenderer.invoke('files:changes', id),
  resetFileChanges: (id: string): Promise<void> => ipcRenderer.invoke('files:resetChanges', id),

  // Zoom de toda la ventana (el del chat se hace en el renderer).
  setZoomFactor: (factor: number) => webFrame.setZoomFactor(factor),

  // El portapapeles va por el proceso principal: el módulo clipboard ya no está disponible en el preload de
  // Electron 45 (llegaba undefined y copiar/pegar fallaba sin error visible).
  readClipboard: (): Promise<string> => ipcRenderer.invoke('clipboard:read'),
  writeClipboard: (text: string): Promise<void> => ipcRenderer.invoke('clipboard:write', text),
  saveAttachment: (bytes: Uint8Array, mime: string): Promise<string> => ipcRenderer.invoke('attachments:save', bytes, mime),
  // Imagen local de una respuesta de Claude, como data URL.
  fileExists: (path: string): Promise<boolean> => ipcRenderer.invoke('file:exists', path),
  readImage: (path: string): Promise<string> => ipcRenderer.invoke('image:read', path),
  // Visor de imágenes: la imagen con tamaño y fecha, y copiarla al portapapeles.
  openImage: (path: string): Promise<{ url: string; size: number; mtime: number }> => ipcRenderer.invoke('image:open', path),
  copyImage: (path: string): Promise<void> => ipcRenderer.invoke('image:copy', path),
  // Carpeta personal, para mostrar rutas con ~.
  home: ipcRenderer.sendSync('app:home') as string
}

contextBridge.exposeInMainWorld('clawhip', api)
export type ClawhipApi = typeof api
