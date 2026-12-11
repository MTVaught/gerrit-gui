// Browser mode API: the same Service the Electron preload exposes, served over
// plain HTTP on 127.0.0.1 so the React UI can run in a browser (Vite dev server
// proxies /api here). Intended for development, e.g. over VS Code port
// forwarding; it never binds to a non-loopback address.
//
//   node src/server/index.ts            (Node 22.6+ strips types natively)
//   PORT=5174 by default
import { AsyncLocalStorage } from 'node:async_hooks'
import { createService } from '../main/service.ts'
import { fileSettings } from './file-settings.ts'
import { createBrowserServer } from './browser-server.ts'

const port = Number(process.env['PORT'] ?? 5174)
const store = fileSettings(process.env['GERRIT_GUI_WEB_SETTINGS'])
const connectionScope = new AsyncLocalStorage<number>()
let manualConnectionGeneration = 0
const currentConnectionGeneration = () => (store.getConnectionGeneration?.() ?? 0) + manualConnectionGeneration
const service = createService(store, (url, init) => fetch(url, init), {
  getExpectedConnectionGeneration: () => connectionScope.getStore(),
  getCurrentConnectionGeneration: currentConnectionGeneration,
})
const origin = process.env['WEB_ORIGIN'] ?? `http://localhost:${process.env['WEB_PORT'] ?? 5173}`
// Clean legacy secrets before binding a socket or publishing a startup link.
// Failure must keep old data and prevent a false readiness signal.
try {
  await service.getSettings()
} catch (error) {
  console.error('Browser startup failed while initializing settings:', error)
  process.exit(1)
}
const { server, launchUrl } = createBrowserServer(service, origin, {
  getConnectionGeneration: currentConnectionGeneration,
  bumpConnectionGeneration: () => { manualConnectionGeneration++ },
  runWithConnection: (connection, fn) => connectionScope.run(connection, fn),
})

server.listen(port, '127.0.0.1', () => {
  console.log(`Open this one-use browser link after Vite is ready:\n${launchUrl}`)
})
