import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// Versión de package.json, visible en el encabezado para saber qué build está instalada.
const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'))

export default defineConfig({
  main: { plugins: [externalizeDepsPlugin()] },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: { rollupOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } } }
  },
  renderer: {
    plugins: [react()],
    // Monaco: el campo exports del paquete no deja importar los .css ni los archivos internos; el alias sí.
    resolve: { alias: { '@monaco': fileURLToPath(new URL('./node_modules/monaco-editor/esm/vs', import.meta.url)) } },
    define: { __APP_VERSION__: JSON.stringify(version) }
  }
})
