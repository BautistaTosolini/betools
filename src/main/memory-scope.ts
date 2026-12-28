import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { MemoryKill } from '../shared/types'

// Each session and shell runs in its own systemd scope. By default they all share the scope of the app, and systemd stops
// a whole scope when the kernel kills one of its processes for lack of memory: one runaway command took betools and every
// session down. In its own scope, with OOMPolicy=continue, only that process dies.

const GB = 1024 ** 3
const CGROUPS = '/sys/fs/cgroup'

const run = (bin: string, args: string[]) =>
  new Promise<string | null>((done) => execFile(bin, args, { timeout: 4000, maxBuffer: 16 * 1024 * 1024 }, (err, out) => done(err ? null : out)))

let supported: Promise<boolean> | null = null
// Tried once, with the same option: OOMPolicy on scopes needs a recent systemd, and there may be no user manager.
export function scopesWork(): Promise<boolean> {
  if (process.platform !== 'linux') return Promise.resolve(false)
  return (supported ??= run('systemd-run', [...scopeArgs('betools-probe-' + randomUUID().slice(0, 8), 1), 'true']).then((out) => out !== null))
}

// systemd-run --scope becomes the command itself: same process, terminal, folder and environment.
export function scopeArgs(unit: string, limitGb: number): string[] {
  const limit = Math.round(limitGb * GB)
  // Little swap: with all of it, a runaway process would slow the whole computer down before reaching the limit.
  const cap = limit > 0 ? ['-p', `MemoryMax=${limit}`, '-p', `MemorySwapMax=${Math.min(GB, Math.round(limit / 8))}`] : []
  return ['--user', '--scope', '--quiet', '--collect', `--unit=${unit}`, '--description=betools session', '-p', 'OOMPolicy=continue', ...cap, '--']
}

// systemd sometimes misses that a scope became empty (the app quit at that moment) and keeps it until the next login. Only
// scopes of betools with no process left are removed: another copy of the app can have its own running.
export async function removeEmptyScopes(): Promise<void> {
  if (!(await scopesWork())) return
  const list = await run('systemctl', ['--user', 'list-units', '--plain', '--no-legend', '--type=scope', 'betools-session-*'])
  for (const unit of (list ?? '').match(/^betools-session-\w+\.scope/gm) ?? []) {
    const group = (await run('systemctl', ['--user', 'show', unit, '-p', 'ControlGroup', '--value']))?.trim()
    if (!group) continue
    try {
      if (/^populated 0$/m.test(readFileSync(join(CGROUPS, group, 'cgroup.events'), 'utf8'))) await run('systemctl', ['--user', 'stop', unit])
    } catch {
      // Gone meanwhile.
    }
  }
}

export interface Kill {
  pid: number
  name: string
  bytes: number
  // By the limit of the scope, not because the computer ran out of memory.
  limit: boolean
}

// The kernel writes two lines per kill: one with the group and the pid, another with the name and the memory.
export function parseKills(log: string, unit: string): Kill[] {
  const out: Kill[] = []
  let open: { pid: number; limit: boolean } | null = null
  for (const line of log.split('\n')) {
    const head = /oom-kill:constraint=(\w+),.*task_memcg=([^,]*),task=.*,pid=(\d+),/.exec(line)
    if (head) {
      open = head[2].split('/').includes(`${unit}.scope`) ? { pid: Number(head[3]), limit: head[1] === 'CONSTRAINT_MEMCG' } : null
      continue
    }
    const kill = /Killed process (\d+) \((.*?)\) total-vm:\d+kB, anon-rss:(\d+)kB/.exec(line)
    if (!kill || !open || Number(kill[1]) !== open.pid) continue
    out.push({ ...open, name: kill[2], bytes: Number(kill[3]) * 1024 })
    open = null
  }
  return out
}

export const killCount = (events: string): number => Number(/^oom_kill (\d+)$/m.exec(events)?.[1] ?? 0)

interface Watched {
  unit: string
  pid: number
  dir: string | null
  count: number
  seen: Set<number>
}

// Tells when the kernel killed a process of a session. The count comes from the scope itself; which process it was, from
// the kernel log, when the user can read it.
export class MemoryWatcher {
  private readonly all = new Map<string, Watched>()
  private timer: NodeJS.Timeout | null = null

  constructor(private readonly onKill: (key: string, kill: MemoryKill) => void) {}

  add(key: string, unit: string, pid: number): void {
    this.all.set(key, { unit, pid, dir: null, count: 0, seen: new Set() })
    this.timer ??= setInterval(() => this.check(), 2000)
    this.timer.unref()
  }

  // The process ended. Killed (9) may be the kernel: its scope no longer exists, so only the log can tell.
  ended(key: string, unit: string, signal?: number): void {
    const w = this.all.get(key)
    if (w?.unit !== unit) return
    this.all.delete(key)
    if (!this.all.size && this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
    if (signal === 9) void this.report(key, w, 0)
  }

  private check(): void {
    for (const [key, w] of this.all) {
      try {
        if (!w.dir) {
          const path = /^0::(.*)$/m.exec(readFileSync(`/proc/${w.pid}/cgroup`, 'utf8'))?.[1]
          if (!path?.endsWith(`/${w.unit}.scope`)) continue
          w.dir = join(CGROUPS, path)
        }
        const count = killCount(readFileSync(join(w.dir, 'memory.events'), 'utf8'))
        if (count <= w.count) continue
        const fresh = count - w.count
        w.count = count
        void this.report(key, w, fresh)
      } catch {
        // It just ended.
      }
    }
  }

  private async report(key: string, w: Watched, fresh: number): Promise<void> {
    // The log can come a moment later than the count.
    for (let i = 0; i < 4; i++) {
      if (i) await new Promise((r) => setTimeout(r, 500))
      const log = await run('journalctl', ['-k', '-n', '3000', '-o', 'cat', '--no-pager'])
      for (const k of parseKills(log ?? '', w.unit)) {
        if (w.seen.has(k.pid)) continue
        w.seen.add(k.pid)
        this.onKill(key, { name: k.name, bytes: k.bytes, limit: k.limit, self: k.pid === w.pid })
      }
      if (w.seen.size && w.seen.size >= w.count) return
    }
    if (fresh && !w.seen.size) this.onKill(key, { name: null, bytes: null, limit: null, self: false })
  }
}

export interface Isolation {
  limitGb(): number
  watcher: MemoryWatcher
}

export interface Isolated {
  file: string
  args: string[]
  started(key: string, pid: number): void
  ended(key: string, signal?: number): void
}

// The command in its own scope, or as it is where that does not work.
export async function isolate(iso: Isolation | undefined): Promise<(file: string, args: string[]) => Isolated> {
  if (!iso || !(await scopesWork())) return (file, args) => ({ file, args, started: () => {}, ended: () => {} })
  const unit = `betools-session-${randomUUID().slice(0, 8)}`
  return (file, args) => ({
    file: 'systemd-run',
    args: [...scopeArgs(unit, iso.limitGb()), file, ...args],
    started: (key, pid) => iso.watcher.add(key, unit, pid),
    ended: (key, signal) => iso.watcher.ended(key, unit, signal)
  })
}
