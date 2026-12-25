import { useEffect, useState } from 'react'
import type { Monitor } from '../../../shared/types'
import { AgentChat } from './ConversationView'
import { TerminalView } from './TerminalView'

const api = window.clawhip

// The Monitors tab: the commands Claude registered to show progress live, each one running in its own terminal in the
// session's folder, and the background tasks of Claude Code found in the conversation, following their output. One is
// shown at a time; the others keep running. Each tab says with a dot whether it still runs, finished or failed; the
// command itself is in the tooltip.
export function MonitorsPanel({ id, monitors, visible }: { id: string; monitors: Monitor[]; visible: boolean }) {
  const [chosen, setChosen] = useState<string | null>(null)
  // Monitors whose command ended, with its exit code. Running it again clears it.
  const [ended, setEnded] = useState<Record<string, number>>({})
  useEffect(() => {
    const prefix = `mon:${id}:`
    const offExit = api.onExit((key: string, code: number) => {
      if (key.startsWith(prefix)) setEnded((e) => ({ ...e, [key.slice(prefix.length)]: code }))
    })
    const offData = api.onData((key: string) => {
      if (!key.startsWith(prefix)) return
      const name = key.slice(prefix.length)
      setEnded((e) => (name in e ? Object.fromEntries(Object.entries(e).filter(([k]) => k !== name)) : e))
    })
    return () => {
      offExit()
      offData()
    }
  }, [id])
  const current = monitors.find((m) => m.name === chosen) ?? monitors[0]
  if (!current) return null
  // A background task found in the conversation says its own state (its terminal only follows the output file).
  const state = (m: Monitor) => m.auto?.state ?? (!(m.name in ended) ? 'running' : ended[m.name] === 0 ? 'done' : 'failed')
  const label = { running: 'Running', done: 'Finished', failed: current.auto ? 'Failed' : `Failed (code ${ended[current.name]})` }[state(current)]
  return (
    <div className="monitors" style={visible ? undefined : { display: 'none' }}>
      <div className="monitors-bar">
        <div className="line-tabs" role="tablist" aria-label="Monitors">
          {monitors.map((m) => (
            <button key={m.name} role="tab" aria-selected={m === current} className={m === current ? 'on' : ''} title={m.auto ? `Background task of Claude Code\n${m.auto.chat ?? m.command}` : m.command} onClick={() => setChosen(m.name)}>
              <span className={`mon-dot ${state(m)}`} />
              {m.name}
            </button>
          ))}
        </div>
        <span style={{ flex: 1 }} />
        <span className="mon-state">{label}</span>
        <button className="btn-sm ghost" title={current.auto ? 'Stop following it and take it off the list (the task itself goes on)' : `Stop it and take it off the list\n${current.command}`} onClick={() => void api.removeMonitor(id, current.name)}>
          Remove
        </button>
      </div>
      {monitors.map((m) =>
        m.auto?.chat ? (
          // A subagent writes a transcript, not text: it reads as a conversation, like in the CLI.
          <AgentChat key={m.name} id={`mon:${id}:${m.name}`} visible={visible && m === current} running={m.auto.state === 'running'} />
        ) : (
          <TerminalView key={m.name} id={`mon:${id}:${m.name}`} visible={visible && m === current} />
        )
      )}
    </div>
  )
}
