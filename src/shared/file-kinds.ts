// Tipos de imagen que betools muestra en su visor, con su tipo MIME. Chromium los dibuja todos.
export const IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.avif': 'image/avif'
}

export function imageExt(path: string): string {
  const m = /\.[^./\\]+$/.exec(path)
  return m ? m[0].toLowerCase() : ''
}

export const isImagePath = (path: string): boolean => imageExt(path) in IMAGE_MIME

// Videos Chromium can play inside betools. Others (.mkv, .avi…) open with the system player.
export const VIDEO_MIME: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/mp4',
  '.webm': 'video/webm',
  '.ogv': 'video/ogg'
}

export const isVideoPath = (path: string): boolean => imageExt(path) in VIDEO_MIME

export const MEDIA_SCHEME = 'betools-media'
export const mediaUrl = (path: string): string => `${MEDIA_SCHEME}://local${path.split('/').map(encodeURIComponent).join('/')}`
