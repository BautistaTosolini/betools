import { LiveLines, UpdateBar } from './CliStatus'
import { cancelUnsent, clearPrompt, flatMessage, lastSent, rememberSent, sendNowKeys, sendPrompt } from '../send-prompt'
import { sameMessage, sameTail, tailOf, useScreenSync } from '../screen-sync'
import { getDraft, setDraft } from '../drafts'
import { headerParts } from '../menu-header'
import { applySlash, slashAt } from '../slash-token'
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Markdown } from './Markdown'
import { isImagePath, isVideoPath, mediaUrl } from '../../../shared/file-kinds'
import type { ConversationItem, SessionStatus, SlashCommand, ToolCall } from '../../../shared/types'
import { onScreen, screenLines } from '../term-registry'
import { highlightLang, langLabel } from '../highlight'
import { hintKeys, KEYS, parseDialog, SUBMIT_N, textAnswerKeys, type Dialog, type Form, type Menu } from '../menu-parser'
import { keyToTerm } from '../panel-nav'
import { TuiPanel } from './TuiPanel'
import { FindBar } from './FindBar'
import { useFindKey } from '../find-key'
import { useZoom } from '../zoom'
import { useDraft } from '../drafts'
import { readActivity, readCliInput, readLive, readQueued, type Activity, type CliInput, type Live } from '../term-registry'

const api = window.clawhip

// Vista de la conversación (leída del transcript) con caja de respuesta y menús de Claude.

// Claude Code guarda lo que pegás envuelto en <pasted_content id="…">…</pasted_content>: se muestra como un
// bloque desplegable en vez de las etiquetas.
const PASTE_RE = /<pasted_content id="([^"]*)">\n?([\s\S]*?)\n?<\/pasted_content(?: id="[^"]*")?>/g

// A pasted block this short shows open: folding it hides more than it tidies up.
const SHORT_PASTE = 12

function UserText({ text }: { text: string }) {
  const parts: { kind: 'text' | 'paste'; text: string }[] = []
  let last = 0
  for (const m of text.matchAll(PASTE_RE)) {
    const before = text.slice(last, m.index).trim()
    if (before) parts.push({ kind: 'text', text: before })
    parts.push({ kind: 'paste', text: m[2] })
    last = (m.index ?? 0) + m[0].length
  }
  const after = text.slice(last).trim()
  if (after) parts.push({ kind: 'text', text: after })
  return (
    <>
      {parts.map((p, i) =>
        p.kind === 'text' ? (
          <div key={i} className="msg-text">
            {p.text}
          </div>
        ) : (
          <details key={i} className="paste" open={p.text.split('\n').length <= SHORT_PASTE}>
            <summary>
              Pasted text <span className="muted">· {p.text.split('\n').length} lines</span>
              <span className="paste-preview">{p.text.split('\n')[0].slice(0, 90)}</span>
            </summary>
            <pre>{p.text}</pre>
          </details>
        )
      )}
    </>
  )
}

// Un formateador y un caché por instante: con miles de mensajes, toLocaleString por mensaje se notaba al cambiar de
// sesión.
const timeFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
const timeCache = new Map<string, string>()
const time = (iso: string) => {
  let s = timeCache.get(iso)
  if (s === undefined) {
    const d = new Date(iso)
    s = isNaN(d.getTime()) ? '' : timeFmt.format(d)
    if (timeCache.size > 20000) timeCache.clear()
    timeCache.set(iso, s)
  }
  return s
}

// Conversaciones de las últimas sesiones abiertas, al día con los avisos del proceso principal: volver a una sesión
// no vuelve a pedir la conversación entera (con imágenes pueden ser decenas de MB y se notaba al cambiar).
const CONV_CACHE_MAX = 4
const convCache = new Map<string, ConversationItem[]>()
// Se registra al cargar el módulo: así corre antes que el de cada vista, que lee el caché ya actualizado.
api?.onConversation?.((sid, start, add) => {
  const prev = convCache.get(sid)
  if (prev) convCache.set(sid, [...prev.slice(0, start), ...add])
})
function cacheConversation(id: string, list: ConversationItem[]): ConversationItem[] {
  convCache.delete(id)
  convCache.set(id, list)
  while (convCache.size > CONV_CACHE_MAX) convCache.delete(convCache.keys().next().value as string)
  return list
}

type Block = { kind: 'item'; item: ConversationItem; key: number } | { kind: 'tools'; items: ConversationItem[]; key: number }

// Herramientas consecutivas se agrupan en una sola línea desplegable.
function toBlocks(items: ConversationItem[], offset: number): Block[] {
  const out: Block[] = []
  items.forEach((item, i) => {
    if (item.withdrawn) return
    const last = out[out.length - 1]
    // Files Claude sent are for you to see, not one more folded tool.
    if (item.kind === 'tool' && !(item.tool?.sent && item.tool.done && !item.tool.error)) {
      if (last?.kind === 'tools') last.items.push(item)
      else out.push({ kind: 'tools', items: [item], key: offset + i })
    } else out.push({ kind: 'item', item, key: offset + i })
  })
  return out
}

const PAGE = 200

export { IMAGE_PASTE_MS, SEND_NOW } from '../send-prompt'

// Miniaturas de imágenes; un click abre la imagen grande (Esc o un click la cierra).
function Thumbs({ urls, onRemove }: { urls: string[]; onRemove?: (i: number) => void }) {
  const [big, setBig] = useState<string | null>(null)
  useEffect(() => {
    if (!big) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      setBig(null)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [big])
  return (
    <div className="thumbs">
      {urls.map((u, i) => (
        <div key={i} className="thumb">
          <img src={u} alt={`Image ${i + 1}`} title="Click to enlarge" onClick={() => setBig(u)} />
          {onRemove && (
            <button className="thumb-remove" title="Remove image" onClick={() => onRemove(i)}>
              ×
            </button>
          )}
        </div>
      ))}
      {big && (
        <div className="lightbox" role="dialog" aria-label="Image" onClick={() => setBig(null)}>
          <img src={big} alt="" />
        </div>
      )}
    </div>
  )
}

const IMAGE_TYPES = /^image\/(png|jpeg|gif|webp)$/
const imageFiles = (list: FileList | null | undefined) => [...(list ?? [])].filter((f) => IMAGE_TYPES.test(f.type))

// Diálogo que Claude muestra en la terminal (leído de la pantalla), actualizado en cada escritura: un menú o
// formulario conocido, o el panel de un comando (/usage, /config…).
function useDialog(id: string): Dialog | null {
  const [dialog, setDialog] = useState<Dialog | null>(null)
  useEffect(() => {
    let raf = 0
    const read = () => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        const next = parseDialog(screenLines(id))
        setDialog((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next))
      })
    }
    read()
    const off = onScreen(id, read)
    return () => {
      off()
      cancelAnimationFrame(raf)
    }
  }, [id])
  return dialog
}


// Elegir una opción moviendo el cursor con flechas y confirmando, en vez de mandar el número: en algunos
// menús (p. ej. la opción "Type something" de AskUserQuestion) el número se escribía como texto y se acumulaba.
// Las teclas van de a una (la TUI no siempre separa varias secuencias llegadas juntas).
// busyUntil: hasta cuándo hay teclas en camino (más el redibujo), para que lo siguiente parta de la pantalla nueva.
const busyUntil = new Map<string, number>()
function sendKeys(id: string, keys: string[], gap = 35): void {
  keys.forEach((k, i) => setTimeout(() => api.input(id, k), i * gap))
  busyUntil.set(id, Math.max(busyUntil.get(id) ?? 0, Date.now() + keys.length * gap + 150))
}

// 'text': era la opción de escribir ("Type something."): solo se lleva el cursor ahí, sin Enter (con Enter y vacía,
// Claude Code rechaza la pregunta), y la respuesta se escribe en la caja.
export function chooseOption(id: string, menu: Menu, n: number): boolean | 'text' {
  const target = menu.options.findIndex((o) => o.n === n)
  const cur = menu.options.findIndex((o) => o.selected)
  if (target < 0) return false
  const opt = menu.options[target]
  const isText = menu.input?.kind === 'type' && menu.input.n === n
  const confirm = opt.checked !== null ? KEYS.space : KEYS.enter
  if (cur < 0) {
    if (isText) return 'text'
    // Submit no tiene número: sin cursor a la vista no hay cómo llegar.
    if (n === SUBMIT_N) return false
    sendKeys(id, [String(n)])
    return true
  }
  const d = target - cur
  const moves = Array(Math.abs(d)).fill(d > 0 ? KEYS.down : KEYS.up)
  sendKeys(id, isText ? moves : [...moves, confirm])
  return isText ? 'text' : true
}

// Respuesta escrita: en la opción de texto (o como "No, and tell Claude…" en un permiso). false si el diálogo no
// acepta texto: así nunca se confirma otra opción por accidente.
async function answerWithText(id: string, text: string): Promise<boolean> {
  // Si recién se eligió algo (p. ej. con el número), se espera a que la pantalla muestre dónde quedó el cursor.
  const wait = (busyUntil.get(id) ?? 0) - Date.now()
  if (wait > 0) await new Promise((r) => setTimeout(r, wait))
  const d = parseDialog(screenLines(id))
  const keys = d?.kind === 'menu' ? textAnswerKeys(d.menu, text) : null
  if (!keys) return false
  // El texto va de una vez; el Enter, con un respiro para que la TUI lo tome.
  const head = keys.slice(0, -1)
  sendKeys(id, head, 60)
  setTimeout(() => api.input(id, KEYS.enter), head.length * 60 + 150)
  return true
}

// Tras elegir, las opciones quedan bloqueadas hasta que el menú cambie (o 1,5 s): un doble clic no
// manda dos selecciones.
// El ref bloquea al instante (dos clics en el mismo frame); el estado solo atenúa las opciones.
function useMenuLock(menu: Menu): [boolean, () => boolean] {
  const [locked, setLocked] = useState(false)
  const ref = useRef(false)
  const sig = JSON.stringify(menu)
  useEffect(() => {
    ref.current = false
    setLocked(false)
  }, [sig])
  useEffect(() => {
    if (!locked) return
    const t = setTimeout(() => {
      ref.current = false
      setLocked(false)
    }, 1500)
    return () => clearTimeout(t)
  }, [locked])
  const take = () => {
    if (ref.current) return false
    ref.current = true
    setLocked(true)
    return true
  }
  return [locked, take]
}

// Teclas para llevar el foco del formulario al campo `target` (fields.length = fila Accept/Decline). Un campo
// desplegado se cierra antes con ←, porque ahí ↑/↓ recorren sus opciones.
function formMove(form: Form, target: number): string[] {
  const i = form.fields.findIndex((f) => f.focused)
  const cur = form.button ? form.fields.length : i
  if (cur < 0) return []
  const keys: string[] = form.fields[cur]?.expanded ? [KEYS.left] : []
  const d = target - cur
  return [...keys, ...Array(Math.abs(d)).fill(d > 0 ? KEYS.down : KEYS.up)]
}

const FORM_MARK = { required: '*', done: '✓', error: '!', '': '' } as const

// Formulario de un servidor MCP: cada campo es una fila; el enfocado muestra sus opciones. Accept/Decline
// recorren los campos hasta los botones de la TUI (al bajar del último campo el foco cae en Accept).
function FormPanel({ id, menu, form }: { id: string; menu: Menu; form: Form }) {
  const key = (k: string) => api.input(id, k)
  const [locked, take] = useMenuLock(menu)
  const run = (keys: string[]) => {
    if (keys.length && take()) sendKeys(id, keys)
  }
  const clickField = (i: number) => {
    const f = form.fields[i]
    if (!f.focused || form.button) return run(formMove(form, i))
    if (f.kind === 'choice' && !f.expanded) run([KEYS.right])
    else if (f.kind === 'bool') run([KEYS.space])
    else if (f.kind === 'text') document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus()
  }
  const clickChoice = (j: number, choices: Form['fields'][number]['choices']) => {
    const d = j - choices.findIndex((c) => c.cursor)
    run([...Array(Math.abs(d)).fill(d > 0 ? KEYS.down : KEYS.up), KEYS.space])
  }
  const answer = (b: 'accept' | 'decline') => {
    const keys = form.button ? [] : formMove(form, form.fields.length)
    const at = form.button ?? 'accept'
    if (at !== b) keys.push(b === 'decline' ? KEYS.right : KEYS.left)
    run([...keys, KEYS.enter])
  }
  return (
    <div className="menu-panel">
      <div className="menu-eyebrow">
        <span className="menu-badge">Needs your input</span>
      </div>
      {menu.header.filter((l) => l.trim()).map((l, i) =>
        i === 0 ? (
          <h3 key={i} className="menu-question">{l.trim()}</h3>
        ) : (
          <p key={i} className="menu-label">{l.trim()}</p>
        )
      )}
      <div className={`menu-options ${locked ? 'locked' : ''}`} role="listbox">
        {form.fields.map((f, i) => (
          <div key={i} className="form-field">
            <button
              role="option"
              aria-selected={f.focused && !form.button}
              className={`menu-option ${f.focused && !form.button ? 'on' : ''}`}
              disabled={locked}
              onClick={() => clickField(i)}
            >
              <span className={`form-mark ${f.status}`}>{FORM_MARK[f.status]}</span>
              <span className="menu-option-text">
                <span>
                  {f.label}
                  <span className={`form-value ${f.value ? '' : 'empty'}`}>
                    {f.kind === 'bool' ? (f.value === '☒' ? 'Yes' : 'No') : f.value || (f.kind === 'text' && f.focused ? 'type below' : 'not set')}
                  </span>
                </span>
                {f.desc.length > 0 && <small>{f.desc.join(' ')}</small>}
              </span>
              {f.focused && !form.button && f.kind === 'choice' && !f.expanded && <span className="menu-enter">choose ▸</span>}
              {f.focused && !form.button && f.kind === 'bool' && <span className="menu-enter">toggle</span>}
            </button>
            {f.expanded && f.choices.length > 0 && (
              <div className="form-choices">
                {f.choices.map((c, j) => (
                  <button
                    key={j}
                    className={`menu-option ${c.cursor ? 'on' : ''}`}
                    disabled={locked}
                    onClick={() => clickChoice(j, f.choices)}
                  >
                    <span className={`menu-check ${c.on ? 'on' : ''}`} />
                    <span className="menu-option-text"><span>{c.label}</span></span>
                  </button>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>
      <div className="menu-keys">
        <button className="key" onClick={() => key(KEYS.up)} title="Up">↑</button>
        <button className="key" onClick={() => key(KEYS.down)} title="Down">↓</button>
        <span style={{ flex: 1 }} />
        <button className="btn-sm ghost" onClick={() => key(KEYS.esc)} title="Esc">Cancel</button>
        <button className={`btn-sm ${form.button === 'decline' ? 'primary' : ''}`} disabled={locked} onClick={() => answer('decline')}>Decline</button>
        <button className={`btn-sm ${form.button === 'decline' ? '' : 'primary'}`} disabled={locked} onClick={() => answer('accept')}>Accept</button>
      </div>
    </div>
  )
}

// Comando de un permiso: bloque de código con colores (Bash), su lenguaje y un botón para copiarlo. Si es largo, se
// desplaza dentro del bloque.
function CommandBlock({ text, lang, cut }: { text: string; lang: string; cut?: boolean }) {
  const [copied, setCopied] = useState(false)
  const lines = highlightLang(text, lang)
  return (
    <div className="menu-command">
      <div className="menu-command-bar">
        <span>{lang ? langLabel(lang) : 'Command'}</span>
        <button
          className="menu-command-copy"
          onClick={() => {
            void api.writeClipboard(text)
            setCopied(true)
            setTimeout(() => setCopied(false), 1200)
          }}
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      {cut && <p className="menu-command-cut">Only the end of this command fits on Claude's screen: the CLI tab has all of it.</p>}
      <pre>
        <code>
          {lines
            ? lines.map((toks, li) => (
                <span key={li}>
                  {toks.map((t, k) => (t.kind === 'plain' ? t.text : <span key={k} className={`tok-${t.kind}`}>{t.text}</span>))}
                  {li < lines.length - 1 ? '\n' : ''}
                </span>
              ))
            : text}
        </code>
      </pre>
    </div>
  )
}

function MenuPanel({ id, menu, onText }: { id: string; menu: Menu; onText(): void }) {
  if (menu.form) return <FormPanel id={id} menu={menu} form={menu.form} />
  return <ChoicePanel id={id} menu={menu} onText={onText} />
}

function ChoicePanel({ id, menu, onText }: { id: string; menu: Menu; onText(): void }) {
  const key = (k: string) => api.input(id, k)
  const [locked, take] = useMenuLock(menu)
  const choose = (n: number) => {
    if (menu.input?.kind === 'type' && menu.input.n === n) {
      // Sin bloquear: solo mueve el cursor; la respuesta se escribe en la caja.
      chooseOption(id, menu, n)
      onText()
      return
    }
    if (take()) chooseOption(id, menu, n)
  }
  // Atajos de la línea de ayuda ("s to use this session only", "Tab to amend") y de líneas como
  // "◐ Medium effort (default) ←/→ to adjust" (/model).
  const extra = hintKeys([menu.hint, ...menu.header.filter((l) => l.includes('←/→')).map((l) => l.trim().replace(/^.*?(←\/→ to)/, '$1'))].join(' · '))
  const { tabs, rest, qi } = headerParts(menu.header)
  const title = rest.find((r) => r.kind === 'title')
  const multiTab = tabs.length > 1
  return (
    <div className="menu-panel">
      <div className="menu-eyebrow">
        <span className="menu-badge">
          <span className="menu-badge-dot" />
          Needs your input
        </span>
        {title && <span className="menu-kind">{title.text}</span>}
        {tabs.map((t, i) => (
          <span key={i} className={`menu-tab ${/^[☒✔✓■]/.test(t) ? 'done' : ''}`}>
            {t.replace(/^[☐☒✔✓□■]\s*/, '')}
          </span>
        ))}
      </div>
      {rest.map((r, i) =>
        r.kind === 'title' ? null : r.kind === 'tip' ? (
          <p key={i} className="menu-tip">
            <span className="menu-tip-label">Tip</span> {r.text}
          </p>
        ) : r.kind === 'block' ? (
          <CommandBlock key={i} text={r.text} lang={/bash|shell|command/i.test(title?.text ?? '') || r.cut ? 'bash' : ''} cut={r.cut} />
        ) : r.kind === 'bullet' ? (
          <p key={i} className={`menu-bullet ${r.text.startsWith('→') ? 'answer' : ''}`}>{r.text}</p>
        ) : r.kind === 'code' ? (
          <code key={i} className="menu-code">{r.text}</code>
        ) : i === qi ? (
          <h3 key={i} className="menu-question">{r.text}</h3>
        ) : (
          <p key={i} className="menu-label">{r.text}</p>
        )
      )}
      {menu.options.length > 0 && (
        <div className={`menu-options ${locked ? 'locked' : ''}`} role="listbox">
          {menu.options.map((o) => (
            <button
              key={o.n}
              role="option"
              aria-selected={o.selected}
              className={`menu-option ${o.selected ? 'on' : ''} ${/^Yes\b/.test(o.label) ? 'o-yes' : /^No\b/.test(o.label) ? 'o-no' : ''}`}
              disabled={locked}
              onClick={() => choose(o.n)}
            >
              {o.n === SUBMIT_N ? <kbd>↵</kbd> : <kbd>{o.n}</kbd>}
              {o.checked !== null && <span className={`menu-check ${o.checked ? 'on' : ''}`} />}
              <span className="menu-option-text">
                <span>{o.label}</span>
                {o.detail.length > 0 && <small>{o.detail.join(' · ')}</small>}
              </span>
              {menu.input?.kind === 'type' && menu.input.n === o.n ? (
                <span className="menu-enter">write below ✎</span>
              ) : (
                o.selected && <span className="menu-enter">↵</span>
              )}
            </button>
          ))}
        </div>
      )}
      <div className="menu-keys">
        {multiTab && (
          <>
            <button className="key" onClick={() => key(KEYS.left)} title="Previous question">←</button>
            <button className="key" onClick={() => key(KEYS.right)} title="Next question">→</button>
          </>
        )}
        <button className="key" onClick={() => key(KEYS.up)} title="Up">↑</button>
        <button className="key" onClick={() => key(KEYS.down)} title="Down">↓</button>
        {menu.options.some((o) => o.checked !== null) && (
          <button className="key" onClick={() => key(KEYS.space)} title="Toggle">Space</button>
        )}
        {extra
          .filter((k) => !(k.label === 'Space' && menu.options.some((o) => o.checked !== null)))
          // Con varias preguntas, ← y → ya tienen sus botones.
          .filter((k) => !(multiTab && /^[←→]$/.test(k.label)))
          .map((k) => (
            <button key={k.label + k.title} className="key wide" title={k.title} onClick={() => k.keys.forEach((s) => key(s))}>
              <kbd>{k.label}</kbd> {k.title}
            </button>
          ))}
        <span style={{ flex: 1 }} />
        <button className="btn-sm ghost" onClick={() => key(KEYS.esc)}>Cancel</button>
        <button className="btn-sm primary" onClick={() => key(KEYS.enter)}>Confirm</button>
      </div>
    </div>
  )
}

// Teclas que, con un menú abierto y la caja vacía, van directo al menú.
const MENU_KEYS: Record<string, string> = {
  ArrowUp: KEYS.up,
  ArrowDown: KEYS.down,
  ArrowLeft: KEYS.left,
  ArrowRight: KEYS.right,
  Enter: KEYS.enter,
  Escape: KEYS.esc,
  Tab: KEYS.tab,
  ' ': KEYS.space
}

// Texto sin enviar que quedó en el prompt de la CLI (p. ej. un pegado largo que no se puede traer como texto).
function useCliInput(id: string): CliInput | null {
  const [v, setV] = useState<CliInput | null>(null)
  useEffect(() => {
    let raf = 0
    const read = () => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        const next = readCliInput(id)
        setV((prev) => (prev?.text === next?.text ? prev : next))
      })
    }
    read()
    const off = onScreen(id, read)
    return () => {
      off()
      cancelAnimationFrame(raf)
    }
  }, [id])
  return v
}

// The notice of text left in the CLI prompt waits until it stays there: a message on its way (typed, then Enter) and one
// just cancelled pass through that box for a moment.
function useSettled(cli: CliInput | null): CliInput | null {
  const [v, setV] = useState<CliInput | null>(null)
  useEffect(() => {
    if (!cli?.text) return setV(cli)
    const t = setTimeout(() => setV(cli), 900)
    return () => clearTimeout(t)
  }, [cli])
  return v
}

// Lista de comandos por sesión. Se precarga al abrir la sesión: primero la rápida (disco y lista fija, al
// instante) y después la completa (init de Claude Code, unos segundos la primera vez por carpeta).
const slashCache = new Map<string, { list: SlashCommand[] | null; full: boolean; at: number; subs: Set<(l: SlashCommand[]) => void> }>()
function watchSlash(id: string, cb: (l: SlashCommand[]) => void): () => void {
  let e = slashCache.get(id)
  // Se vuelve a pedir pasados 10 minutos (skills nuevas, plugins); la lista vieja sirve mientras tanto.
  if (!e || Date.now() - e.at > 10 * 60_000) {
    const entry = { list: e?.list ?? null, full: false, at: Date.now(), subs: e?.subs ?? new Set<(l: SlashCommand[]) => void>() }
    slashCache.set(id, (e = entry))
    const set = (l: SlashCommand[], full: boolean) => {
      if (entry.full && !full) return
      entry.list = l
      entry.full = full
      entry.subs.forEach((f) => f(l))
    }
    api.listSlashCommands(id, true).then((l) => set(l, false), () => {})
    api.listSlashCommands(id).then((l) => set(l, true), () => {})
  }
  e.subs.add(cb)
  if (e.list) cb(e.list)
  const subs = e.subs
  return () => void subs.delete(cb)
}

function rank(list: SlashCommand[], q: string): SlashCommand[] {
  const query = q.toLowerCase()
  // Sin filtro, en orden alfabético como la CLI (si no, quedaban primero las skills, en el orden del init).
  if (!query) return [...list].sort((a, b) => a.name.localeCompare(b.name))
  const scored: [number, SlashCommand][] = []
  for (const c of list) {
    const n = c.name.toLowerCase()
    const short = n.includes(':') ? n.slice(n.indexOf(':') + 1) : n
    const score = n.startsWith(query) ? 0 : short.startsWith(query) ? 1 : n.includes(query) ? 2 : c.description.toLowerCase().includes(query) ? 3 : -1
    if (score >= 0) scored.push([score, c])
  }
  return scored.sort((a, b) => a[0] - b[0] || a[1].name.localeCompare(b[1].name)).map((x) => x[1])
}

const SOURCE_LABEL: Record<SlashCommand['source'], string> = { builtin: 'claude', user: 'skill', project: 'project', plugin: 'plugin' }

type PendingImage = { path: string; url: string }
const pendingImages = new Map<string, PendingImage[]>()
const imageListeners = new Set<() => void>()

// A message that Claude took back (cancelled before any reply, or undone with Rewind) returns to the message box, before
// what you were writing, with its images.
function bringBack(id: string, text: string, images: PendingImage[] = []): void {
  const draft = getDraft(id)
  setDraft(id, draft && text ? `${text}\n\n${draft}` : text || draft)
  if (!images.length) return
  pendingImages.set(id, [...images, ...(pendingImages.get(id) ?? [])])
  imageListeners.forEach((f) => f())
}

function usePendingImages(id: string): [PendingImage[], (next: PendingImage[] | ((l: PendingImage[]) => PendingImage[])) => void] {
  const [v, setV] = useState<PendingImage[]>(() => pendingImages.get(id) ?? [])
  useEffect(() => {
    const read = () => setV(pendingImages.get(id) ?? [])
    read()
    imageListeners.add(read)
    return () => void imageListeners.delete(read)
  }, [id])
  const set = useCallback(
    (next: PendingImage[] | ((l: PendingImage[]) => PendingImage[])) => {
      const cur = pendingImages.get(id) ?? []
      const value = typeof next === 'function' ? next(cur) : next
      if (value.length) pendingImages.set(id, value)
      else pendingImages.delete(id)
      setV(value)
    },
    [id]
  )
  return [v, set]
}

function Composer({ id, status, visible, onOpenCli, tools }: { id: string; status: SessionStatus; visible: boolean; onOpenCli(): void; tools?: ReactNode }) {
  const [text, setText] = useDraft(id)
  const cli = useSettled(useCliInput(id))
  // Imágenes pegadas, arrastradas o elegidas: ya guardadas en un archivo (path) y su vista previa (url). Quedan por
  // sesión fuera del componente, como el texto: al cambiar de pestaña o de sesión y volver, siguen ahí.
  const [images, setImages] = usePendingImages(id)
  const fileRef = useRef<HTMLInputElement>(null)
  const addImages = async (files: File[]) => {
    for (const f of files) {
      try {
        const path = await api.saveAttachment(new Uint8Array(await f.arrayBuffer()), f.type)
        setImages((l) => [...l, { path, url: URL.createObjectURL(f) }])
      } catch (err) {
        setFlash(`Could not attach ${f.name || 'the image'}: ${(err as Error).message}`)
      }
    }
  }
  const removeImage = (i: number) =>
    setImages((l) => {
      URL.revokeObjectURL(l[i].url)
      return l.filter((_, k) => k !== i)
    })
  // Autocompletado de "/": en la palabra "/algo" donde está el cursor, en cualquier parte del mensaje.
  const [caret, setCaret] = useState(text.length)
  const slashTok = useMemo(() => slashAt(text, Math.min(caret, text.length)), [text, caret])
  const slashQuery = slashTok?.query ?? null
  const [commands, setCommands] = useState<SlashCommand[] | null>(null)
  const [pick, setPick] = useState(0)
  const [dismissed, setDismissed] = useState<string | null>(null)
  useEffect(() => {
    setCommands(null)
    return watchSlash(id, setCommands)
  }, [id])
  const matches = useMemo(() => (slashQuery !== null && commands ? rank(commands, slashQuery).slice(0, 50) : []), [slashQuery, commands])
  const showSlash = slashQuery !== null && dismissed !== text
  useEffect(() => setPick(0), [slashQuery])
  const listRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    listRef.current?.querySelector('.slash-item.on')?.scrollIntoView({ block: 'nearest' })
  }, [pick])
  const accept = (c: SlashCommand) => {
    const next = slashTok ? applySlash(text, slashTok, c.name) : { text: `/${c.name} `, caret: c.name.length + 2 }
    setText(next.text)
    setCaret(next.caret)
    pendingCaret.current = next.caret
  }
  const ref = useRef<HTMLTextAreaElement>(null)
  // El cursor tras completar un comando se pone apenas React escribe el texto nuevo, antes de la próxima tecla.
  // Con requestAnimationFrame llegaba un frame tarde y, escribiendo rápido, devolvía el cursor atrás de letras ya
  // tipeadas ("/resume then" quedaba "/resume hent").
  const pendingCaret = useRef<number | null>(null)
  useLayoutEffect(() => {
    const el = ref.current
    const at = pendingCaret.current
    if (!el || at === null) return
    pendingCaret.current = null
    el.focus()
    el.setSelectionRange(at, at)
  }, [text])
  const dialog = useDialog(id)
  const menu = dialog?.kind === 'menu' ? dialog.menu : null
  const panel = dialog?.kind === 'panel' ? dialog.panel : null
  // Menú sin respuesta escrita (p. ej. un permiso viejo o /model): la caja no manda texto, para no confirmar
  // una opción por accidente.
  const noText = !!menu && !menu.form && !menu.input
  const [flash, setFlash] = useState<string | null>(null)
  useEffect(() => setFlash(null), [!!menu, !!panel])
  const lastEsc = useRef(0)

  // Con un diálogo de Claude abierto, las teclas de navegación siguen llegando aunque el foco haya salido de la caja
  // (un clic en la pregunta, en una opción o en el comando lo deja en el panel o en ninguna parte). Se manejan
  // igual que en la caja y el foco vuelve a ella, así las siguientes van por el camino de siempre.
  const textRef = useRef(text)
  textRef.current = text
  useEffect(() => {
    if (!visible || (!menu && !panel)) return
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey) return
      const a = document.activeElement as HTMLElement | null
      const inDialog = !!a?.closest('.menu-panel')
      if (a && a !== document.body && !inDialog) return
      if (a && inDialog && a.matches('input, textarea, select, [contenteditable]')) return
      // Botones que no son opciones (Copy, Cancel, Confirm…): Enter y Espacio los activan.
      if ((e.key === 'Enter' || e.key === ' ') && a?.tagName === 'BUTTON' && !a.classList.contains('menu-option')) return
      if (document.querySelector('.modal, [role="dialog"]')) return
      let k: string | null = null
      if (panel) k = keyToTerm(e)
      else if (menu) {
        if (/^[0-9]$/.test(e.key) && !menu.form) {
          e.preventDefault()
          if (!e.repeat) chooseOption(id, menu, Number(e.key))
          ref.current?.focus()
          return
        }
        if (!textRef.current) k = MENU_KEYS[e.key] ?? null
      }
      if (k === null) return
      e.preventDefault()
      api.input(id, k)
      ref.current?.focus()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [visible, menu, panel, id])
  const working = status === 'working'
  const off = status === 'stopped' || status === 'exited'

  // Alto automático hasta 10 líneas.
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = '0px'
    el.style.height = Math.min(el.scrollHeight, 200) + 'px'
  }, [text])

  // Al aparecer un menú, el foco va a la caja para poder usar el teclado (números, flechas, Enter, Esc).
  useEffect(() => {
    if (menu || panel) ref.current?.focus()
  }, [!!menu, !!panel])

  // Esc detiene a Claude (o cierra el menú) desde cualquier parte de Rendered, no solo con el foco en la caja.
  // Ctrl+C queda para copiar. Se ignora si el foco está en otro campo o diálogo, o si el autocompletado está abierto
  // (ahí Esc lo cierra). Shift+Tab cambia el modo de permisos también desde cualquier parte de Rendered (en la caja
  // lo maneja su onKeyDown). Ninguno de los dos actúa con Rendered oculto (otra pestaña de la sesión).
  const escFor = useRef(0)
  // The message Claude already started with (or finished): Esc is no longer about it.
  const startedFor = useRef(0)
  useEffect(() => {
    if (status === 'working' || status === 'done') startedFor.current = lastSent(id)?.at ?? 0
  }, [id, status])
  const keys = useRef({ working, menu: !!(menu || panel), slash: showSlash, visible })
  keys.current = { working, menu: !!(menu || panel), slash: showSlash, visible }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const k = keys.current
      if (!k.visible || e.ctrlKey || e.altKey || e.metaKey) return
      // A video in full screen: Esc leaves full screen, it does not stop Claude.
      if (document.fullscreenElement) return
      const t = e.target as HTMLElement | null
      const inChat = !t || t === document.body || t === ref.current || !!t.closest?.('.conversation-wrap')
      const blocked = !inChat || !!document.querySelector('[role="dialog"], .modal, .dialog, .kebab .menu')
      if (e.key === 'Tab' && e.shiftKey) {
        if (blocked || k.menu || t === ref.current) return
        // Un botón o link de la conversación con foco: Shift+Tab es del modo, no para mover el foco.
        e.preventDefault()
        e.stopPropagation()
        api.input(id, '\x1b[Z')
        return
      }
      if (e.key !== 'Escape' || e.shiftKey || e.repeat) return
      // Right after sending, the status is not "working" yet: Esc already cancels the message.
      const s = lastSent(id)
      const justSent = !!s && Date.now() - s.at < 2500 && !k.menu && !k.working && escFor.current !== s.at && startedFor.current !== s.at
      if (k.slash || !(k.working || k.menu || justSent)) return
      // With the find bar open, Esc closes it (FindBar handles it), wherever the focus is; it does not stop Claude.
      if (document.querySelector('.find-bar')) return
      if (blocked) return
      e.preventDefault()
      e.stopPropagation()
      if (s && cancelUnsent(id)) return bringBack(id, s.text, s.images)
      if (justSent) escFor.current = s.at
      api.input(id, KEYS.esc)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [id])

  // Blocks pasted in this message that Claude should get as pasted text (see promptWrites).
  const pasted = useRef<string[]>([])
  const send = (now = false) => {
    const t = text.trim()
    if ((!t && !images.length) || off) return
    if (images.length && (menu || panel)) {
      setFlash('Images go in a new message: answer the dialog above first.')
      return
    }
    if (menu?.form) {
      // Formulario MCP: el texto va al campo de texto enfocado.
      api.input(id, t)
      setTimeout(() => api.input(id, '\r'), 120)
    } else if (menu) {
      // Pregunta con "Type something." o permiso ("No, and tell Claude what to do differently"): el texto va ahí.
      if (!menu.input) {
        setFlash('This dialog has no text answer: choose an option above.')
        return
      }
      void answerWithText(id, t)
    } else {
      sendPrompt(id, t, images, now, pasted.current)
      setImages([])
    }
    pasted.current = []
    setText('')
  }

  return (
    <div
      className={`composer ${menu || panel ? 'with-menu' : ''}`}
      onDragOver={(e) => {
        if (!panel && !off && [...e.dataTransfer.items].some((it) => it.kind === 'file')) e.preventDefault()
      }}
      onDrop={(e) => {
        const files = imageFiles(e.dataTransfer.files)
        if (panel || off || !files.length) return
        e.preventDefault()
        void addImages(files)
      }}
    >
      {menu && <MenuPanel id={id} menu={menu} onText={() => requestAnimationFrame(() => ref.current?.focus())} />}
      {panel && <TuiPanel id={id} panel={panel} onFocusKeys={() => ref.current?.focus()} />}
      {flash && <div className="composer-flash">{flash}</div>}
      {showSlash && (
        <div className="slash-pop" ref={listRef}>
          {commands === null && <div className="slash-empty">Loading commands…</div>}
          {commands !== null && matches.length === 0 && <div className="slash-empty">No command or skill matches “/{slashQuery}”.</div>}
          {matches.map((c, i) => (
            <button
              key={c.name}
              className={`slash-item ${i === pick ? 'on' : ''}`}
              onMouseEnter={() => setPick(i)}
              onMouseDown={(e) => {
                e.preventDefault()
                accept(c)
              }}
            >
              <span className="slash-name">/{c.name}</span>
              <span className="slash-desc">{c.description}</span>
              <span className={`slash-src ${c.source}`}>{SOURCE_LABEL[c.source]}</span>
            </button>
          ))}
        </div>
      )}
      {!menu && !panel && cli?.text && (
        <div className="cli-pending">
          <span className="cli-pending-label">In the CLI prompt</span>
          <span className="cli-pending-text" title={cli.text}>
            {cli.text}
          </span>
          <span className="cli-pending-note">Sending from here adds your text after it.</span>
          <button className="btn-sm ghost" onClick={onOpenCli}>
            Open CLI
          </button>
          <button className="btn-sm" onClick={() => api.input(id, '\r')}>
            Send it
          </button>
        </div>
      )}
      {images.length > 0 && <Thumbs urls={images.map((im) => im.url)} onRemove={removeImage} />}
      <textarea
        ref={ref}
        aria-label="Message to Claude"
        rows={1}
        value={text}
        disabled={off}
        spellCheck={false}
        placeholder={
          off
            ? 'Session not running.'
            : panel
              ? 'Keys go to the panel: type to search, ↑/↓ to move, Enter to select, Esc to close'
              : menu?.input?.kind === 'type'
                ? 'Choose a number, or write your own answer and press Enter…'
                : menu?.input?.kind === 'amend'
                  ? 'Choose a number, or write what Claude should do instead (answers No) and press Enter…'
                  : noText
                    ? 'Choose an option with a number or the arrows…'
                    : menu
                      ? 'Type a number, use the arrows, or write an answer…'
              : working
                ? 'Claude is working. Your message is queued…'
                : 'Reply to Claude…  (/ for commands and skills)'
        }
        onChange={(e) => {
          if (panel) return
          setText(e.target.value)
          setCaret(e.target.selectionStart)
          setFlash(null)
        }}
        onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
        onPaste={(e) => {
          // Imagen en el portapapeles (captura, imagen copiada): se adjunta.
          const files = imageFiles(e.clipboardData.files)
          if (!panel && files.length) {
            e.preventDefault()
            void addImages(files)
            return
          }
          // En un panel lo pegado va directo (p. ej. al buscador).
          if (!panel) {
            const t = e.clipboardData.getData('text')
            if (t.length > 800 || t.trim().split('\n').length > 3) pasted.current.push(t)
            return
          }
          e.preventDefault()
          api.input(id, e.clipboardData.getData('text'))
        }}
        onKeyDown={(e) => {
          if (panel) {
            const k = keyToTerm(e)
            if (k !== null) {
              e.preventDefault()
              api.input(id, k)
            }
            return
          }
          // Shift+Tab cambia el modo de permisos, como en la CLI.
          if (e.key === 'Tab' && e.shiftKey && !menu) {
            e.preventDefault()
            api.input(id, '\x1b[Z')
            return
          }
          // Esc Esc con la caja vacía y Claude quieto: rewind (volver a un mensaje anterior), como en la CLI.
          if (e.key === 'Escape' && !text && !menu && !working && !showSlash) {
            const now = Date.now()
            if (now - lastEsc.current < 600) {
              e.preventDefault()
              lastEsc.current = 0
              api.input(id, KEYS.esc)
              setTimeout(() => api.input(id, KEYS.esc), 50)
              return
            }
            lastEsc.current = now
          }
          if (showSlash && matches.length) {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              setPick((p) => (p + (e.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length)
              return
            }
            if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey)) {
              const c = matches[pick]
              // Si ya está escrito completo, Enter lo envía en vez de volver a completarlo.
              if (!(e.key === 'Enter' && slashQuery === c.name)) {
                e.preventDefault()
                accept(c)
                return
              }
            }
            if (e.key === 'Escape') {
              e.preventDefault()
              setDismissed(text)
              return
            }
          }
          if (menu && !text) {
            // En un formulario los números se escriben (campos de texto); no eligen opciones.
            if (/^[0-9]$/.test(e.key) && !e.ctrlKey && !e.altKey && !menu.form) {
              e.preventDefault()
              if (!e.repeat) chooseOption(id, menu, Number(e.key))
              return
            }
            // Tab en un permiso: abre "No/Yes, and tell Claude…" en la opción con el cursor, como en la CLI.
            const k = MENU_KEYS[e.key]
            if (k && !e.ctrlKey && !e.altKey && !(e.key === 'Enter' && e.shiftKey)) {
              e.preventDefault()
              return api.input(id, k)
            }
          }
          if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            send()
          }
          // Ctrl+Enter: enviar ahora, como en la CLI (sin esperar en la cola).
          if (e.key === 'Enter' && e.ctrlKey && !e.shiftKey && !e.altKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            send(true)
          }
        }}
      />
      <div className="composer-actions">
        {/* Cada atajo va entero: los que no entran en la línea no se muestran. */}
        <span className="composer-hint">
          {(panel
            ? [['Keys go to the panel'], ['close', 'Esc']]
            : menu?.form
              ? [['field', '↑', '↓'], ['options', '→'], ['pick', 'Space'], ['cancel', 'Esc']]
              : menu
                ? [['choose', '1-9'], ['move', '↑', '↓'], ['confirm', 'Enter'], ['cancel', 'Esc']]
                : working
                  ? [['send', 'Enter'], ['stop', 'Esc'], ['send now', 'Ctrl+', 'Enter'], ['new line', 'Shift+', 'Enter'], ['mode', 'Shift+', 'Tab']]
                  : [['send', 'Enter'], ['new line', 'Shift+', 'Enter'], ['mode', 'Shift+', 'Tab'], ['rewind', 'Esc', 'Esc']]
          ).map(([label, ...keys]) => (
            <span key={label} className="hint">
              {keys.map((k, n) => (
                <kbd key={n}>{k.replace(/\+$/, '')}</kbd>
              ))}{' '}
              {label}
            </span>
          ))}
        </span>
        {tools}
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/gif,image/webp"
          multiple
          hidden
          onChange={(e) => {
            void addImages(imageFiles(e.currentTarget.files))
            e.currentTarget.value = ''
          }}
        />
        <button className="btn-sm ghost" title="Attach images (or paste / drop them in the box)" disabled={off || !!panel} onClick={() => fileRef.current?.click()}>
          Image
        </button>
        {working && !menu && !panel && (
          <button
            className="btn-sm ghost"
            title="Stop the current step and send this now, instead of queuing it (Ctrl+Enter)"
            disabled={(!text.trim() && !images.length) || off}
            onClick={() => send(true)}
          >
            Send now
          </button>
        )}
        <button className="primary btn-sm" disabled={(!text.trim() && !images.length) || off || !!panel} onClick={() => send()}>
          Send
        </button>
      </div>
    </div>
  )
}

// Línea de estado de Claude mientras trabaja ("Harmonizing… (11m 26s · ↓ 57.5k tokens)").
function useActivity(id: string, working: boolean): Activity | null {
  const [a, setA] = useState<Activity | null>(null)
  useEffect(() => {
    if (!working) return setA(null)
    let raf = 0
    // Mientras Claude escribe la respuesta, la CLI saca su línea de actividad ("✻ Leavening… (12s · …)") hasta
    // terminar: sin esto el bloque desaparecía y la sesión parecía trabada. Sigue con el último nombre y avisa que
    // está escribiendo, hasta que el turno termina (working pasa a false).
    let last = ''
    const read = () => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        const seen = readActivity(id)
        if (seen) last = seen.label
        const next: Activity = seen ?? { label: last || 'Working…', detail: 'writing the reply', tip: '' }
        setA((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next))
      })
    }
    read()
    const off = onScreen(id, read)
    return () => {
      off()
      cancelAnimationFrame(raf)
    }
  }, [id, working])
  return a
}

// Zona en vivo y barra de estado de la CLI (ver readLive).
function useLive(id: string): Live | null {
  const [v, setV] = useState<Live | null>(null)
  useEffect(() => {
    let raf = 0
    const read = () => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        const next = readLive(id)
        setV((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next))
      })
    }
    read()
    const off = onScreen(id, read)
    return () => {
      off()
      cancelAnimationFrame(raf)
    }
  }, [id])
  return v
}

// Herramientas seguidas: plegadas en una línea (la última y el total); abiertas mientras alguna corre.
function ToolGroup({ items, k }: { items: ConversationItem[]; k: number }) {
  const running = items.some((t) => t.tool && !t.tool.done)
  const errors = items.filter((t) => t.tool?.error).length
  const last = items[items.length - 1]
  const [open, setOpen] = useState(running)
  useEffect(() => {
    if (running) setOpen(true)
  }, [running])
  return (
    <details className="msg tools" data-k={k} open={open} onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <summary>
        {running ? <span className="tool-state running" /> : '⚙'} {last.text}
        {items.length > 1 && <span className="muted"> (+{items.length - 1} more)</span>}
        {errors > 0 && <span className="tool-errors"> · {errors} failed</span>}
      </summary>
      <ul>
        {items.map((t, i) => (
          <ToolRow key={i} item={t} />
        ))}
      </ul>
    </details>
  )
}

// Una herramienta: ícono de estado, resumen, y al desplegar la entrada completa, los cambios y el resultado.
function ToolRow({ item }: { item: ConversationItem }) {
  const t = item.tool
  if (!t) return <li className="tool-row legacy">{item.text}</li>
  const state = !t.done ? 'running' : t.error ? 'error' : 'ok'
  return (
    <li className={`tool-row ${state}`}>
      <details>
        <summary>
          <span className={`tool-state ${state}`} />
          <span className="tool-text">{item.text}</span>
          {t.done && t.result && !t.error && <span className="tool-lines">{lineCount(t.result)}</span>}
        </summary>
        <div className="tool-body">
          {t.edits ? (
            <>
              <div className="tool-label">{t.input}</div>
              {t.edits.map((e, i) => (
                <pre key={i} className="tool-diff">
                  {e.old && e.old.split('\n').map((l, j) => <span key={'o' + j} className="del">- {l}{'\n'}</span>)}
                  {e.new.split('\n').map((l, j) => <span key={'n' + j} className="add">+ {l}{'\n'}</span>)}
                </pre>
              ))}
            </>
          ) : (
            <pre className="tool-input">{t.input}</pre>
          )}
          {t.done ? (
            t.result ? <pre className={`tool-result ${t.error ? 'error' : ''}`}>{t.result}</pre> : <div className="tool-label">(no output)</div>
          ) : (
            <div className="tool-label">Running…</div>
          )}
        </div>
      </details>
    </li>
  )
}

function lineCount(s: string): string {
  const n = s.split('\n').length
  return n === 1 ? '1 line' : `${n} lines`
}

const NOTICE_ICON = { info: 'ℹ', warn: '⚠', error: '✗', done: '✓' } as const

// Mensajes encolados (los que mandaste mientras Claude trabajaba), leídos de la pantalla de la CLI.
function useQueued(id: string): string[] {
  const [q, setQ] = useState<string[]>([])
  useEffect(() => {
    let raf = 0
    const read = () => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        const next = readQueued(id)
        setQ((prev) => (prev.join('\u0000') === next.join('\u0000') ? prev : next))
      })
    }
    read()
    const off = onScreen(id, read)
    return () => {
      off()
      cancelAnimationFrame(raf)
    }
  }, [id])
  return q
}

// Opens a file of the conversation: in a tab of betools where there are tabs, with its program otherwise.
const OpenFile = createContext<(path: string) => Promise<void>>((path) => api.openArtifact(path))

const baseName = (p: string) => p.slice(p.lastIndexOf('/') + 1)
const errText = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e))

// Files Claude sent you (SendUserFile): images show here, animated if they are, and videos play; the rest as a row that
// opens them.
function SentFiles({ sent, k }: { sent: NonNullable<ToolCall['sent']>; k: number }) {
  return (
    <div className="msg sent" data-k={k}>
      <div className="msg-head">Claude sent you {sent.files.length === 1 ? 'a file' : `${sent.files.length} files`}</div>
      {sent.caption && <div className="msg-text">{sent.caption}</div>}
      <div className="sent-files">
        {sent.files.map((p) => (
          <SentFile key={p} path={p} />
        ))}
      </div>
    </div>
  )
}

function SentFile({ path }: { path: string }) {
  const openFile = useContext(OpenFile)
  const image = isImagePath(path)
  const video = isVideoPath(path)
  const [src, setSrc] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const open = () => void openFile(path).catch((e) => setNote(errText(e)))
  useEffect(() => {
    if (!image) return
    let on = true
    api.readImage(path).then(
      (u) => on && setSrc(u),
      (e) => on && setNote(/ENOENT/.test(errText(e)) ? 'The file no longer exists' : `Not shown here: ${errText(e)}`)
    )
    return () => {
      on = false
    }
  }, [path, image])
  return (
    <figure className="sent-file">
      {src && !note && (
        <img src={src} alt={baseName(path)} title="Click to open" onClick={open} onError={() => setNote('Not shown here: the image cannot be read')} />
      )}
      {video && !note && (
        <video
          src={mediaUrl(path)}
          controls
          controlsList="nodownload noremoteplayback"
          preload="metadata"
          onError={() => void api.fileExists(path).then((there) => setNote(there ? 'Cannot be played here: click its name to open it' : 'The file no longer exists'))}
        />
      )}
      <figcaption>
        <button className="sent-name" title={`Open ${path}`} onClick={open}>
          {baseName(path)}
        </button>
        {note && <span className="muted">{note}</span>}
      </figcaption>
    </figure>
  )
}

// The messages, tools and notices of a conversation. who: who writes the messages that are not Claude's.
function Blocks({ blocks, fresh, who = 'You' }: { blocks: Block[]; fresh(key: number, at: string): boolean; who?: string }) {
  return (
    <>
      {blocks.map((b) =>
          b.kind === 'tools' ? (
            <ToolGroup key={b.key} k={b.key} items={b.items} />
          ) : b.item.kind === 'user' ? (
            <div key={b.key} data-k={b.key} className="msg user">
              <div className="msg-head">
                {who} <span className="muted">{time(b.item.at)}</span>
              </div>
              {b.item.text && <UserText text={b.item.text} />}
              {b.item.images?.length ? <Thumbs urls={b.item.images} /> : null}
            </div>
          ) : b.item.kind === 'assistant' ? (
            <div key={b.key} data-k={b.key} className={`msg assistant${fresh(b.key, b.item.at) ? ' fresh' : ''}`}>
              <Markdown text={b.item.text} />
            </div>
          ) : b.item.kind === 'thinking' ? (
            <details key={b.key} data-k={b.key} className="msg thinking">
              <summary>✻ Thinking</summary>
              <Markdown text={b.item.text} />
            </details>
          ) : b.item.tool?.sent ? (
            <SentFiles key={b.key} k={b.key} sent={b.item.tool.sent} />
          ) : b.item.kind === 'notice' ? (
            // A finished background task without a summary is only there for the Monitors tab.
            !b.item.text ? null : <div key={b.key} data-k={b.key} className={`msg notice ${b.item.level ?? 'info'}`}>
              <span className="notice-icon">{NOTICE_ICON[b.item.level ?? 'info']}</span>
              <span>{b.item.text}</span>
            </div>
          ) : b.item.kind === 'answers' ? (
            <div key={b.key} data-k={b.key} className="msg answers">
              <div className="msg-head">You answered Claude's questions</div>
              {(JSON.parse(b.item.text) as { q: string; a: string }[]).map((x, i) => (
                <div key={i} className="answer">
                  <div className="answer-q">{x.q}</div>
                  <div className="answer-a">→ {x.a}</div>
                </div>
              ))}
            </div>
          ) : b.item.kind === 'command' ? (
            <div key={b.key} data-k={b.key} className="msg command">
              {b.item.text.includes('\u0000') ? (
                <details>
                  <summary>
                    <code>{b.item.text.split('\u0000')[0]}</code> <span className="muted">· output</span>
                  </summary>
                  <pre className="command-out">{b.item.text.split('\u0000')[1]}</pre>
                </details>
              ) : (
                <code>{b.item.text}</code>
              )}
            </div>
          ) : (
            <div key={b.key} data-k={b.key} className="msg summary">
              — {b.item.text} —
            </div>
          )
        )}
    </>
  )
}

// Links: nunca navegan la ventana; http(s) se abre en el navegador.
function openLink(e: React.MouseEvent): void {
  const a = (e.target as HTMLElement).closest('a')
  if (!a) return
  e.preventDefault()
  const href = a.getAttribute('href') ?? ''
  if (/^(https?:|mailto:)/i.test(href)) api.openExternal(href)
}

// The chat of a background subagent (Monitors tab), read from its transcript as it grows. Nothing is written to it: its
// messages are the task Claude gave it.
export function AgentChat({ id, visible, running }: { id: string; visible: boolean; running: boolean }) {
  const [items, setItems] = useState<ConversationItem[] | null>(null)
  const [shown, setShown] = useState(PAGE)
  const scrollRef = useRef<HTMLDivElement>(null)
  const innerRef = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const zoom = useZoom('chat')
  useEffect(() => {
    let live = true
    let early: [number, ConversationItem[]][] | null = []
    const apply = (l: ConversationItem[], start: number, add: ConversationItem[]) => [...l.slice(0, start), ...add]
    const off = api.onConversation((key, start, add) => {
      if (key !== id) return
      if (early) early.push([start, add])
      else setItems((l) => apply(l ?? [], start, add))
    })
    void api.getConversation(id).then((l) => {
      if (!live) return
      setItems((early ?? []).reduce((acc, [start, add]) => apply(acc, start, add), l))
      early = null
    })
    return () => {
      live = false
      off()
    }
  }, [id])
  // At the end, it stays at the end while it grows, and again when the tab shows.
  useLayoutEffect(() => {
    const el = scrollRef.current
    const inner = innerRef.current
    if (!el || !inner || !visible) return
    const follow = () => void (stick.current && (el.scrollTop = el.scrollHeight))
    follow()
    const ro = new ResizeObserver(follow)
    ro.observe(el)
    ro.observe(inner)
    return () => ro.disconnect()
  }, [visible])
  const from = Math.max(0, (items?.length ?? 0) - shown)
  const blocks = useMemo(() => (items ? toBlocks(items.slice(from), from) : []), [items, from])
  return (
    <div className="agent-chat" style={{ zoom, ...(visible ? {} : { display: 'none' }) }}>
      <div
        className="conversation"
        ref={scrollRef}
        onClick={openLink}
        onScroll={(e) => {
          const el = e.currentTarget
          if (visible) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60
        }}
      >
        <div className="conversation-inner" ref={innerRef}>
          {items === null && <p className="muted pad">Loading…</p>}
          {items?.length === 0 && <p className="muted pad">{running ? 'The subagent is starting…' : 'This subagent left no messages.'}</p>}
          {from > 0 && (
            <button className="btn-sm earlier" onClick={() => setShown((n) => n + PAGE)}>
              Show earlier messages ({from})
            </button>
          )}
          <Blocks blocks={blocks} fresh={() => false} who="Task from Claude" />
        </div>
      </div>
    </div>
  )
}

// Where you were reading in each session: the block at the top of the view and how far into it, not pixels. When the view
// is mounted again its images, videos and diagrams have no height yet, and there may be new messages.
// from: the first message that was shown, so the block is still there.
type ReadingAt = { k: number; into: number; from: number }
const convScroll = new Map<string, { stick: boolean; at: ReadingAt | null }>()

function readingAt(el: HTMLElement, inner: HTMLElement, from: number): ReadingAt | null {
  let found: ReadingAt | null = null
  for (const c of inner.children as HTMLCollectionOf<HTMLElement>) {
    if (c.dataset.k === undefined) continue
    const into = el.scrollTop - (c.offsetTop - inner.offsetTop)
    if (found && into < 0) break
    found = { k: Number(c.dataset.k), into, from }
  }
  return found
}

function scrollToReading(el: HTMLElement, inner: HTMLElement, at: ReadingAt): void {
  let block: HTMLElement | null = null
  let next: HTMLElement | null = null
  for (const c of inner.children as HTMLCollectionOf<HTMLElement>) {
    if (c.dataset.k === undefined) continue
    if (block && Number(c.dataset.k) > at.k) {
      next = c
      break
    }
    block = c
  }
  if (!block) return
  // A block that is shorter now (a tool group that was open) does not push you into the next ones.
  const room = next ? next.offsetTop - block.offsetTop : block.offsetHeight
  el.scrollTop = block.offsetTop - inner.offsetTop + Math.min(at.into, room)
}

export function ConversationView({
  id,
  visible,
  active,
  status,
  onReply,
  onOpenFile,
  tools
}: {
  id: string
  visible: boolean
  active: boolean
  status: SessionStatus
  onReply(): void
  onOpenFile(path: string): Promise<void>
  // Variables / Commands controls, shown in the composer footer.
  tools?: ReactNode
}) {
  const [items, setItems] = useState<ConversationItem[] | null>(() => convCache.get(id) ?? null)
  // La sesión que se abre pasa a ser la más reciente del caché.
  useEffect(() => {
    const c = convCache.get(id)
    if (c) cacheConversation(id, c)
  }, [id])
  const [shown, setShown] = useState(PAGE)
  const liveFrom = useRef<{ id: string; n: number } | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  // Se recuerdan por sesión: al cambiar de sesión la vista se desmonta y, al volver, quedaba al final aunque
  // estuvieras leyendo más arriba.
  const stick = useRef(convScroll.get(id)?.stick ?? true)
  const reading = useRef(convScroll.get(id)?.at ?? null)
  const lastTop = useRef(0)
  // Back in the view: it is kept on what you were reading, while things above get their height, until you scroll.
  const holding = useRef(!stick.current)
  const chatZoom = useZoom('chat')
  const onScreenQueue = useQueued(id)
  // Solo el último es seguro que está en cola; los otros, salvo que Claude ya los haya tomado (están en la conversación).
  const queued = useMemo(() => {
    if (onScreenQueue.length < 2) return onScreenQueue
    const flat = (t: string) => t.replace(/\s+/g, ' ').trim()
    const taken = new Set((items ?? []).filter((t) => t.kind === 'user').slice(-6).map((t) => flat(t.text)))
    return onScreenQueue.filter((q, i) => i === onScreenQueue.length - 1 || !taken.has(flat(q)))
  }, [onScreenQueue, items])
  const activity = useActivity(id, status === 'working')
  const dialogOpen = !!useDialog(id)
  useScreenSync(id, status, items, (v, cli) => {
    if (v === 'idle' || v === 'working') return api.screenStatus(id, v)
    const s = lastSent(id)
    const mine = (items ?? []).filter((it) => it.kind === 'user' && !it.withdrawn).map((it) => it.text)
    const tail = tailOf(items ?? [])
    // 0: it had not reached the transcript yet.
    const count = v !== 'cancelled' ? 0 : sameTail(cli, tail) || (cli.collapsed && s && flatMessage(s.text) === flatMessage(tail.at(-1) ?? '') ? 1 : 0)
    if (v === 'cancelled') {
      api.screenStatus(id, 'idle')
      api.cancelledMessage(id, count)
    }
    // Its own text when it was sent from here: the screen wraps long lines and folds pasted ones.
    const own = s && (cli.collapsed || sameMessage(cli, s.text)) ? s : null
    const text = own?.text ?? (count > 1 ? tail.slice(-count).join('\n') : [...mine].reverse().find((t) => sameMessage(cli, t))) ?? cli.text
    const clean = text.replace(/<\/?pasted_content[^>]*>\n?/g, '').replace(/\[Image #\d+\]\s?/g, '').trim()
    // On the CLI tab it stays in the prompt box, where you are looking at it.
    if (!visible) return own ? undefined : rememberSent(id, clean)
    clearPrompt(id, cli.lines)
    bringBack(id, clean, own?.images.filter((im) => !(pendingImages.get(id) ?? []).some((p) => p.path === im.path)))
  })
  const live = useLive(id)

  useEffect(() => {
    if (!active || items !== null) return
    const cached = convCache.get(id)
    if (cached) return setItems(cached)
    api.getConversation(id).then((list) => setItems(cacheConversation(id, list)))
  }, [active, id, items])

  // Si estabas abajo, se sigue el final cuando cambia cualquier alto: el texto que aparece, una vista previa que
  // termina de cargar, o el área visible que se achica porque aparece el menú o la línea de actividad (al volver
  // de otra pestaña pasaba eso y la conversación quedaba arriba).
  const innerRef = useRef<HTMLDivElement>(null)
  const place = useCallback(() => {
    const el = scrollRef.current
    const inner = innerRef.current
    if (!el || !inner) return
    if (stick.current) el.scrollTop = el.scrollHeight
    else if (holding.current && reading.current) scrollToReading(el, inner, reading.current)
    else return
    lastTop.current = el.scrollTop
  }, [])
  // Buscador (Ctrl+F) sobre la conversación cargada; se cierra al salir de Rendered (el resaltado es global).
  const [find, setFind] = useState(0)
  useFindKey(visible, () => setFind((n) => n + 1))
  useEffect(() => {
    if (!visible) setFind(0)
  }, [visible])
  useLayoutEffect(() => {
    const el = scrollRef.current
    const inner = innerRef.current
    if (!el || !inner || !visible) return
    // Al volver de otra pestaña la vista se monta de nuevo (arriba de todo): si no seguías el final, vuelve a
    // donde estabas.
    holding.current = !stick.current
    place()
    const ro = new ResizeObserver(place)
    ro.observe(el)
    ro.observe(inner)
    return () => ro.disconnect()
  }, [visible, place])

  useEffect(
    () =>
      api.onConversation((sid, start, add) => {
        if (sid !== id) return
        // El caché ya se actualizó con este mismo aviso (su listener se registra antes).
        setItems((prev) => (prev === null ? prev : (convCache.get(id) ?? [...prev.slice(0, start), ...add])))
      }),
    [id]
  )

  // Si estabas al final, se sigue el final cuando llegan mensajes nuevos.
  useLayoutEffect(() => {
    if (visible) place()
  }, [items, visible, place])

  // El final se suelta solo cuando se sube a mano. El evento de scroll llega un cuadro después del salto al final: si en el
  // medio el contenido creció (una vista previa, una imagen, al volver de otra pestaña), mirar solo la distancia
  // al final lo tomaba como que habías subido y la conversación quedaba arriba.
  const onScroll = () => {
    const el = scrollRef.current
    const inner = innerRef.current
    if (!el || !inner) return
    // Its own jump back to what you were reading: near the end only because the rest has no height yet.
    if (holding.current && Math.abs(el.scrollTop - lastTop.current) <= 1) return
    holding.current = false
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 60) stick.current = true
    else if (el.scrollTop < lastTop.current - 1) stick.current = false
    lastTop.current = el.scrollTop
    reading.current = stick.current ? null : readingAt(el, inner, from)
    convScroll.set(id, { stick: stick.current, at: reading.current })
  }

  // While you read above, new messages do not take the first ones out.
  const from = Math.max(0, Math.min((items?.length ?? 0) - shown, reading.current?.from ?? Infinity))
  const showEarlier = () => {
    if (reading.current) reading.current = { ...reading.current, from: Math.max(0, from - PAGE) }
    setShown((items?.length ?? 0) - from + PAGE)
  }
  const blocks = useMemo(() => (items ? toBlocks(items.slice(from), from) : []), [items, from])
  // Las respuestas de Claude que llegan con la conversación abierta entran con una animación corta. Las que ya
  // estaban al abrirla no, y tampoco al volver a mostrarla más tarde (solo las de los últimos segundos).
  if (items && liveFrom.current?.id !== id) liveFrom.current = { id, n: items.length }
  const fresh = (key: number, at: string) => key >= (liveFrom.current?.n ?? Infinity) && Date.now() - (Date.parse(at) || 0) < 3000

  if (!visible) return null
  return (
    <div className="conversation-wrap" style={{ zoom: chatZoom }}>
      {find > 0 && <FindBar focusKey={find} root={() => innerRef.current} onClose={() => setFind(0)} />}
      <div className="conversation" ref={scrollRef} onScroll={onScroll} onClick={openLink}>
        <div className="conversation-inner" ref={innerRef}>
        {items === null && <p className="muted pad">Loading…</p>}
        {items?.length === 0 && <p className="muted pad">No messages yet. Write your first prompt below.</p>}
        {from > 0 && (
          <button className="btn-sm earlier" onClick={showEarlier}>
            Show earlier messages ({from})
          </button>
        )}
        <OpenFile.Provider value={onOpenFile}>
          <Blocks blocks={blocks} fresh={fresh} />
        </OpenFile.Provider>
        {queued.map((q, i) => (
          <div key={'q' + i} className="msg user queued">
            <div className="msg-head">
              You <span className="queued-badge">Queued</span>
              <span className="muted"> · Claude reads it when it finishes the current step</span>
              {i === queued.length - 1 && (
                <button
                  className="btn-sm ghost queued-now"
                  title="Stop the current step and send the queued messages now"
                  onClick={() => sendNowKeys(id)}
                >
                  Send now
                </button>
              )}
            </div>
            <UserText text={q} />
          </div>
        ))}
        </div>
      </div>
      {activity && !dialogOpen && (
        <div className="activity">
          <span className="activity-dot" />
          <span className="activity-label">{activity.label}</span>
          {activity.detail && <span className="activity-detail">{activity.detail}</span>}
          {activity.tip && <span className="activity-tip">{activity.tip}</span>}
        </div>
      )}
      {live && live.lines.length > 0 && <LiveLines lines={live.lines} />}
      {live && live.footer.length > 0 && (
        <div className="cli-footer">
          {live.footer.map((f, i) => (
            <span key={i}>
              {i > 0 && '  ·  '}
              {/shift\+tab to cycle|\bmode on\b/i.test(f) ? (
                // Modo de permisos: clic para pasar al siguiente (Shift+Tab en la CLI).
                <button className="cli-mode" title="Cycle permission mode (Shift+Tab)" onClick={() => api.input(id, '\x1b[Z')}>
                  {f}
                </button>
              ) : (
                f
              )}
            </span>
          ))}
        </div>
      )}
      <UpdateBar id={id} notice={live?.update ?? null} busy={status === 'working' || status === 'waiting'} />
      <Composer id={id} status={status} visible={visible} onOpenCli={onReply} tools={tools} />
    </div>
  )
}
