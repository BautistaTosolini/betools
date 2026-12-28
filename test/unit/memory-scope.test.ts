import { describe, expect, it } from 'vitest'
import { killCount, parseKills, scopeArgs } from '../../src/main/memory-scope'

const head = (unit: string, pid: number, constraint = 'CONSTRAINT_NONE') =>
  `oom-kill:constraint=${constraint},nodemask=(null),cpuset=user.slice,mems_allowed=0,global_oom,task_memcg=/user.slice/app.slice/${unit}.scope,task=godot,pid=${pid},uid=1000`
const kill = (pid: number, name: string, kb: number, how = 'Out of memory') =>
  `${how}: Killed process ${pid} (${name}) total-vm:27044284kB, anon-rss:${kb}kB, file-rss:12kB, shmem-rss:71280kB, UID:1000 pgtables:46312kB oom_score_adj:200`

describe('parseKills', () => {
  it('finds the kills of one scope, with the name, the memory and why', () => {
    const log = [head('betools-session-b', 7), kill(7, 'other', 5), 'noise', head('betools-session-a', 8), kill(8, 'godot', 2048),
      head('betools-session-a', 9, 'CONSTRAINT_MEMCG'), 'more noise', kill(9, 'my (tool)', 1024, 'Memory cgroup out of memory')].join('\n')
    expect(parseKills(log, 'betools-session-a')).toEqual([
      { pid: 8, name: 'godot', bytes: 2048 * 1024, limit: false },
      { pid: 9, name: 'my (tool)', bytes: 1024 * 1024, limit: true }
    ])
  })
  it('does not take a scope whose name only starts the same', () => {
    expect(parseKills([head('betools-session-ab', 8), kill(8, 'x', 1)].join('\n'), 'betools-session-a')).toEqual([])
  })
})

describe('scopeArgs', () => {
  it('survives a kill inside, with the limit and little swap', () => {
    const a = scopeArgs('u', 15)
    expect(a).toEqual(expect.arrayContaining(['--scope', '--unit=u', 'OOMPolicy=continue', `MemoryMax=${15 * 1024 ** 3}`, `MemorySwapMax=${1024 ** 3}`]))
    expect(a.at(-1)).toBe('--')
  })
  it('has no limit with 0', () => {
    expect(scopeArgs('u', 0).join(' ')).not.toContain('Memory')
  })
})

it('reads the kill count of a scope, not the group one', () => {
  expect(killCount('oom 3\noom_kill 2\noom_group_kill 1\n')).toBe(2)
  expect(killCount('')).toBe(0)
})
