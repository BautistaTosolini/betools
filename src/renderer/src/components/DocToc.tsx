import { useEffect, useState, type RefObject } from 'react'

interface Entry {
  level: number
  text: string
}

// Índice del documento, como en Notion: líneas finas a la derecha que, al pasar el mouse, muestran los títulos
// (#, ## y ###). Marca la sección que estás leyendo y un click lleva al título. Se arma con los títulos que hay en
// la vista (también mientras se edita en modo Visual), así que sigue los cambios.
const HEADINGS = 'h1, h2, h3'
const TOP_GAP = 12

const headingsIn = (root: HTMLElement) =>
  [...root.querySelectorAll<HTMLElement>(HEADINGS)].filter((h) => !h.closest('.html-preview, pre') && h.textContent?.trim())

export function DocToc({ scrollRef }: { scrollRef: RefObject<HTMLDivElement | null> }) {
  const [entries, setEntries] = useState<Entry[]>([])
  const [active, setActive] = useState(0)

  useEffect(() => {
    const root = scrollRef.current
    if (!root) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const scan = () => {
      const next = headingsIn(root).map((h) => ({ level: Number(h.tagName[1]), text: h.textContent!.trim() }))
      setEntries((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next))
      track()
    }
    // La sección actual: el último título que ya pasó por arriba de la vista.
    const track = () => {
      const top = root.getBoundingClientRect().top + TOP_GAP + 8
      const hs = headingsIn(root)
      let i = 0
      hs.forEach((h, k) => {
        if (h.getBoundingClientRect().top <= top) i = k
      })
      // Al final del documento cuenta el último título, aunque no llegue arriba.
      if (root.scrollTop + root.clientHeight >= root.scrollHeight - 2 && hs.length) i = hs.length - 1
      setActive(i)
    }
    scan()
    const mo = new MutationObserver(() => {
      clearTimeout(timer)
      timer = setTimeout(scan, 200)
    })
    mo.observe(root, { childList: true, subtree: true, characterData: true })
    root.addEventListener('scroll', track, { passive: true })
    return () => {
      mo.disconnect()
      clearTimeout(timer)
      root.removeEventListener('scroll', track)
    }
  }, [scrollRef])

  // Con menos de dos títulos no hay nada que navegar.
  if (entries.length < 2) return null
  const min = Math.min(...entries.map((e) => e.level))

  const go = (i: number) => {
    const root = scrollRef.current
    const h = root && headingsIn(root)[i]
    if (!root || !h) return
    root.scrollTo({ top: root.scrollTop + h.getBoundingClientRect().top - root.getBoundingClientRect().top - TOP_GAP, behavior: 'smooth' })
    setActive(i)
  }

  return (
    <nav className="doc-toc" aria-label="Table of contents">
      <div className="doc-toc-lines" aria-hidden>
        {entries.map((e, i) => (
          <span key={i} className={`toc-line l${e.level - min} ${i === active ? 'on' : ''}`} />
        ))}
      </div>
      <ul className="doc-toc-list">
        {entries.map((e, i) => (
          <li key={i}>
            <button className={`toc-item l${e.level - min} ${i === active ? 'on' : ''}`} title={e.text} onClick={() => go(i)}>
              {e.text}
            </button>
          </li>
        ))}
      </ul>
    </nav>
  )
}
