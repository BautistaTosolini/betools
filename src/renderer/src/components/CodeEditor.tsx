import { useEffect, useReducer, useRef, useState } from 'react'
import { monaco, defineTheme, monacoTheme } from '../monaco-setup'
import { countChanges, languageFor, minimalEdit } from '../editor-lang'
import { onEditorClosed, setDirty, takeDiffRequest, useDiffRequest, useDirtyPaths } from '../editor-dirty'
import { useZoom } from '../zoom'

const api = window.clawhip

const errMsg = (e: unknown) =>
  e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e)

type DiffMode = 'head' | 'open' | 'disk'

// Búfer de un archivo abierto en el editor. Vive en memoria hasta cerrar la pestaña (no solo mientras el componente
// está montado): así lo escrito y el historial de deshacer sobreviven a un cambio de sesión.
interface Buffer {
  path: string
  model: monaco.editor.ITextModel
  base: string // texto del disco que se conoce (el último leído o guardado)
  mtime: number | null // versión del disco sobre la que se edita (se manda al guardar)
  clean: number // versión del modelo sin cambios (getAlternativeVersionId)
  opened: string // contenido al abrir la pestaña, para comparar "On open"
  disk: { text: string; mtime: number } | null // cambio en disco que choca con lo escrito
  acked: string | null // versión del disco que se eligió pisar ("Keep mine"): no vuelve a avisar
  deleted: boolean
  view: monaco.editor.ICodeEditorViewState | null
  mode: DiffMode | null
  inline: boolean
  notify: () => void
}

const buffers = new Map<string, Buffer>()
const dirtyOf = (b: Buffer) => b.model.getAlternativeVersionId() !== b.clean

// Reemplaza el texto del modelo con el mínimo de cambios (conserva cursor y scroll) y como paso de deshacer propio.
function applyText(b: Buffer, text: string): void {
  const e = minimalEdit(b.model.getValue(), text)
  if (!e) return
  const range = monaco.Range.fromPositions(b.model.getPositionAt(e.start), b.model.getPositionAt(e.end))
  b.model.pushStackElement()
  b.model.pushEditOperations([], [{ range, text: e.text }], () => null)
  b.model.pushStackElement()
}

// Lo que se ve en disco ahora (null: se borró o ya no se puede leer). Sin cambios propios el editor lo sigue; con
// cambios propios se avisa para que se elija.
function syncDisk(b: Buffer, d: { text: string; mtime: number } | null): void {
  if (!d) {
    b.deleted = true
    return b.notify()
  }
  b.deleted = false
  if (d.text === b.base) {
    b.mtime = d.mtime
  } else if (d.text === b.model.getValue()) {
    // El disco quedó igual a lo escrito (el eco de un guardado propio, por ejemplo): solo cambia la base.
    b.base = d.text
    b.mtime = d.mtime
    b.clean = b.model.getAlternativeVersionId()
    b.disk = null
    b.acked = null
  } else if (!dirtyOf(b)) {
    applyText(b, d.text)
    b.base = d.text
    b.mtime = d.mtime
    b.clean = b.model.getAlternativeVersionId()
    b.disk = null
    b.acked = null
  } else if (d.text === b.acked) {
    b.mtime = d.mtime
  } else {
    b.disk = d
  }
  setDirty(b.path, dirtyOf(b))
  b.notify()
}

async function openBuffer(path: string): Promise<Buffer> {
  const d = await api.readFile(path)
  const old = buffers.get(path)
  if (old) {
    syncDisk(old, d)
    return old
  }
  const model = monaco.editor.createModel(d.text, languageFor(path), monaco.Uri.file(path))
  const b: Buffer = {
    path,
    model,
    base: d.text,
    mtime: d.mtime,
    clean: model.getAlternativeVersionId(),
    opened: d.text,
    disk: null,
    acked: null,
    deleted: false,
    view: null,
    mode: null,
    inline: false,
    notify: () => {}
  }
  buffers.set(path, b)
  const sub = model.onDidChangeContent(() => setDirty(path, dirtyOf(b)))
  onEditorClosed(path, () => {
    sub.dispose()
    model.dispose()
    buffers.delete(path)
  })
  return b
}

const MODE_LABEL: Record<DiffMode, string> = { head: 'HEAD', open: 'On open', disk: 'Disk' }

// Editor de un archivo de texto (los que no son Markdown) abierto desde el panel Files: Monaco con guardado seguro,
// seguimiento de los cambios en disco y comparación (HEAD, al abrir, disco).
export function CodeEditor({ path, cwd, visible }: { path: string; cwd: string; visible: boolean }) {
  const zoom = useZoom('chat')
  const dirtyPaths = useDirtyPaths()
  const dirty = dirtyPaths.has(path)
  const [, force] = useReducer((n: number) => n + 1, 0)
  const [buf, setBuf] = useState<Buffer | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [lang, setLang] = useState('plaintext')
  const [pos, setPos] = useState('Ln 1, Col 1')
  const [note, setNote] = useState<string | null>(null)
  const [stat, setStat] = useState<{ add: number; del: number; blocks: number } | null>(null)
  const editorEl = useRef<HTMLDivElement>(null)
  const diffEl = useRef<HTMLDivElement>(null)
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null)
  const diffRef = useRef<monaco.editor.IStandaloneDiffEditor | null>(null)
  const savingRef = useRef(false)
  const visibleRef = useRef(visible)
  visibleRef.current = visible
  const mode = buf?.mode ?? null
  const inline = buf?.inline ?? false
  const diskText = buf?.disk?.text ?? null

  // Abre el búfer (lee el archivo) y sigue los cambios en disco mientras la pestaña está montada.
  useEffect(() => {
    let alive = true
    let cur: Buffer | null = null
    openBuffer(path).then(
      (b) => {
        if (!alive) return
        cur = b
        b.notify = force
        setLang(b.model.getLanguageId())
        setBuf(b)
        setError(null)
      },
      (e) => alive && setError(errMsg(e))
    )
    api.watchDoc(path)
    const off = api.onDocChanged((p, d) => {
      if (p !== path) return
      if (cur) syncDisk(cur, d)
      else if (!d) setError('The file was deleted or can no longer be read.')
    })
    return () => {
      alive = false
      off()
      api.unwatchDoc(path)
      if (cur) cur.notify = () => {}
    }
  }, [path])

  // "Open diff" del panel Files (también si la pestaña ya estaba abierta).
  const diffAsk = useDiffRequest(path)
  useEffect(() => {
    if (buf && takeDiffRequest(path)) {
      buf.mode = 'head'
      force()
    }
  }, [buf, diffAsk])

  // Editor normal sobre el modelo del búfer.
  useEffect(() => {
    if (!buf || !editorEl.current) return
    defineTheme()
    const mono = getComputedStyle(document.documentElement).getPropertyValue('--mono').trim()
    const ed = monaco.editor.create(editorEl.current, {
      model: buf.model,
      theme: monacoTheme(),
      automaticLayout: true,
      fontFamily: mono,
      fontSize: 12.5 * zoom,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      renderWhitespace: 'selection',
      stickyScroll: { enabled: true },
      bracketPairColorization: { enabled: true },
      smoothScrolling: true,
      fixedOverflowWidgets: true,
      // El menú del clic derecho va en el documento y no en un shadow root: adentro de uno no le llegan los colores
      // del tema (variables --vscode-menu-*) y se veía sin fondo, con el texto casi invisible.
      useShadowDOM: false,
      padding: { top: 8, bottom: 16 },
      tabSize: 2
    })
    editorRef.current = ed
    if (buf.view) ed.restoreViewState(buf.view)
    const subs = [
      ed.onDidChangeCursorPosition((e) => setPos(`Ln ${e.position.lineNumber}, Col ${e.position.column}`)),
      buf.model.onDidChangeLanguage((e) => setLang(e.newLanguage))
    ]
    const p = ed.getPosition()
    if (p) setPos(`Ln ${p.lineNumber}, Col ${p.column}`)
    return () => {
      buf.view = ed.saveViewState()
      subs.forEach((s) => s.dispose())
      ed.dispose()
      editorRef.current = null
    }
  }, [buf])

  // Tamaño de la letra según el zoom del chat.
  useEffect(() => {
    editorRef.current?.updateOptions({ fontSize: 12.5 * zoom })
    diffRef.current?.updateOptions({ fontSize: 12.5 * zoom })
  }, [zoom, buf, mode])

  // Al volver a la pestaña se reacomoda y se enfoca, para que las teclas del editor funcionen enseguida.
  useEffect(() => {
    if (!visible || !buf) return
    const ed = diffRef.current?.getModifiedEditor() ?? editorRef.current
    ed?.layout()
    ed?.focus()
  }, [visible, buf, mode])

  // Ctrl+S también cuando el foco quedó fuera del editor (p. ej. en un botón o en el fondo) y la pestaña está a la vista.
  const saveRef = useRef<() => void>(() => {})
  useEffect(() => {
    if (!visible) return
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 's') return
      if (document.querySelector('.modal, [role="dialog"]')) return
      e.preventDefault()
      saveRef.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [visible])

  // Si ya no hay un cambio en disco que comparar, se sale de esa vista.
  useEffect(() => {
    if (buf && buf.mode === 'disk' && !buf.disk) {
      buf.mode = null
      force()
    }
  })

  // Vista de diferencias: el lado modificado es el modelo del búfer (editable); el original según el origen.
  useEffect(() => {
    if (!buf || !mode || !diffEl.current) return
    let alive = true
    let de: monaco.editor.IStandaloneDiffEditor | null = null
    let orig: monaco.editor.ITextModel | null = null
    ;(async () => {
      let text: string
      if (mode === 'open') text = buf.opened
      else if (mode === 'disk') text = diskText ?? buf.base
      else {
        const h = await api.fileHead(path).catch(() => ({ text: null, reason: 'not-git' as const }))
        if (!alive) return
        if (h.text === null) {
          if (h.reason === 'not-git') {
            setNote('Not in git: nothing to compare with.')
            buf.mode = null
            return force()
          }
          setNote('New file: it is not in HEAD yet.')
          text = ''
        } else {
          setNote(null)
          text = h.text
        }
      }
      if (mode !== 'head') setNote(null)
      defineTheme()
      const mono = getComputedStyle(document.documentElement).getPropertyValue('--mono').trim()
      orig = monaco.editor.createModel(text, buf.model.getLanguageId())
      de = monaco.editor.createDiffEditor(diffEl.current!, {
        theme: monacoTheme(),
        automaticLayout: true,
        fontFamily: mono,
        fontSize: 12.5 * zoom,
        renderSideBySide: !inline,
        useInlineViewWhenSpaceIsLimited: false,
        originalEditable: false,
        minimap: { enabled: false },
        scrollBeyondLastLine: false,
        fixedOverflowWidgets: true,
        useShadowDOM: false,
        renderOverviewRuler: true,
        ignoreTrimWhitespace: false,
        padding: { top: 8, bottom: 16 }
      })
      de.setModel({ original: orig, modified: buf.model })
      diffRef.current = de
      const next = () => de?.goToDiff('next')
      const prev = () => de?.goToDiff('previous')
      for (const ed of [de.getModifiedEditor(), de.getOriginalEditor()]) {
        ed.addCommand(monaco.KeyCode.F7, next)
        ed.addCommand(monaco.KeyMod.Shift | monaco.KeyCode.F7, prev)
      }
      const upd = () => {
        const c = countChanges(de?.getLineChanges() ?? null)
        // Original vacío (archivo nuevo): todo suma; la línea vacía del original no cuenta como quitada.
        if (text === '' && c.blocks) {
          const n = buf.model.getLineCount()
          return setStat({ add: buf.model.getLineContent(n) === '' ? n - 1 : n, del: 0, blocks: c.blocks })
        }
        setStat(c)
      }
      de.onDidUpdateDiff(upd)
      upd()
      if (visibleRef.current) de.getModifiedEditor().focus()
    })()
    return () => {
      alive = false
      setStat(null)
      if (de) {
        de.setModel(null)
        de.dispose()
      }
      orig?.dispose()
      if (diffRef.current === de) diffRef.current = null
    }
  }, [buf, mode, inline, mode === 'disk' ? diskText : null])

  const setMode = (m: DiffMode | null) => {
    if (!buf) return
    buf.mode = m
    force()
  }

  const save = async () => {
    if (!buf || savingRef.current) return
    savingRef.current = true
    setSaving(true)
    setError(null)
    const version = buf.model.getAlternativeVersionId()
    try {
      const r = await api.writeFile(path, buf.model.getValue(), buf.deleted ? null : buf.mtime)
      buf.base = r.text
      buf.mtime = r.mtime
      buf.disk = null
      buf.acked = null
      buf.deleted = false
      // Si se siguió escribiendo mientras se guardaba, queda con cambios.
      buf.clean = buf.model.getAlternativeVersionId() === version ? version : -1
      setDirty(path, dirtyOf(buf))
    } catch (e) {
      const m = errMsg(e)
      if (m.startsWith('CONFLICT:')) {
        // Cambió en disco desde que se abrió: no se pisa; se lee lo que hay y se deja elegir.
        const d = await api.readFile(path).catch(() => null)
        if (d) syncDisk(buf, d)
        else {
          buf.deleted = true
          buf.mtime = null
        }
      } else setError(m)
    } finally {
      savingRef.current = false
      setSaving(false)
      force()
    }
  }

  saveRef.current = () => void save()

  // Cambio en disco con cambios propios: recargar (se pierde lo escrito) o quedarse con lo propio (el próximo guardado
  // pisa esa versión, y solo esa: si vuelve a cambiar, se avisa de nuevo).
  const focusEditor = () => setTimeout(() => (diffRef.current?.getModifiedEditor() ?? editorRef.current)?.focus(), 0)
  const reload = () => {
    const d = buf?.disk
    if (!buf || !d) return
    applyText(buf, d.text)
    buf.base = d.text
    buf.mtime = d.mtime
    buf.clean = buf.model.getAlternativeVersionId()
    buf.disk = null
    buf.acked = null
    setDirty(path, false)
    force()
    focusEditor()
  }
  const keepMine = () => {
    const d = buf?.disk
    if (!buf || !d) return
    buf.mtime = d.mtime
    buf.acked = d.text
    buf.disk = null
    force()
    focusEditor()
  }

  const rel = path.startsWith(cwd + '/') ? path.slice(cwd.length + 1) : path.replace(/^\/home\/[^/]+/, '~')
  const langs = buf
    ? monaco.languages
        .getLanguages()
        .map((l) => ({ id: l.id, name: l.aliases?.[0] ?? l.id }))
        .sort((a, b) => a.name.localeCompare(b.name))
    : []

  return (
    <div
      className="doc-wrap code-view"
      style={{ display: visible ? 'flex' : 'none' }}
      onKeyDownCapture={(e) => {
        // Ctrl+S guarda, también desde la vista de diferencias. En captura: gana a lo de Monaco.
        if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 's') {
          e.preventDefault()
          e.stopPropagation()
          void save()
        }
      }}
    >
      <div className="doc-bar">
        <span className="doc-path" title={path}>
          {rel}
        </span>
        {dirty && (
          <span className="doc-state dirty" title="Unsaved changes">
            ●
          </span>
        )}
        {buf && (
          <>
            <select
              className="btn-sm code-lang"
              title="Language mode"
              value={lang}
              onChange={(e) => {
                monaco.editor.setModelLanguage(buf.model, e.target.value)
                setLang(e.target.value)
              }}
            >
              {langs.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
            <span className="muted code-pos">{pos}</span>
          </>
        )}
        <span style={{ flex: 1 }} />
        {buf && (
          <>
            <button
              className={`btn-sm ${mode ? '' : 'ghost'}`}
              title="Compare with git HEAD, with the file as you opened it, or with the disk"
              aria-pressed={!!mode}
              onClick={() => setMode(mode ? null : buf.disk ? 'disk' : 'head')}
            >
              Diff
            </button>
            <button className="btn-sm primary" disabled={!dirty || saving} onClick={() => void save()} title="Save (Ctrl+S)">
              {saving ? 'Saving…' : 'Save'}
            </button>
          </>
        )}
        <button className="btn-sm ghost" onClick={() => api.openArtifact(path).catch((e) => setError(errMsg(e)))}>
          Open in editor
        </button>
        <button className="btn-sm ghost" onClick={() => api.writeClipboard(path)}>
          Copy path
        </button>
      </div>
      {buf && mode && (
        <div className="doc-bar code-diffbar">
          <div className="seg" role="group" aria-label="Compare with">
            {(['head', 'open', ...(buf.disk ? ['disk'] : [])] as DiffMode[]).map((m) => (
              <button key={m} className={mode === m ? 'on' : ''} onClick={() => setMode(m)}>
                {MODE_LABEL[m]}
              </button>
            ))}
          </div>
          <div className="seg" role="group" aria-label="Layout">
            <button className={!inline ? 'on' : ''} onClick={() => ((buf.inline = false), force())}>
              Side by side
            </button>
            <button className={inline ? 'on' : ''} onClick={() => ((buf.inline = true), force())}>
              Inline
            </button>
          </div>
          <button className="btn-sm ghost" title="Previous change (Shift+F7)" onClick={() => diffRef.current?.goToDiff('previous')}>
            ↑
          </button>
          <button className="btn-sm ghost" title="Next change (F7)" onClick={() => diffRef.current?.goToDiff('next')}>
            ↓
          </button>
          {stat && (
            <span className="code-stat" title={`${stat.blocks} changed blocks`}>
              {stat.blocks === 0 ? 'No differences' : <><span className="add">+{stat.add}</span> <span className="del">−{stat.del}</span></>}
            </span>
          )}
          {mode === 'head' && note && <span className="muted">{note}</span>}
        </div>
      )}
      {buf?.disk && dirty && (
        <div className="doc-conflict" role="alert">
          <strong>Changed on disk</strong>
          <span>The file changed while you had unsaved edits.</span>
          <span style={{ flex: 1 }} />
          <button className="btn-sm" onClick={() => setMode('disk')}>
            Compare
          </button>
          <button className="btn-sm" onClick={reload} title="Discard your edits and load the disk version">
            Reload
          </button>
          <button className="btn-sm" onClick={keepMine} title="The next save overwrites the disk version">
            Keep mine
          </button>
        </div>
      )}
      {buf?.deleted && (
        <div className="doc-conflict" role="alert">
          <strong>Deleted from disk</strong>
          <span>Your text is kept here. Save to create the file again.</span>
        </div>
      )}
      {note && !mode && <div className="doc-note">{note}</div>}
      {error && <p className="error small doc-error">{error}</p>}
      <div className="code-monaco" ref={editorEl} style={{ display: buf && !mode ? 'block' : 'none' }} />
      <div className="code-monaco" ref={diffEl} style={{ display: buf && mode ? 'block' : 'none' }} />
    </div>
  )
}
