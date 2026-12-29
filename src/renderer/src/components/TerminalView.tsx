import { useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { onReset, subscribe } from '../pty-bus'
import { registerTerm } from '../term-registry'
import { getZoom, useZoom } from '../zoom'
import { THEME_EVENT } from '../theme'

const api = window.clawhip

interface Props {
  // Clave del pty: el id de la sesión (Claude) o "shell:<id>" (terminal).
  id: string
  visible: boolean
  // Sesión seleccionada aunque la pestaña no se vea (p. ej. está en Rendered): el proceso se lanza igual
  // y la terminal se mantiene medida (oculta con visibility) para lanzarlo con el tamaño correcto.
  active?: boolean
}

// Colors and font of the terminal follow the app theme (CSS variables set in theme.css / theme-industrial.css).
const cssVar = (name: string, fallback: string): string => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback
const termTheme = () => ({
  background: cssVar('--term-bg', '#0f0f11'),
  foreground: cssVar('--term-fg', '#ffffff'),
  cursor: cssVar('--term-fg', '#ffffff'),
  selectionBackground: cssVar('--term-sel', 'rgba(255, 255, 255, 0.3)')
})
const termFont = () => cssVar('--term-font', '"JetBrains Mono", "Fira Code", "DejaVu Sans Mono", monospace')

// Una terminal por sesión. Se crea una vez y se oculta (no se destruye) al cambiar de sesión.
// El pty se lanza recién la primera vez que la sesión se selecciona (arranque lazy).
export function TerminalView({ id, visible, active = visible }: Props) {
  const containerRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<{ term: Terminal; fit: FitAddon } | null>(null)
  const attachedRef = useRef(false)
  const [exitCode, setExitCode] = useState<number | null>(null)

  useEffect(() => {
    const term = new Terminal({
      fontFamily: termFont(),
      fontSize: Math.round(13 * getZoom('chat')),
      cursorBlink: true,
      allowProposedApi: true,
      scrollback: 5000,
      theme: termTheme()
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(containerRef.current!)
    termRef.current = { term, fit }

    // Copia pedida por el programa con OSC 52 ("ESC ] 52 ; c ; <base64>"): Claude Code la usa al copiar una
    // selección hecha con el mouse en su pantalla completa. xterm.js no la implementa por su cuenta.
    term.parser.registerOscHandler(52, (data) => {
      const b64 = data.slice(data.indexOf(';') + 1)
      if (!b64 || b64 === '?') return true
      try {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
        void api.writeClipboard(new TextDecoder().decode(bytes))
      } catch {
        // base64 inválido: se ignora
      }
      return true
    })

    // Copiar: Ctrl+Shift+C o clic derecho con texto seleccionado. Pegar: Ctrl+Shift+V. Ctrl+C va siempre al
    // proceso (interrumpir), aunque haya selección. El resto de las teclas va al proceso.
    term.attachCustomKeyEventHandler((e) => {
      // La terminal no distingue Ctrl/Shift+Enter de Enter (los tres mandan "\r" = enviar), así que se traducen:
      // Shift+Enter manda "\n" (Ctrl+J), que Claude Code toma como nueva línea; Ctrl+Enter, el acorde de "enviar
      // ahora" (Ctrl+X Ctrl+S), que no espera en la cola si Claude está trabajando.
      // Se corta en todos los tipos de evento para que xterm no mande además el "\r".
      if (e.key === 'Enter' && (e.ctrlKey || e.shiftKey) && !e.altKey && !e.metaKey && !id.startsWith('shell:')) {
        if (e.type === 'keydown') {
          if (e.ctrlKey && !e.shiftKey) {
            api.input(id, '\x18')
            setTimeout(() => api.input(id, '\x13'), 40)
          } else api.input(id, '\n')
        }
        return false
      }
      if (e.type !== 'keydown' || !e.ctrlKey || !e.shiftKey) return true
      const key = e.key.toLowerCase()
      if (key === 'c') {
        const sel = term.getSelection()
        if (sel) void api.writeClipboard(sel)
        return false
      }
      if (key === 'v') {
        // Versión web sin HTTPS: no hay acceso al portapapeles; se deja pasar el pegado nativo del navegador.
        if ((api as { nativePaste?: boolean }).nativePaste) return true
        // Se cancela el atajo del navegador ("pegar como texto"): si no, Chromium dispara además su evento de
        // pegado y xterm pega el mismo texto otra vez.
        e.preventDefault()
        api.readClipboard().then((text) => term.paste(text))
        return false
      }
      return true
    })

    // Click derecho con selección: copia. Sin selección no hace nada (tampoco el menú contextual de la app).
    const onContext = (ev: MouseEvent) => {
      ev.preventDefault()
      if (!term.hasSelection()) return
      void api.writeClipboard(term.getSelection())
      term.clearSelection()
    }
    containerRef.current!.addEventListener('contextmenu', onContext)
    const container = containerRef.current!

    const unregister = registerTerm(id, term)
    const unsub = subscribe(
      id,
      (data) => term.write(data),
      (code) => setExitCode(code)
    )
    const inputSub = term.onData((d) => api.input(id, d))
    const offReset = onReset(id, () => {
      setExitCode(null)
      term.reset()
    })

    // Redimensiona al cambiar el tamaño del contenedor, agrupando eventos por frame
    // y avisando al pty solo si cambió la grilla (cada resize hace que Claude redibuje).
    let raf = 0
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        const el = containerRef.current
        if (!el || el.clientWidth === 0 || el.clientHeight === 0) return
        const { cols, rows } = term
        fit.fit()
        if (attachedRef.current && (term.cols !== cols || term.rows !== rows)) api.resize(id, term.cols, term.rows)
      })
    })
    ro.observe(containerRef.current!)

    // Theme switch from Settings: new colors and font, then re-measure the grid.
    const onTheme = () => {
      term.options.theme = termTheme()
      term.options.fontFamily = termFont()
      if (container.clientWidth > 0) {
        const { cols, rows } = term
        fit.fit()
        if (attachedRef.current && (term.cols !== cols || term.rows !== rows)) api.resize(id, term.cols, term.rows)
      }
    }
    window.addEventListener(THEME_EVENT, onTheme)

    return () => {
      window.removeEventListener(THEME_EVENT, onTheme)
      container.removeEventListener('contextmenu', onContext)
      cancelAnimationFrame(raf)
      ro.disconnect()
      unsub()
      unregister()
      offReset()
      inputSub.dispose()
      term.dispose()
      termRef.current = null
    }
  }, [id])

  // Zoom del chat: cambia el tamaño de letra y se reacomoda la grilla (Claude redibuja con el tamaño nuevo).
  const chatZoom = useZoom('chat')
  useEffect(() => {
    const t = termRef.current
    const size = Math.round(13 * chatZoom)
    if (!t || t.term.options.fontSize === size) return
    t.term.options.fontSize = size
    const el = containerRef.current
    if (!el || el.clientWidth === 0) return
    const { cols, rows } = t.term
    t.fit.fit()
    if (attachedRef.current && (t.term.cols !== cols || t.term.rows !== rows)) api.resize(id, t.term.cols, t.term.rows)
  }, [chatZoom, id])

  useEffect(() => {
    if (!active && !visible) return
    const raf = requestAnimationFrame(() => {
      const t = termRef.current
      if (!t) return
      t.fit.fit()
      if (!attachedRef.current) {
        attachedRef.current = true
        api.attach(id, t.term.cols, t.term.rows)
      } else {
        api.resize(id, t.term.cols, t.term.rows)
      }
      // Not while the arrows go through the list of monitors: the next key is for the list.
      if (visible && !document.activeElement?.closest('.mon-list')?.matches(':has(:focus-visible)')) t.term.focus()
    })
    return () => cancelAnimationFrame(raf)
  }, [visible, active, id])

  const restart = () => {
    const t = termRef.current
    if (!t) return
    setExitCode(null)
    t.term.reset()
    api.restart(id, t.term.cols, t.term.rows)
    t.term.focus()
  }

  return (
    <div
      className="terminal-wrap"
      style={visible ? { display: 'flex' } : active ? { display: 'flex', visibility: 'hidden', pointerEvents: 'none' } : { display: 'none' }}
    >
      <div className="terminal" ref={containerRef} />
      {exitCode !== null && (
        <div className="exit-banner">
          {id.startsWith('mon:') ? (
            <span>The monitor ended (code {exitCode}).</span>
          ) : id.startsWith('shell:') ? (
            <span>The terminal closed (code {exitCode}).</span>
          ) : (
            <span>Claude exited (code {exitCode}). The session is still saved.</span>
          )}
          <button onClick={restart}>{id.startsWith('mon:') ? 'Run again' : id.startsWith('shell:') ? 'Open again' : 'Resume'}</button>
        </div>
      )}
    </div>
  )
}
