import { ask } from './ConfirmDialog'
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Markdown } from './Markdown'
import { DocToc } from './DocToc'
import { scrollSourceTo, scrollViewTo, sourceAnchor, viewAnchor } from '../doc-anchor'
import { applyShortcut, shortcutFor } from '../md-shortcuts'
import { FindBar } from './FindBar'
import { useFindKey } from '../find-key'
import { useZoom } from '../zoom'
import { setDirty } from '../editor-dirty'
import { CommentBox, CommentsPanel } from './DocComments'
import { sendPrompt } from '../send-prompt'
import {
  clearComments,
  formatComments,
  loadComments,
  locateQuote,
  narrowLines,
  paintComments,
  rangeLines,
  saveComments,
  sendBlocker,
  stripText,
  type DocComment
} from '../doc-comments'
import type { SessionStatus } from '../../../shared/types'

const api = window.clawhip

const errMsg = (e: unknown) =>
  e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e)

const short = (p: string) => p.replace(/^\/home\/[^/]+/, '~')

// Ruta absoluta de un link relativo dentro del documento (sin query ni ancla).
function resolveLink(href: string, docPath: string): string | null {
  if (!href || href.startsWith('#') || /^[a-z]+:/i.test(href)) return null
  try {
    const base = 'file://' + docPath.slice(0, docPath.lastIndexOf('/') + 1)
    return decodeURIComponent(new URL(href, base).pathname)
  } catch {
    return null
  }
}

// Edición: si el backend la ofrece (window.clawhip.writeDoc). La versión web no la tiene y queda de solo lectura.
const CAN_EDIT = typeof api.writeDoc === 'function'

// Borrador en edición de cada archivo. Vive fuera del componente: al cambiar de sesión las pestañas se desmontan
// y lo escrito sin guardar no se pierde. base = mtime de la versión sobre la que se edita (null = pisar al guardar).
interface Draft {
  text: string
  base: number | null
}
const drafts = new Map<string, Draft>()
// Se cierra la pestaña (ya confirmado si había cambios): el borrador se descarta.
export const dropDraft = (path: string): void => void drafts.delete(path)

// Dónde estabas leyendo cada archivo (vista y fuente). La pestaña se desmonta al cambiar de sesión o de pestaña y,
// al volver, el documento abría arriba de todo.
// ratio: hasta dónde leíste en proporción, para trasladarlo entre la vista, el editor visual y el de fuente, que
// tienen altos distintos.
// anchor: texto del bloque que estaba arriba (doc-anchor), para caer en el mismo lugar con precisión.
const scrolls = new Map<string, { view: number; ratio: number; source: number; anchor?: string | null }>()
const savedScroll = (path: string) => scrolls.get(path) ?? { view: 0, ratio: 0, source: 0 }
const maxScroll = (el: HTMLElement) => el.scrollHeight - el.clientHeight

// Editor visual (TipTap): se carga recién al editar en modo Visual.
const FORMAT_KEYS = 'Ctrl+B bold · Ctrl+I italic · Ctrl+E code · Ctrl+Shift+X strikethrough · Ctrl+K link · Ctrl+S save'

const RichEditor = lazy(() => import('./RichEditor'))

// Modo de edición: Visual (sobre lo renderizado, como Notion) o Source (fuente + vista previa). Se recuerda.
type Mode = 'visual' | 'source'
const MODE_KEY = 'docEditMode'
function savedMode(): Mode {
  try {
    return localStorage.getItem(MODE_KEY) === 'source' ? 'source' : 'visual'
  } catch {
    return 'visual'
  }
}

// Visor de un .md abierto como pestaña. Se actualiza solo cuando el archivo cambia. Se puede editar con la vista
// previa al lado; al guardar no se pisa un cambio hecho en disco mientras tanto (p. ej. Claude).
interface DocViewProps {
  path: string
  cwd: string
  visible: boolean
  onOpenDoc(path: string): void
  // The session the document is open in: comments are sent to it.
  sessionId?: string
  status?: SessionStatus
  onGoToSession?(): void
}

export function DocView({ path, cwd, visible, onOpenDoc, sessionId, status, onGoToSession }: DocViewProps) {
  const [text, setText] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [updated, setUpdated] = useState<number | null>(null)
  const [draft, setDraftState] = useState<Draft | null>(() => drafts.get(path) ?? null)
  // El archivo cambió en disco mientras había cambios sin guardar.
  const [conflict, setConflict] = useState(false)
  const [saving, setSaving] = useState(false)
  const [mode, setModeState] = useState<Mode>(savedMode)
  // Por qué este archivo no se puede editar en modo Visual (se edita como fuente).
  const [noVisual, setNoVisual] = useState<string | null>(null)
  // Cambia cuando el borrador se reemplaza desde afuera (disco, cambio de modo): el editor visual se recarga.
  const [reload, setReload] = useState(0)
  const zoom = useZoom('chat')
  const editorRef = useRef<HTMLTextAreaElement>(null)
  const previewRef = useRef<HTMLDivElement>(null)
  const mirrorRef = useRef<HTMLDivElement>(null)
  // Buscador (Ctrl+F): número de veces que se pidió (vuelve a enfocar la barra si ya estaba abierta); 0 = cerrado.
  const [find, setFind] = useState(0)
  const findQuery = useRef('')
  // Comments on selections (reading mode only).
  const [comments, setCommentsState] = useState<DocComment[]>(() => loadComments(path))
  const [missing, setMissing] = useState<ReadonlySet<string>>(new Set())
  const [pending, setPending] = useState<{ quote: string; from: number; to: number; range: Range; at: { top: number; left: number }; box: boolean } | null>(null)
  const [panel, setPanel] = useState(() => loadComments(path).some((c) => !c.sentAt))
  const [activeComment, setActiveComment] = useState<string | null>(null)
  const [sentNote, setSentNote] = useState<string | null>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const setComments = (list: DocComment[]) => {
    saveComments(path, list)
    setCommentsState(list)
  }
  useFindKey(visible, () => setFind((n) => n + 1))
  // El resaltado es de toda la ventana: al cambiar de pestaña se cierra.
  useEffect(() => {
    if (!visible) setFind(0)
  }, [visible])
  // Aplica lo último escrito en el editor visual antes de guardar, cambiar de modo o salir.
  const flushRich = useRef<(() => void) | null>(null)
  const textRef = useRef<string | null>(null)
  textRef.current = text
  const draftRef = useRef(draft)
  draftRef.current = draft

  const setDraft = (d: Draft | null) => {
    if (d) drafts.set(path, d)
    else drafts.delete(path)
    draftRef.current = d
    setDraftState(d)
  }
  const dirty = !!draft && draft.text !== text
  // La marca ● de la pestaña y la confirmación al cerrar usan el mismo registro que el editor de código.
  useEffect(() => {
    setDirty(path, dirty)
  }, [path, dirty])

  useEffect(() => {
    let alive = true
    api.readDoc(path).then(
      (d) => alive && (setText(d.text), setUpdated(d.mtime)),
      (e) => alive && setError(errMsg(e))
    )
    api.watchDoc(path)
    const off = api.onDocChanged((p, d) => {
      if (p !== path) return
      if (d) {
        // Lo último escrito en el editor visual cuenta antes de decidir si hay conflicto.
        flushRich.current?.()
        const cur = draftRef.current
        if (cur) {
          const known = textRef.current
          if (d.text === cur.text) {
            // El disco quedó igual que el borrador (p. ej. el eco de un guardado propio): solo cambia la base.
            setDraft({ text: cur.text, base: d.mtime })
          } else if (d.text !== known) {
            // Cambio real en disco. Sin cambios propios, el borrador lo sigue; con cambios, se avisa.
            if (cur.text === known) {
              setDraft({ text: d.text, base: d.mtime })
              // El archivo nuevo se vuelve a revisar para el modo Visual (antes pudo estar a medio escribir).
              setNoVisual(null)
              setReload((n) => n + 1)
            } else if (cur.base !== null) setConflict(true)
          }
        }
        setText(d.text)
        setUpdated(d.mtime)
        setError(null)
      } else setError('The file was deleted or can no longer be read.')
    })
    return () => {
      alive = false
      off()
      api.unwatchDoc(path)
    }
  }, [path])

  const effective: Mode = noVisual ? 'source' : mode

  // Ancla de lectura en el momento del cambio (Edit, Done, Visual/Source): así el modo nuevo abre en el mismo lugar
  // aunque el último scroll haya sido recién.
  const captureAnchor = () => {
    const ed = editorRef.current
    const pv = previewRef.current
    const anchor = ed ? sourceAnchor(ed) : pv ? viewAnchor(pv) : null
    if (anchor) scrolls.set(path, { ...savedScroll(path), anchor })
  }

  const startEdit = () => {
    if (text === null) return
    captureAnchor()
    setDraft({ text, base: updated })
    setConflict(false)
    setNoVisual(null)
    setReload((n) => n + 1)
    if (effective === 'source') requestAnimationFrame(() => editorRef.current?.focus())
  }

  const setMode = (m: Mode) => {
    flushRich.current?.()
    captureAnchor()
    setModeState(m)
    try {
      localStorage.setItem(MODE_KEY, m)
    } catch {
      /* solo es una preferencia */
    }
    // El borrador es el mismo en los dos modos; el editor visual se recarga con él y vuelve a revisar si puede
    // editarlo (un "no se puede" viejo no queda pegado a la pestaña).
    if (m === 'visual') setNoVisual(null)
    setReload((n) => n + 1)
    if (m === 'source') requestAnimationFrame(() => editorRef.current?.focus())
  }

  const save = async () => {
    flushRich.current?.()
    const d = draftRef.current
    if (!d || !api.writeDoc || saving) return
    setSaving(true)
    try {
      const r = await api.writeDoc(path, d.text, d.base)
      setText(r.text)
      setUpdated(r.mtime)
      setError(null)
      setConflict(false)
      // Lo escrito mientras se guardaba queda como cambio pendiente sobre la versión nueva.
      setDraft({ text: draftRef.current?.text ?? r.text, base: r.mtime })
    } catch (e) {
      const m = errMsg(e)
      if (m.startsWith('CONFLICT:')) setConflict(true)
      else setError(m)
    } finally {
      setSaving(false)
    }
  }

  const done = async () => {
    flushRich.current?.()
    const d = draftRef.current
    const dirty = !!d && d.text !== textRef.current
    if (dirty && !(await ask('Discard the unsaved changes to this file?', { ok: 'Discard', danger: true }))) return
    captureAnchor()
    setDraft(null)
    setConflict(false)
  }

  // Conflicto: quedarse con la versión del disco (se pierde lo propio) o con la propia (el próximo guardado pisa).
  const takeDisk = () => {
    if (text !== null) setDraft({ text, base: updated })
    setConflict(false)
    setReload((n) => n + 1)
  }
  const keepMine = () => {
    const d = draftRef.current
    if (d) setDraft({ text: d.text, base: null })
    setConflict(false)
  }

  // Ctrl+S guarda, en los dos modos.
  const onSaveKey = (e: React.KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 's') {
      e.preventDefault()
      void save()
    }
  }

  // Tab inserta dos espacios en vez de sacar el foco del editor de fuente.
  const onEditorKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // Formato (Ctrl+B, Ctrl+I, Ctrl+E, Ctrl+Shift+X, Ctrl+K): como un texto escrito, así Ctrl+Z lo deshace.
    const kind = shortcutFor(e)
    if (kind) {
      const el = e.currentTarget
      const edit = applyShortcut(kind, el.value, el.selectionStart, el.selectionEnd)
      if (!edit) return
      e.preventDefault()
      el.setSelectionRange(edit.from, edit.to)
      if (!document.execCommand('insertText', false, edit.insert)) {
        const next = el.value.slice(0, edit.from) + edit.insert + el.value.slice(edit.to)
        setDraft({ text: next, base: draftRef.current?.base ?? null })
      }
      // Ya (para el próximo atajo) y después del render de React, por si movió el cursor.
      el.setSelectionRange(edit.selStart, edit.selEnd)
      requestAnimationFrame(() => el.setSelectionRange(edit.selStart, edit.selEnd))
      return
    }
    if (e.key === 'Tab' && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
      e.preventDefault()
      const el = e.currentTarget
      const { selectionStart: a, selectionEnd: b, value } = el
      const next = value.slice(0, a) + '  ' + value.slice(b)
      setDraft({ text: next, base: draftRef.current?.base ?? null })
      requestAnimationFrame(() => el.setSelectionRange(a + 2, a + 2))
    }
  }

  // Al volver a la pestaña (o cuando termina de cargar), vuelve a donde estabas. El alto puede crecer un poco
  // después (vistas previas, imágenes): mientras no muevas el scroll, se repite cuando cambia el alto.
  const loaded = text !== null
  const editing = !!draft
  // Al volver a la pestaña la vista es igual que antes y se vuelve al mismo punto; al entrar o salir de la edición,
  // o al cambiar de modo, el alto cambia y se traslada la proporción (si no, Edit llevaba arriba de todo).
  const shown = useRef(false)
  const anchorTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useLayoutEffect(() => {
    if (!visible) shown.current = false
  }, [visible])
  useLayoutEffect(() => {
    const pv = previewRef.current
    if (!visible || !loaded || !pv) return
    const back = !shown.current
    shown.current = true
    const want = savedScroll(path)
    const ed = editorRef.current
    const apply = () => {
      if (ed) {
        if (back && want.source) ed.scrollTop = want.source
        else if (!(want.anchor && scrollSourceTo(ed, want.anchor))) ed.scrollTop = want.ratio * maxScroll(ed)
        return // la vista previa sigue al editor (syncScroll)
      }
      if (back) pv.scrollTop = want.view
      else if (!(want.anchor && scrollViewTo(pv, want.anchor))) pv.scrollTop = want.ratio * maxScroll(pv)
    }
    apply()
    let active = true
    const stop = () => {
      active = false
    }
    const ro = new ResizeObserver(() => active && apply())
    const content = pv.firstElementChild
    if (content) ro.observe(content)
    const events = ['wheel', 'keydown', 'mousedown', 'touchstart'] as const
    events.forEach((ev) => window.addEventListener(ev, stop, { capture: true, once: true }))
    const t = setTimeout(stop, 3000)
    return () => {
      stop()
      ro.disconnect()
      clearTimeout(t)
      events.forEach((ev) => window.removeEventListener(ev, stop, { capture: true }))
    }
  }, [visible, loaded, editing, effective, path])

  const saveView = () => {
    const pv = previewRef.current
    if (!pv || !loaded) return
    // Con el editor de fuente abierto, la vista previa solo lo sigue: lo que cuenta es el editor.
    if (editorRef.current) return
    const max = maxScroll(pv)
    scrolls.set(path, { ...savedScroll(path), view: pv.scrollTop, ratio: max > 0 ? pv.scrollTop / max : 0 })
    clearTimeout(anchorTimer.current)
    anchorTimer.current = setTimeout(() => {
      const anchor = previewRef.current && viewAnchor(previewRef.current)
      scrolls.set(path, { ...savedScroll(path), anchor })
    }, 120)
  }

  // La vista previa sigue el scroll del editor, en proporción.
  const syncScroll = () => {
    const ed = editorRef.current
    const pv = previewRef.current
    if (!ed || !pv) return
    const max = ed.scrollHeight - ed.clientHeight
    scrolls.set(path, { ...savedScroll(path), source: ed.scrollTop, ratio: max > 0 ? ed.scrollTop / max : 0 })
    clearTimeout(anchorTimer.current)
    anchorTimer.current = setTimeout(() => {
      const anchor = editorRef.current && sourceAnchor(editorRef.current)
      scrolls.set(path, { ...savedScroll(path), anchor })
    }, 120)
    pv.scrollTop = max > 0 ? (ed.scrollTop / max) * (pv.scrollHeight - pv.clientHeight) : 0
  }

  // Paints the comments on the rendered document and notes which ones lost their text. Runs after the Markdown is
  // rendered (child layout effects run first).
  useLayoutEffect(() => {
    const root = previewRef.current?.querySelector<HTMLElement>('article .md')
    if (!visible || draft || !root) return clearComments()
    const open: Range[] = []
    const sent: Range[] = []
    const active: Range[] = []
    const gone = new Set<string>()
    for (const c of comments) {
      const r = locateQuote(root, c.quote, c.from)
      if (!r) {
        gone.add(c.id)
        continue
      }
      ;(c.sentAt ? sent : open).push(r)
      if (c.id === activeComment) active.push(r)
    }
    if (pending?.box) active.push(pending.range)
    paintComments(open, sent, active)
    setMissing((m) => (m.size === gone.size && [...gone].every((id) => m.has(id)) ? m : gone))
  }, [visible, draft, text, comments, activeComment, pending, zoom])
  useEffect(() => clearComments, [])

  const pickRef = useRef<((box: boolean) => void) | null>(null)
  // Ctrl+Alt+M comments on the selected text, as in document editors.
  useEffect(() => {
    if (!visible) return
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey && e.altKey && e.key.toLowerCase() === 'm')) return
      e.preventDefault()
      e.stopPropagation()
      pickRef.current?.(true)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [visible])

  // Links: http(s) al navegador; otro .md, como pestaña nueva; el resto, con la app del sistema.
  const onClick = (e: React.MouseEvent) => {
    const a = (e.target as HTMLElement).closest('a')
    if (!a) return
    // En el editor visual un clic en un link es para editarlo; Ctrl+clic lo abre.
    if (draft && effective === 'visual' && !(e.ctrlKey || e.metaKey)) return void e.preventDefault()
    e.preventDefault()
    const href = a.getAttribute('href') ?? ''
    if (/^(https?:|mailto:)/i.test(href)) return void api.openExternal(href)
    const target = resolveLink(href, path)
    if (!target) return
    if (/\.(md|markdown|mdx)$/i.test(target)) onOpenDoc(target)
    else api.openArtifact(target).catch((err) => setError(errMsg(err)))
  }

  const rel = path.startsWith(cwd + '/') ? path.slice(cwd.length + 1) : short(path)
  const reading = loaded && !draft
  const blocker = sessionId ? sendBlocker(status) : 'This document is not open in a session.'

  // A selection inside the document offers "Comment" under it.
  const pickSelection = (box = false) => {
    const sel = window.getSelection()
    const article = previewRef.current?.querySelector('article .md')
    const body = bodyRef.current
    if (!reading || !sel || sel.isCollapsed || !sel.rangeCount || !article || !body) return setPending((p) => (p?.box ? p : null))
    const range = sel.getRangeAt(0)
    if (!article.contains(range.commonAncestorContainer)) return setPending((p) => (p?.box ? p : null))
    const quote = sel.toString().replace(/\s+/g, ' ').trim()
    const lines = rangeLines(range)
    if (!stripText(quote) || !lines || text === null) return setPending(null)
    const { from, to } = narrowLines(text, lines.from, lines.to, quote)
    const r = range.getBoundingClientRect()
    const b = body.getBoundingClientRect()
    const at = { top: r.bottom - b.top + 6, left: Math.max(8, Math.min(r.left - b.left, b.width - 340)) }
    setPending({ quote, from, to, range: range.cloneRange(), at, box })
  }
  pickRef.current = pickSelection

  const send = (ids: string[]) => {
    if (blocker || !sessionId) return
    const now = new Date().toISOString()
    const list = comments.filter((c) => ids.includes(c.id))
    if (!list.length) return
    sendPrompt(sessionId, formatComments(rel, list, missing))
    setComments(comments.map((c) => (ids.includes(c.id) ? { ...c, sentAt: now } : c)))
    setSentNote(`Sent ${list.length === 1 ? 'the comment' : `${list.length} comments`} to the session.`)
  }

  const addComment = (body: string, now: boolean) => {
    if (!pending) return
    const c: DocComment = {
      id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      quote: pending.quote,
      from: pending.from,
      to: pending.to,
      text: body.trim(),
      createdAt: new Date().toISOString()
    }
    const next = [...comments, c]
    setComments(next)
    setPending(null)
    window.getSelection()?.removeAllRanges()
    setPanel(true)
    setSentNote(null)
    if (now && !blocker && sessionId) {
      sendPrompt(sessionId, formatComments(rel, [c]))
      setComments(next.map((x) => (x.id === c.id ? { ...x, sentAt: new Date().toISOString() } : x)))
      setSentNote('Sent the comment to the session.')
    }
  }

  const focusComment = (id: string) => {
    setActiveComment(id)
    const c = comments.find((x) => x.id === id)
    const root = previewRef.current?.querySelector<HTMLElement>('article .md')
    const r = c && root ? locateQuote(root, c.quote, c.from) : null
    const pv = previewRef.current
    if (r && pv) {
      const top = r.getBoundingClientRect().top - pv.getBoundingClientRect().top + pv.scrollTop
      pv.scrollTo({ top: Math.max(0, top - pv.clientHeight / 3), behavior: 'smooth' })
    }
  }

  if (!visible) return null
  return (
    <div className="doc-wrap">
      <div className="doc-bar">
        <span className="doc-path" title={path}>
          {rel}
        </span>
        {updated && (
          <span className="doc-updated">
            updated {new Date(updated).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}
          </span>
        )}
        {draft && <span className={`doc-state ${dirty ? 'dirty' : ''}`}>{saving ? 'Saving…' : dirty ? 'Unsaved changes' : 'Saved'}</span>}
        <span style={{ flex: 1 }} />
        {CAN_EDIT && draft && (
          <>
            <div className="seg" role="group" aria-label="Editing mode">
              <button
                className={`btn-sm ${effective === 'visual' ? 'on' : ''} ${noVisual ? 'unavailable' : ''}`}
                title={noVisual ? `${noVisual} Click to check again.` : `Edit on the rendered document. ${FORMAT_KEYS}`}
                onClick={() => setMode('visual')}
              >
                Visual
              </button>
              <button className={`btn-sm ${effective === 'source' ? 'on' : ''}`} title={`Edit the Markdown source with a live preview. ${FORMAT_KEYS}`} onClick={() => setMode('source')}>
                Source
              </button>
            </div>
            <button className="btn-sm primary" disabled={!dirty || saving} onClick={() => void save()} title="Save (Ctrl+S)">
              Save
            </button>
            <button className="btn-sm" onClick={done}>
              Done
            </button>
          </>
        )}
        {CAN_EDIT && !draft && (
          <button className="btn-sm" disabled={text === null} onClick={startEdit} title="Edit this file">
            Edit
          </button>
        )}
        {!draft && (
          <button
            className={`btn-sm ${panel ? 'on' : ''}`}
            onClick={() => setPanel(!panel)}
            title="Select text in the document to comment on it; the comments are sent to the session together"
          >
            Comments{comments.some((c) => !c.sentAt) ? ` (${comments.filter((c) => !c.sentAt).length})` : ''}
          </button>
        )}
        <button className="btn-sm ghost" onClick={() => api.writeClipboard(path)}>
          Copy path
        </button>
        <button className="btn-sm ghost" onClick={() => api.revealArtifact(path)}>
          Show in folder
        </button>
        <button className="btn-sm" onClick={() => api.openArtifact(path).catch((err) => setError(errMsg(err)))}>
          Open externally
        </button>
      </div>
      {conflict && (
        <div className="doc-conflict" role="alert">
          <span>The file changed on disk while you were editing.</span>
          <span style={{ flex: 1 }} />
          <button className="btn-sm" onClick={takeDisk}>
            Load the disk version
          </button>
          <button className="btn-sm" onClick={keepMine}>
            Keep mine (overwrite on save)
          </button>
        </div>
      )}
      {draft && noVisual && mode === 'visual' && <div className="doc-note">{noVisual} Editing as source.</div>}
      <div
        ref={bodyRef}
        className={`${draft && effective === 'source' ? 'doc-split' : 'doc-body'} ${reading && panel ? 'with-comments' : ''}`}
        onKeyDown={onSaveKey}
      >
        {find > 0 && (
          <FindBar
            key={effective + (draft ? 'edit' : 'view')}
            focusKey={find}
            root={() => previewRef.current}
            source={draft && effective === 'source' ? () => editorRef.current : undefined}
            mirror={() => mirrorRef.current}
            remember={findQuery}
            onClose={() => setFind(0)}
          />
        )}
        {draft && effective === 'source' && (
          <div className="doc-editor-wrap">
            {/* Calco del texto para pintar las coincidencias del buscador (lo llena FindBar, no React). */}
            <div className="doc-editor-mirror" ref={mirrorRef} aria-hidden />
            <textarea
              ref={editorRef}
              className="doc-editor"
              spellCheck={false}
              value={draft.text}
              onChange={(e) => setDraft({ text: e.target.value, base: draftRef.current?.base ?? null })}
              onKeyDown={onEditorKey}
              onScroll={syncScroll}
              aria-label="Markdown source"
            />
          </div>
        )}
        <div
          className="doc-scroll"
          ref={previewRef}
          onClick={onClick}
          onScroll={saveView}
          onMouseUp={() => requestAnimationFrame(() => pickSelection())}
          onKeyUp={(e) => e.shiftKey && pickSelection()}
        >
          {error && <p className="error small doc-error">{error}</p>}
          {text === null && !error && <p className="muted pad">Loading…</p>}
          {text !== null && (
            <article className="doc" style={{ zoom }}>
              {draft && effective === 'visual' ? (
                <Suspense fallback={<p className="muted">Loading editor…</p>}>
                  <RichEditor
                    key={reload}
                    base={draft.text}
                    path={path}
                    onChange={(md) => setDraft({ text: md, base: draftRef.current?.base ?? null })}
                    onUnsupported={setNoVisual}
                    flushRef={flushRich}
                  />
                </Suspense>
              ) : (
                <Markdown text={draft ? draft.text : text} lines={!draft} />
              )}
            </article>
          )}
        </div>
        {/* Índice de títulos (no con el editor de fuente: ahí la vista previa es la mitad de la pantalla). */}
        {loaded && !(draft && effective === 'source') && <DocToc scrollRef={previewRef} />}
        {reading && pending && !pending.box && (
          <button
            className="btn-sm primary doc-comment-btn"
            style={{ top: pending.at.top, left: pending.at.left }}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setPending({ ...pending, box: true })}
            title="Comment on the selected text (Ctrl+Alt+M)"
          >
            Comment
          </button>
        )}
        {reading && pending?.box && (
          <CommentBox quote={pending.quote} at={pending.at} blocker={blocker} onAdd={addComment} onCancel={() => setPending(null)} />
        )}
        {reading && panel && (
          <CommentsPanel
            comments={comments}
            missing={missing}
            active={activeComment}
            blocker={blocker}
            note={sentNote}
            onFocus={focusComment}
            onEdit={(id, t) => setComments(comments.map((c) => (c.id === id ? { ...c, text: t.trim() } : c)))}
            onDelete={(id) => setComments(comments.filter((c) => c.id !== id))}
            onSend={send}
            onClearSent={() => setComments(comments.filter((c) => !c.sentAt))}
            onGoToSession={() => onGoToSession?.()}
            onClose={() => setPanel(false)}
          />
        )}
      </div>
    </div>
  )
}
