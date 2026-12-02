import { useEffect, useMemo, useState } from 'react'
import { highlight } from '../highlight'
import { FindBar } from './FindBar'
import { useFindKey } from '../find-key'
import { useZoom } from '../zoom'

const api = window.clawhip

const errMsg = (e: unknown) =>
  e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e)

// Archivos largos se muestran sin colores: el resaltado de miles de líneas trabaría la pestaña.
const HIGHLIGHT_MAX_LINES = 8000

// Visor de solo lectura de un archivo de texto (los que no son Markdown), abierto desde el panel Files. Se
// actualiza solo cuando el archivo cambia en disco.
export function CodeView({ path, cwd, visible }: { path: string; cwd: string; visible: boolean }) {
  const [text, setText] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [find, setFind] = useState(0)
  const zoom = useZoom('chat')
  useFindKey(visible, () => setFind((n) => n + 1))
  useEffect(() => {
    if (!visible) setFind(0)
  }, [visible])

  useEffect(() => {
    let alive = true
    api.readFile(path).then(
      (d) => alive && (setText(d.text), setError(null)),
      (e) => alive && setError(errMsg(e))
    )
    api.watchDoc(path)
    const off = api.onDocChanged((p, d) => {
      if (p !== path) return
      if (d) {
        setText(d.text)
        setError(null)
      } else setError('The file was deleted or can no longer be read.')
    })
    return () => {
      alive = false
      off()
      api.unwatchDoc(path)
    }
  }, [path])

  const lines = useMemo(() => {
    if (text === null) return null
    const n = text.split('\n').length
    return n > HIGHLIGHT_MAX_LINES ? text.split('\n').map((l) => [{ kind: 'plain' as const, text: l }]) : highlight(text, path)
  }, [text, path])

  if (!visible) return null
  const rel = path.startsWith(cwd + '/') ? path.slice(cwd.length + 1) : path.replace(/^\/home\/[^/]+/, '~')
  return (
    <div className="doc-wrap code-view">
      <div className="doc-bar">
        <span className="doc-path" title={path}>
          {rel}
        </span>
        <span className="muted"> · read only</span>
        <span style={{ flex: 1 }} />
        <button className="btn-sm ghost" onClick={() => api.openArtifact(path).catch((e) => setError(errMsg(e)))}>
          Open in editor
        </button>
        <button className="btn-sm ghost" onClick={() => api.writeClipboard(path)}>
          Copy path
        </button>
      </div>
      {find > 0 && <FindBar focusKey={find} root={() => document.querySelector('.code-view .code-body')} onClose={() => setFind(0)} />}
      {error && <p className="error small doc-error">{error}</p>}
      {lines && !error && (
        <pre className="code-body" style={{ zoom }}>
          {lines.map((toks, i) => (
            <div key={i} className="code-line">
              <span className="code-num">{i + 1}</span>
              <span className="code-text">
                {toks.map((t, j) =>
                  t.kind === 'plain' ? t.text : (
                    <span key={j} className={`tok-${t.kind}`}>
                      {t.text}
                    </span>
                  )
                )}
                {'\n'}
              </span>
            </div>
          ))}
        </pre>
      )}
    </div>
  )
}
