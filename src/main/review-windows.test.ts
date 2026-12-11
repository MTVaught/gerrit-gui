import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EmbeddedReviews, ReviewWindows } from './review-windows.ts'

test('duplicate changes keep separate contexts, close tokens and lifetimes', () => {
  const registry = new ReviewWindows<object>()
  const first = {}, second = {}
  const context = { kind: 'review' as const, link: { id: 42, project: 'demo', patchSet: 3 }, subject: 'Subject', connection: 1 }
  registry.add(10, first, context)
  registry.add(11, second, context)
  assert.equal(registry.size, 2)
  assert.notEqual(registry.get(10)?.context.instanceId, registry.get(11)?.context.instanceId)
  const token = registry.requestClose(10)!
  assert.equal(registry.requestClose(10), undefined)
  assert.equal(registry.finishClose(11, token), undefined)
  assert.equal(registry.finishClose(10, token), first)
  registry.delete(10)
  assert.equal(registry.size, 1)
  assert.equal(registry.get(11)?.window, second)
})

test('review roles reject other changes, board controls, and stale connection operations', () => {
  const registry = new ReviewWindows<object>()
  registry.add(10, {}, { kind: 'review', connection: 2, link: { id: 42, project: 'demo', patchSet: 3 } })
  const check = (channel: string, args: unknown[] = [], connection = 2) => registry.authorize(10, channel, args, connection)
  check('gerrit:reviewDiff', [{ id: 42, project: 'demo', patchSet: 1 }])
  check('gerrit:reviewDiscussion', [42])
  for (const channel of ['gerrit:fetchDashboard', 'window:openReview', 'ui:setCompact', 'ui:badge', 'gerrit:setPretend', 'connection:open']) assert.throws(() => check(channel), /limited/)
  assert.throws(() => check('gerrit:reviewDiscussion', [99]), /selected change/)
  assert.throws(() => check('gerrit:reviewFiles', [{ id: 42, project: 'other' }]), /selected change/)
  assert.throws(() => check('gerrit:submitReview', [{ id: 42 }], 3), /Connection changed/)
  assert.throws(() => check('settings:patch', [{ username: 'bob' }]), /appearance/)
  check('settings:patch', [{ diffTheme: 'dark' }])
  check('gerrit:act', [{ type: 'removeReviewer', id: 42, accountId: 55 }])
  for (const badAccountId of ['../../../changes/99/submit?', 0, -5, 1.5, null, undefined]) {
    assert.throws(() => check('gerrit:act', [{ type: 'removeReviewer', id: 42, accountId: badAccountId }]), /Invalid account id/)
  }
  assert.throws(() => check('gerrit:act', [{ type: 'addPrimaryReviewers', id: 42, reviewers: ['bob'] }]), /unavailable/)
  registry.delete(10)
  assert.equal(registry.get(10), undefined)
})

test('embedded review sessions pin review IPC to their opening connection generation and change', () => {
  const embedded = new EmbeddedReviews()
  // No open embedded review: board operations pass through.
  embedded.authorize(1, 'gerrit:setReviewFileReviewed', [{ id: 42, project: 'demo', patchSet: 3 }, 'a.ts', true], 2)
  embedded.open(1, { id: 42, project: 'demo', patchSet: 3 }, 2)
  embedded.authorize(1, 'gerrit:saveReviewDraft', [42, 3, { path: 'a.ts', message: 'ok' }], 2)
  embedded.authorize(1, 'gerrit:reviewDiff', [{ id: 42, project: 'demo', patchSet: 3 }, 'a.ts'], 2)
  assert.throws(() => embedded.authorize(1, 'gerrit:saveReviewDraft', [99, 3, { path: 'a.ts', message: 'wrong' }], 2), /selected change/)
  assert.throws(() => embedded.authorize(1, 'gerrit:reviewFiles', [{ id: 42, project: 'other', patchSet: 3 }], 2), /selected change/)
  // Once the connection generation advances, all review reads/writes and board actions from the stale modal fail.
  for (const [channel, args] of [
    ['gerrit:saveReviewDraft', [42, 3, { path: 'a.ts', message: 'autosave' }]],
    ['gerrit:submitReview', [{ id: 42, project: 'demo', patchSet: 3 }, {}]],
    ['gerrit:setReviewFileReviewed', [{ id: 42, project: 'demo', patchSet: 3 }, 'a.ts', true]],
    ['gerrit:reviewDiscussion', [42]],
    ['gerrit:reviewDiff', [{ id: 42, project: 'demo', patchSet: 3 }, 'a.ts']],
    ['gerrit:reviewBlame', [{ id: 42, project: 'demo', patchSet: 3 }, 'a.ts']],
    ['gerrit:suggestReviewers', [42, 'bob']],
    ['gerrit:act', [{ type: 'removeReviewer', id: 42, accountId: 5 }]],
    ['gerrit:openChange', [{ id: 42, project: 'demo', patchSet: 3 }]],
    ['gerrit:changeUrl', [{ id: 42, project: 'demo', patchSet: 3 }]],
  ] as [string, unknown[]][]) {
    assert.throws(() => embedded.authorize(1, channel, args, 3), /Connection changed/, channel)
  }
  // Closing the embedded review releases the stale lock.
  embedded.close(1)
  assert.equal(embedded.get(1), undefined)
  embedded.authorize(1, 'gerrit:act', [{ type: 'removeReviewer', id: 42, accountId: 5 }], 3)
})
