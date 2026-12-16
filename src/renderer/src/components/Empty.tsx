import type { ReactNode } from 'react'

// A place with nothing yet: what will be there and, if there is something to do, the button to do it.
export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty-state">
      <b>{title}</b>
      {children && <p>{children}</p>}
      {action}
    </div>
  )
}
