import { useState } from 'react'
import type { DocComment } from '../doc-comments'

const lines = (c: { from: number; to: number }) => (c.from === c.to ? `Line ${c.from}` : `Lines ${c.from}–${c.to}`)
const when = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })

// Keys typed in a comment stay in it: Esc closes the box and must not reach Claude, Ctrl+Enter saves.
function boxKeys(e: React.KeyboardEvent, onCancel: () => void, onSave: () => void) {
  e.stopPropagation()
  if (e.key === 'Escape') {
    e.preventDefault()
    onCancel()
  } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
    e.preventDefault()
    onSave()
  }
}

// Box to write a comment on the selected text, shown under the selection.
export function CommentBox({
  quote,
  at,
  blocker,
  onAdd,
  onCancel
}: {
  quote: string
  at: { top: number; left: number }
  blocker: string | null
  onAdd(text: string, now: boolean): void
  onCancel(): void
}) {
  const [text, setText] = useState('')
  const ok = text.trim().length > 0
  return (
    <div className="doc-comment-box" style={{ top: at.top, left: at.left }} role="dialog" aria-label="Comment on the selection">
      <div className="doc-comment-quote">{quote}</div>
      <textarea
        autoFocus
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => boxKeys(e, onCancel, () => ok && onAdd(text, false))}
        placeholder="A correction, a question… (Ctrl+Enter adds it)"
        rows={3}
        aria-label="Comment"
      />
      <div className="actions">
        <button className="btn-sm" onClick={onCancel}>
          Cancel
        </button>
        <span style={{ flex: 1 }} />
        <button className="btn-sm" disabled={!ok || !!blocker} title={blocker ?? 'Send only this comment to the session now'} onClick={() => onAdd(text, true)}>
          Send now
        </button>
        <button className="btn-sm primary" disabled={!ok} onClick={() => onAdd(text, false)} title="Add it to the comments to send (Ctrl+Enter)">
          Comment
        </button>
      </div>
    </div>
  )
}

interface PanelProps {
  comments: DocComment[]
  missing: ReadonlySet<string>
  active: string | null
  blocker: string | null
  note: string | null
  onFocus(id: string): void
  onEdit(id: string, text: string): void
  onDelete(id: string): void
  onSend(ids: string[]): void
  onClearSent(): void
  onGoToSession(): void
  onClose(): void
}

// Comments of the document: the ones to send first, then the ones already sent.
export function CommentsPanel(p: PanelProps) {
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null)
  const open = p.comments.filter((c) => !c.sentAt)
  const sent = p.comments.filter((c) => c.sentAt)

  const item = (c: DocComment) => (
    <li
      key={c.id}
      className={`doc-comment ${p.active === c.id ? 'active' : ''} ${c.sentAt ? 'sent' : ''}`}
      onClick={() => p.onFocus(c.id)}
      data-testid="doc-comment"
    >
      <div className="doc-comment-meta">
        <span>{lines(c)}</span>
        {p.missing.has(c.id) && <span className="warn" title="The quoted text is no longer in the file">text changed</span>}
        {c.sentAt && <span className="muted">sent {when(c.sentAt)}</span>}
      </div>
      <div className="doc-comment-quote">{c.quote}</div>
      {editing?.id === c.id ? (
        <textarea
          autoFocus
          value={editing.text}
          rows={3}
          onClick={(e) => e.stopPropagation()}
          onChange={(e) => setEditing({ id: c.id, text: e.target.value })}
          onKeyDown={(e) =>
            boxKeys(
              e,
              () => setEditing(null),
              () => {
                if (editing.text.trim()) p.onEdit(c.id, editing.text)
                setEditing(null)
              }
            )
          }
          onBlur={() => {
            if (editing.text.trim()) p.onEdit(c.id, editing.text)
            setEditing(null)
          }}
          aria-label="Edit the comment"
        />
      ) : (
        <div className="doc-comment-text">{c.text}</div>
      )}
      <div className="doc-comment-actions" onClick={(e) => e.stopPropagation()}>
        {!c.sentAt && (
          <>
            <button className="btn-sm ghost" onClick={() => setEditing({ id: c.id, text: c.text })}>
              Edit
            </button>
            <button className="btn-sm ghost" disabled={!!p.blocker} title={p.blocker ?? 'Send only this comment now'} onClick={() => p.onSend([c.id])}>
              Send
            </button>
          </>
        )}
        <button className="btn-sm ghost" onClick={() => p.onDelete(c.id)}>
          {c.sentAt ? 'Remove' : 'Delete'}
        </button>
      </div>
    </li>
  )

  return (
    <aside className="doc-comments" aria-label="Comments">
      <div className="doc-comments-head">
        <strong>Comments</strong>
        <span style={{ flex: 1 }} />
        <button className="btn-sm ghost" onClick={p.onClose} title="Hide the comments">
          ×
        </button>
      </div>
      {p.comments.length === 0 && <p className="muted small doc-comments-empty">Select text in the document and click Comment.</p>}
      <ul className="doc-comments-list">{open.map(item)}</ul>
      {open.length > 0 && (
        <div className="doc-comments-send">
          <button className="primary" disabled={!!p.blocker} title={p.blocker ?? undefined} onClick={() => p.onSend(open.map((c) => c.id))}>
            Send {open.length} {open.length === 1 ? 'comment' : 'comments'} to the session
          </button>
          {p.blocker && <p className="muted small">{p.blocker}</p>}
        </div>
      )}
      {p.note && (
        <p className="ok small doc-comments-note">
          {p.note}{' '}
          <button className="btn-sm ghost" onClick={p.onGoToSession}>
            See the reply
          </button>
        </p>
      )}
      {sent.length > 0 && (
        <>
          <div className="doc-comments-head sub">
            <span className="muted small">Sent</span>
            <span style={{ flex: 1 }} />
            <button className="btn-sm ghost" onClick={p.onClearSent}>
              Clear
            </button>
          </div>
          <ul className="doc-comments-list">{sent.map(item)}</ul>
        </>
      )}
    </aside>
  )
}
