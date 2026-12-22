import { currentTheme } from '../theme'
import { memo, useLayoutEffect, useMemo, useRef } from 'react'
import { Marked } from 'marked'
import { lenientLists } from '../md-lenient'
import DOMPurify from 'dompurify'
import { highlightLang, langLabel } from '../highlight'

// Markdown → HTML saneado con DOMPurify (Rendered y visor de documentos); los bloques ```html se muestran además como vista previa en un iframe aislado
// (sandbox sin scripts) para que sus estilos no afecten a la app.

const md = new Marked({ gfm: true, breaks: false })
md.use({
  renderer: {
    // Imagen con una ruta local (p. ej. una captura que Claude guardó): se lee del disco y se muestra acá. Las
    // remotas no se cargan (la política de contenido de la app solo permite imágenes propias).
    image(token) {
      const href = token.href ?? ''
      if (!/^(\/|~\/|file:\/\/)/.test(href)) return false
      return `<span class="md-local-img" data-local-src="${esc(href)}" data-alt="${esc(token.text ?? '')}"></span>`
    },
    // Casillas de tareas (- [x] / - [ ]): DOMPurify quita los <input>, así que se dibujan como un span (solo lectura,
    // como en GitHub). Antes la vista las perdía y se veían como viñetas comunes.
    checkbox({ checked }) {
      return `<span class="md-check${checked ? ' on' : ''}" role="img" aria-label="${checked ? 'done' : 'to do'}"></span>`
    },
    code(token) {
      const lang = (token.lang ?? '').trim().split(/\s+/)[0]
      if (lang.toLowerCase() !== 'html' || !token.text.trim()) return codeBlock(token.text, lang)
      const src = encodeURIComponent(token.text)
      const code = token.text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      return `<div class="html-preview" data-src="${src}"></div><details class="html-source"><summary>HTML source</summary><pre><code>${code}</code></pre></details>`
    }
  }
})

// Configuración fija de una vez: pasarla en cada llamada hacía que DOMPurify la procesara de nuevo por mensaje.
DOMPurify.setConfig({ FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select'], ADD_ATTR: ['data-src', 'data-local-src', 'data-alt'] })

const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

// Bloque ```lenguaje: con colores según el lenguaje (como en Notion) y su nombre arriba a la derecha. Sin un
// lenguaje conocido, texto plano.
function codeBlock(text: string, lang: string): string {
  const lines = highlightLang(text.replace(/\n$/, ''), lang)
  const body = lines
    ? lines.map((toks) => toks.map((t) => (t.kind === 'plain' ? esc(t.text) : `<span class="tok-${t.kind}">${esc(t.text)}</span>`)).join('')).join('\n')
    : esc(text.replace(/\n$/, ''))
  const label = langLabel(lang)
  return `<pre class="code-block"${label ? ` data-lang="${esc(label)}"` : ''}><code>${body}</code></pre>\n`
}

function toHtml(markdown: string, lines = false): string {
  if (!lines) return DOMPurify.sanitize(md.parse(lenientLists(markdown), { async: false }) as string)
  // Each top-level block gets data-line="from-to" (1-based source lines), so a selection can be traced back to the
  // file. lenientLists only re-indents, so line numbers stay those of the file.
  const tokens = md.lexer(lenientLists(markdown))
  let line = 1
  let raw = ''
  for (const t of tokens) {
    const breaks = (t.raw.match(/\n/g) ?? []).length
    if (t.type !== 'space') {
      const last = line + (t.raw.replace(/\n+$/, '').match(/\n/g) ?? []).length
      const one = Object.assign([t], { links: tokens.links }) as unknown as typeof tokens
      raw += (md.parser(one) as string).replace(/^(\s*<[a-zA-Z][\w-]*)/, `$1 data-line="${line}-${last}"`)
    }
    line += breaks
  }
  return DOMPurify.sanitize(raw)
}

// Imágenes locales: se piden al proceso principal como data URL (una vez por ruta) y un click las abre grandes.
const imageCache = new Map<string, Promise<string>>()
function openLightbox(src: string, alt: string): void {
  const box = document.createElement('div')
  box.className = 'lightbox'
  box.setAttribute('role', 'dialog')
  const img = document.createElement('img')
  img.src = src
  img.alt = alt
  box.append(img)
  const close = () => {
    box.remove()
    window.removeEventListener('keydown', onKey, true)
  }
  // Esc cierra la imagen y no llega a Claude (que lo tomaría como "interrumpir").
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return
    e.preventDefault()
    e.stopPropagation()
    close()
  }
  box.addEventListener('click', close)
  window.addEventListener('keydown', onKey, true)
  document.body.append(box)
}
function mountImages(root: HTMLElement): void {
  const api = (window as unknown as { clawhip?: { readImage?: (p: string) => Promise<string> } }).clawhip
  root.querySelectorAll<HTMLSpanElement>('.md-local-img[data-local-src]').forEach((el) => {
    if (el.dataset.mounted || !api?.readImage) return
    el.dataset.mounted = '1'
    const path = el.dataset.localSrc ?? ''
    const alt = el.dataset.alt ?? ''
    let p = imageCache.get(path)
    if (!p) {
      p = api.readImage(path)
      imageCache.set(path, p)
      p.catch(() => imageCache.delete(path))
    }
    p.then(
      (src) => {
        const img = document.createElement('img')
        img.src = src
        img.alt = alt
        img.title = alt ? `${alt}\n${path}` : path
        img.addEventListener('click', () => openLightbox(src, alt))
        el.replaceChildren(img)
        if (alt) {
          const cap = document.createElement('span')
          cap.className = 'md-img-caption'
          cap.textContent = alt
          el.append(cap)
        }
      },
      (e: unknown) => {
        el.classList.add('missing')
        el.textContent = `Image not available: ${path}${e instanceof Error ? ` (${e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')})` : ''}`
      }
    )
  })
}

// Monta las vistas previas HTML dentro de iframes aislados y ajusta su alto al contenido.
function mountPreviews(root: HTMLElement): void {
  root.querySelectorAll<HTMLDivElement>('.html-preview[data-src]').forEach((el) => {
    if (el.querySelector('iframe')) return
    const frame = document.createElement('iframe')
    // allow-same-origin sin allow-scripts: el HTML no puede ejecutar nada, pero se puede medir su alto.
    frame.setAttribute('sandbox', 'allow-same-origin')
    const c = previewColors()
    frame.srcdoc =
      // Tema oscuro forzado (fondos y textos) para que todo combine con la app, aunque el HTML traiga los suyos.
      // El <style> va al final para ganarle a los estilos del propio HTML.
      '<!doctype html><meta charset="utf-8">' +
      decodeURIComponent(el.dataset.src ?? '') +
      `<style>:root{color-scheme:dark}html,body{background:${c.bg}!important;overflow:hidden}` +
      'body{margin:8px;font:13px system-ui,sans-serif}' +
      `*{background-color:transparent!important;color:${c.fg}!important;border-color:${c.border}!important;box-shadow:none!important}` +
      `a,a *{color:${c.link}!important}th,thead td{background-color:${c.head}!important}` +
      `table{border-collapse:collapse}td,th{border:1px solid ${c.border};padding:4px 8px}</style>`
    frame.onload = () => {
      // Con alto 0 el scrollHeight es el del contenido (si no, nunca baja del alto actual del iframe).
      frame.style.height = '0px'
      const h = frame.contentDocument?.documentElement.scrollHeight ?? 200
      frame.style.height = Math.min(Math.max(h, 40), 900) + 'px'
    }
    el.appendChild(frame)
  })
}

// El texto se muestra completo apenas llega: una animación de aparición repetía la cascada de la CLI después de
// que la respuesta ya había terminado, y la hacía llegar más tarde.
// lines: mark each block with its source lines (document view, for comments).
export const Markdown = memo(function Markdown({ text, lines = false }: { text: string; lines?: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const html = useMemo(() => toHtml(text, lines), [text, lines])
  useLayoutEffect(() => {
    if (ref.current) {
      mountPreviews(ref.current)
      mountImages(ref.current)
    }
  }, [html])
  return <div ref={ref} className="md" dangerouslySetInnerHTML={{ __html: html }} />
})


// Colors forced on HTML previews, so they blend with the current app theme.
function previewColors(): { bg: string; fg: string; border: string; link: string; head: string } {
  if (currentTheme() === 'industrial-light')
    return { bg: '#fbfaf7', fg: '#1c1c1a', border: '#d3d1c8', link: '#2f6db5', head: '#efeee9' }
  return { bg: '#141413', fg: '#ecebe6', border: '#34332f', link: '#86abd9', head: '#232321' }
}
