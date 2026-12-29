import { existsSync, mkdirSync, readFileSync, statSync, unwatchFile, watchFile, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ConversationItem, Monitor } from '../shared/types'

// A session's monitors: commands that show progress live (a progress script, a tail, a watch). Claude registers them
// in the file $BETOOLS_MONITORS, one "name<TAB>command" line each, and betools runs them in the Monitors tab, in the
// session's folder. Nobody has to open a terminal to watch them.
export const MONITOR_PREFIX = 'mon:'

// The pty key of a monitor: "mon:<session>:<name>". Session ids have no ":".
export const monitorKey = (sessionId: string, name: string) => `${MONITOR_PREFIX}${sessionId}:${name}`
export function parseMonitorKey(key: string): { sessionId: string; name: string } | null {
  if (!key.startsWith(MONITOR_PREFIX)) return null
  const rest = key.slice(MONITOR_PREFIX.length)
  const i = rest.indexOf(':')
  return i > 0 ? { sessionId: rest.slice(0, i), name: rest.slice(i + 1) } : null
}

// One line per monitor; without a tab the command is also the name. A repeated name replaces the earlier one.
export function parseMonitors(text: string): Monitor[] {
  const out = new Map<string, Monitor>()
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const tab = line.indexOf('\t')
    const name = (tab > 0 ? line.slice(0, tab) : line).trim().slice(0, 80)
    const command = (tab > 0 ? line.slice(tab + 1) : line).trim()
    if (name && command) out.set(name, { name, command })
  }
  return [...out.values()]
}

// Background tasks of Claude Code (a command run in the background, a background subagent, a Monitor): the result of the
// tool that starts one says where its output goes, and a <task-notification> says when it ended. Each becomes a
// monitor that follows that file. Finished ones stay a while; old ones in the conversation do not come back.
const OUTPUT_RE = /(?:Output is being written to|output[_ ]?file)["']?\s*[:=]\s*["']?(\/[^\s"'<>]+)/i
// The id comes after a colon or an equals sign: "agentId below" in a sentence is not one.
const ID_RE = /(?:with ID|task[_ -]?id|agent[_ ]?id)["']?\s*[:=]\s*["']?([A-Za-z0-9_-]{4,})/i
export const FINISHED_FOR_MS = 30 * 60_000
// A task with no end in the conversation counts as running only while its output changed this recently: a session
// closed in the middle leaves tasks that never got their notification.
export const STALE_AFTER_MS = 6 * 3600_000

const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

function taskName(tool: NonNullable<ConversationItem['tool']>): string {
  const input = tool.input.trim()
  try {
    const j = JSON.parse(input)
    const d = j?.description ?? j?.name ?? j?.command
    if (typeof d === 'string' && d.trim()) return d.trim()
  } catch {
    // Bash: "# description\ncommand"
  }
  const first = input.split('\n')[0] ?? ''
  return (first.startsWith('# ') ? first.slice(2) : first).trim() || tool.name
}

export function backgroundTasks(
  items: ConversationItem[],
  now = Date.now(),
  mtime: (file: string) => number | null = (f) => {
    try {
      return statSync(f).mtimeMs
    } catch {
      return null
    }
  },
  // The ends the transcript records apart from the conversation (see TranscriptParser.taskEnds).
  ended: ReadonlyMap<string, { status: string; at: string }> = new Map()
): Monitor[] {
  const ends = new Map<string, { status: string; at: number }>()
  for (const [id, e] of ended) ends.set(id, { status: e.status, at: Date.parse(e.at) || now })
  // One with no status is news from a task that goes on, not its end.
  for (const it of items) if (it.kind === 'notice' && it.task?.status) ends.set(it.task.id, { status: it.task.status, at: Date.parse(it.at) || now })
  const out: Monitor[] = []
  const names = new Set<string>()
  for (const it of items) {
    const t = it.tool
    if (it.kind !== 'tool' || !t?.result) continue
    const file = OUTPUT_RE.exec(t.result)?.[1]?.replace(/[.,;)]+$/, '')
    const id = ID_RE.exec(t.result)?.[1]
    if (!file || !id) continue
    const end = ends.get(id)
    const changed = mtime(file)
    if (changed === null) continue
    if (end ? now - end.at > FINISHED_FOR_MS : now - changed > STALE_AFTER_MS) continue
    let name = taskName(t).slice(0, 60)
    while (names.has(name)) name += ' ·'
    names.add(name)
    const state = !end ? 'running' : /fail|error|kill|stop/i.test(end.status) ? 'failed' : 'done'
    const chat = t.name === 'Agent' || t.name === 'Task'
    out.push({ name, command: `tail -n +1 -F -- ${shellQuote(file)}`, auto: { taskId: id, state, ...(chat ? { chat: file } : {}) } })
  }
  return out
}

export const MONITORS_PROMPT =
  'betools (the app the user runs you in) shows live monitors in a "Monitors" tab of this session. When you make or find a ' +
  'command that shows progress live (a progress or build monitor script, a watch, a tail -f), do not ask the user to run it ' +
  'in a terminal: register it by appending one line, "<short name><TAB><command>", to the file in $BETOOLS_MONITORS, ' +
  "for example: printf 'build\\t%s\\n' 'bash scripts/build-monitor.sh' >> \"$BETOOLS_MONITORS\". It runs in this " +
  "session's folder. Then tell the user it is in the Monitors tab. A line with a name already there replaces that monitor."

export class MonitorStore {
  private readonly watched = new Set<string>()
  // Background tasks found in each session's conversation, and the ones the user removed (kept on disk).
  private readonly auto = new Map<string, Monitor[]>()
  private readonly dismissed = new Map<string, Set<string>>()

  constructor(
    private readonly dir: string,
    private readonly onChange: (sessionId: string, list: Monitor[]) => void
  ) {
    mkdirSync(dir, { recursive: true })
  }

  file(sessionId: string): string {
    return join(this.dir, `${sessionId}.tsv`)
  }

  private registered(sessionId: string): Monitor[] {
    try {
      return parseMonitors(readFileSync(this.file(sessionId), 'utf8'))
    } catch {
      return []
    }
  }

  // What the tab shows: Claude's own monitors, then the background tasks found, minus the ones removed.
  list(sessionId: string): Monitor[] {
    const own = this.registered(sessionId)
    const taken = new Set(own.map((m) => m.name))
    const gone = this.gone(sessionId)
    return [...own, ...(this.auto.get(sessionId) ?? []).filter((m) => !gone.has(m.auto!.taskId) && !taken.has(m.name))]
  }

  private gone(sessionId: string): Set<string> {
    let g = this.dismissed.get(sessionId)
    if (!g) {
      try {
        g = new Set(JSON.parse(readFileSync(join(this.dir, `${sessionId}.removed.json`), 'utf8')))
      } catch {
        g = new Set()
      }
      this.dismissed.set(sessionId, g)
    }
    return g
  }

  // The background tasks in the conversation changed: the tab is told only if what it shows changed.
  setAuto(sessionId: string, tasks: Monitor[]): void {
    const before = JSON.stringify(this.list(sessionId))
    this.auto.set(sessionId, tasks)
    if (JSON.stringify(this.list(sessionId)) !== before) this.onChange(sessionId, this.list(sessionId))
  }

  find(sessionId: string, name: string): Monitor | undefined {
    return this.list(sessionId).find((m) => m.name === name)
  }

  // Called when Claude starts: the file exists and is watched while the app runs. What was registered before stays.
  watch(sessionId: string): string {
    const f = this.file(sessionId)
    if (!existsSync(f)) writeFileSync(f, '')
    if (!this.watched.has(sessionId)) {
      this.watched.add(sessionId)
      watchFile(f, { interval: 700 }, () => this.onChange(sessionId, this.list(sessionId)))
    }
    return f
  }

  remove(sessionId: string, name: string): void {
    const found = this.list(sessionId).find((m) => m.name === name)
    if (found?.auto) {
      const g = this.gone(sessionId)
      g.add(found.auto.taskId)
      writeFileSync(join(this.dir, `${sessionId}.removed.json`), JSON.stringify([...g]))
    } else {
      const keep = this.registered(sessionId).filter((m) => m.name !== name)
      writeFileSync(this.file(sessionId), keep.map((m) => `${m.name}\t${m.command}\n`).join(''))
    }
    this.onChange(sessionId, this.list(sessionId))
  }

  forget(sessionId: string): void {
    if (this.watched.delete(sessionId)) unwatchFile(this.file(sessionId))
    this.auto.delete(sessionId)
    this.dismissed.delete(sessionId)
  }
}
