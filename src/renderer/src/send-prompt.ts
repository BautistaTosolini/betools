const api = window.clawhip

// Escribe en el mismo proceso de Claude que la pestaña CLI. Varias líneas van como pegado (bracketed paste)
// para que Claude no tome cada salto como Enter; el Enter final va aparte, después de que procese el texto.
// Cada imagen va antes como la ruta de su archivo pegada sola: Claude la lee y la adjunta como "[Image #N]",
// igual que al arrastrar una imagen a la terminal. Leerla le lleva un momento, por eso las pausas.
export const IMAGE_PASTE_MS = 400
// "Enviar ahora" de Claude Code (chat:sendNow, Ctrl+X Ctrl+S): con Claude trabajando corta el paso en curso y le
// manda el mensaje ya, en vez de dejarlo encolado; sin borrador manda los encolados. Con Claude quieto es un envío
// normal. Va como el acorde y no como Ctrl+Enter porque la terminal no distingue Ctrl+Enter de Enter.
export const SEND_NOW = ['\x18', '\x13']
export function sendNowKeys(id: string, at = 0): void {
  setTimeout(() => api.input(id, SEND_NOW[0]), at)
  setTimeout(() => api.input(id, SEND_NOW[1]), at + 40)
}
export function sendPrompt(id: string, text: string, images: string[] = [], now = false): void {
  let at = 0
  for (const path of images) {
    setTimeout(() => api.input(id, `\x1b[200~${path}\x1b[201~`), at)
    at += IMAGE_PASTE_MS
    setTimeout(() => api.input(id, ' '), at)
    at += 30
  }
  if (text) setTimeout(() => api.input(id, text.includes('\n') ? `\x1b[200~${text}\x1b[201~` : text), at)
  if (now) sendNowKeys(id, at + 120)
  else setTimeout(() => api.input(id, '\r'), at + 120)
}
