import { existsSync, mkdirSync, readFileSync, unwatchFile, watchFile, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Monitor } from '../shared/types'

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

export const MONITORS_PROMPT =
  'betools (the app the user runs you in) shows live monitors in a "Monitors" tab of this session. When you make or find a ' +
  'command that shows progress live (a progress or build monitor script, a watch, a tail -f), do not ask the user to run it ' +
  'in a terminal: register it by appending one line, "<short name><TAB><command>", to the file in $BETOOLS_MONITORS, ' +
  "for example: printf 'build\\t%s\\n' 'bash scripts/build-monitor.sh' >> \"$BETOOLS_MONITORS\". It runs in this " +
  "session's folder. Then tell the user it is in the Monitors tab. A line with a name already there replaces that monitor."

export class MonitorStore {
  private readonly watched = new Set<string>()

  constructor(
    private readonly dir: string,
    private readonly onChange: (sessionId: string, list: Monitor[]) => void
  ) {
    mkdirSync(dir, { recursive: true })
  }

  file(sessionId: string): string {
    return join(this.dir, `${sessionId}.tsv`)
  }

  list(sessionId: string): Monitor[] {
    try {
      return parseMonitors(readFileSync(this.file(sessionId), 'utf8'))
    } catch {
      return []
    }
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
    const keep = this.list(sessionId).filter((m) => m.name !== name)
    writeFileSync(this.file(sessionId), keep.map((m) => `${m.name}\t${m.command}\n`).join(''))
    this.onChange(sessionId, keep)
  }

  forget(sessionId: string): void {
    if (this.watched.delete(sessionId)) unwatchFile(this.file(sessionId))
  }
}
