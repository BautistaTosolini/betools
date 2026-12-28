import type { MemoryKill } from '../../../shared/types'
import { Icon } from './Icon'

const size = (b: number) => (b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(1)} GB` : `${Math.round(b / 1024 ** 2)} MB`)

// Why a process of the session disappeared: the kernel killed it for the memory it used.
export function MemoryBar({ kill, onClose }: { kill: MemoryKill; onClose(): void }) {
  const what = kill.self ? 'This session' : (kill.name ?? 'A process of this session')
  const why = kill.limit === null ? '' : kill.limit ? 'It reached the memory limit per session (Settings).' : 'The computer ran out of memory.'
  return (
    <div className="memory-bar" role="alert">
      <Icon name="alert" />
      <span className="update-title">{what} was stopped for using too much memory{kill.bytes ? ` (${size(kill.bytes)})` : ''}</span>
      <span className="update-note">{why}{kill.self ? '' : ' The session goes on.'}</span>
      <button className="btn-sm ghost" onClick={onClose}>Dismiss</button>
    </div>
  )
}
