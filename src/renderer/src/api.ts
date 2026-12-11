// The UI talks to `api`, which is the Electron preload bridge when present and
// an HTTP client to src/server when running in a plain browser (pnpm web).
import type { Api } from '../../shared/api.ts'
import type { UiState } from '../../shared/types.ts'
import { totalActions } from '../../shared/model.ts'
import { RELEASES_URL, initialUpdateState } from '../../shared/update.ts'
import { safeExternalUrl } from '../../shared/url.ts'
import { ensureBrowserSession } from './browser-session.ts'

const REVIEW_SCOPED_METHODS = new Set([
  'reviewBlame',
  'previewReviewFix',
  'applyProvidedReviewFix',
  'reviewFiles',
  'reviewDiff',
  'reviewPatchSets',
  'reviewReviewedFiles',
  'setReviewFileReviewed',
  'reviewCommentPositions',
  'reviewDiscussion',
  'saveReviewDraft',
  'deleteReviewDraft',
  'deleteReviewComment',
  'applyReviewFix',
  'submitReview',
  'act',
  'suggestReviewers',
  'changeUrl',
])

let latestBrowserConnection: number | null = null
let boardBrowserConnection: number | null = null
let embeddedBrowserReviewConnection: number | null = null
const browserConnectionListeners = new Set<() => void>()
let browserConnectionChannel: BroadcastChannel | null = null

function fireBrowserConnectionListeners(): void {
  boardBrowserConnection = null
  for (const listener of browserConnectionListeners) listener()
}

function parseConnectionHeader(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isSafeInteger(raw) && raw >= 0 ? raw : null
  if (typeof raw === 'string' && /^\d+$/.test(raw)) {
    const parsed = Number(raw)
    return Number.isSafeInteger(parsed) ? parsed : null
  }
  return null
}

function notifyBrowserConnectionChanged(connection?: number | null): void {
  const payload = { type: 'connection-changed', ...(connection != null ? { connection } : {}) }
  // Post on the tab's own channel when open so the HTML BroadcastChannel spec delivers only to other tabs.
  if (browserConnectionChannel) {
    browserConnectionChannel.postMessage(payload)
    return
  }
  if (typeof BroadcastChannel === 'undefined') return
  const channel = new BroadcastChannel('gerrit-gui-connection')
  try {
    channel.postMessage(payload)
  } finally {
    channel.close()
  }
}

async function call<T>(method: string, args: unknown[] = [], expectedConnection?: number): Promise<T> {
  await ensureBrowserSession()
  const beforeConnection = latestBrowserConnection
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  const pinnedConnection = embeddedBrowserReviewConnection ?? parseConnectionHeader(expectedConnection) ?? (method === 'act' ? boardBrowserConnection : null)
  if (pinnedConnection !== null && REVIEW_SCOPED_METHODS.has(method)) {
    headers['X-Gerrit-Review-Connection'] = String(pinnedConnection)
  }
  const res = await fetch(`/api/${method}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify(args),
  })
  const headerConnection = parseConnectionHeader(res.headers.get('X-Gerrit-Connection'))
  if (headerConnection !== null) {
    const advanced = latestBrowserConnection !== null && headerConnection > latestBrowserConnection
    const isSettingsWrite = method === 'saveSettings' || method === 'patchSettings'
    const mutated = method === 'setPretend'
      || (isSettingsWrite && beforeConnection !== null && headerConnection > beforeConnection)
    if (latestBrowserConnection === null || headerConnection > latestBrowserConnection) {
      latestBrowserConnection = headerConnection
    }
    if (mutated) {
      notifyBrowserConnectionChanged(latestBrowserConnection)
      // Notify local listeners when settings writes observed drift (ConnectionWindow has none,
      // while board/review tabs must not swallow external drift) or when setPretend observed extra drift.
      if (advanced && (isSettingsWrite || (beforeConnection !== null && headerConnection > beforeConnection + 1))) {
        fireBrowserConnectionListeners()
      }
    } else if (advanced) {
      fireBrowserConnectionListeners()
    }
  }
  const body = (await res.json()) as T & { error?: string }
  if (!res.ok) throw new Error(body?.error ?? `${method}: ${res.status}`)
  if (method === 'fetchDashboard' && body && typeof body === 'object') {
    const dashConn = parseConnectionHeader((body as { connection?: unknown }).connection)
    if (dashConn !== null) boardBrowserConnection = dashConn
  }
  return body
}

function browserApi(): Api {
  // `compact` in the hash opens the compact layout, which the browser cannot switch to otherwise (screenshot hook).
  const ui: UiState = { compact: /(^|[#&])compact\b/.test(window.location.hash) }
  const noUpdates = initialUpdateState('dev', 'Updates are for the desktop app; in the browser, pull the repository.')
  return {
    setEmbeddedReview: (link, connection) => {
      embeddedBrowserReviewConnection = link ? (parseConnectionHeader(connection) ?? latestBrowserConnection) : null
    },
    getSettings: () => call('getSettings'),
    saveSettings: (input) => call('saveSettings', [input]),
    patchSettings: (input) => call('patchSettings', [input]),
    testConnection: () => call('testConnection'),
    fetchDashboard: () => call('fetchDashboard'),
    fetchChange: (id) => call('fetchChange', [id]),
    reviewBlame: (link, path) => call('reviewBlame', [link, path]),
    previewReviewFix: (id, patchSet, fix) => call('previewReviewFix', [id, patchSet, fix]),
    applyProvidedReviewFix: (id, patchSet, fix) => call('applyProvidedReviewFix', [id, patchSet, fix]),
    reviewFiles: (link) => call('reviewFiles', [link]),
    reviewDiff: (link, path, whitespace) => call('reviewDiff', whitespace !== undefined ? [link, path, whitespace] : [link, path]),
    reviewPatchSets: (id) => call('reviewPatchSets', [id]),
    reviewReviewedFiles: (link) => call('reviewReviewedFiles', [link]),
    setReviewFileReviewed: (link, path, reviewed) => call('setReviewFileReviewed', [link, path, reviewed]),
    reviewCommentPositions: (link) => call('reviewCommentPositions', [link]),
    reviewDiscussion: (id) => call('reviewDiscussion', [id]),
    saveReviewDraft: (id, patchSet, input) => call('saveReviewDraft', [id, patchSet, input]),
    deleteReviewDraft: (id, patchSet, draftId) => call('deleteReviewDraft', [id, patchSet, draftId]),
    deleteReviewComment: (id, patchSet, commentId, reason) => call('deleteReviewComment', [id, patchSet, commentId, reason]),
    applyReviewFix: (id, patchSet, fixId) => call('applyReviewFix', [id, patchSet, fixId]),
    submitReview: (link, input) => call('submitReview', [link, input]),
    act: (action, connection) => call('act', [action], connection),
    suggestReviewers: (id, q) => call('suggestReviewers', [id, q]),
    suggestAccounts: (q) => call('suggestAccounts', [q]),
    lookupAccounts: (keys) => call('lookupAccounts', [keys]),
    openChange: async (link) => {
      const url = safeExternalUrl(await call<string>('changeUrl', [link]))
      if (url) window.open(url, '_blank', 'noopener,noreferrer')
    },
    changeUrl: (link) => call('changeUrl', [link]),
    inspectChange: (id) => call('inspectChange', [id]),
    getPretend: () => call('getPretend'),
    setPretend: (key) => call('setPretend', [key]),
    openUrl: async (url) => {
      const safe = safeExternalUrl(url)
      if (!safe) throw new Error('Only absolute http and https links can be opened')
      window.open(safe, '_blank', 'noopener,noreferrer')
    },
    // Window/tray features have no browser equivalent.
    getUi: async () => ui,
    setCompact: async () => undefined,
    setBadge: ({ counts }) => {
      const total = totalActions(counts)
      document.title = (total > 0 ? `(${total}) ` : '') + 'Gerrit Review Board'
    },
    onCompactChanged: () => () => undefined,
    onSettingsChanged: () => () => undefined,
    onRefreshRequested: () => () => undefined,
    onTabRequested: () => () => undefined,
    onNativeReviewRequested: () => () => undefined,
    setNativeReviewReady: () => undefined,
    acknowledgeNativeReview: () => undefined,
    // The connection form opens in a second browser tab; BroadcastChannel notifies open tabs immediately.
    openConnection: async () => {
      window.open(window.location.pathname + '#connection', '_blank', 'noopener,noreferrer')
    },
    connectionChanged: async () => {
      notifyBrowserConnectionChanged(latestBrowserConnection)
    },
    closeConnection: async () => {
      window.close()
    },
    onConnectionChanged: (cb) => {
      browserConnectionListeners.add(cb)
      if (!browserConnectionChannel && typeof BroadcastChannel !== 'undefined') {
        browserConnectionChannel = new BroadcastChannel('gerrit-gui-connection')
        browserConnectionChannel.addEventListener('message', (event: MessageEvent) => {
          const next = parseConnectionHeader((event.data as { connection?: unknown } | null)?.connection)
          if (next !== null && latestBrowserConnection !== null && next <= latestBrowserConnection) return
          if (next !== null) latestBrowserConnection = next
          fireBrowserConnectionListeners()
        })
      }
      return () => {
        browserConnectionListeners.delete(cb)
        if (browserConnectionListeners.size === 0 && browserConnectionChannel) {
          browserConnectionChannel.close()
          browserConnectionChannel = null
        }
      }
    },
    // Nor do updates: the browser serves whatever the checkout contains.
    getUpdateState: async () => noUpdates,
    checkForUpdate: async () => noUpdates,
    downloadUpdate: async () => noUpdates,
    installUpdate: async () => noUpdates,
    openReleaseNotes: async () => {
      window.open(RELEASES_URL, '_blank', 'noopener,noreferrer')
    },
    onUpdateState: () => () => undefined,
  }
}

export const api: Api = typeof window !== 'undefined' && window.api ? window.api : browserApi()
export const isBrowserMode = !(typeof window !== 'undefined' && window.api)
