import { readFileSync, statSync } from 'node:fs'
import { IMAGE_MIME, imageExt } from '../shared/file-kinds'

// Imágenes locales como data URL. Se muestran siempre con <img>: así un SVG no ejecuta sus scripts.
export const IMAGE_MAX = 10 * 1024 * 1024

export interface ImageData {
  url: string
  size: number
  mtime: number
}

export function readImageFile(path: string): ImageData {
  const mime = IMAGE_MIME[imageExt(path)]
  if (!mime) throw new Error('not an image')
  const st = statSync(path)
  if (!st.isFile()) throw new Error('not a file')
  if (st.size > IMAGE_MAX) throw new Error('over 10 MB')
  return { url: `data:${mime};base64,${readFileSync(path).toString('base64')}`, size: st.size, mtime: st.mtimeMs }
}
