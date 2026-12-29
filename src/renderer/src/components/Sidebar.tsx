import { treeFocus, treeKeyDown } from '../tree-keys'
import { Empty } from './Empty'
import { Icon } from './Icon'
import { useState, type DragEvent } from 'react'
import type { Folder, HandoffState, Session, SessionStatus } from '../../../shared/types'
import { basePathFor, NO_FOLDER_COLOR, sessionLabel, textOn, type Group } from '../grouping'
import { Kebab } from './Kebab'

interface Props {
  groups: Group[]
  // Every folder, also the ones not shown when one is expanded.
  folders: Folder[]
  selectedId: string | null
  status: Record<string, SessionStatus>
  // Subagents running, per session.
  agents?: Record<string, number>
  titles: Record<string, string | null>
  // Traspasos en curso desde cada sesión (en cola o escribiéndose).
  handoffs: Record<string, HandoffState>
  shortcutOf: (id: string) => number | null
  onSelect(id: string): void
  onNew(folder?: Folder): void
  onNewFolder(): void
  onEditFolder(folder: Folder): void
  onToggleFolder(folder: Folder): void
  onImport(): void
  onClose(id: string): void
  onSetTitle(id: string, title: string): void
  // Carpeta agrandada: el panel muestra solo esa carpeta.
  focused: Folder | null
  onFocus(folder: Folder | null): void
  onCollapse(): void
  onSettings(): void
  // Nuevo orden de las sesiones de una carpeta, o de las carpetas.
  onReorder?(kind: 'sessions' | 'folders', ids: string[]): void
  onMoveSession(id: string, folder: Folder): void
  onMoveFolder(folder: Folder, delta: -1 | 1): void
  onDeleteFolder(folder: Folder): void
  onFolderEnv(folder: Folder): void
  onFolderCommands(folder: Folder): void
}

export const STATUS_LABEL: Record<SessionStatus, string> = {
  stopped: 'Not started',
  idle: 'Waiting for a prompt',
  working: 'Working…',
  waiting: 'Needs your input',
  done: 'Done',
  exited: 'Process exited'
}

const short = (p: string) => p.replace(/^\/home\/[^/]+/, '~')

// Ruta de la sesión relativa a la carpeta (si es la raíz, no se muestra).
function relCwd(s: Session, folder: Folder | null): string | null {
  if (!folder) return short(s.cwd)
  const base = basePathFor(s.cwd, folder)
  // Si cae por un path adicional, se muestra la ruta completa para que se note.
  if (!base || base !== folder.path.replace(/\/+$/, '')) return short(s.cwd)
  return s.cwd === base ? null : s.cwd.slice(base.length + 1)
}

export function Sidebar(props: Props) {
  const { groups, selectedId, status, titles, shortcutOf, focused } = props
  const [editing, setEditing] = useState<string | null>(null)
  const [draft, setDraft] = useState('')

  // Arrastrar para ordenar: una sesión dentro de su carpeta (a otra se pasa con su menú) o una carpeta
  // entre las demás. `list` es la lista en la que se puede soltar.
  type Kind = 'sessions' | 'folders'
  const [drag, setDrag] = useState<{ kind: Kind; id: string; list: string } | null>(null)
  const [over, setOver] = useState<{ id: string; after: boolean } | null>(null)
  const endDrag = () => {
    setDrag(null)
    setOver(null)
  }
  const idsOf = (kind: Kind, list: string): string[] =>
    kind === 'folders'
      ? groups.flatMap((g) => (g.folder ? [g.folder.id] : []))
      : (groups.find((g) => (g.folder?.id ?? '') === list)?.sessions.map((s) => s.id) ?? [])
  const source = (kind: Kind, id: string, list: string) =>
    props.onReorder && !(kind === 'folders' && focused)
      ? {
          draggable: true,
          onDragStart: (e: DragEvent) => {
            e.stopPropagation()
            e.dataTransfer.effectAllowed = 'move'
            // Tipo propio: la caja de mensaje y la terminal no lo toman como texto o archivo.
            e.dataTransfer.setData('application/x-betools-item', id)
            setDrag({ kind, id, list })
          },
          onDragEnd: endDrag
        }
      : {}
  const target = (kind: Kind, id: string, list: string) => ({
    onDragOver: (e: DragEvent) => {
      if (!drag || drag.kind !== kind || drag.list !== list) return
      e.preventDefault()
      e.stopPropagation()
      e.dataTransfer.dropEffect = 'move'
      const r = e.currentTarget.getBoundingClientRect()
      const after = e.clientY > r.top + r.height / 2
      if (over?.id !== id || over.after !== after) setOver({ id, after })
    },
    onDrop: (e: DragEvent) => {
      if (!drag || drag.kind !== kind || drag.list !== list) return
      e.preventDefault()
      e.stopPropagation()
      const r = e.currentTarget.getBoundingClientRect()
      const before = idsOf(kind, list)
      const ids = before.filter((x) => x !== drag.id)
      if (id !== drag.id) {
        ids.splice(ids.indexOf(id) + (e.clientY > r.top + r.height / 2 ? 1 : 0), 0, drag.id)
        if (ids.join() !== before.join()) props.onReorder?.(kind, ids)
      }
      endDrag()
    }
  })
  const dropClass = (kind: Kind, id: string | undefined) =>
    !drag || drag.kind !== kind || !id ? '' : drag.id === id ? 'drag-source' : over?.id === id ? (over.after ? 'drop-after' : 'drop-before') : ''

  // Tab lands on the selected session; if it is not in view, on the first folder.
  const hasSelected = groups.some((g) => (focused || !g.folder?.collapsed) && g.sessions.some((s) => s.id === selectedId))
  const folderCount = groups.filter((g) => g.folder).length

  const commit = (id: string) => {
    props.onSetTitle(id, draft)
    setEditing(null)
  }

  return (
    <aside className="card sidebar" style={focused ? { ['--fc' as string]: focused.color } : undefined}>
      {focused ? (
        <header className="card-header focus-header">
          <button className="btn-sm back" onClick={() => props.onFocus(null)} title="Show all folders">
            ← All
          </button>
          <span style={{ flex: 1 }} />
          <button className="icon-btn" title="Edit folder" onClick={() => props.onEditFolder(focused)}>
            <Icon name="edit" />
          </button>
          <button className="icon-btn" title="Collapse panel" onClick={props.onCollapse}>
            <Icon name="left" />
          </button>
          <div className="focus-title">
            <span className="folder-dot big" />
            <h2>{focused.name}</h2>
          </div>
          <span className="focus-path">{short(focused.path)}</span>
          <button className="primary focus-new" onClick={() => props.onNew(focused)}>
            <span className="plus">+</span> New session in {focused.name}
          </button>
        </header>
      ) : (
        <header className="card-header">
          <span className="grip">⠿</span>
          <h2>Sessions</h2>
          <span style={{ flex: 1 }} />
          <button className="btn-sm ghost" onClick={() => props.onNew()} title="New session outside a folder (Ctrl+Shift+N)">
            New session
          </button>
          <button className="icon-btn" title="Settings" aria-label="Settings" onClick={props.onSettings}>
            <Icon name="settings" />
          </button>
          <button className="icon-btn" title="Collapse panel" onClick={props.onCollapse}>
            <Icon name="left" />
          </button>
        </header>
      )}

      <div className={`groups ${drag ? 'dragging' : ''}`} role="tree" aria-label="Sessions" onKeyDown={treeKeyDown} onFocus={treeFocus}>
        {groups.map(({ folder, sessions }, gi) => {
          const color = folder?.color ?? NO_FOLDER_COLOR
          const collapsed = !focused && !!folder?.collapsed
          const attention = sessions.filter((s) => status[s.id] === 'waiting').length
          return (
            <section
              key={folder?.id ?? 'none'}
              className={`group ${dropClass('folders', folder?.id)}`}
              style={{ ['--fc' as string]: color }}
              {...(folder ? target('folders', folder.id, 'folders') : {})}
            >
              {!focused && <div
                className="group-header"
                role="treeitem"
                aria-level={1}
                aria-label={`${folder?.name ?? 'No folder'}, ${sessions.length} ${sessions.length === 1 ? 'session' : 'sessions'}`}
                aria-expanded={folder ? !collapsed : undefined}
                tabIndex={!hasSelected && gi === 0 ? 0 : -1}
                {...(folder ? source('folders', folder.id, 'folders') : {})} onClick={() => folder && props.onToggleFolder(folder)} title={folder ? `${folder.name}\n${folder.path}` : undefined}>
                <span className="caret">{folder && <Icon name="chevron" className={collapsed ? '' : 'open'} />}</span>
                <span className="folder-dot" />
                <span className="group-name">{folder?.name ?? 'No folder'}</span>
                <span className="group-count">{sessions.length}</span>
                {collapsed && attention > 0 && <span className="group-alert">{attention}!</span>}
                <span style={{ flex: 1 }} />
                {folder && (
                  <div className="folder-actions" onClick={(e) => e.stopPropagation()}>
                    <button className="icon-btn" title={`New session in ${folder.name}`} onClick={() => props.onNew(folder)}>
                      <Icon name="plus" />
                    </button>
                    <Kebab
                      title="Folder actions"
                      items={[
                        { label: 'New session', onClick: () => props.onNew(folder) },
                        { label: 'Expand (show only this folder)', onClick: () => props.onFocus(folder) },
                        { label: 'Edit name, color and paths…', onClick: () => props.onEditFolder(folder) },
                        { label: 'Environment variables…', onClick: () => props.onFolderEnv(folder) },
                        { label: 'Commands…', onClick: () => props.onFolderCommands(folder) },
                        ...(gi > 0 ? [{ label: 'Move up', onClick: () => props.onMoveFolder(folder, -1) }] : []),
                        ...(gi < folderCount - 1 ? [{ label: 'Move down', onClick: () => props.onMoveFolder(folder, 1) }] : []),
                        { label: 'Delete folder', onClick: () => props.onDeleteFolder(folder), danger: true }
                      ]}
                    />
                  </div>
                )}
              </div>}

              {!collapsed && (
                <ul className="session-list">
                  {sessions.map((s) => {
                    const st = status[s.id] ?? 'stopped'
                    const ag = props.agents?.[s.id] ?? 0
                    // Claude ended its turn but waits for subagents: it is not free, it shows as working.
                    const shown = ag > 0 && (st === 'idle' || st === 'done') ? 'working' : st
                    const agLabel = `${ag} subagent${ag === 1 ? '' : 's'} running`
                    const { ticket, tickets, summary, fallback } = sessionLabel(titles[s.id], s.name)
                    const sub = relCwd(s, folder)
                    const n = shortcutOf(s.id)
                    const ho = props.handoffs[s.id]
                    return (
                      <li
                        key={s.id}
                        role="treeitem"
                        aria-level={2}
                        aria-selected={s.id === selectedId}
                        aria-label={[...tickets, summary ?? s.name, STATUS_LABEL[st], ...(ag > 0 ? [agLabel] : [])].join(', ')}
                        tabIndex={s.id === selectedId ? 0 : -1}
                        onKeyDown={(e) => {
                          if (e.key !== 'F2' || e.target !== e.currentTarget) return
                          setEditing(s.id)
                          setDraft(titles[s.id] ?? '')
                        }}
                        className={`session ${s.id === selectedId ? 'selected' : ''} ${dropClass('sessions', s.id)}`}
                        {...(editing === s.id ? {} : source('sessions', s.id, folder?.id ?? ''))}
                        {...target('sessions', s.id, folder?.id ?? '')}
                        onClick={() => props.onSelect(s.id)}
                        onDoubleClick={() => {
                          setEditing(s.id)
                          setDraft(titles[s.id] ?? '')
                        }}
                        title={`${[...tickets, summary ?? s.name].join(' ')}\n${s.cwd}\n${STATUS_LABEL[st]}${ag > 0 ? `\n${agLabel}` : ''}${n !== null ? `\nCtrl+${n} to open` : ''}\nDouble-click (or F2) to edit ticket and summary`}
                      >
                        <span className={`dot ${shown}`}>{st === 'waiting' ? '!' : ''}</span>
                        <div className="session-body">
                          {(ticket || ho || ag > 0 || st === 'working' || st === 'waiting' || st === 'done') && (
                            <div className="session-top">
                              {tickets.map((k) => (
                                <span key={k} className="ticket">
                                  {k}
                                </span>
                              ))}
                              {(st === 'working' || st === 'waiting' || (st === 'done' && ag === 0)) && (
                                <span className={`status ${st}`}>{STATUS_LABEL[st]}</span>
                              )}
                              {ag > 0 && <span className="status working subagents">{agLabel}</span>}
                              {ho && (
                                <span className={`status handoff ${ho.error ? 'error' : ho.state}`} title={`Handoff: ${ho.focus}`}>
                                  {ho.error ? 'Handoff failed' : ho.state === 'queued' ? 'Handoff queued' : 'Writing handoff'}
                                </span>
                              )}
                            </div>
                          )}
                        {editing === s.id ? (
                          <input
                            autoFocus
                            value={draft}
                            placeholder="OPS-123 task summary  ·  OPS-123 OPS-130 summary"
                            onChange={(e) => setDraft(e.target.value)}
                            onBlur={() => commit(s.id)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') commit(s.id)
                              if (e.key === 'Escape') setEditing(null)
                            }}
                            onClick={(e) => e.stopPropagation()}
                          />
                        ) : (
                          <p className={`summary ${fallback ? 'no-title' : ''}`} title={fallback ? 'No title from Warp or Claude: showing the name it was imported with' : undefined}>
                            {summary ?? s.name}
                          </p>
                        )}
                          {sub && <span className="session-cwd">{sub}</span>}
                        </div>
                        <div className="session-side">
                          {props.folders.some((f) => f.id !== folder?.id) && (
                            <div className="session-menu" onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
                              <Kebab
                                title="Session actions"
                                items={[
                                  { label: 'Move to folder', heading: true, onClick: () => {} },
                                  ...props.folders
                                    .filter((f) => f.id !== folder?.id)
                                    .map((f) => ({ label: f.name, onClick: () => props.onMoveSession(s.id, f) }))
                                ]}
                              />
                            </div>
                          )}
                          <button
                            className="icon-btn close"
                            title="Close session"
                            onClick={(e) => {
                              e.stopPropagation()
                              props.onClose(s.id)
                            }}
                          >
                            <Icon name="close" />
                          </button>
                        </div>
                      </li>
                    )
                  })}
                  {folder && sessions.length === 0 && (
                    <li>
                      <Empty
                        title="No sessions yet"
                        action={
                          <button className="btn-sm" onClick={() => props.onNew(folder)}>
                            <Icon name="plus" /> New session
                          </button>
                        }
                      />
                    </li>
                  )}
                </ul>
              )}
            </section>
          )
        })}
        {groups.length === 0 && (
          <Empty
            title="No sessions yet"
            action={
              <div className="empty-actions">
                <button className="btn-sm" onClick={props.onNewFolder}>
                  <Icon name="plus" /> New folder
                </button>
                <button className="btn-sm" onClick={props.onImport}>
                  Import session
                </button>
              </div>
            }
          >
            Create a folder for each client or project, or bring in a session you started elsewhere.
          </Empty>
        )}
      </div>
    </aside>
  )
}
