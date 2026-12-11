const { contextBridge, ipcRenderer } = require('electron')
if (process.env.REVIEW_SPELLING_FIXTURE) require('./spelling-preload.cjs')
let settings = { serverUrl: 'https://gerrit.example.com', username: 'alex', projects: [], teams: [], primaryTeam: '', mergers: [], badgeStyle: 'color', showZeroCounts: false, showAppBadge: false, showTrayCounts: false, trayClickAction: 'menu', compactOnTop: true, slackWorkspaces: [], localReview: false, hasPassword: true, encrypted: true }
if (process.env.REVIEW_PORTED_FIXTURE) settings.localReview = true
if (process.env.REVIEW_BLAME_MESSAGE) settings.localReview = true
const self = { _account_id: 1, username: 'alex', name: 'Alex Rivera', email: 'alex@example.com' }
const owner = { _account_id: 2, username: 'sam', name: 'Sam Chen', email: 'sam@example.com' }
const now = process.env.REVIEW_FIXTURE_NOW ?? new Date().toISOString().replace('T', ' ').replace('Z', '')
const change = { id: 'telemetry~main~Idemo', change_id: 'Idemo', _number: 2481, project: 'telemetry', branch: 'main', subject: 'Keep telemetry batches bounded under load', status: 'NEW', owner, created: now, updated: now, insertions: 8, deletions: 4, hashtags: ['reviewer:alex'], custom_keyed_values: { 'review-requested-ps': '3' }, reviewers: { REVIEWER: [self] }, labels: { 'Code-Review': { all: [{...self, value: 0}] } }, current_revision: 'demo-revision', revisions: { 'demo-revision': { _number: 3, created: now, commit: { subject: 'Keep telemetry batches bounded under load', message: 'Keep telemetry batches bounded under load\n\nFlush batches on size or timeout.' } } } }
if (process.env.REVIEW_OWNED_FIXTURE) {
  change.owner = self
  change.reviewers = { REVIEWER: [owner] }
  change.hashtags = ['reviewer:sam']
  settings.localReview = true
  if (['request', 'unassigned'].includes(process.env.OWNED_REVIEW_STATE)) {
    change.custom_keyed_values = {}
    if (process.env.OWNED_REVIEW_STATE === 'unassigned') { change.hashtags = []; change.reviewers = { REVIEWER: [] } }
  }
  if (process.env.OWNED_REVIEW_STATE === 'approved') change.labels['Code-Review'].all = [{ ...owner, value: 1 }]
}
const top = [
  '// Telemetry batch scheduler',
  '// Keep queued events bounded while preserving delivery order.',
  '',
  'import { Clock, Event, Transport } from "./types";',
  '',
  'export interface BatchOptions {',
  '  maxBatchSize: number;',
  '  flushIntervalMs: number;',
  '}',
  '',
  'export class BatchScheduler {',
  '  private pending: Event[] = [];',
  '  private timer: ReturnType<typeof setTimeout> | undefined;',
  '',
  '  constructor(',
  '    private readonly transport: Transport,',
  '    private readonly options: BatchOptions,',
  '    private readonly clock: Clock,',
  '  ) {}',
  '',
  '  enqueue(event: Event): void {',
  '    this.pending.push(event);',
  '',
]
const middle = ['', '    this.scheduleFlush();', '  }', '', '  private scheduleFlush(): void {', '    if (this.timer !== undefined) return;', '    this.timer = this.clock.setTimeout(() => {', '      this.timer = undefined;', '      void this.flush();', '    }, this.options.flushIntervalMs);', '  }', '', '  async flush(): Promise<void> {']
const tail = ['', '    await this.transport.send(batch);', '  }', '}', '', '// Delivery fixtures used by the scheduler stress tests.']
const unchanged = Array.from({ length: 99940 }, (_, i) => `export const deliveryCase${String(i + 1).padStart(5, '0')} = { retries: 2, timeoutMs: 5000 };`)
const patchSets = [1, 2, 3]
let requests = 0
let readOnly = false
let diffUnavailable = false
const openedChanges = []
const ownerActions = []
const comparisons = []
const reviewedFlags = new Map()
const reviewedWrites = []
const drafts = new Map()
const draftDeletes = []
const comments = process.env.REVIEW_COMMENTS_FIXTURE ? [{ id: 'published-1', patch_set: 3, path: 'src/telemetry/batch-scheduler.ts', line: 2, side: 'REVISION', message: 'Please explain the unchanged setup.', updated: now, unresolved: true, author: owner }] : []
if (process.env.REVIEW_EDIT_FIXTURE) {
  settings.localReview = true
  const anchor = { patch_set: 3, path: 'src/telemetry/batch-scheduler.ts', side: 'REVISION', updated: now, unresolved: true }
  drafts.set('edit-single', { ...anchor, id: 'edit-single', line: 40, message: 'Check the delivery order before sending the batch.' })
  drafts.set('edit-original', { ...anchor, id: 'edit-original', side: 'PARENT', line: 60, message: 'Keep this base-side draft at its saved location.' })
  comments.push({ ...anchor, id: 'edit-parent', line: 80, author: owner, message: Array.from({ length: 30 }, (_, i) => `Review point ${i + 1}: retain the queued delivery order.`).join('\n\n') })
  drafts.set('edit-reply', { ...anchor, id: 'edit-reply', line: 80, in_reply_to: 'edit-parent', message: 'I will add a test for the queued delivery order.' })
}
if (process.env.REVIEW_FILE_ACTIVITY_FIXTURE) {
  settings.localReview = true
  comments.push(
    { id: 'activity-open', patch_set: 3, path: 'src/telemetry/batch-scheduler.ts', line: 2, side: 'REVISION', message: 'Can we document the ordering guarantee?', updated: now, unresolved: true, author: owner },
    { id: 'activity-resolved', patch_set: 3, path: 'src/telemetry/types.ts', line: 4, side: 'REVISION', message: 'The interface looks good now.', updated: now, unresolved: false, author: owner },
  )
  drafts.set('activity-draft', { id: 'activity-draft', patch_set: 3, path: 'src/telemetry/batch-scheduler.ts', line: 2, side: 'REVISION', in_reply_to: 'activity-open', message: 'I will add that explanation.', updated: now, unresolved: true })
}
if (process.env.REVIEW_PATCH_SET_FILTER_FIXTURE) {
  const anchor = { path: 'src/telemetry/batch-scheduler.ts', side: 'REVISION', updated: now }
  comments.push(
    { ...anchor, id: 'filter-old', patch_set: 1, line: 6, author: owner, unresolved: true, message: 'Keep the queue limit from patch set 1.' },
    { ...anchor, id: 'filter-reply', patch_set: 2, line: 6, author: self, in_reply_to: 'filter-old', unresolved: true, message: 'Patch set 2 keeps that limit. This reply stays with its original thread.' },
    { ...anchor, id: 'filter-resolved', patch_set: 2, path: 'src/telemetry/types.ts', line: 4, author: owner, unresolved: false, message: 'The patch set 2 interface is ready.' },
  )
  drafts.set('filter-draft', { ...anchor, id: 'filter-draft', patch_set: 10, line: 8, unresolved: true, message: 'Draft feedback saved on patch set 10.' })
}
const longDirectory = 'src/telemetry/delivery-pipeline/retry-policies/region-failover'
const longName = 'batch-scheduler-with-region-aware-delivery-and-retry-policy.ts'
const longPath = `${longDirectory}/${longName}`
const unbrokenPath = `src/${'delivery'.repeat(22)}.ts`
let wideFixture = false
if (process.env.REVIEW_FILE_WIDTH_FIXTURE || process.env.REVIEW_WRAP_FIXTURE || process.env.REVIEW_WHITESPACE_FIXTURE) settings.localReview = true
const commentWrites = []
const reviews = []
let failNextDraft = false
const appliedFixes = []
let draftCounter = 0
let draftWriteCounter = 0
let historicalPositions = process.env.REVIEW_PATCH_SET_FILTER_FIXTURE ? [{ id: 'filter-old', anchor: { patchSet: 3, path: 'src/telemetry/batch-scheduler.ts', side: 'REVISION', line: 6 } }] : []
let canDeletePublished = false
const noOp = async () => undefined
const subscribe = () => () => undefined
contextBridge.exposeInMainWorld('api', {
  ...(process.env.REVIEW_PANE_SEPARATE ? { getWindowContext: async () => ({ kind: 'review', link: { id: 2481, patchSet: 3 }, subject: change.subject }) } : {}),
  getSettings: async () => process.env.REVIEW_THEME_FIXTURE ? ipcRenderer.invoke('fixture:getSettings') : ({ ...settings }),
  saveSettings: async (s) => { if (process.env.REVIEW_THEME_FIXTURE) await ipcRenderer.invoke('fixture:saveSettings', s); else settings = { ...s } },
  fetchChange: async () => change,
  fetchDashboard: async () => ({ self, open: [change], merged: [], fetchedAt: new Date().toISOString(), truncated: false }),
  getUi: async () => ({ compact: process.env.REVIEW_NATIVE_COMPACT === '1' }), getPretend: async () => null,
  getUpdateState: async () => ({ status: 'idle', currentVersion: '0.1.0', availableVersion: null, downloadedVersion: null, releaseNotes: null, releaseUrl: null, downloadPercent: null, checkedAt: null, message: null, errorContext: null }),
  onUpdateState: subscribe, onCompactChanged: subscribe, onSettingsChanged: subscribe, onRefreshRequested: subscribe, onTabRequested: subscribe, onConnectionChanged: subscribe,
  onNativeReviewRequested: cb => {
    if (!process.env.REVIEW_NATIVE_FIXTURE) return subscribe()
    const listener = (_event, request) => cb(request)
    ipcRenderer.on('app:review', listener)
    return () => ipcRenderer.removeListener('app:review', listener)
  },
  setNativeReviewReady: ready => { if (process.env.REVIEW_NATIVE_FIXTURE) ipcRenderer.send('fixture:reviewReady', ready) },
  acknowledgeNativeReview: id => { if (process.env.REVIEW_NATIVE_FIXTURE) ipcRenderer.send('fixture:reviewHandled', id) },
  setBadge: () => undefined, lookupAccounts: async () => [],
  reviewCommentPositions: async () => historicalPositions,
  reviewBlame: async () => [{ author: 'Sam Chen', id: 'abc12345', time: Date.now() / 1000, commit_msg: process.env.REVIEW_BLAME_MESSAGE ?? 'Bound telemetry batches', ranges: [{ start: 1, end: 40 }] }],
  previewReviewFix: async (_id, _ps, suggestion) => Object.fromEntries(suggestion.replacements.map(part => [part.path, { content: [{ a: ['old source'], b: part.replacement.split('\n') }]}])),
  applyProvidedReviewFix: async (id, patchSet, suggestion) => { appliedFixes.push({ id, patchSet, suggestion }) },
  openUrl: noOp,
  suggestReviewers: async () => [{ account: owner, count: 1 }],
  act: async action => { ownerActions.push(action) },
  reviewDiscussion: async () => ({ comments: [...comments], drafts: [...drafts.values()], self, permittedLabels: { 'Code-Review': ['-2', '-1', '0', '+1', '+2'] }, labels: { 'Code-Review': { ...change.labels['Code-Review'], values: { '+1': 'Looks good' } } }, latestPatchSet: Math.max(...patchSets), owner, reviewers: { REVIEWER: [self], CC: [owner] }, attention: { 1: { account: self } }, readOnly, canDeletePublished }),
  saveReviewDraft: async (id, patchSet, input) => {
    if (process.env.REVIEW_NATIVE_FIXTURE) await ipcRenderer.invoke('fixture:saveDraft')
    await new Promise(r => setTimeout(r, 120))
    if (failNextDraft) { failNextDraft = false; throw new Error('Fixture draft save failed') }
    if (input.id && drafts.get(input.id)?.patch_set !== patchSet) throw new Error('Draft update used the wrong patch set')
    const second = new Date(Date.parse(now.slice(0, 19).replace(' ', 'T') + 'Z') + ++draftWriteCounter * 1000).toISOString().slice(0, 19).replace('T', ' ')
    const draft = { ...input, id: input.id ?? 'draft-' + (++draftCounter), patch_set: patchSet, updated: second + '.123000000' }
    if (draft.fix_suggestions) draft.fix_suggestions = draft.fix_suggestions.map((fix, i) => ({ ...fix, fix_id: 'fix-' + draft.id + '-' + i }))
    drafts.set(draft.id, { ...draft, updated: second + '.000000000' }); commentWrites.push(draft); return draft
  },
  fixtureCommentGaps: async (includeDraft = true) => {
    drafts.clear(); comments.splice(0)
    const file = 'src/telemetry/batch-scheduler.ts'
    const make = (id, line, message, extra = {}) => ({ id, patch_set: 3, path: file, line, side: 'REVISION', message, updated: now, unresolved: false, author: owner, ...extra })
    comments.push(make('single', 2, 'The setup now explains the **delivery ordering**. See [batch options](https://example.com/options) and `maxBatchSize`.\n\n> Preserve event order.', { context_lines: [{ line_number: 2, context_line: '// Keep queued events bounded while preserving delivery order.' }] }),
      make('chain-root', 8, 'Should the timeout be configurable?'),
      make('chain-reply', 8, 'Yes, it is passed in through BatchOptions.', { in_reply_to: 'chain-root', author: self, updated: new Date(Date.now() + 1000).toISOString() }),
      make('historical', 9998, 'Could we simplify timer cancellation?', { patch_set: 1, path: 'old-scheduler.ts', unresolved: true }))
    if (includeDraft) drafts.set('historical-draft', make('historical-draft', 9999, 'Saved privately on the earlier patch set.', { patch_set: 1, path: 'old-scheduler.ts', author: undefined, unresolved: true }))
    historicalPositions = [
      { id: 'historical', anchor: { patchSet: 3, path: file, side: 'REVISION', line: 14 } },
      { id: 'historical-draft', anchor: { patchSet: 3, path: file, side: 'REVISION', line: 18 } },
    ]
  },
  fixtureIncomingUpdate: async () => { patchSets.push(4); comments.push({ id: 'incoming', patch_set: 3, path: 'src/telemetry/batch-scheduler.ts', line: 11, side: 'REVISION', message: 'New feedback from another reviewer.', updated: new Date().toISOString(), author: owner, unresolved: true }) },
  fixtureOtherFileComment: async (older = false) => {
    comments.push({ id: 'other-file', patch_set: older ? 1 : 3, path: older ? 'old-types.ts' : 'src/telemetry/types.ts', line: older ? 4000 : 4, side: older ? 'PARENT' : 'REVISION', ...(older ? { parent: 2, range: { start_line: 3999, start_character: 1, end_line: 4000, end_character: 4 } } : {}), message: 'Could we document this interface?', updated: process.env.REVIEW_FIXTURE_NOW ?? new Date().toISOString(), author: owner, unresolved: true })
    if (older) historicalPositions.push({ id: 'other-file', anchor: { patchSet: 3, path: 'src/telemetry/types.ts', side: 'REVISION', line: 4 } })
  },
  fixtureRemoveOtherFileComment: async () => { const index = comments.findIndex(c => c.id === 'other-file'); if (index >= 0) comments.splice(index, 1); historicalPositions = historicalPositions.filter(p => p.id !== 'other-file') },
  fixtureAdmin: async value => { canDeletePublished = value },
  fixtureSelectionComments: async () => {
    comments.splice(0); drafts.clear(); historicalPositions = []
    const range = { start_line: 1, start_character: 0, end_line: 2, end_character: 0 }
    const anchor = { patch_set: 3, path: 'src/telemetry/batch-scheduler.ts', side: 'REVISION', line: 2, range, updated: now, unresolved: true }
    comments.push({ ...anchor, id: 'boundary-stored', message: 'Stored newline range', author: owner })
    drafts.set('boundary-draft', { ...anchor, id: 'boundary-draft', message: 'Stored range draft', fix_suggestions: [{ fix_id: 'fix-boundary-draft-0', description: 'Stored replacement', replacements: [{ path: anchor.path, range, replacement: '// Stored replacement\n' }] }] })
  },
  fixtureFailDraft: async () => { failNextDraft = true },
  applyReviewFix: async (id, patchSet, fixId) => { appliedFixes.push({ id, patchSet, fixId }) },
  deleteReviewDraft: async (id, patchSet, draftId) => {
    if (drafts.get(draftId)?.patch_set !== patchSet) throw new Error('Draft delete used the wrong patch set')
    draftDeletes.push({ id, patchSet, draftId }); drafts.delete(draftId)
  },
  submitReview: async (link, input) => {
    reviews.push({ link, input })
    for (const [label, value] of Object.entries(input.labels)) change.labels[label] = { all: [{ ...self, value }] }
    for (const draft of [...drafts.values()]) if (input.drafts !== 'KEEP' && (input.drafts === 'PUBLISH_ALL_REVISIONS' || draft.patch_set === link.patchSet) && input.draft_ids_to_publish.includes(draft.id)) { comments.push({ ...draft, author: self }); drafts.delete(draft.id) }
  },
  reviewPatchSets: async () => [...patchSets],
  reviewReviewedFiles: async (link) => [...(reviewedFlags.get(link.patchSet) ?? [])],
  fixtureReadOnly: async value => { readOnly = value },
  fixtureDiffUnavailable: async value => { diffUnavailable = value },
  setReviewFileReviewed: async (link, path, reviewed) => {
    if (readOnly) throw new Error('Fixture review is read-only')
    const flags = reviewedFlags.get(link.patchSet) ?? new Set()
    if (reviewed) flags.add(path); else flags.delete(path)
    reviewedFlags.set(link.patchSet, flags)
    reviewedWrites.push({ link, path, reviewed })
  },
  reviewFiles: async () => process.env.REVIEW_FILE_WIDTH_FIXTURE ? {
    'src/telemetry/batch-scheduler.ts': { lines_inserted: 8, lines_deleted: 4 },
    [longPath]: { status: 'A', lines_inserted: 1234, lines_deleted: 12 },
    ...(wideFixture ? { [unbrokenPath]: { lines_inserted: 12 } } : {}),
  } : process.env.REVIEW_FILE_ACTIVITY_FIXTURE ? {
    'src/telemetry/batch-scheduler.ts': { lines_inserted: 7, lines_deleted: 1 },
    'src/telemetry/events.ts': { status: 'A', lines_inserted: 26 },
    'src/telemetry/transport.ts': { lines_inserted: 12, lines_deleted: 4 },
    'src/telemetry/types.ts': { status: 'R', old_path: 'src/telemetry/interfaces.ts', lines_inserted: 2, lines_deleted: 2 },
  } : { 'src/telemetry/batch-scheduler.ts': { lines_inserted: 8, lines_deleted: 4 }, 'src/telemetry/types.ts': { lines_inserted: 2 } },
  reviewDiff: async (_link, path, whitespace = 'IGNORE_NONE') => {
    requests++
    if (diffUnavailable) throw new Error('Fixture: diff is unavailable')
    comparisons.push({ link: _link, path, whitespace })
    await new Promise((r) => setTimeout(r, 35))
    if (process.env.REVIEW_WHITESPACE_FIXTURE) {
      const ignoreLeading = whitespace === 'IGNORE_ALL' || whitespace === 'IGNORE_LEADING_AND_TRAILING'
      const body = ['  const payload = prepare(event);', '  send(payload);', '  recordDelivery(payload);', '  flush();']
      const indented = body.map(line => '\t' + line)
      return {
        meta_a: { name: path }, meta_b: { name: path }, intraline_status: 'OK',
        content: [
          { ab: ['// Add a loop. Its body only gains one tab of indentation.', 'function deliver(events: Event[]) {'] },
          ...(ignoreLeading
            ? [{ b: ['  for (const event of events) {'] }, { a: body, b: indented, common: true }, { b: ['  }'] }]
            : [{ a: body }, { b: ['  for (const event of events) {', ...indented, '  }'] }]),
          { ab: ['}', ''] },
          { ab: ['', '// A real code edit must stay highlighted.', ''] },
          { a: ['const retryLimit = 2;'], b: ['\tconst retryLimit = 3;'], edit_a: [[19, 1]], edit_b: ignoreLeading ? [[20, 1]] : [[0, 1], [19, 1]] },
          { ab: ['', '// End of whitespace fixture.'] },
        ],
      }
    }
    if (process.env.REVIEW_REBASE_FIXTURE) {
      const ignoreTrailing = whitespace !== 'IGNORE_NONE'
      return {
        meta_a: { name: path }, meta_b: { name: path }, intraline_status: 'OK',
        content: [
          { ab: ['// Mixed patch-set comparison', ''] },
          { a: ['const feature = false;'], b: ['const feature = true;'], edit_a: [[16, 5]], edit_b: [[16, 4]] },
          { ab: ['', '// Rebased upstream configuration'] },
          { a: ['const upstream = "old";'], b: ['const upstream = "new";'], edit_a: [[18, 3]], edit_b: [[18, 3]], due_to_rebase: true },
          { a: ['const local = 0;'], b: ['const local = 1;'], edit_a: [[14, 1]], edit_b: [[14, 1]] },
          { ab: ['', '// Whitespace-only upstream edit'] },
          { a: ['const spacing = 1;   '], b: ['const spacing = 1;'], ...(ignoreTrailing ? { common: true } : { edit_a: [[18, 3]] }), due_to_rebase: true },
          { ab: ['', 'function existing() {'] },
          { a: ['  return false;'], b: ['  return true;'], edit_a: [[9, 5]], edit_b: [[9, 4]] },
          { ab: ['}', ''] },
          { b: ['function rebasedFunction() {', '  return false;', '}', ''], due_to_rebase: true },
          { ab: ['', '// End of comparison'] },
        ],
      }
    }
    const ignoreTrailing = whitespace !== 'IGNORE_NONE'
    return { meta_a: { name: path, lines: 100000 }, meta_b: { name: path, lines: 100003 }, intraline_status: 'OK', content: [
      { ab: [`// Comparing ${_link.basePatchSet ?? 'base'} to patch set ${_link.patchSet}`, '	// Tab marker and trailing whitespace   '] },
      { a: ['const whitespaceOnly = 1;   '], b: ['const whitespaceOnly = 1;'], ...(ignoreTrailing ? { common: true } : { edit_a: [[25, 3]] }) },
      { ab: top },
      { a: ['    if (this.pending.length > this.options.maxBatchSize) {', '      void this.flush();'], b: ['    if (this.pending.length >= this.options.maxBatchSize) {', '      void this.flush();', '      return;'], edit_b: [[29, 1], [54, 14]] },
      { ab: ['    }', ...middle] },
      { a: ['    const batch = this.pending;', '    this.pending = [];'], b: ['    const batch = this.pending.splice(0, this.options.maxBatchSize);', '    if (batch.length === 0) return;'], edit_a: [[31, 22]], edit_b: [[30, 37], [1, 35]] },
      { ab: [...tail, ...unchanged] },
      { a: ['export const flushAfterTimeout = false;'], b: ['export const flushAfterTimeout = true;'], edit_a: [[33, 5]], edit_b: [[33, 4]] },
      { ab: ['', '// End of delivery fixtures.'] },
    ] }
  },
  fixtureStats: async () => ({ requests, comparisons, reviewedWrites, commentWrites, draftDeletes, reviews, drafts: [...drafts.values()], appliedFixes, openedChanges, ownerActions }),
  fixtureWideFile: async (enabled) => { wideFixture = enabled },
  openChange: async link => { openedChanges.push(link) }, changeUrl: async () => 'https://gerrit.example.com/c/telemetry/+/2481',
  openConnection: noOp, setCompact: noOp,
})
