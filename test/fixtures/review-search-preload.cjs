const { contextBridge } = require('electron')
const self = { _account_id: 1, username: 'alice', name: 'Alice' }
const reviewer = { _account_id: 2, username: 'bob', name: 'Bob' }
const now = new Date().toISOString().replace('T', ' ').replace('Z', '')
const changeId = 'Iabcdef0123456789abcdef0123456789abcdef0123'
const changes = [
  [12345, changeId, 'main', 'Fix retry handling'],
  [12346, changeId, 'release', 'Fix retry handling'],
  [123450, 'I0123456789abcdef0123456789abcdef0123456789', 'main', 'Update connection timeout'],
].map(([number, id, branch, subject]) => ({
  id: `demo~${branch}~${id}`, change_id: id, _number: number, project: 'demo', branch, subject,
  status: 'NEW', owner: self, created: now, updated: now,
  hashtags: ['reviewer:bob'], reviewers: { REVIEWER: [reviewer] },
  current_revision: `sha${number}`, revisions: { [`sha${number}`]: { _number: 1, created: now } },
  custom_keyed_values: { 'review-requested-ps': '1' },
}))
const subscribe = () => () => {}
contextBridge.exposeInMainWorld('api', {
  getSettings: async () => ({ serverUrl: 'https://gerrit.example.test', username: 'alice', projects: ['demo'], teams: [], primaryTeam: '', mergers: [], hasPassword: true }),
  getUi: async () => ({ compact: false }), getPretend: async () => null,
  getUpdateState: async () => ({ status: 'idle', currentVersion: '0.1.0' }),
  onUpdateState: subscribe, onCompactChanged: subscribe, onSettingsChanged: subscribe, onRefreshRequested: subscribe, onTabRequested: subscribe, onConnectionChanged: subscribe,
  onNativeReviewRequested: subscribe, setNativeReviewReady: () => {}, acknowledgeNativeReview: () => {},
  setBadge: () => {}, lookupAccounts: async () => [], suggestAccounts: async () => [], notify: () => {},
  fetchDashboard: async () => ({ self, open: changes, merged: [], fetchedAt: new Date().toISOString(), truncated: false }),
})
