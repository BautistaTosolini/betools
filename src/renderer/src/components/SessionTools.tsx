import { useEffect, useState } from 'react'
import { Kebab, type KebabItem } from './Kebab'

interface Props {
  // 'chip': quiet pill buttons with a label (composer footer of the Rendered tab).
  // 'icon': icon-only buttons (end of the tab bar on every other tab).
  variant: 'chip' | 'icon'
  sessionId: string
  // Changes whenever the variables may have changed (e.g. the env dialog closed), to refresh the count.
  refreshKey?: unknown
  commandItems: KebabItem[]
  onVariables(): void
}

const BracesIcon = () => (
  <svg className="tb-icon" viewBox="0 0 16 16" aria-hidden="true">
    <path d="M5.5 2.5c-1.5 0-2 .7-2 2v1.6c0 .9-.5 1.4-1.5 1.4v1c1 0 1.5.5 1.5 1.4v1.6c0 1.3.5 2 2 2M10.5 2.5c1.5 0 2 .7 2 2v1.6c0 .9.5 1.4 1.5 1.4v1c-1 0-1.5.5-1.5 1.4v1.6c0 1.3-.5 2-2 2" />
  </svg>
)
const PromptIcon = () => (
  <svg className="tb-icon" viewBox="0 0 16 16" aria-hidden="true">
    <path d="M3 4.5l3.5 3.5L3 11.5M8.5 12h4.5" />
  </svg>
)

// Variables and Commands of a session. Same handlers in both placements; only the look changes.
export function SessionTools({ variant, sessionId, refreshKey, commandItems, onVariables }: Props) {
  const [count, setCount] = useState<number | null>(null)
  useEffect(() => {
    if (variant !== 'chip') return
    let alive = true
    window.clawhip
      .envLayers(sessionId)
      .then((layers) => {
        if (alive) setCount(new Set(layers.flatMap((l) => l.vars.map((v) => v.name))).size)
      })
      .catch(() => alive && setCount(null))
    return () => {
      alive = false
    }
  }, [variant, sessionId, refreshKey])

  const varsTitle = 'Environment variables of this session (and the ones it inherits from its folder)'
  const cmdTitle = 'Saved commands (folder and global)'
  if (variant === 'icon') {
    return (
      <div className="tb-actions tb-icons">
        <button className="tb-action tb-icon-only" title="Variables" aria-label="Variables" data-testid="tools-variables" onClick={onVariables}>
          <BracesIcon />
        </button>
        <Kebab title="Commands" btnClass="tb-action tb-icon-only" label={<PromptIcon />} items={commandItems} />
      </div>
    )
  }
  return (
    <div className="composer-tools">
      <button className="chip-btn" title={varsTitle} data-testid="tools-variables" onClick={onVariables}>
        <BracesIcon />
        <span className="chip-label">Variables</span>
        {count ? <span className="cnt">{count}</span> : null}
      </button>
      <Kebab
        title={cmdTitle}
        btnClass="chip-btn"
        up
        label={
          <>
            <PromptIcon />
            <span className="chip-label">Commands</span>
          </>
        }
        items={commandItems}
      />
    </div>
  )
}
