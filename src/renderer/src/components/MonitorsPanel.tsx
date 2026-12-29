import { useEffect, useState, type KeyboardEvent } from 'react'
import type { Monitor } from '../../../shared/types'
import { AgentChat } from './ConversationView'
import { TerminalView } from './TerminalView'

const api = window.clawhip

// The Monitors tab: the commands Claude registered to show progress live, each one running in its own terminal in the
// session's folder, and the background tasks of Claude Code found in the conversation, following their output. One is
// shown at a time; the others keep running. With more than one, a list on the left (it scrolls) says how each one is; the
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
  const label = (m: Monitor) => ({ running: 'Running', done: 'Finished', failed: m.auto ? 'Failed' : `Failed (code ${ended[m.name]})` })[state(m)]
  const tip = (m: Monitor) => `${m.name}\n${m.auto ? `Background task of Claude Code\n${m.auto.chat ?? m.command}` : m.command}`
  // Up and Down go through the list, like in the other lists of the app.
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const last = monitors.length - 1
    const i = monitors.indexOf(current)
    const to = { ArrowDown: Math.min(last, i + 1), ArrowUp: Math.max(0, i - 1), Home: 0, End: last }[e.key]
    if (to === undefined) return
    e.preventDefault()
    setChosen(monitors[to].name)
    e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')[to]?.focus()
  }
  return (
    <div className="monitors" style={visible ? undefined : { display: 'none' }}>
      {monitors.length > 1 && (
        <div className="mon-list" role="tablist" aria-label="Monitors" aria-orientation="vertical" onKeyDown={onKeyDown}>
          {monitors.map((m) => (
            <button key={m.name} role="tab" aria-selected={m === current} tabIndex={m === current ? 0 : -1} className={m === current ? 'on' : ''} title={tip(m)} onClick={() => setChosen(m.name)}>
              <span className={`mon-dot ${state(m)}`} />
              <span className="mon-text">
                <span className="mon-name">{m.name}</span>
                <span className="mon-state">{label(m)}</span>
              </span>
            </button>
          ))}
        </div>
      )}
      <div className="mon-main">
        <div className="monitors-bar">
          <span className={`mon-dot ${state(current)}`} />
          <span className="mon-name" title={tip(current)}>{current.name}</span>
          <span className="mon-state">{label(current)}</span>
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
    </div>
  )
}
