import { useEffect, useState } from 'react'
import { useZoom } from '../zoom'
import type { DailyTokens, PlanLimits, PlanWindow, SessionMeta } from '../../../shared/types'

const api = window.clawhip

// 182_345_678 → "182.3M"
function compact(n: number): string {
  if (n >= 1e9) return (n / 1e9).toFixed(2) + 'B'
  if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M'
  if (n >= 1e3) return (n / 1e3).toFixed(1) + 'k'
  return String(n)
}

function resetLabel(sec: number | null): string {
  if (!sec) return ''
  const d = new Date(sec * 1000)
  const now = new Date()
  const time = d.toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit'
  })
  if (d.toDateString() === now.toDateString()) return `↻ ${time}`
  return `↻ ${d.toLocaleDateString('en-US', { weekday: 'short' })} ${time}`
}

const level = (pct: number) => (pct >= 90 ? 'crit' : pct >= 70 ? 'warn' : 'ok')

// Usage data: the meta of each session (model, context), the plan limits and today's tokens. A window whose reset
// time already passed is back at 0 even if no new reading arrived.
function useUsage() {
  const [meta, setMeta] = useState<Record<string, SessionMeta>>({})
  const [limits, setLimits] = useState<PlanLimits | null>(null)
  const [daily, setDaily] = useState<DailyTokens | null>(null)
  // Re-render each minute so the reset times and staleness stay current.
  const [, tick] = useState(0)
  useEffect(() => {
    api.getUsage().then((u) => {
      setMeta(u.meta)
      setLimits(u.limits)
      setDaily(u.daily)
    })
    const offs = [api.onMeta((id, m) => setMeta((prev) => ({ ...prev, [id]: m }))), api.onLimits(setLimits), api.onDaily(setDaily)]
    const t = setInterval(() => tick((n) => n + 1), 60_000)
    return () => {
      offs.forEach((off) => off())
      clearInterval(t)
    }
  }, [])
  const now = Date.now() / 1000
  const fresh = (w: PlanWindow | null | undefined) => (w && w.resetsAt && w.resetsAt < now ? { ...w, pct: 0 } : w)
  const stale = !!limits && Date.now() - limits.updatedAt > 15 * 60_000
  return { meta, five: fresh(limits?.fiveHour), week: fresh(limits?.sevenDay), daily, stale }
}

// One measure: its name, a thin bar and the percentage, and when it starts again.
function Meter({ label, pct, title, sub }: { label: string; pct: number | null | undefined; title: string; sub?: string }) {
  const v = pct == null ? null : Math.max(0, Math.min(100, pct))
  return (
    <span className={`sb-meter ${v === null ? '' : level(v)}`} title={title}>
      <span className="sb-label">{label}</span>
      <span className="sb-bar">
        <span style={{ width: `${v ?? 0}%` }} />
      </span>
      <span className="sb-pct">{v === null ? '—' : `${Math.round(v)}%`}</span>
      {sub && <span className="sb-sub">{sub}</span>}
    </span>
  )
}

function windowMeter(label: string, w: PlanWindow | null | undefined, stale: boolean, name: string) {
  const reset = w ? resetLabel(w.resetsAt) : ''
  const title = w
    ? `${name} plan limit: ${w.pct.toFixed(1)}% used${reset ? ` · resets ${reset.slice(2)}` : ''}${stale ? '\nLast reading may be old: it updates when a session gets a reply.' : ''}`
    : `${name} plan limit: no data yet. It appears after a betools session gets a reply (Pro/Max plans only).`
  return <Meter label={label} pct={w?.pct} title={title} sub={reset} />
}

// The bar along the bottom of the window: how many sessions work, the zoom, and the usage the Settings ask for (the
// selected session's context, the plan limits, today's tokens).
export function StatusBar({
  sessionId,
  working,
  show
}: {
  sessionId: string | null
  working: number
  show: { session: boolean; limits: boolean; today: boolean }
}) {
  const { meta, five, week, daily, stale } = useUsage()
  const app = Math.round(useZoom('app') * 100)
  const chat = Math.round(useZoom('chat') * 100)
  const m = sessionId ? meta[sessionId] : undefined
  return (
    <footer className="statusbar">
      <span className={`sb-work ${working ? 'on' : ''}`}>
        <span className="sb-dot" />
        {working} working
      </span>
      <span className="sb-fill" />
      <span className="sb-zoom" title="Zoom of the window and of the chat (Ctrl + / −, Ctrl+Shift for the chat)">
        {app}%{chat !== app ? ` · chat ${chat}%` : ''}
      </span>
      {show.session && sessionId && (
        <Meter label="Context" pct={m?.contextPct} title={`Context window used by the selected session${m?.model ? ` (${m.model})` : ''}, as reported by Claude Code`} />
      )}
      {show.limits && windowMeter('5h', five, stale, '5-hour')}
      {show.limits && windowMeter('Week', week, stale, 'Weekly')}
      {show.today && (
        <span
          className="sb-today"
          title={
            daily
              ? `Tokens today across all Claude Code sessions (${daily.messages} replies)\n` +
                `Input: ${daily.input.toLocaleString('en-US')}\n` +
                `Output: ${daily.output.toLocaleString('en-US')}\n` +
                `Cache write: ${daily.cacheWrite.toLocaleString('en-US')}\n` +
                `Cache read: ${daily.cacheRead.toLocaleString('en-US')}`
              : ''
          }
        >
          <strong>{daily ? compact(daily.total) : '—'}</strong> tokens today
        </span>
      )}
    </footer>
  )
}
