// One set of line icons: 16×16 grid, 1.5 stroke, round ends, drawn at 14 px (.tb-icon). Always decorative: the button
// that holds it has the name (title or aria-label).
const PATHS = {
  left: 'M8 4L4.5 8 8 12M12 4L8.5 8 12 12',
  right: 'M4 4l3.5 4L4 12M8 4l3.5 4L8 12',
  up: 'M8 13V3.5M4 7l4-3.5L12 7',
  down: 'M8 3v9.5M4 9l4 3.5L12 9',
  chevron: 'M6 4l4 4-4 4',
  more: 'M8 3.5v.01M8 8v.01M8 12.5v.01',
  close: 'M4 4l8 8M12 4l-8 8',
  plus: 'M8 3.5v9M3.5 8h9',
  refresh: 'M13 8a5 5 0 1 1-1.6-3.7M13 2.5v3h-3',
  collapse: 'M2.5 4.5h11M2.5 11.5h11M6 8h4',
  follow: 'M1.8 8S4 4 8 4s6.2 4 6.2 4S12 12 8 12 1.8 8 1.8 8zM8 9.7a1.7 1.7 0 1 0 0-3.4 1.7 1.7 0 0 0 0 3.4z',
  settings: 'M2.5 5h5M11.5 5h2M2.5 11h2M8.5 11h5M9.5 3.2v3.6M6.5 9.2v3.6',
  edit: 'M3 13l.6-2.8L10.8 3l2.2 2.2-7.2 7.2z',
  external: 'M6.5 3.5h-3v9h9v-3M9.5 3H13v3.5M13 3L7.5 8.5',
  copy: 'M6 6h7v7H6zM3 10V3h7',
  folder: 'M2 4.5h4l1.5 1.5H14v6.5H2z',
  mic: 'M8 2.5a2 2 0 0 0-2 2V8a2 2 0 0 0 4 0V4.5a2 2 0 0 0-2-2zM4.5 7.5a3.5 3.5 0 0 0 7 0M8 11v2.5M6 13.5h4'
} as const
export type IconName = keyof typeof PATHS

export function Icon({ name, className = '' }: { name: IconName; className?: string }) {
  return (
    <svg className={`tb-icon i-${name} ${className}`} viewBox="0 0 16 16" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  )
}
