// Parser incremental del transcript .jsonl de Claude Code. Sin dependencias de Electron
// para poder probarlo aislado. El formato es interno de Claude Code: se toleran campos
// desconocidos y líneas que no parsean.
import { existsSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path'
import { toolFiles } from './tool-files'
import type { Artifact, ArtifactSource, ConversationItem, PrLink, ToolCall } from '../shared/types'

export const INTERRUPTED = 'Interrupted by user'

// Extensiones que se consideran "documento" (filtro por defecto del panel).
export const DOCUMENT_EXTS = new Set([
  '.pdf', '.html', '.htm', '.md', '.markdown', '.txt', '.csv', '.tsv',
  '.docx', '.doc', '.odt', '.xlsx', '.xls', '.ods', '.pptx', '.ppt', '.odp',
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.drawio', '.mp4', '.webm'
])

// En comandos Bash solo se buscan estas: archivos que suelen *generarse* por script
// (pandoc, playwright, scripts de reportes) y que no se ven como Write/Edit.
const BASH_EXTS = ['pdf', 'html', 'htm', 'docx', 'xlsx', 'pptx', 'odt', 'png', 'jpg', 'jpeg', 'svg', 'csv', 'drawio', 'md']
const BASH_PATH_RE = new RegExp(`(?:^|[\\s'"=>(])((?:~|\\.{1,2})?/?[\\w@%+.,/~-]*\\.(?:${BASH_EXTS.join('|')}))(?=$|[\\s'";)|&<>])`, 'gi')

// The same paths in what a command prints ("Wrote out.pdf: 10 pages"), where punctuation can follow them.
const OUTPUT_PATH_RE = new RegExp(`(?:^|[\\s'"=>(\`:\\[])((?:~|\\.{1,2})?/?[\\w@%+.,/~-]*\\.(?:${BASH_EXTS.join('|')}))(?=$|[\\s'";)|&<>\`:,.\\]])`, 'gi')
const OUTPUT_SCAN_MAX = 20_000
// Files a script writes without naming them anywhere are looked for next to it, and where the command ran. Not .md:
// people write those by hand, and one saved while a command runs is not Claude's.
const GENERATED_EXTS = new Set(BASH_EXTS.filter((e) => e !== 'md').map((e) => `.${e}`))
const CD_RE = /(?:^|[;&|(\n])\s*cd\s+(?:"([^"\n]+)"|'([^'\n]+)'|([^\s;&|)]+))/g
const SCRIPT_RE = /(?:^|[\s'"])([\w@%+.,/~-]+\.(?:py|js|mjs|cjs|ts|sh|rb|R))(?=$|[\s'";)|&<>])/g
// `NAME=value`, or a use of a variable.
const VAR_RE = /(^|[\s;&|(])([A-Za-z_]\w*)=("[^"\n]*"|'[^'\n]*'|[^\s;&|()]*)|\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))/g
const WORD_RE = /(?:"[^"]*"|'[^']*'|\\.|[^\s"'\\;&|()])+|[;&|()\n]/g
const COPY_COMMANDS = new Set(['cp', 'mv', 'install'])
// Clocks and file systems do not agree to the millisecond.
const SLACK_MS = 2000

// Escrituras internas de Claude Code (memoria, etc.) que no son artefactos de la sesión.
const IGNORED_PREFIXES = [resolve(homedir(), '.claude', 'projects')]

const FILE_TOOLS: Record<string, ArtifactSource> = {
  Write: 'Write',
  Edit: 'Edit',
  MultiEdit: 'MultiEdit',
  NotebookEdit: 'NotebookEdit'
}

// The command with the variables it sets itself written out. The ones it does not set, or sets from another command, stay.
function expandVars(command: string): string {
  const vars = new Map<string, string>([['HOME', homedir()]])
  const use = (text: string) => text.replace(/\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))/g, (ref, a, b) => vars.get(a ?? b) ?? ref)
  return command.replace(VAR_RE, (all, before, name, value, a, b) => {
    if (name === undefined) return vars.get(a ?? b) ?? all
    const quote = /^["']/.exec(value)?.[0]
    const raw = quote ? value.slice(1, -1) : value
    const text = quote === "'" ? raw : use(raw)
    if (quote !== "'" && /[$`]/.test(text)) vars.delete(name)
    else vars.set(name, text)
    return `${before}${name}=${quote ?? ''}${text}${quote ?? ''}`
  })
}

// What each cp, mv or install of a command copies, and where to.
function copies(command: string): { sources: string[]; target: string }[] {
  const out: { sources: string[]; target: string }[] = []
  let words: string[] = []
  const flush = () => {
    const at = words.findIndex((w) => COPY_COMMANDS.has(basename(w)))
    // Only what can come before a command: `sudo cp`, `then cp`, `A=1 cp`.
    if (at >= 0 && words.slice(0, at).every((w) => /^(?:sudo|command|then|do|else|time|!|\{|\w+=.*)$/.test(w))) {
      const args: string[] = []
      let target: string | undefined
      for (let i = at + 1; i < words.length; i++) {
        const w = words[i]
        const long = /^--target-directory=(.+)$/.exec(w)
        if (long) target = long[1]
        else if (w === '-t' || w === '--target-directory') target = words[++i]
        else if (/^\d*[<>]+$/.test(w)) i++
        else if (!/^(?:-|\d*[<>])/.test(w)) args.push(w)
      }
      target ??= args.length > 1 ? args.pop() : undefined
      if (target && args.length) out.push({ sources: args, target })
    }
    words = []
  }
  for (const [w] of command.replace(/\\\n/g, ' ').matchAll(WORD_RE)) {
    if (/^[;&|()\n]$/.test(w)) flush()
    else words.push(w.replace(/"([^"]*)"|'([^']*)'|\\(.)/g, (_, a, b, c) => a ?? b ?? c))
  }
  flush()
  return out
}

interface Op {
  path: string
  source: ArtifactSource
  at: string
}

interface Mutable {
  path: string
  sources: Set<ArtifactSource>
  firstAt: string
  lastAt: string
  ops: number
}

export class TranscriptParser {
  private remainder = Buffer.alloc(0)
  private readonly artifacts = new Map<string, Mutable>()
  // tool_use_id → operaciones, para descartar las que terminaron en error.
  private readonly pending = new Map<string, Op[]>()
  // Bash commands still running: what they wrote is only known when they end.
  private readonly commands = new Map<string, { command: string; cwd: string | undefined; at: string }>()
  // Generated files of a folder (path → mtime) as they were at `readAt`.
  private readonly folders = new Map<string, { readAt: number; files: [string, number][] }>()
  private customTitle: string | null = null
  private aiTitle: string | null = null
  // Modelo de la última respuesta (id, p. ej. "claude-opus-5-5"); "<synthetic>" son mensajes internos.
  private lastModel: string | null = null
  // Pull requests que Claude Code anota (los que creó o usó la sesión) y carpetas por las que pasó, para el panel Git.
  readonly prs = new Map<string, PrLink>()
  readonly cwds = new Set<string>()

  // Background tasks that ended, by id: how, and when.
  readonly taskEnds = new Map<string, { status: string; at: string }>()

  model(): string | null {
    return this.lastModel
  }

  // Conversación para la pestaña Rendered. Crece, y además un ítem de herramienta se reemplaza cuando llega su
  // resultado; changedFrom marca el primer índice tocado desde la última lectura (takeChangedFrom).
  readonly items: ConversationItem[] = []
  private changedFrom = Infinity
  private readonly toolIndex = new Map<string, number>()
  // Server tool calls still without a result, with the id of the response they belong to.
  private readonly serverTools = new Map<string, string | undefined>()

  // Your messages (transcript id and index of their item) and the parent of every entry, to know which messages are no
  // longer part of the conversation.
  private readonly prompts: { uuid: string; at: number }[] = []
  private readonly parents = new Map<string, string | null>()

  // sidechain: the file is a subagent's own transcript, where every entry is marked as a side chain.
  // dropped: ids of messages known to be cancelled (see withdrawLast), from an earlier run of the app.
  constructor(
    private readonly sidechain = false,
    private readonly dropped: Set<string> = new Set()
  ) {}

  // A new message of yours hangs from the last entry that is still valid. If that leaves out some earlier messages
  // (cancelled before a reply, or undone with Rewind), those and what followed them are withdrawn.
  private withdrawBranch(parent: unknown): void {
    if (typeof parent !== 'string' || !this.prompts.length) return
    const index = new Map(this.prompts.map((p, i) => [p.uuid, i]))
    let cur: string | null | undefined = parent
    while (cur) {
      const i = index.get(cur)
      if (i !== undefined) {
        // Only when it takes the exact place of the dropped one. When a session resumes, entries written at the same time
        // can also fork the chain, and there nobody took anything back: in doubt, the messages stay.
        const next = this.prompts[i + 1]
        if (!next || this.parents.get(next.uuid) !== parent) return
        this.prompts.splice(i + 1)
        this.withdrawFrom(next.at)
        return
      }
      cur = this.parents.get(cur)
    }
  }

  private withdrawFrom(at: number): void {
    for (let i = at; i < this.items.length; i++) this.items[i] = { ...this.items[i], withdrawn: true }
    this.touch(at)
  }

  // The last message was cancelled before any reply (seen on the screen: the transcript does not say it).
  // count: how many, when it was a few from the queue. Returns the first one changed, or -1. Their ids go to dropped.
  withdrawLast(count = 1): number {
    let first = -1
    for (let i = this.items.length - 1; i >= 0 && count > 0 && this.items[i].kind === 'user' && !this.items[i].withdrawn; i--, count--) {
      this.items[i] = { ...this.items[i], withdrawn: true }
      for (const p of this.prompts) if (p.at === i) this.dropped.add(p.uuid)
      first = i
    }
    return first
  }

  // Claude answered a message taken as cancelled: it was not. It shows again.
  private revive(parent: unknown): void {
    if (!this.dropped.size || typeof parent !== 'string') return
    const at = new Map(this.prompts.map((p) => [p.uuid, p.at]))
    for (let cur: string | null | undefined = parent; cur; cur = this.parents.get(cur)) {
      const i = at.get(cur)
      if (i === undefined) continue
      if (this.dropped.delete(cur) && this.items[i]?.withdrawn) {
        this.items[i] = { ...this.items[i], withdrawn: undefined }
        this.touch(i)
      }
      return
    }
  }

  takeChangedFrom(): number {
    const v = this.changedFrom
    this.changedFrom = Infinity
    return v
  }

  private touch(i: number): void {
    if (i < this.changedFrom) this.changedFrom = i
  }

  // Título puesto con /rename (o por betools), sin el generado por Claude.
  custom(): string | null {
    return this.customTitle
  }

  // /rename gana sobre el título generado por Claude.
  title(): string | null {
    return this.customTitle ?? this.aiTitle
  }

  // Recibe bytes nuevos del archivo. Corta por "\n" a nivel de bytes (seguro en UTF-8)
  // y guarda la última línea incompleta para la próxima llamada.
  push(chunk: Buffer): boolean {
    const buf = this.remainder.length ? Buffer.concat([this.remainder, chunk]) : chunk
    let start = 0
    let changed = false
    for (let nl = buf.indexOf(10, start); nl !== -1; nl = buf.indexOf(10, start)) {
      if (nl > start) changed = this.line(buf.subarray(start, nl).toString('utf8')) || changed
      start = nl + 1
    }
    this.remainder = Buffer.from(buf.subarray(start))
    return changed
  }

  list(): Artifact[] {
    return [...this.artifacts.values()]
      .map((a) => {
        const ext = extname(a.path).toLowerCase()
        return {
          path: a.path,
          name: basename(a.path),
          ext,
          sources: [...a.sources],
          isDocument: DOCUMENT_EXTS.has(ext),
          firstAt: a.firstAt,
          lastAt: a.lastAt,
          exists: existsSync(a.path)
        }
      })
      .sort((x, y) => y.lastAt.localeCompare(x.lastAt))
  }

  private line(text: string): boolean {
    let d: any
    try {
      d = JSON.parse(text)
    } catch {
      return false
    }
    if (d?.type === 'custom-title' && typeof d.customTitle === 'string') {
      this.customTitle = d.customTitle.trim() || null
      return true
    }
    if (d?.type === 'ai-title' && typeof d.aiTitle === 'string') {
      this.aiTitle = d.aiTitle.trim() || null
      return true
    }
    if (d?.type === 'pr-link') {
      // Solo enlaces web: se abren en el navegador.
      if (typeof d.prUrl !== 'string' || !/^https:\/\//.test(d.prUrl) || this.prs.has(d.prUrl)) return false
      this.prs.set(d.prUrl, { number: Number(d.prNumber) || 0, url: d.prUrl, repo: String(d.prRepository ?? ''), at: String(d.timestamp ?? '') })
      return false
    }
    // The end of a background task goes through the queue. If Claude is working then, it never becomes a message of the
    // conversation, so this entry is the only one that always says it.
    if (d?.type === 'queue-operation') {
      const c = d.operation === 'enqueue' && typeof d.content === 'string' ? d.content.trim() : ''
      if (!c.startsWith('<task-notification>')) return false
      const id = /<task-id>([^<]*)<\/task-id>/.exec(c)?.[1]?.trim()
      const status = /<status>([^<]*)<\/status>/.exec(c)?.[1]?.trim()
      if (id && status) this.taskEnds.set(id, { status, at: String(d.timestamp ?? '') })
      return false
    }
    if (typeof d?.cwd === 'string') this.cwds.add(d.cwd)
    if (!d?.isSidechain || this.sidechain) {
      if (typeof d?.uuid === 'string') this.parents.set(d.uuid, typeof d.parentUuid === 'string' ? d.parentUuid : null)
      this.conversation(d)
    }
    let modelChanged = false
    const m = d?.type === 'assistant' ? d.message?.model : undefined
    if (typeof m === 'string' && m && !m.startsWith('<') && m !== this.lastModel) {
      this.lastModel = m
      modelChanged = true
    }
    const content = d?.message?.content
    if (!Array.isArray(content)) return modelChanged
    const at: string = d.timestamp ?? new Date().toISOString()
    const cwd: string | undefined = d.cwd
    let changed = modelChanged

    for (const c of content) {
      if (c?.type === 'tool_use' && d.type === 'assistant') {
        const ops = this.opsFor(c, cwd, at)
        if (c.name === 'Bash' && typeof c.input?.command === 'string') this.commands.set(c.id, { command: c.input.command, cwd, at })
        if (ops.length) {
          this.pending.set(c.id, ops)
          for (const op of ops) this.add(op)
          changed = true
        }
      } else if (c?.type === 'tool_result' && c.tool_use_id) {
        const ops = this.pending.get(c.tool_use_id)
        this.pending.delete(c.tool_use_id)
        if (ops && c.is_error) {
          for (const op of ops) this.undo(op)
          changed = true
        }
        const run = this.commands.get(c.tool_use_id)
        this.commands.delete(c.tool_use_id)
        if (run && !c.is_error) {
          for (const op of this.written(run, resultText(c, d.toolUseResult), at)) {
            if (ops?.some((o) => o.path === op.path)) continue
            this.add(op)
            changed = true
          }
        }
      }
    }
    return changed
  }

  private push_(item: ConversationItem): void {
    const last = this.items[this.items.length - 1]
    // Bloques de texto consecutivos de la misma respuesta: un solo ítem.
    if (item.kind === 'assistant' && last?.kind === 'assistant' && item.msgId && last.msgId === item.msgId) {
      this.items[this.items.length - 1] = { ...last, text: `${last.text}\n\n${item.text}` }
      this.touch(this.items.length - 1)
      return
    }
    if (item.tool) this.toolIndex.set(item.tool.id, this.items.length)
    this.touch(this.items.length)
    this.items.push(item)
  }

  // Resultado de una herramienta: completa su ítem.
  private toolResult(c: any, d: any): void {
    this.serverTools.delete(c.tool_use_id)
    const i = this.toolIndex.get(c.tool_use_id)
    if (i === undefined) return
    const item = this.items[i]
    if (!item?.tool) return
    this.toolIndex.delete(c.tool_use_id)
    const text = resultText(c, d.toolUseResult)
    this.items[i] = { ...item, tool: { ...item.tool, result: clip(stripTags(text), RESULT_MAX), error: !!c.is_error, done: true } }
    this.touch(i)
  }

  private conversation(d: any): void {
    const at: string = d.timestamp ?? new Date().toISOString()
    const content = d.message?.content
    // Comandos locales (/context, /model…) y su salida: type "system", subtype "local_command".
    if (d.type === 'system' && d.subtype === 'local_command' && typeof d.content === 'string') {
      const t = d.content
      const cmd = /<command-name>([^<]*)<\/command-name>/.exec(t)
      if (cmd) {
        const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(t)?.[1]?.trim()
        return this.push_({ kind: 'command', text: `${cmd[1]}${args ? ' ' + args : ''}`, at })
      }
      const out = /<local-command-(?:stdout|stderr)>([\s\S]*?)<\/local-command-(?:stdout|stderr)>/.exec(t)?.[1]
      const clean = out?.replace(/\x1b\[[0-9;]*m/g, '').trim()
      const last = this.items[this.items.length - 1]
      // La salida se pega al comando anterior (separada por \u0000) para mostrarla desplegable.
      if (clean && last?.kind === 'command' && !last.text.includes('\u0000')) {
        this.items[this.items.length - 1] = { ...last, text: `${last.text}\u0000${clean}` }
      }
      return
    }
    // Avisos de Claude Code: resumen al volver, informativos, errores de hooks, duración del turno.
    if (d.type === 'system' && !d.isSidechain) {
      const st = d.subtype
      if (st === 'away_summary' && typeof d.content === 'string')
        return this.push_({ kind: 'notice', level: 'info', text: `Recap: ${d.content.replace(/\s*\(turn off recaps[^)]*\)\s*$/, '')}`, at })
      if (st === 'informational' && typeof d.content === 'string') return this.push_({ kind: 'notice', level: 'info', text: d.content, at })
      if (st === 'model_refusal_fallback' && typeof d.content === 'string') return this.push_({ kind: 'notice', level: 'warn', text: d.content, at })
      if (st === 'turn_duration' && typeof d.durationMs === 'number')
        return this.push_({ kind: 'notice', level: 'done', text: `Worked for ${duration(d.durationMs)}`, at })
      if (st === 'stop_hook_summary' && Array.isArray(d.hookErrors) && d.hookErrors.length)
        return this.push_({ kind: 'notice', level: 'error', text: `Stop hook error: ${d.hookErrors.map(String).join(' · ')}`, at })
      if (/error/i.test(st ?? '') && typeof d.content === 'string') return this.push_({ kind: 'notice', level: 'error', text: d.content, at })
    }
    // Mensaje que mandaste mientras Claude trabajaba y que tomó a mitad del turno.
    const att = d.type === 'attachment' ? d.attachment : null
    if (att?.type === 'queued_command' && typeof att.prompt === 'string' && (att.origin?.kind === 'human' || att.humanTurn)) {
      if (typeof d.uuid === 'string') this.prompts.push({ uuid: d.uuid, at: this.items.length })
      return this.push_({ kind: 'user', text: att.prompt.trim(), at, ...(this.dropped.has(d.uuid) ? { withdrawn: true } : {}) })
    }
    // Respuestas a AskUserQuestion (vienen con estructura en toolUseResult.answers).
    const answers = d.type === 'user' ? d.toolUseResult?.answers : null
    if (answers && typeof answers === 'object' && !Array.isArray(answers)) {
      const list = Object.entries(answers).map(([q, a]) => ({ q, a: String(a) }))
      if (list.length) this.push_({ kind: 'answers', text: JSON.stringify(list), at })
    }
    if (d.type === 'user' && Array.isArray(content)) {
      for (const c of content) if (c?.type === 'tool_result' && c.tool_use_id) this.toolResult(c, d)
    }
    if (d.type === 'user') {
      if (d.isCompactSummary) return this.push_({ kind: 'summary', text: 'Conversation compacted', at })
      if (d.isMeta) return
      const texts: string[] =
        typeof content === 'string'
          ? [content]
          : Array.isArray(content)
            ? content.flatMap((c: any) => (c?.type === 'text' && typeof c.text === 'string' ? [c.text] : []))
            : []
      // Imágenes adjuntas ("[Image #1]"): van con el mensaje para mostrarlas en Rendered.
      const images: string[] = Array.isArray(content)
        ? content.flatMap((c: any) =>
            c?.type === 'image' && c.source?.type === 'base64' && /^image\/[\w.+-]+$/.test(c.source.media_type ?? '') && typeof c.source.data === 'string'
              ? [`data:${c.source.media_type};base64,${c.source.data}`]
              : []
          )
        : []
      const before = this.items.length
      const gone = this.dropped.has(d.uuid) ? { withdrawn: true } : {}
      for (const raw of texts) {
        const t = raw.trim()
        if (!t) continue
        const cmd = /<command-name>([^<]*)<\/command-name>/.exec(t)
        if (cmd) {
          const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(t)?.[1]?.trim()
          this.push_({ kind: 'command', text: `${cmd[1]}${args ? ' ' + args : ''}`, at })
          continue
        }
        const bash = /<bash-input>([\s\S]*?)<\/bash-input>/.exec(t)
        if (bash) {
          this.push_({ kind: 'command', text: `! ${bash[1].trim()}`, at })
          continue
        }
        // Tarea en segundo plano terminada (comando, agente, workflow): aviso con su resumen.
        if (t.startsWith('<task-notification>')) {
          const sum = /<summary>([\s\S]*?)<\/summary>/.exec(t)?.[1]?.trim()
          const status = /<status>([^<]*)<\/status>/.exec(t)?.[1]?.trim() ?? ''
          const taskId = /<task-id>([^<]*)<\/task-id>/.exec(t)?.[1]?.trim()
          const output = /<output-file>([^<]*)<\/output-file>/.exec(t)?.[1]?.trim()
          const task = taskId ? { id: taskId, status, ...(output ? { output } : {}) } : undefined
          if (sum || task)
            this.push_({ kind: 'notice', level: /fail|error|kill|stop/i.test(status) ? 'error' : 'done', text: sum ?? '', at, ...(task ? { task } : {}) })
          continue
        }
        // Salidas de comandos locales, avisos internos y recordatorios del sistema: no son mensajes tuyos.
        if (/^<(local-command|bash-std|system-reminder|command-)/.test(t)) continue
        // Interrupción con Esc/Ctrl+C: va como separador, no como mensaje tuyo.
        if (/^\[Request interrupted by user/.test(t)) {
          this.push_({ kind: 'summary', text: INTERRUPTED, at })
          continue
        }
        if (typeof d.uuid === 'string' && this.prompts.at(-1)?.uuid !== d.uuid) {
          this.withdrawBranch(d.parentUuid)
          this.prompts.push({ uuid: d.uuid, at: this.items.length })
        }
        this.push_({ kind: 'user', text: t, at, ...gone })
      }
      if (images.length) {
        const i = this.items.length - 1
        const own = this.items.length > before ? this.items[i] : null
        if (own?.kind === 'user') {
          this.items[i] = { ...own, images: [...(own.images ?? []), ...images] }
          this.touch(i)
        } else this.push_({ kind: 'user', text: '', at, images, ...gone })
      }
      return
    }
    if (d.type === 'assistant' && Array.isArray(content)) {
      this.revive(d.parentUuid)
      const msgId: string | undefined = d.message?.id
      // A server tool (advisor, web_search…) runs inside one API response: once another response starts, one
      // still without a result is over (the response was cut, e.g. by a message sent mid-turn).
      for (const [id, owner] of this.serverTools) if (owner !== msgId) this.toolResult({ tool_use_id: id }, {})
      for (const c of content) {
        if (c?.type === 'text' && typeof c.text === 'string' && c.text.trim()) {
          this.push_({ kind: 'assistant', text: c.text, at, msgId })
        } else if (c?.type === 'thinking' && typeof c.thinking === 'string' && c.thinking.trim()) {
          this.push_({ kind: 'thinking', text: c.thinking.trim(), at, msgId })
        } else if (typeof c?.type === 'string' && c.type.endsWith('_tool_result') && c.tool_use_id) {
          // Result of a server tool, in the same response (advisor_tool_result, web_search_tool_result…).
          this.toolResult(c, {})
        } else if ((c?.type === 'tool_use' || c?.type === 'server_tool_use') && c.id) {
          if (c.type === 'server_tool_use') this.serverTools.set(c.id, msgId)
          const input = c.input ?? {}
          this.push_({
            kind: 'tool',
            text: toolSummary(c.name, input),
            at,
            msgId,
            tool: { id: c.id, name: c.name, input: clip(toolInput(c.name, input), INPUT_MAX), done: false, edits: toolEdits(c.name, input), files: toolFiles(c.name, input, d.cwd), sent: this.sentFiles(c.name, input, d.cwd) }
          })
        }
      }
    }
  }

  private opsFor(c: any, cwd: string | undefined, at: string): Op[] {
    const input = c.input ?? {}
    const fileSource = FILE_TOOLS[c.name]
    if (fileSource) {
      const p = this.normalize(input.file_path ?? input.notebook_path, cwd)
      return p ? [{ path: p, source: fileSource, at }] : []
    }
    // Files Claude hands to the user, whatever made them.
    const sent = this.sentFiles(c.name, input, cwd)
    if (sent) return sent.files.map((path) => ({ path, source: 'SendUserFile', at }))
    if (c.name === 'Bash' && typeof input.command === 'string') {
      // Heurística: rutas con extensión de documento que existen y se modificaron
      // después de que se lanzó el comando (descarta los archivos que solo se leen).
      const since = Date.parse(at) - 2000
      const ops: Op[] = []
      for (const m of input.command.matchAll(BASH_PATH_RE)) {
        const p = this.normalize(m[1], cwd)
        if (!p || ops.some((o) => o.path === p)) continue
        try {
          if (statSync(p).mtimeMs >= since) ops.push({ path: p, source: 'Bash', at })
        } catch {
          // no existe: no se generó (o se movió después)
        }
      }
      return ops
    }
    return []
  }

  private sentFiles(name: string, input: any, cwd: string | undefined): ToolCall['sent'] {
    if (name !== 'SendUserFile' || !Array.isArray(input.files)) return undefined
    const files = new Set<string>()
    for (const f of input.files) {
      const p = this.normalize(f, cwd)
      if (p) files.add(p)
    }
    if (!files.size) return undefined
    const caption = typeof input.caption === 'string' ? input.caption.trim() : ''
    return { files: [...files], ...(caption ? { caption } : {}) }
  }

  // Documents a command that just ended left behind: the ones it names, the ones its output names, and the generated ones
  // next to its scripts, in the folders it ran in and in the ones it copied to. Only files last written while it ran count.
  private written(run: { command: string; cwd: string | undefined; at: string }, output: string, end: string): Op[] {
    const from = Date.parse(run.at) - SLACK_MS
    const to = Date.parse(end) + SLACK_MS
    const during = (mtime: number) => mtime >= from && mtime <= to
    const command = expandVars(run.command)
    const bases: (string | undefined)[] = [run.cwd]
    for (const m of command.matchAll(CD_RE)) {
      const dir = this.normalize(m[1] ?? m[2] ?? m[3], bases[bases.length - 1])
      if (dir) bases.push(dir)
    }
    const found = new Set<string>()
    const check = (name: string) => {
      for (const base of bases) {
        const p = this.normalize(name, base)
        if (!p || found.has(p)) continue
        try {
          if (during(statSync(p).mtimeMs)) found.add(p)
        } catch {
          // not there: it was not written, or not in this folder
        }
      }
    }
    for (const m of command.matchAll(BASH_PATH_RE)) check(m[1])
    for (const m of output.slice(0, OUTPUT_SCAN_MAX).matchAll(OUTPUT_PATH_RE)) check(m[1])
    const dirs = new Set(bases.filter((b): b is string => !!b))
    for (const m of command.matchAll(SCRIPT_RE)) {
      for (const base of bases) {
        const p = this.normalize(m[1], base)
        if (p) dirs.add(dirname(p))
      }
    }
    for (const { sources, target } of copies(command)) {
      for (const base of bases) {
        const to = this.normalize(target, base)
        if (!to) continue
        // A copy can keep the date of the original (`cp -p`, `mv`), but not the time its entry changed.
        for (const p of [to, ...sources.map((s) => join(to, basename(s)))]) {
          if (found.has(p) || !BASH_EXTS.includes(extname(p).slice(1).toLowerCase())) continue
          try {
            const st = statSync(p)
            if (st.isFile() && (during(st.mtimeMs) || during(st.ctimeMs))) found.add(p)
          } catch {
            // not there
          }
        }
        dirs.add(to)
      }
    }
    for (const dir of dirs) for (const [path, mtime] of this.generated(dir, to)) if (during(mtime)) found.add(path)
    return [...found].map((path) => ({ path, source: 'Bash', at: end }))
  }

  // A folder read after `until` serves every command that ended before: opening a long transcript reads each one once.
  private generated(dir: string, until: number): [string, number][] {
    const known = this.folders.get(dir)
    if (known && known.readAt >= until) return known.files
    const readAt = Date.now()
    const files: [string, number][] = []
    try {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (!e.isFile() || !GENERATED_EXTS.has(extname(e.name).toLowerCase())) continue
        const path = this.normalize(join(dir, e.name), undefined)
        if (!path) continue
        try {
          files.push([path, statSync(path).mtimeMs])
        } catch {
          // deleted meanwhile
        }
      }
    } catch {
      // no such folder, or not readable
    }
    this.folders.set(dir, { readAt, files })
    return files
  }

  private normalize(p: unknown, cwd: string | undefined): string | null {
    if (typeof p !== 'string' || !p) return null
    let abs = p.startsWith('~/') ? resolve(homedir(), p.slice(2)) : p
    if (!isAbsolute(abs)) {
      if (!cwd) return null
      abs = resolve(cwd, abs)
    }
    abs = resolve(abs)
    return IGNORED_PREFIXES.some((pre) => abs.startsWith(pre + '/')) ? null : abs
  }

  private add(op: Op): void {
    const a = this.artifacts.get(op.path)
    if (!a) {
      this.artifacts.set(op.path, { path: op.path, sources: new Set([op.source]), firstAt: op.at, lastAt: op.at, ops: 1 })
      return
    }
    a.sources.add(op.source)
    a.ops++
    if (op.at > a.lastAt) a.lastAt = op.at
  }

  private undo(op: Op): void {
    const a = this.artifacts.get(op.path)
    if (!a) return
    a.ops--
    if (a.ops <= 0) this.artifacts.delete(op.path)
  }
}

// What a tool answered, as text.
function resultText(c: any, tur: any): string {
  // Bash trae stdout y stderr por separado en toolUseResult; si no, el contenido del resultado.
  // A command sent to the background has an empty stdout: its result is the content, which says where its output goes.
  const out = tur && typeof tur === 'object' && typeof tur.stdout === 'string' ? [tur.stdout, tur.stderr].filter((x: string) => x && x.trim()).join('\n') : ''
  if (out) return out
  if (typeof c.content === 'string') return c.content
  if (!Array.isArray(c.content)) return ''
  return c.content.map((b: any) => (b?.type === 'text' ? b.text : b?.type === 'image' ? '[image]' : '')).join('\n')
}

const RESULT_MAX = 6000
const INPUT_MAX = 4000

function clip(s: string, max: number): string {
  return s.length > max ? s.slice(0, max) + `\n… (${s.length - max} more characters)` : s
}

// Recordatorios del sistema pegados al resultado de una herramienta: no son parte de la salida.
function stripTags(s: string): string {
  return s.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').replace(/\x1b\[[0-9;]*m/g, '').trim()
}

function duration(ms: number): string {
  const s = Math.round(ms / 1000)
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  return m < 60 ? `${m}m ${s % 60}s` : `${Math.floor(m / 60)}h ${m % 60}m`
}

// Entrada completa de la herramienta: el comando o la ruta tal cual; si no, el JSON.
function toolInput(name: string, input: any): string {
  if (name === 'Bash' && typeof input.command === 'string') return (input.description ? `# ${input.description}\n` : '') + input.command
  if ((name === 'Edit' || name === 'MultiEdit' || name === 'Write' || name === 'Read' || name === 'NotebookEdit') && (input.file_path || input.notebook_path))
    return input.file_path ?? input.notebook_path
  try {
    return JSON.stringify(input, null, 2)
  } catch {
    return ''
  }
}

function toolEdits(name: string, input: any): { old: string; new: string }[] | undefined {
  const cut = (x: unknown) => clip(typeof x === 'string' ? x : '', 3000)
  if (name === 'Edit') return [{ old: cut(input.old_string), new: cut(input.new_string) }]
  if (name === 'MultiEdit' && Array.isArray(input.edits)) return input.edits.slice(0, 20).map((e: any) => ({ old: cut(e.old_string), new: cut(e.new_string) }))
  if (name === 'Write') return [{ old: '', new: cut(input.content) }]
  return undefined
}

// Una línea por herramienta: el dato más representativo de su entrada.
function toolSummary(name: string, input: any): string {
  const pick = [input.command, input.file_path, input.notebook_path, input.pattern, input.url, input.query, input.description, input.prompt, input.skill]
    .find((v) => typeof v === 'string' && v.trim()) as string | undefined
  const one = (pick ?? '').replace(/\s+/g, ' ').trim()
  return one ? `${name}: ${one.length > 240 ? one.slice(0, 240) + '…' : one}` : name
}
