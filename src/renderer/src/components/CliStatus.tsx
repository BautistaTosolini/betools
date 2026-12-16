import { useEffect, useState } from 'react'
import type { UpdateNotice } from '../term-registry'

const api = window.clawhip

// Sessions whose update notice was answered (restart asked, or "Later"); kept while the app is open, because the
// conversation view is mounted again every time the session is selected. A restart clears it.
const answered = new Set<string>()

const COPY: Record<UpdateNotice['kind'], string> = {
  ready: 'Claude Code was updated',
  available: 'There is a new version of Claude Code',
  failed: 'Claude Code could not update itself'
}

// The CLI's update notice, as a strip above the message box.
export function UpdateBar({ id, notice, busy }: { id: string; notice: UpdateNotice | null; busy: boolean }) {
  const [hidden, setHidden] = useState(() => answered.has(id))
  useEffect(
    () =>
      api.onReset((reset) => {
        if (reset !== id) return
        answered.delete(id)
        setHidden(false)
      }),
    [id]
  )
  if (!notice || hidden) return null
  const hide = () => {
    answered.add(id)
    setHidden(true)
  }
  const ready = notice.kind === 'ready'
  return (
    <div className={`update-bar ${notice.kind}`} role="status">
      <svg className="tb-icon" viewBox="0 0 16 16" aria-hidden="true">
        {notice.kind === 'failed' ? <path d="M8 2.5l6 10.5H2zM8 6.5v3M8 11.3v.1" /> : <path d="M8 2.5v7M5 6.8L8 9.8l3-3M3 13h10" />}
      </svg>
      <span className="update-title">{COPY[notice.kind]}</span>
      <span className="update-note" title={notice.text}>
        {ready ? 'Restart this session to use it. The conversation continues.' : notice.text}
      </span>
      <button className="btn-sm ghost" onClick={hide}>
        {ready ? 'Later' : 'Dismiss'}
      </button>
      {ready && (
        <button
          className="btn-sm"
          title={busy ? 'Claude is busy: the session restarts when it finishes' : 'Restart this session and resume the conversation'}
          onClick={() => {
            hide()
            void (api.restartWhenIdle ?? api.restartSession)(id)
          }}
        >
          {busy ? 'Restart when done' : 'Restart'}
        </button>
      )}
    </div>
  )
}

const TASK = /^(\s*)(?:⎿\s+)?([☐☒✔✓◻◼□■])\s+(.*)$/

// What the CLI draws live above its prompt (task list, subagents, background work), as rows instead of a copy of the
// terminal.
export function LiveLines({ lines }: { lines: string[] }) {
  return (
    <div className="live-pane">
      {lines.map((l, i) => {
        const m = TASK.exec(l)
        if (!m) return <div key={i} className="live-line">{l.replace(/^(\s*)⎿ ?/, '$1  ') || ' '}</div>
        const state = /[☒✔✓]/.test(m[2]) ? 'done' : /[◼■]/.test(m[2]) ? 'now' : 'todo'
        return (
          <div key={i} className={`live-task ${state}`}>
            <span className="live-mark" aria-label={state === 'done' ? 'Done' : state === 'now' ? 'In progress' : 'Pending'} role="img" />
            <span>{m[3]}</span>
          </div>
        )
      })}
    </div>
  )
}
