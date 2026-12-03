import { useCallback, useEffect, useRef, useState } from 'react'

const api = window.clawhip

const errMsg = (e: unknown) =>
  e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e)

const MIN = 0.05
const MAX = 16
const clampZ = (z: number) => Math.min(MAX, Math.max(MIN, z))

export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

// Visor de una imagen abierta como pestaña: centrada sobre un fondo de cuadros (por la transparencia), ajustada a
// la ventana por defecto, con zoom (Ctrl+rueda, + / −, botones), 100 % / Fit y arrastre para moverla. Se vuelve a
// leer cuando el archivo cambia en disco. Se dibuja siempre con <img> de una data URL: un SVG no ejecuta scripts.
export function ImageViewer({ path, cwd, visible }: { path: string; cwd: string; visible: boolean }) {
  const [img, setImg] = useState<{ url: string; size: number; mtime: number } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [nat, setNat] = useState<{ w: number; h: number } | null>(null)
  // null = ajustada a la ventana; número = escala fija (1 = 100 %).
  const [zoom, setZoom] = useState<number | null>(null)
  const [box, setBox] = useState({ w: 0, h: 0 })
  const [note, setNote] = useState<string | null>(null)
  const stage = useRef<HTMLDivElement>(null)
  const drag = useRef<{ x: number; y: number; sl: number; st: number } | null>(null)
  const [dragging, setDragging] = useState(false)

  const load = useCallback(() => {
    api.openImage(path).then(
      (r) => {
        setImg(r)
        setError(null)
      },
      (e) => setError(errMsg(e))
    )
  }, [path])

  // Lee la imagen y sigue los cambios en disco mientras la pestaña está montada.
  useEffect(() => {
    load()
    api.watchDoc(path)
    const off = api.onDocChanged((p) => p === path && load())
    return () => {
      off()
      api.unwatchDoc(path)
    }
  }, [path, load])

  // Tamaño del área visible, para calcular el ajuste.
  useEffect(() => {
    const el = stage.current
    if (!el) return
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [img, error])

  const w = nat?.w || 0
  const h = nat?.h || 0
  // Ajustar nunca agranda por encima del 100 %.
  const fit = w && h && box.w && box.h ? Math.min(1, (box.w - 32) / w, (box.h - 32) / h) : 1
  const scale = zoom ?? fit
  const label = zoom === null ? 'Fit' : `${Math.round(scale * 100)}%`

  const zoomBy = (f: number) => setZoom(clampZ(Math.round(scale * f * 1000) / 1000))

  // Ctrl+rueda: acerca o aleja. Listener propio porque React registra la rueda como pasiva.
  const scaleRef = useRef(scale)
  scaleRef.current = scale
  useEffect(() => {
    const el = stage.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return
      e.preventDefault()
      setZoom(clampZ(scaleRef.current * (e.deltaY < 0 ? 1.1 : 1 / 1.1)))
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [img, error])

  // Teclas + / − / 0 con el visor enfocado (Ctrl +/− sigue siendo el zoom de la ventana).
  const onKey = (e: React.KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return
    if (e.key === '+' || e.key === '=') zoomBy(1.25)
    else if (e.key === '-' || e.key === '_') zoomBy(1 / 1.25)
    else if (e.key === '0') setZoom(1)
    else if (e.key.toLowerCase() === 'f') setZoom(null)
    else return
    e.preventDefault()
  }

  const onDown = (e: React.MouseEvent) => {
    const el = stage.current
    if (e.button !== 0 || !el) return
    drag.current = { x: e.clientX, y: e.clientY, sl: el.scrollLeft, st: el.scrollTop }
    setDragging(true)
    el.focus()
  }
  useEffect(() => {
    if (!dragging) return
    const move = (e: MouseEvent) => {
      const d = drag.current
      const el = stage.current
      if (!d || !el) return
      el.scrollLeft = d.sl - (e.clientX - d.x)
      el.scrollTop = d.st - (e.clientY - d.y)
    }
    const up = () => {
      drag.current = null
      setDragging(false)
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
    return () => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
    }
  }, [dragging])

  const fail = (e: unknown) => setNote(errMsg(e))
  const rel = path.startsWith(cwd + '/') ? path.slice(cwd.length + 1) : path
  const canPan = !!nat && (nat.w * scale > box.w || nat.h * scale > box.h)

  return (
    <div className="doc-wrap img-view" style={{ display: visible ? 'flex' : 'none' }}>
      <div className="doc-bar">
        <span className="doc-path" title={path}>
          {rel}
        </span>
        {img && nat && (
          <span className="muted img-meta">
            <span className="img-dims">
              {nat.w} × {nat.h} px
            </span>{' '}
            · {fmtBytes(img.size)}
          </span>
        )}
        <span style={{ flex: 1 }} />
        {img && (
          <>
            <button className="btn-sm ghost" title="Zoom out (−)" aria-label="Zoom out" onClick={() => zoomBy(1 / 1.25)}>
              −
            </button>
            <span className="img-zoom" title="Current zoom">
              {label}
            </span>
            <button className="btn-sm ghost" title="Zoom in (+)" aria-label="Zoom in" onClick={() => zoomBy(1.25)}>
              +
            </button>
            <button className={`btn-sm ${zoom === 1 ? '' : 'ghost'}`} title="Actual size (0)" onClick={() => setZoom(1)}>
              100%
            </button>
            <button className={`btn-sm ${zoom === null ? '' : 'ghost'}`} title="Fit to window (F)" onClick={() => setZoom(null)}>
              Fit
            </button>
            <button className="btn-sm ghost" title="Copy the image to the clipboard" onClick={() => api.copyImage(path).then(() => setNote(null), fail)}>
              Copy image
            </button>
          </>
        )}
        <button className="btn-sm ghost" onClick={() => api.writeClipboard(path)}>
          Copy path
        </button>
        <button className="btn-sm ghost" onClick={() => api.revealArtifact(path)}>
          Show in folder
        </button>
        <button className="btn-sm" onClick={() => api.openArtifact(path).catch(fail)}>
          Open externally
        </button>
      </div>
      {note && (
        <div className="doc-note" onClick={() => setNote(null)}>
          {note}
        </div>
      )}
      {error ? (
        <div className="placeholder img-error">
          <p>{error}</p>
          <button className="primary" onClick={() => api.openArtifact(path).catch(fail)}>
            Open externally
          </button>
        </div>
      ) : (
        <div
          ref={stage}
          className={`img-stage ${canPan ? 'pan' : ''} ${dragging ? 'dragging' : ''}`}
          tabIndex={0}
          onKeyDown={onKey}
          onMouseDown={onDown}
          onDoubleClick={() => setZoom(zoom === null ? 1 : null)}
        >
          {img && (
            <img
              className="img-pic"
              src={img.url}
              alt={path.slice(path.lastIndexOf('/') + 1)}
              draggable={false}
              // Un SVG sin tamaño propio no informa dimensiones: se usa un tamaño de lienzo por defecto.
              onLoad={(e) => setNat({ w: e.currentTarget.naturalWidth || 300, h: e.currentTarget.naturalHeight || 150 })}
              style={nat ? { width: nat.w * scale, height: nat.h * scale } : { visibility: 'hidden' }}
            />
          )}
        </div>
      )}
    </div>
  )
}
