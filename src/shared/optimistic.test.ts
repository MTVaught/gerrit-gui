import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applyOptimisticAction, optimisticPatch } from './optimistic.ts'
import { NO_TEAMS, accountKeys, classify } from './model.ts'
import type { AccountInfo, ChangeInfo } from './types.ts'

const alice: AccountInfo = { _account_id: 1, name: 'Alice', username: 'alice', email: 'alice@example.com' }
const bob: AccountInfo = { _account_id: 2, name: 'Bob', username: 'bob', email: 'bob@example.com' }
const carol: AccountInfo = { _account_id: 3, name: 'Carol', username: 'carol', email: 'carol@example.com' }
const dave: AccountInfo = { _account_id: 4, name: 'Dave', username: 'dave', email: 'dave@example.com' }

const accounts = new Map<string, AccountInfo>([
  ['1', alice], ['alice', alice], ['alice@example.com', alice],
  ['2', bob], ['bob', bob], ['bob@example.com', bob],
  ['3', carol], ['carol', carol], ['carol@example.com', carol],
  ['4', dave], ['dave', dave], ['dave@example.com', dave],
])
const resolveAccount = (key: string) => accounts.get(key.trim().toLowerCase()) ?? null

function baseChange(overrides: Partial<ChangeInfo> = {}): ChangeInfo {
  return {
    id: 'demo~10',
    _number: 10,
    project: 'demo',
    branch: 'main',
    subject: 'Improve responsiveness',
    status: 'NEW',
    owner: alice,
    work_in_progress: true,
    created: '2026-10-12 00:00:00.000000000',
    updated: '2026-10-12 01:00:00.000000000',
    hashtags: [],
    reviewers: { REVIEWER: [] },
    current_revision: 'rev1',
    revisions: { rev1: { _number: 1, created: '2026-10-12 00:00:00.000000000' } },
    custom_keyed_values: {},
    messages: [],
    ...overrides,
  }
}

test('addPrimaryReviewer and addPrimaryReviewers immediately add reviewer accounts and tags', () => {
  const c0 = baseChange()
  const c1 = applyOptimisticAction(c0, { type: 'addPrimaryReviewer', id: 10, reviewer: 'bob' }, { selfId: 1, resolveAccount })
  const v1 = classify(c1, 1, NO_TEAMS, accountKeys(alice))
  assert.deepEqual(v1.reviewers.map(r => [r.account.username, r.tagOnly]), [['bob', undefined]])
  assert.deepEqual(c1.hashtags, ['reviewer:bob'])

  const c2 = applyOptimisticAction(c1, { type: 'addPrimaryReviewers', id: 10, reviewers: ['3', 'dave@example.com'] }, { selfId: 1, resolveAccount })
  const v2 = classify(c2, 1, NO_TEAMS, accountKeys(alice))
  assert.deepEqual(v2.reviewers.map(r => r.account.username), ['bob', 'carol', 'dave'])
  assert.deepEqual(c2.hashtags, ['reviewer:bob', 'reviewer:carol', 'reviewer:dave'])

  // Unknown numeric ID does not fabricate a bogus numeric hashtag.
  const c3 = applyOptimisticAction(c0, { type: 'addPrimaryReviewer', id: 10, reviewer: '9999' }, { selfId: 1, resolveAccount })
  assert.deepEqual(c3.hashtags, [])
  // Unknown typed username shows immediately as a tagOnly primary reviewer until reconciled.
  const c4 = applyOptimisticAction(c0, { type: 'addPrimaryReviewer', id: 10, reviewer: 'erin' }, { selfId: 1, resolveAccount })
  assert.deepEqual(c4.hashtags, ['reviewer:erin'])
  assert.equal(classify(c4, 1).reviewers[0]?.tagOnly, true)
})

test('removePrimaryReviewer removes reviewer row for owner, but leaves plain reviewer for non-owner', () => {
  const c = baseChange({ hashtags: ['reviewer:bob'], reviewers: { REVIEWER: [bob] } })
  const asOwner = applyOptimisticAction(c, { type: 'removePrimaryReviewer', id: 10, key: 'bob', accountId: 2 }, { selfId: 1 })
  assert.deepEqual(asOwner.hashtags, [])
  assert.deepEqual(asOwner.reviewers?.REVIEWER, [])

  const asNonOwner = applyOptimisticAction(c, { type: 'removePrimaryReviewer', id: 10, key: 'bob', accountId: 2 }, { selfId: 3 })
  assert.deepEqual(asNonOwner.hashtags, [])
  assert.deepEqual(asNonOwner.reviewers?.REVIEWER?.map(r => r._account_id), [2])
})

test('requestReview, setReviewKind, withdrawReview, and requestMerge transition workflow state immediately', () => {
  const c0 = baseChange({
    hashtags: ['reviewer:bob', 'ready-to-merge', 'merger:carol'],
    reviewers: { REVIEWER: [bob] },
    custom_keyed_values: { 'ready-to-merge-ps': '1' },
    current_revision: 'rev2',
    revisions: {
      rev1: { _number: 1, created: '2026-10-12 00:00:00.000000000' },
      rev2: { _number: 2, created: '2026-10-12 01:00:00.000000000' },
    },
  })
  const requested = applyOptimisticAction(c0, {
    type: 'requestReview', id: 10, patchSet: 2, history: [1], clearTags: ['ready-to-merge', 'merger:carol'], inPerson: false,
  }, { selfId: 1 })
  assert.equal(classify(requested, 1).state, 'needs-review')
  assert.deepEqual(requested.hashtags, ['reviewer:bob'])
  assert.equal(requested.custom_keyed_values?.['ready-to-merge-ps'], undefined)

  const inPerson = applyOptimisticAction(requested, { type: 'setReviewKind', id: 10, patchSet: 2, inPerson: true }, { selfId: 1 })
  assert.equal(classify(inPerson, 1).state, 'in-person-review')

  const withdrawn = applyOptimisticAction(inPerson, { type: 'withdrawReview', id: 10, history: [1, 2] }, { selfId: 1 })
  assert.equal(classify(withdrawn, 1).state, 'in-progress')
  assert.equal(withdrawn.custom_keyed_values?.['review-requested-ps'], '1')
  assert.equal(withdrawn.custom_keyed_values?.['in-person-review-ps'], undefined)

  const approved = baseChange({
    hashtags: ['reviewer:bob'],
    reviewers: { REVIEWER: [bob] },
    work_in_progress: false,
    labels: { 'Code-Review': { all: [{ ...bob, value: 1 }] } },
  })
  const mergeReq = applyOptimisticAction(approved, {
    type: 'requestMerge', id: 10, merger: 'carol@example.com', patchSet: 1, replace: ['merger:dave'],
  }, { selfId: 1, resolveAccount })
  const mergeView = classify(mergeReq, 1)
  assert.equal(mergeView.state, 'ready-to-merge')
  assert.equal(mergeView.requestedMerger, 'carol')
})

test('setWip, setPrivate, hashtag, addReviewers, removeReviewer, and setSequence update optimistically with privacy guards', () => {
  const c0 = baseChange({ hashtags: ['sequence'] })
  const active = applyOptimisticAction(c0, { type: 'setWip', id: 10, wip: false }, { selfId: 1 })
  assert.equal(active.work_in_progress, false)

  const priv = applyOptimisticAction(active, { type: 'setPrivate', id: 10, private: true }, { selfId: 1 })
  assert.equal(priv.is_private, true)
  assert.deepEqual(priv.hashtags, [])

  // Private change refuses optimistic sequence hashtag.
  const deniedSeq = applyOptimisticAction(priv, { type: 'hashtag', id: 10, add: ['sequence'] }, { selfId: 1 })
  assert.deepEqual(deniedSeq.hashtags, [])

  // optimisticPatch skips setSequence when any target addition is private.
  const known = new Map<number, ChangeInfo>([[10, priv], [11, baseChange({ _number: 11, id: 'demo~11' })]])
  assert.equal(optimisticPatch({ type: 'setSequence', id: 10, add: [10, 11], remove: [] }, { selfId: 1, knownChanges: known }), undefined)

  const publicKnown = new Map<number, ChangeInfo>([[10, baseChange()], [11, baseChange({ _number: 11, id: 'demo~11', hashtags: ['sequence'] })]])
  const seqPatch = optimisticPatch({ type: 'setSequence', id: 10, add: [10], remove: [11] }, { selfId: 1, knownChanges: publicKnown })!
  assert.deepEqual(seqPatch(publicKnown.get(10)!).hashtags, ['sequence'])
  assert.deepEqual(seqPatch(publicKnown.get(11)!).hashtags, [])

  const withOthers = applyOptimisticAction(c0, { type: 'addReviewers', id: 10, reviewers: ['bob', 'carol'] }, { selfId: 1, resolveAccount })
  assert.deepEqual(withOthers.reviewers?.REVIEWER?.map(r => r._account_id), [2, 3])
  const afterRemove = applyOptimisticAction(withOthers, { type: 'removeReviewer', id: 10, accountId: 2 }, { selfId: 1 })
  assert.deepEqual(afterRemove.reviewers?.REVIEWER?.map(r => r._account_id), [3])
})
