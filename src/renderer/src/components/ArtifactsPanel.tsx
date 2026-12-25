import { Empty } from './Empty'
import { Icon } from './Icon'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type { Artifact, Session } from '../../../shared/types'
import { isImagePath } from '../../../shared/file-kinds'

const api = window.clawhip

interface Props {
  session: Session | undefined
  // Pestañas Artifacts | Files del panel.
  switcher: ReactNode
  onCollapse(): void
  // Abre un .md o una imagen como pestaña en la columna central.
  onOpenDoc(path: string): void
}

const rtf = new Intl.RelativeTimeFormat('en-US', { numeric: 'auto' })
function ago(iso: string): string {
  const s = (Date.parse(iso) - Date.now()) / 1000
  const steps: [number, Intl.RelativeTimeFormatUnit][] = [
    [60, 'second'], [60, 'minute'], [24, 'hour'], [30, 'day'], [12, 'month'], [Infinity, 'year']
  ]
  let v = s
  for (const [k, unit] of steps) {
    if (Math.abs(v) < k) return rtf.format(Math.round(v), unit)
    v /= k
  }
  return ''
}

// Ruta del directorio relativa al cwd de la sesión si está adentro; si no, abreviada con ~.
function displayDir(path: string, cwd: string): string {
  const dir = path.slice(0, path.lastIndexOf('/')) || '/'
  if (dir === cwd) return '.'
  if (dir.startsWith(cwd + '/')) return dir.slice(cwd.length + 1)
  return dir.replace(/^\/home\/[^/]+/, '~')
}

const BADGE_COLORS: Record<string, string> = {
  pdf: '#e06c75', html: '#d19a66', htm: '#d19a66', md: '#61afef', docx: '#4f8cc9', xlsx: '#4fbf7f',
  pptx: '#d97757', csv: '#4fbf7f', png: '#c678dd', jpg: '#c678dd', jpeg: '#c678dd', svg: '#c678dd'
}

// Qué hizo Claude con el archivo, con los mismos colores que el panel Files.
function artifactTag(a: Artifact): { kind: 'created' | 'modified' | 'deleted' | 'cmd'; label: string } {
  if (!a.exists) return { kind: 'deleted', label: 'Deleted' }
  if (a.sources.includes('Write')) return { kind: 'created', label: 'New' }
  if (a.sources.some((x) => x === 'Edit' || x === 'MultiEdit' || x === 'NotebookEdit')) return { kind: 'modified', label: 'Edited' }
  if (a.sources.includes('SendUserFile')) return { kind: 'cmd', label: 'Sent' }
  return { kind: 'cmd', label: 'Cmd' }
}

// A file's type as a small tile: its extension on a tint of its color.
function TypeTile({ ext }: { ext: string }) {
  const color = BADGE_COLORS[ext.toLowerCase()] ?? '#8a8a94'
  return (
    <span className="type-tile" style={{ color, background: `color-mix(in srgb, ${color} 14%, transparent)`, boxShadow: `inset 0 0 0 1px color-mix(in srgb, ${color} 30%, transparent)` }}>
      {ext.slice(0, 4)}
    </span>
  )
}

export function ArtifactsPanel({ session, switcher, onCollapse, onOpenDoc }: Props) {
  const [artifacts, setArtifacts] = useState<Artifact[]>([])
  const [onlyDocs, setOnlyDocs] = useState(true)
  // Search: every word has to be in the file's name or its path (relative to the session's folder), in any case.
  const [query, setQuery] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [, setTick] = useState(0)

  useEffect(() => {
    setArtifacts([])
    setError(null)
    setQuery('')
    if (!session) return
    const id = session.id
    // Al seleccionar la sesión (o volver a la ventana) se pide la lista de nuevo para refrescar
    // qué archivos siguen existiendo.
    const load = () => api.listArtifacts(id).then(setArtifacts)
    load()
    const off = api.onArtifacts((sid, list) => sid === id && setArtifacts(list))
    window.addEventListener('focus', load)
    return () => {
      off()
      window.removeEventListener('focus', load)
    }
  }, [session?.id])

  // Refresca los "hace X min" cada 30 s.
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 30_000)
    return () => clearInterval(t)
  }, [])

  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const matches = (a: Artifact) => {
    const where = `${a.name} ${session ? displayDir(a.path, session.cwd) : a.path}`.toLowerCase()
    return words.every((w) => where.includes(w))
  }
  const visible = useMemo(
    () =>
      (onlyDocs ? artifacts.filter((a) => a.isDocument) : artifacts)
        .filter(matches)
        .sort((a, b) => Date.parse(b.lastAt) - Date.parse(a.lastAt)),
    [artifacts, onlyDocs, query, session?.cwd]
  )
  // Agrupados por el día del último cambio: Today, Yesterday, Earlier.
  const groups = useMemo(() => {
    const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
    const today = day(new Date())
    const out: { label: string; items: Artifact[] }[] = []
    for (const a of visible) {
      const d = day(new Date(a.lastAt))
      const label = d >= today ? 'Today' : d >= today - 86_400_000 ? 'Yesterday' : 'Earlier'
      const g = out[out.length - 1]
      if (g && g.label === label) g.items.push(a)
      else out.push({ label, items: [a] })
    }
    return out
  }, [visible])

  const open = async (a: Artifact) => {
    setError(null)
    // Markdown e imágenes: se abren como pestaña dentro de betools; el resto, con la app del sistema.
    if (/\.(md|markdown|mdx)$/i.test(a.path) || isImagePath(a.path)) return onOpenDoc(a.path)
    try {
      await api.openArtifact(a.path)
    } catch (e) {
      setError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e))
    }
  }

  return (
    <aside className="card artifacts">
      <header className="card-header">
        <span className="grip">⠿</span>
        {switcher}
        <span style={{ flex: 1 }} />
        <button className="icon-btn" title="Collapse panel" onClick={onCollapse}>
          <Icon name="right" />
        </button>
      </header>
      <div className="line-tabs artifact-tabs" role="tablist" aria-label="Which files">
        <button role="tab" aria-selected={onlyDocs} className={onlyDocs ? 'on' : ''} onClick={() => setOnlyDocs(true)}>
          Documents <span className="n">{artifacts.filter((a) => a.isDocument).length}</span>
        </button>
        <button role="tab" aria-selected={!onlyDocs} className={!onlyDocs ? 'on' : ''} onClick={() => setOnlyDocs(false)}>
          All <span className="n">{artifacts.length}</span>
        </button>
      </div>
      {artifacts.length > 0 && (
        <div className="artifact-search">
          <input
            className="files-search"
            placeholder={onlyDocs ? 'Search documents…' : 'Search files…'}
            aria-label={onlyDocs ? 'Search documents' : 'Search files'}
            value={query}
            spellCheck={false}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && query) {
                e.stopPropagation()
                setQuery('')
              }
              // Enter opens the first one that matches.
              if (e.key === 'Enter' && visible[0]?.exists) open(visible[0])
            }}
          />
        </div>
      )}
      <ul className="artifact-list">
        {groups.map((g) => (
          <li key={g.label} className="artifact-group">
            <div className="artifact-group-label">{g.label}</div>
            <ul>
              {g.items.map((a) => {
                const ext = a.ext.replace('.', '') || '—'
                const tag = artifactTag(a)
                return (
                  <li
                    key={a.path}
                    className={`artifact ${a.exists ? '' : 'missing'}`}
                    onClick={() => a.exists && open(a)}
                    title={`${a.path}\n${a.sources.join(' + ')}${a.sources.includes('Bash') ? ' (detected in a command)' : ''}${a.exists ? '' : '\nThe file no longer exists'}`}
                  >
                    <TypeTile ext={ext} />
                    <span className="artifact-name art-name">{a.name}</span>
                    {session && displayDir(a.path, session.cwd) !== '.' && <span className="art-dir">{displayDir(a.path, session.cwd)}</span>}
                    <span className="art-time">{ago(a.lastAt)}</span>
                    <span className={`art-dot chg-pill k-${tag.kind}`} title={tag.label} aria-label={tag.label} />
                        {/* Actions over the row (nothing moves): they used to take room and the row grew. */}
                    <div className="artifact-actions">
                      <button
                        className="icon-btn"
                        title="Show in folder"
                        disabled={!a.exists}
                        onClick={(e) => {
                          e.stopPropagation()
                          api.revealArtifact(a.path)
                        }}
                      >
                        <Icon name="external" />
                      </button>
                      <button
                        className="icon-btn"
                        title="Copy path"
                        onClick={(e) => {
                          e.stopPropagation()
                          api.writeClipboard(a.path)
                        }}
                      >
                        <Icon name="copy" />
                      </button>
                    </div>
                  </li>
                )
              })}
            </ul>
          </li>
        ))}
        {session && visible.length === 0 && (
          <li>
            {words.length > 0 ? (
              <Empty
                title="Nothing matches"
                action={
                  <button className="btn-sm" onClick={() => setQuery('')}>
                    Clear the search
                  </button>
                }
              >
                No {onlyDocs ? 'document' : 'file'} of this session has “{query.trim()}” in its name or folder.
              </Empty>
            ) : artifacts.length === 0 ? (
              <Empty title="No files yet">What Claude writes or edits in this session shows up here.</Empty>
            ) : (
              <Empty
                title="No documents"
                action={
                  <button className="btn-sm" onClick={() => setOnlyDocs(false)}>
                    Show all files ({artifacts.length})
                  </button>
                }
              >
                This session only touched code and other files.
              </Empty>
            )}
          </li>
        )}
      </ul>
      {error && (
        <div className="toast" onClick={() => setError(null)}>
          {error}
        </div>
      )}
    </aside>
  )
}
