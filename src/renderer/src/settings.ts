import { useEffect, useState } from 'react'
import type { Settings } from '../../shared/types'

// Settings live in the main process. Changes made here are announced so every part of the window that shows
// something configurable (the usage bar, for example) updates at once.
const EVENT = 'betools-settings'
let current: Settings | null = null

const announce = (s: Settings) => {
  current = s
  window.dispatchEvent(new CustomEvent<Settings>(EVENT, { detail: s }))
}

// The change shows at once (a checkbox ticks right away), then the saved settings confirm it.
export async function updateSettings(patch: Partial<Settings>): Promise<Settings> {
  if (current) announce({ ...current, ...patch })
  const s = await window.clawhip.updateSettings(patch)
  announce(s)
  return s
}

export function useSettings(): Settings | null {
  const [s, setS] = useState<Settings | null>(null)
  useEffect(() => {
    let alive = true
    void window.clawhip.getSettings().then((v) => {
      current = current ?? v
      if (alive) setS(current)
    })
    const on = (e: Event) => setS((e as CustomEvent<Settings>).detail)
    window.addEventListener(EVENT, on)
    return () => {
      alive = false
      window.removeEventListener(EVENT, on)
    }
  }, [])
  return s
}
