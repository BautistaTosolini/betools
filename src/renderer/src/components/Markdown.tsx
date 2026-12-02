import { memo, useLayoutEffect, useMemo, useRef } from 'react'
import { Marked } from 'marked'
import DOMPurify from 'dompurify'
import { highlightLang, langLabel } from '../highlight'

// Markdown → HTML saneado con DOMPurify (Rendered y visor de documentos); los bloques ```html se muestran además como vista previa en un iframe aislado
// (sandbox sin scripts) para que sus estilos no afecten a la app.

const md = new Marked({ gfm: true, breaks: false })
md.use({
  renderer: {
    code(token) {
      const lang = (token.lang ?? '').trim().split(/\s+/)[0]
      if (lang.toLowerCase() !== 'html' || !token.text.trim()) return codeBlock(token.text, lang)
      const src = encodeURIComponent(token.text)
      const code = token.text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      return `<div class="html-preview" data-src="${src}"></div><details class="html-source"><summary>HTML source</summary><pre><code>${code}</code></pre></details>`
    }
  }
})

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

function toHtml(markdown: string): string {
  const raw = md.parse(markdown, { async: false }) as string
  return DOMPurify.sanitize(raw, { FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select'], ADD_ATTR: ['data-src'] })
}

// Monta las vistas previas HTML dentro de iframes aislados y ajusta su alto al contenido.
function mountPreviews(root: HTMLElement): void {
  root.querySelectorAll<HTMLDivElement>('.html-preview[data-src]').forEach((el) => {
    if (el.querySelector('iframe')) return
    const frame = document.createElement('iframe')
    // allow-same-origin sin allow-scripts: el HTML no puede ejecutar nada, pero se puede medir su alto.
    frame.setAttribute('sandbox', 'allow-same-origin')
    frame.srcdoc =
      // Tema oscuro forzado (fondos y textos) para que todo combine con la app, aunque el HTML traiga los suyos.
      // El <style> va al final para ganarle a los estilos del propio HTML.
      '<!doctype html><meta charset="utf-8">' +
      decodeURIComponent(el.dataset.src ?? '') +
      '<style>:root{color-scheme:dark}html,body{background:#0f0f11!important;overflow:hidden}' +
      'body{margin:8px;font:13px system-ui,sans-serif}' +
      '*{background-color:transparent!important;color:#e9ebed!important;border-color:#414141!important;box-shadow:none!important}' +
      'a,a *{color:#42b4ff!important}th,thead td{background-color:#242424!important}' +
      'table{border-collapse:collapse}td,th{border:1px solid #414141;padding:4px 8px}</style>'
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
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const html = useMemo(() => toHtml(text), [text])
  useLayoutEffect(() => {
    if (ref.current) mountPreviews(ref.current)
  }, [html])
  return <div ref={ref} className="md" dangerouslySetInnerHTML={{ __html: html }} />
})

