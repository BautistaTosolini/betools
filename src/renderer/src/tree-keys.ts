import type { FocusEvent, KeyboardEvent } from 'react'

// Keyboard of the lists of rows (sessions and files), as a tree: one stop for Tab, arrows to move, Home and End, Enter
// or Space to open, → and ← to expand and collapse. Rows are [role=treeitem]; a click on them does the same as Enter.
const rowsOf = (tree: HTMLElement) => [...tree.querySelectorAll<HTMLElement>('[role="treeitem"]')].filter((r) => r.offsetParent !== null)

export function treeKeyDown(e: KeyboardEvent<HTMLElement>): void {
  const row = e.target as HTMLElement
  // Keys of the buttons and fields inside a row are theirs.
  if (row.getAttribute('role') !== 'treeitem' || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return
  const rows = rowsOf(e.currentTarget)
  const i = rows.indexOf(row)
  const go = (n: number) => rows[Math.max(0, Math.min(rows.length - 1, n))]?.focus()
  const open = row.getAttribute('aria-expanded')
  const level = (r: HTMLElement) => Number(r.getAttribute('aria-level') ?? 1)
  switch (e.key) {
    case 'ArrowDown':
      go(i + 1)
      break
    case 'ArrowUp':
      go(i - 1)
      break
    case 'Home':
      go(0)
      break
    case 'End':
      go(rows.length - 1)
      break
    case 'Enter':
    case ' ':
      row.click()
      break
    case 'ArrowRight':
      if (open === 'false') row.click()
      else if (open === 'true') go(i + 1)
      break
    case 'ArrowLeft':
      if (open === 'true') row.click()
      else for (let j = i - 1; j >= 0; j--) if (level(rows[j]) < level(row)) return go(j)
      break
    default:
      return
  }
  e.preventDefault()
}

// The row that has the focus is the one Tab comes back to.
export function treeFocus(e: FocusEvent<HTMLElement>): void {
  const row = e.target as HTMLElement
  if (row.getAttribute('role') !== 'treeitem') return
  for (const r of e.currentTarget.querySelectorAll<HTMLElement>('[role="treeitem"][tabindex="0"]')) if (r !== row) r.tabIndex = -1
  row.tabIndex = 0
}
