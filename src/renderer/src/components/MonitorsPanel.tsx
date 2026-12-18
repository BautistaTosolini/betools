import { useState } from 'react'
import type { Monitor } from '../../../shared/types'
import { TerminalView } from './TerminalView'

const api = window.clawhip

// The Monitors tab: the commands Claude registered to show progress live, each one running in its own terminal in the
// session's folder. One is shown at a time; the others keep running.
export function MonitorsPanel({ id, monitors, visible }: { id: string; monitors: Monitor[]; visible: boolean }) {
  const [chosen, setChosen] = useState<string | null>(null)
  const current = monitors.find((m) => m.name === chosen) ?? monitors[0]
  if (!current) return null
  return (
    <div className="monitors" style={visible ? undefined : { display: 'none' }}>
      <div className="monitors-bar">
        <div className="seg" role="tablist" aria-label="Monitors">
          {monitors.map((m) => (
            <button
              key={m.name}
              role="tab"
              aria-selected={m === current}
              className={m === current ? 'on' : ''}
              title={m.command}
              onClick={() => setChosen(m.name)}
            >
              {m.name}
            </button>
          ))}
        </div>
        <code className="monitors-cmd" title={current.command}>
          {current.command}
        </code>
        <button className="btn-sm ghost" title="Stop it and take it off the list" onClick={() => void api.removeMonitor(id, current.name)}>
          Remove
        </button>
      </div>
      {monitors.map((m) => (
        <TerminalView key={m.name} id={`mon:${id}:${m.name}`} visible={visible && m === current} />
      ))}
    </div>
  )
}
