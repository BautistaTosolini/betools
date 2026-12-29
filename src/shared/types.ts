export interface Session {
  id: string
  name: string
  cwd: string
  createdAt: string
  lastActiveAt: string
  env?: EnvVarMeta[]
  // Claude session the process is on when it is not `id` (after /clear, Claude Code moves to a new one, with its own
  // transcript). Used for the transcript and --resume.
  claudeId?: string
  // Folder it was created in or moved to. Without one, the folder comes from the cwd (see folderFor).
  folderId?: string
}

export const claudeIdOf = (s: Pick<Session, 'id' | 'claudeId'>): string => s.claudeId ?? s.id

// Variables de entorno para el proceso claude. El valor NUNCA viaja a la interfaz:
// - local: cifrado con el llavero del sistema (safeStorage), para valores propios.
// - aws-sm / aws-ssm: solo la referencia; el valor se lee al lanzar la sesión (credenciales de clientes).
export type EnvSource =
  // Visible: no es secreta (AWS_PROFILE, AWS_REGION…); el valor se guarda en texto plano y se muestra.
  | { kind: 'plain'; value: string }
  | { kind: 'local' }
  | { kind: 'aws-sm'; profile: string; region?: string; secretId: string; jsonKey?: string }
  | { kind: 'aws-ssm'; profile: string; region?: string; name: string }

export interface EnvVarMeta {
  name: string
  source: EnvSource
  updatedAt: string
}

// Ámbito de una variable: una carpeta (la heredan sus sesiones) o una sesión (pisa a la carpeta).
export type EnvScope = { kind: 'folder' | 'session'; id: string }

// Carpeta = cliente. Las sesiones se agrupan por ruta: pertenecen a la carpeta cuyo path
// contiene su cwd (gana la más específica).
export interface Folder {
  id: string
  name: string
  color: string
  // Path principal: donde arrancan las sesiones nuevas de la carpeta.
  path: string
  // Otros paths que también cuentan como de esta carpeta (estructura vieja, repos en otro lado).
  extraPaths?: string[]
  collapsed?: boolean
  env?: EnvVarMeta[]
  // Comandos guardados que se corren en la terminal de una sesión de la carpeta (p. ej. aws sso login).
  commands?: SavedCommand[]
}

export interface SavedCommand {
  id: string
  name: string
  command: string
}

export interface StoreState {
  folders: Folder[]
  sessions: Session[]
  selectedId: string | null
  // Comandos guardados globales: se ofrecen en todas las sesiones (además de los de su carpeta).
  commands?: SavedCommand[]
}

export interface FolderSuggestion {
  name: string
  path: string
}

// stopped: el proceso no arrancó todavía (arranque lazy)
// idle:    corriendo, esperando un prompt
// working: Claude está trabajando
// waiting: Claude necesita tu respuesta (permiso, pregunta)
// done:    terminó un turno y todavía no lo miraste
// exited:  el proceso terminó
export type SessionStatus = 'stopped' | 'idle' | 'working' | 'waiting' | 'done' | 'exited'

// Claude Code's sign-in: only an explicit "signed out" blocks the app.
export type AuthState = 'in' | 'out'

export type LoginStep =
  | { step: 'idle' | 'opening' | 'checking' }
  | { step: 'waiting'; url: string }
  | { step: 'error'; message: string }

export type Theme = 'industrial' | 'industrial-light'

export interface Settings {
  closeToTray: boolean
  autostart: boolean
  notifications: boolean
  eagerStart: boolean
  // Lanzar cada sesión (nueva o retomada) con --remote-control para manejarla desde claude.ai / el teléfono.
  remoteControl: boolean
  // Visual theme: 'industrial' (default, warm charcoal dark), 'industrial-light' (the same look on warm paper).
  theme: Theme
  // Parts of the usage bar under the message box. With all three off the bar is hidden.
  usageSession: boolean
  usageLimits: boolean
  usageToday: boolean
  // Memory limit of each session and shell, in GB. 0 = none. Needs systemd.
  memoryLimitGb: number
}

// A process of a session killed by the kernel for lack of memory. null: the kernel log could not be read.
export interface MemoryKill {
  name: string | null
  bytes: number | null
  // By the limit of the session (true) or because the whole computer ran out (false).
  limit: boolean | null
  // It was Claude (or the shell) itself, so the session ended.
  self: boolean
}

export interface DiscoveredSession {
  id: string
  cwd: string
  // false si no se encontró una carpeta de trabajo que exista (no se puede importar).
  cwdExists: boolean
  title: string
  modifiedAt: string
  sizeKb: number
}

export type ArtifactSource = 'Write' | 'Edit' | 'MultiEdit' | 'NotebookEdit' | 'Bash' | 'SendUserFile'

export interface Artifact {
  path: string
  name: string
  ext: string
  // Herramientas que tocaron el archivo; "Bash" = detectado en un comando (heurística).
  sources: ArtifactSource[]
  isDocument: boolean
  firstAt: string
  lastAt: string
  exists: boolean
}

// Datos de la sesión que Claude Code pasa a su status line.
export interface SessionMeta {
  model: string | null
  // % de la ventana de contexto en uso.
  contextPct: number | null
}

// Límites del plan (Pro/Max) según Claude Code: ventana de 5 horas y semanal. resetsAt en segundos Unix.
export interface PlanWindow {
  pct: number
  resetsAt: number | null
}
export interface PlanLimits {
  fiveHour: PlanWindow | null
  sevenDay: PlanWindow | null
  updatedAt: number
}

// Tokens de hoy (hora local) sumando todos los transcripts de ~/.claude/projects.
export interface DailyTokens {
  day: string
  input: number
  output: number
  cacheWrite: number
  cacheRead: number
  total: number
  messages: number
}

// Conversación de una sesión leída del transcript, para la pestaña "Rendered" (solo lectura).
// user: prompt tuyo · assistant: texto de Claude (Markdown) · tool: herramienta que usó (resumen de una línea)
// command: slash command o "!" · summary: marca de compactación
export interface ConversationItem {
  // answers: respuestas a AskUserQuestion (text = JSON [{q, a}])
  // thinking: razonamiento de Claude (solo cuando el transcript lo trae con texto)
  // notice: avisos de Claude Code (resumen al volver, tarea en segundo plano terminada, error de hook…)
  kind: 'user' | 'assistant' | 'tool' | 'command' | 'summary' | 'answers' | 'thinking' | 'notice'
  text: string
  at: string
  // Respuesta a la que pertenece (los bloques de texto de una misma respuesta se juntan).
  msgId?: string
  tool?: ToolCall
  // notice: tipo, para el ícono y el color
  level?: 'info' | 'warn' | 'error' | 'done'
  // user: imágenes adjuntas, como data URL
  images?: string[]
  // notice of a finished background task: its id, its state (completed, failed, killed…) and its output file.
  task?: { id: string; status: string; output?: string }
  // Claude dropped it (you cancelled the message before any reply, or went back with Rewind): it stays in the
  // transcript, but is no longer part of the conversation, so Rendered does not show it.
  withdrawn?: boolean
}

// Llamada a una herramienta con su resultado (el ítem se actualiza cuando llega el resultado).
export type ToolFileKind = 'read' | 'edit' | 'write' | 'search'
export interface ToolFile {
  path: string
  kind: ToolFileKind
  dir?: boolean
}

export interface ToolCall {
  id: string
  name: string
  input: string // entrada completa, legible (comando, ruta, JSON…)
  result?: string // recortado
  error?: boolean
  done: boolean
  // Edit/MultiEdit: cambios como texto viejo → nuevo
  edits?: { old: string; new: string }[]
  // Archivos y carpetas que toca (rutas absolutas): para mostrar en el panel Files qué está leyendo o cambiando.
  files?: ToolFile[]
  // SendUserFile: the files Claude sent you (absolute paths) and its words about them.
  sent?: { files: string[]; caption?: string }
}

// Comando o skill para el autocompletado de "/" en Rendered.
export interface SlashCommand {
  name: string
  description: string
  source: 'builtin' | 'user' | 'project' | 'plugin'
}

// Traspaso a una sesión nueva en curso: en cola (Claude ocupado), escribiéndose, o con error.
export interface HandoffState {
  state: 'queued' | 'writing'
  focus: string
  error?: string
}

// Panel Files: una entrada de carpeta.
export interface FileEntry {
  name: string
  dir: boolean
  mtime: number
  size: number
  link?: boolean
}

// Estado de git de un archivo (o de una carpeta sin seguir, con "/" al final): M modificado, A agregado,
// D borrado, R renombrado, U nuevo sin seguir, C en conflicto. add/del: líneas contra HEAD.
export interface GitFile {
  status: 'M' | 'A' | 'D' | 'R' | 'U' | 'C'
  add: number
  del: number
}

// Rutas relativas a la carpeta de la sesión. ignored: lo que git ignora (las carpetas terminan en "/").
export interface GitInfo {
  branch: string
  files: Record<string, GitFile>
  ignored: string[]
}

// Git panel: a repository the session worked on, only to look at it and open it in the browser.
export interface GitRepo {
  root: string
  branch: string
  base: string // '' when the branch is the base itself
  web: string | null
  // Whether "not pushed" was checked with the server (or there is none), and not only with the last fetch.
  unpushedSure: boolean
  branchUrl: string | null // null until the branch is pushed
  compareUrl: string | null
  add: number // of the branch against its base, with what is not committed yet
  del: number
  commits: { sha: string; short: string; at: string; subject: string; pushed: boolean; url: string | null }[]
  files: ({ path: string } & GitFile)[]
}

// Pull request noted by Claude Code in the transcript (any host).
export interface PrLink {
  number: number
  url: string
  repo: string
  at: string
}

// hints: by repository, how to get access when its pull requests cannot be read.
export interface PrView {
  prs: (PrLink & { info: PrState | null })[]
  hints: Record<string, string>
}

export interface PrState {
  url: string
  title: string
  state: 'open' | 'draft' | 'merged' | 'closed'
  review: 'approved' | 'changes' | null
  checks: 'passing' | 'failing' | 'running' | null
}

// Cambio de un archivo en la sesión (panel Files), desde que se abrió el panel o desde el último Clear.
export interface FileChange {
  path: string // relativa a la carpeta de la sesión
  kind: 'created' | 'modified' | 'deleted'
  at: number // ms: fecha del archivo, o cuándo se notó que no estaba
}

// A command that shows progress live, registered by Claude for the Monitors tab.
export interface Monitor {
  name: string
  command: string
  // Found by betools in the conversation (a background task of Claude Code), not registered by Claude: it follows the
  // task's output file, and its state comes from the conversation.
  // chat: the file is the transcript of a subagent, shown as a conversation instead of its raw JSON.
  auto?: { taskId: string; state: 'running' | 'done' | 'failed'; chat?: string }
}
