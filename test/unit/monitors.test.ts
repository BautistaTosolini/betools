import { appendFileSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { MonitorStore, monitorKey, parseMonitorKey, parseMonitors } from '../../src/main/monitors'

describe('parseMonitors', () => {
  it('reads "name<TAB>command" lines; without a tab the command is the name; a repeated name replaces it', () => {
    const text = ['build\tbash scripts/build-monitor.sh', '', '# a comment', 'tail -f /tmp/x.log', 'build\tbash other.sh', '\t'].join('\n')
    expect(parseMonitors(text)).toEqual([
      { name: 'build', command: 'bash other.sh' },
      { name: 'tail -f /tmp/x.log', command: 'tail -f /tmp/x.log' }
    ])
  })
})

describe('monitor keys', () => {
  it('round-trips the session id and a name that has colons', () => {
    const k = monitorKey('3f2a-uuid', 'deploy: prod')
    expect(k).toBe('mon:3f2a-uuid:deploy: prod')
    expect(parseMonitorKey(k)).toEqual({ sessionId: '3f2a-uuid', name: 'deploy: prod' })
    expect(parseMonitorKey('shell:abc')).toBeNull()
  })
})

describe('MonitorStore', () => {
  it('creates the file, sees what Claude appends, and removes one', async () => {
    const seen: string[][] = []
    const store = new MonitorStore(join(mkdtempSync(join(tmpdir(), 'mon-')), 'monitors'), (_id, list) => seen.push(list.map((m) => m.name)))
    const f = store.watch('s1')
    expect(readFileSync(f, 'utf8')).toBe('')
    await new Promise((r) => setTimeout(r, 300))
    appendFileSync(f, 'build\tbash build.sh\nlogs\ttail -f app.log\n')
    await vi.waitFor(() => expect(seen.at(-1)).toEqual(['build', 'logs']), { timeout: 5000, interval: 50 })
    expect(store.find('s1', 'logs')?.command).toBe('tail -f app.log')
    store.remove('s1', 'build')
    expect(readFileSync(f, 'utf8')).toBe('logs\ttail -f app.log\n')
    expect(seen.at(-1)).toEqual(['logs'])
    store.forget('s1')
  })
})
