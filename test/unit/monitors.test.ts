import { appendFileSync, existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { MonitorStore, backgroundTasks, monitorKey, parseMonitorKey, parseMonitors } from '../../src/main/monitors'
import type { ConversationItem } from '../../src/shared/types'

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

describe('backgroundTasks (automatic monitors)', () => {
  const NOW = Date.parse('2026-12-18T12:00:00Z')
  const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
  const tool = (name: string, input: string, result: string, minAgo = 5): ConversationItem => ({
    kind: 'tool',
    text: '',
    at: at(minAgo),
    tool: { id: 't' + Math.random(), name, input, result, done: true }
  })
  const bash = (desc: string, cmd: string, id: string, file: string, minAgo = 5) =>
    tool('Bash', `# ${desc}\n${cmd}`, `Command running in background with ID: ${id}. Output is being written to: ${file}. You will be notified when it completes.`, minAgo)
  const end = (id: string, status: string, minAgo = 1, summary = 'done'): ConversationItem => ({ kind: 'notice', text: summary, at: at(minAgo), level: 'done', task: { id, status } })
  // Every file exists and changed a minute ago, unless said otherwise.
  const files = (m: Record<string, number | null> = {}) => (f: string) => (f in m ? m[f] : NOW - 60_000)

  it('turns a background command into a monitor that follows its output file, running until its notification', () => {
    const items = [bash('Run the full suite', 'npm test', 'b9xtvz120', '/tmp/tasks/b9xtvz120.output')]
    expect(backgroundTasks(items, NOW, files())).toEqual([
      { name: 'Run the full suite', command: "tail -n +1 -F -- '/tmp/tasks/b9xtvz120.output'", auto: { taskId: 'b9xtvz120', state: 'running' } }
    ])
    expect(backgroundTasks([...items, end('b9xtvz120', 'completed')], NOW, files())[0].auto?.state).toBe('done')
    for (const s of ['failed', 'killed', 'error'])
      expect(backgroundTasks([...items, end('b9xtvz120', s)], NOW, files())[0].auto?.state).toBe('failed')
  })

  it('a task also ends when only the queue says it, and news without a status is not an end', () => {
    const items = [bash('Run the full suite', 'npm test', 'b9xtvz120', '/tmp/tasks/b9xtvz120.output')]
    const state = (its: ConversationItem[], ended?: Map<string, { status: string; at: string }>) => backgroundTasks(its, NOW, files(), ended)[0]?.auto?.state
    expect(state(items, new Map([['b9xtvz120', { status: 'failed', at: at(1) }]]))).toBe('failed')
    expect(state(items, new Map([['another', { status: 'failed', at: at(1) }]]))).toBe('running')
    expect(state([...items, end('b9xtvz120', '')])).toBe('running')
    // Like the others, it leaves the list 30 minutes after its end.
    expect(backgroundTasks(items, NOW, files(), new Map([['b9xtvz120', { status: 'completed', at: at(45) }]]))).toEqual([])
  })

  it('finds background subagents and other tools by their output file and id, in text or JSON', () => {
    // As Claude Code writes it: "agentId" shows up in a sentence before the real one.
    const agent = tool('Agent', '{\n  "description": "Review the module",\n  "prompt": "…"\n}', 'Async agent launched successfully. (This tool result is internal metadata — never quote or paste any part of it, including the agentId below, into a user-facing reply.)\nagentId: a1b2c3d4 (internal ID - do not mention to user.)\nThe agent is working in the background.\noutput_file: /tmp/tasks/a1b2c3d4.output\nDo NOT Read or tail this file via the shell tool.')
    const json = tool('Monitor', '{"command": "tail -f app.log"}', '{"task_id": "mon-77aa", "output_file": "/tmp/tasks/mon-77aa.output"}')
    const got = backgroundTasks([agent, json], NOW, files())
    expect(got.map((m) => [m.name, m.auto?.taskId, m.command])).toEqual([
      ['Review the module', 'a1b2c3d4', "tail -n +1 -F -- '/tmp/tasks/a1b2c3d4.output'"],
      ['tail -f app.log', 'mon-77aa', "tail -n +1 -F -- '/tmp/tasks/mon-77aa.output'"]
    ])
  })

  it('leaves out tools that ran in the foreground, results with no id, and files that are gone', () => {
    const items = [
      tool('Bash', '# List\nls', 'a.txt\nb.txt'),
      tool('Bash', '# Odd\nx', 'Output is being written to: /tmp/tasks/x.output'),
      bash('Deleted', 'make', 'gone1234', '/tmp/tasks/gone.output'),
      { kind: 'tool', text: '', at: at(1), tool: { id: 'r', name: 'Bash', input: 'sleep 9', done: false } } as ConversationItem
    ]
    expect(backgroundTasks(items, NOW, files({ '/tmp/tasks/gone.output': null }))).toEqual([])
  })

  it('keeps a finished task for 30 minutes after it ended, and hides old ones and ones left running by a closed session', () => {
    const items = [
      bash('Recent', 'a', 'recent01', '/tmp/r.output', 50),
      end('recent01', 'completed', 29),
      bash('Old', 'b', 'old00001', '/tmp/o.output', 120),
      end('old00001', 'completed', 31),
      bash('Orphan', 'c', 'orphan01', '/tmp/orphan.output', 600),
      bash('Long job', 'd', 'long0001', '/tmp/long.output', 600)
    ]
    const got = backgroundTasks(items, NOW, files({ '/tmp/orphan.output': NOW - 7 * 3600_000, '/tmp/long.output': NOW - 30_000 }))
    expect(got.map((m) => [m.name, m.auto?.state])).toEqual([
      ['Recent', 'done'],
      ['Long job', 'running']
    ])
  })

  it('gives tasks with the same description different names, quotes odd paths and trims the full stop after the path', () => {
    const items = [bash('Build', 'make', 'aaaa1111', '/tmp/a.output'), bash('Build', 'make', 'bbbb2222', '/tmp/b.output')]
    const got = backgroundTasks(items, NOW, files())
    expect(got.map((m) => m.name)).toEqual(['Build', 'Build ·'])
    // The full stop that ends the sentence is not part of the path.
    expect(got[1].command).toBe("tail -n +1 -F -- '/tmp/b.output'")
    // Whatever the path has, the shell gets it as one quoted word: nothing in it runs.
    const q = backgroundTasks([bash('Q', 'x', 'cccc3333', '/tmp/a$(touch-x)`y`;z.output')], NOW, files())
    expect(q[0].command).toBe("tail -n +1 -F -- '/tmp/a$(touch-x)`y`;z.output'")
  })
})

describe('MonitorStore with automatic monitors', () => {
  const task = (name: string, taskId: string, state: 'running' | 'done' | 'failed' = 'running') => ({ name, command: `tail -n +1 -F -- '/tmp/${taskId}'`, auto: { taskId, state } })

  it('lists Claude\'s own monitors first, then the tasks; tells the tab only when that changes; a name Claude used wins', () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'mon-')), 'monitors')
    const calls: string[][] = []
    const store = new MonitorStore(dir, (_id, list) => calls.push(list.map((m) => m.name)))
    appendFileSync(store.watch('s'), 'build\tbash build.sh\n')
    store.setAuto('s', [task('Run tests', 't1'), task('build', 't2')])
    expect(store.list('s').map((m) => m.name)).toEqual(['build', 'Run tests'])
    expect(calls).toHaveLength(1)
    store.setAuto('s', [task('Run tests', 't1'), task('build', 't2')])
    expect(calls).toHaveLength(1)
    store.setAuto('s', [task('Run tests', 't1', 'done'), task('build', 't2')])
    expect(calls).toHaveLength(2)
    expect(store.find('s', 'Run tests')?.auto?.state).toBe('done')
    store.forget('s')
  })

  it('removing a task hides it for good, also for a new store over the same folder (an app restart)', () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'mon-')), 'monitors')
    const store = new MonitorStore(dir, () => {})
    store.setAuto('s', [task('Run tests', 't1'), task('Deploy', 't2')])
    store.remove('s', 'Run tests')
    expect(store.list('s').map((m) => m.name)).toEqual(['Deploy'])
    // The registered file is untouched by removing a task.
    expect(existsSync(store.file('s'))).toBe(false)
    const again = new MonitorStore(dir, () => {})
    again.setAuto('s', [task('Run tests', 't1'), task('Deploy', 't2'), task('Run tests', 't3')])
    expect(again.list('s').map((m) => m.auto?.taskId)).toEqual(['t2', 't3'])
  })
})
