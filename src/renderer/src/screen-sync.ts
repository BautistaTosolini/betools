import { useEffect, useRef } from 'react'
import type { ConversationItem, SessionStatus } from '../../shared/types'
import { flatMessage, lastSent } from './send-prompt'
import { readCliInput, readWork, type CliInput, type WorkSigns } from './term-registry'

// What Claude's screen says and no hook or transcript line does:
// - cancelled: you stopped a message before any reply. Claude Code takes it back to its prompt box and tells nobody.
// - restored: Rewind put one of your messages back in the prompt box.
// - idle / working: the status of the session is not what the screen shows (a turn that ended without Stop, /compact,
//   the queued messages that go on after Esc).
export type Verdict = 'cancelled' | 'restored' | 'idle' | 'working' | null

// How long the screen has to say the same before acting: a redraw or a hook on its way must not count.
export const HOLD: Record<Exclude<Verdict, null>, number> = { cancelled: 150, restored: 600, idle: 1200, working: 600 }

// A prompt box taller than this scrolls: only part of the message is on the screen.
const TALL = 5

export function sameMessage(cli: CliInput, text: string): boolean {
  const a = flatMessage(cli.text)
  const b = flatMessage(text)
  if (!a || !b) return false
  return a === b || (cli.lines >= TALL && b.includes(a))
}

// How many of your last messages, one after the other, the prompt box has: Claude Code brings back together the ones it
// took from the queue. 0 if they are not there.
export function sameTail(cli: CliInput, tail: string[]): number {
  for (let k = 1; k <= tail.length; k++) if (sameMessage(cli, tail.slice(-k).join('\n'))) return k
  return 0
}

export function judge(o: {
  status: SessionStatus
  work: WorkSigns | null
  cli: CliInput | null
  // Your messages still in the conversation, and the last ones of them with nothing after.
  mine: string[]
  tail: string[]
  sent?: { text: string; ago: number }
  // The footer said "esc to interrupt" during this turn: in a narrow window it is cut and its absence says nothing.
  footerSeen: boolean
  // The screen was quiet since the turn ended: the signs of work belong to something new, not to the end of that turn
  // (its Stop hooks may take seconds, with the session already "done", or "idle" once you look at it).
  quietSeen: boolean
}): Verdict {
  const { status, work, cli } = o
  if (!work || !cli || status === 'stopped' || status === 'exited' || status === 'waiting') return null
  const busy = work.footer || work.spinner
  // Between typing the message and its Enter, the prompt box also has it.
  const sending = o.sent !== undefined && o.sent.ago < 700
  if (status === 'working') {
    if (busy || sending) return null
    const last = o.tail[o.tail.length - 1]
    if (last !== undefined) {
      if (sameTail(cli, o.tail)) return 'cancelled'
      // Folded as "[Pasted text #1 +20 lines]": it can only be the message just sent.
      if (cli.collapsed && o.sent && flatMessage(o.sent.text) === flatMessage(last)) return 'cancelled'
    }
    // Cancelled before it even got to the transcript (a UserPromptSubmit hook was running).
    if (o.sent && (sameMessage(cli, o.sent.text) || (cli.collapsed && !o.mine.some((t) => flatMessage(t) === flatMessage(o.sent!.text))))) return 'cancelled'
    return o.footerSeen && !cli.text ? 'idle' : null
  }
  if (work.footer) return o.quietSeen ? 'working' : null
  if (!busy && cli.text && !(o.sent && o.sent.ago < 2000) && o.mine.some((t) => sameMessage(cli, t))) return 'restored'
  return null
}

// Your messages at the end of the conversation, with nothing after them.
export function tailOf(items: ConversationItem[]): string[] {
  const out: string[] = []
  for (let i = items.length - 1; i >= 0; i--) {
    if (items[i].withdrawn) continue
    if (items[i].kind !== 'user') break
    out.unshift(items[i].text)
  }
  return out
}

export function useScreenSync(id: string, status: SessionStatus, items: ConversationItem[] | null, act: (v: Exclude<Verdict, null>, cli: CliInput) => void): void {
  const ref = useRef({ status, items, act })
  ref.current = { status, items, act }
  const footerSeen = useRef(false)
  const quietSeen = useRef(false)
  useEffect(() => {
    footerSeen.current = false
    quietSeen.current = false
  }, [id, status])
  useEffect(() => {
    const reset = () => (footerSeen.current = false)
    window.addEventListener('resize', reset)
    let held: Verdict = null
    let since = 0
    let done = ''
    const t = setInterval(() => {
      const { status, items, act } = ref.current
      const work = readWork(id)
      const cli = readCliInput(id)
      if (work?.footer) footerSeen.current = true
      if (work && !work.footer && !work.spinner) quietSeen.current = true
      const live = (items ?? []).filter((it) => !it.withdrawn)
      const s = lastSent(id)
      const v = judge({
        status,
        work,
        cli,
        mine: live.filter((it) => it.kind === 'user').slice(-100).map((it) => it.text),
        tail: tailOf(live),
        sent: s && { text: s.text, ago: Date.now() - s.at },
        footerSeen: footerSeen.current,
        quietSeen: quietSeen.current
      })
      if (v !== held) {
        held = v
        since = Date.now()
      }
      if (!v || !cli) return void (done = '')
      // Each finding acts once.
      const key = `${v} ${cli.text}`
      if (key === done || Date.now() - since < (v === 'working' && status === 'done' ? 1500 : HOLD[v])) return
      done = key
      act(v, cli)
    }, 100)
    return () => {
      clearInterval(t)
      window.removeEventListener('resize', reset)
    }
  }, [id])
}
