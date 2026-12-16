import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { useEscapeClose } from '../use-escape-close'

const FOCUSABLE = 'button:not(:disabled), input:not(:disabled):not([hidden]), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])'
const focusable = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((e) => e.offsetParent !== null)

// Keyboard of a dialog: the focus goes in when it opens, Tab stays inside and, when it closes, it goes back to the
// control that opened it.
export function useDialogFocus(ref: RefObject<HTMLElement | null>, active = true): (e: KeyboardEvent) => void {
  useEffect(() => {
    if (!active) return
    const box = ref.current
    // With autoFocus the dialog already has the focus: what had it before is not known, only that it is not inside.
    const before = lastOutside(box)
    if (box && !box.contains(document.activeElement)) {
      const first = box.querySelector<HTMLElement>('input:not(:disabled):not([type=checkbox]):not([type=color]):not([hidden]), textarea') ?? box
      first.focus()
    }
    return () => {
      // Only if nothing else took it meanwhile (another dialog, the new session's message box).
      setTimeout(() => {
        const now = document.activeElement
        if (before?.isConnected && (!now || now === document.body)) before.focus()
      }, 0)
    }
  }, [active])
  return (e) => {
    const box = ref.current
    if (e.key !== 'Tab' || !box) return
    const all = focusable(box)
    if (!all.length) return e.preventDefault()
    const i = all.indexOf(document.activeElement as HTMLElement)
    if (e.shiftKey ? i <= 0 : i === all.length - 1) {
      e.preventDefault()
      all[e.shiftKey ? all.length - 1 : 0].focus()
    }
  }
}

// Last element focused outside any dialog.
let outside: HTMLElement | null = null
if (typeof document !== 'undefined')
  document.addEventListener('focusin', (e) => {
    const t = e.target as HTMLElement
    if (!t.closest?.('.modal')) outside = t
  })
function lastOutside(box: HTMLElement | null): HTMLElement | null {
  const a = document.activeElement as HTMLElement | null
  return a && a !== document.body && !box?.contains(a) ? a : outside
}

interface Props {
  title: ReactNode
  className?: string
  onClose(): void
  onKeyDown?(e: KeyboardEvent<HTMLDivElement>): void
  // The heading is inside children, with the id given.
  head?(id: string): ReactNode
  children: ReactNode
}

// Dialog of betools. Esc and a click outside close it.
export function Modal({ title, className = '', onClose, onKeyDown, head, children }: Props) {
  const box = useRef<HTMLDivElement>(null)
  const id = useId()
  const trap = useDialogFocus(box)
  useEscapeClose(true, onClose)
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        ref={box}
        className={`modal ${className}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={id}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          trap(e)
          if (e.key === 'Escape' && !e.defaultPrevented) return onClose()
          onKeyDown?.(e)
        }}
      >
        {head ? head(id) : <h2 id={id}>{title}</h2>}
        {children}
      </div>
    </div>
  )
}
