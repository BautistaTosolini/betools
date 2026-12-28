import { createReadStream, statSync } from 'node:fs'
import { Readable } from 'node:stream'
import { MEDIA_SCHEME, VIDEO_MIME, imageExt } from '../shared/file-kinds'

// Local videos for the player of Rendered. They are streamed by pieces (Range), not sent whole like the images: a video
// can be large, and moving along it asks for the piece it needs.

// The bytes a Range header asks for, both ends included; null when it cannot be served.
export function byteRange(header: string, size: number): { start: number; end: number } | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!m || (!m[1] && !m[2])) return null
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]))
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1
  return start <= end ? { start, end } : null
}

export function mediaResponse(req: { url: string; headers: Headers }): Response {
  const fail = (status: number, headers?: Record<string, string>) => new Response(null, { status, headers })
  let path: string
  try {
    path = decodeURIComponent(new URL(req.url).pathname)
  } catch {
    return fail(400)
  }
  // Only videos: this must not become a way to read any file.
  const mime = VIDEO_MIME[imageExt(path)]
  if (!mime || !req.url.startsWith(`${MEDIA_SCHEME}://`)) return fail(403)
  let size: number
  try {
    const st = statSync(path)
    if (!st.isFile()) return fail(404)
    size = st.size
  } catch {
    return fail(404)
  }
  const asked = req.headers.get('range')
  const range = asked ? byteRange(asked, size) : { start: 0, end: size - 1 }
  if (!range) return fail(416, { 'Content-Range': `bytes */${size}` })
  const headers: Record<string, string> = {
    'Content-Type': mime,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
    'Content-Length': String(range.end - range.start + 1)
  }
  if (asked) headers['Content-Range'] = `bytes ${range.start}-${range.end}/${size}`
  const body = size ? (Readable.toWeb(createReadStream(path, range)) as unknown as ReadableStream) : null
  return new Response(body, { status: asked ? 206 : 200, headers })
}
