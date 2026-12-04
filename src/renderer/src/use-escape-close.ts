import { useEffect, useRef } from 'react'

// Escape closes a window (dialog or menu) even when the focus stayed outside it, for example on the button that
// opened it. It runs in the capture phase and stops the key, so it does not reach Claude's Rendered view or the
// terminal (where Escape would interrupt Claude). Keys typed inside a dialog are left to that dialog's own
// handlers (an inner form may use Escape to cancel just itself).
export function useEscapeClose(active: boolean, onClose: () => void): void {
  const cb = useRef(onClose)
  cb.current = onClose
  useEffect(() => {
    if (!active) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      const t = e.target as Element | null
      if (t?.closest?.('.modal, [role="dialog"], .dialog')) return
      e.preventDefault()
      e.stopPropagation()
      cb.current()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [active])
}
