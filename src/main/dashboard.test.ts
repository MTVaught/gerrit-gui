import assert from 'node:assert/strict'
import { test } from 'node:test'
import { attachReviewDeltas, clearDeltaCache } from './dashboard.ts'
import { GerritClient } from './gerrit.ts'
import type { ChangeInfo } from '../shared/types.ts'

function reviewedChange(number: number, reviewerId: number): ChangeInfo {
  return {
    id: `demo~main~I${number}`,
    _number: number,
    project: 'demo',
    branch: 'main',
    subject: 'Delta test',
    status: 'NEW',
    owner: { _account_id: 99, username: 'owner' },
    created: '2026-01-01 00:00:00.000000000',
    updated: '2026-01-02 00:00:00.000000000',
    reviewers: { REVIEWER: [{ _account_id: reviewerId, username: `u${reviewerId}` }] },
    current_revision: 'r2',
    revisions: { r1: { _number: 1, created: '' }, r2: { _number: 2, created: '' } },
    messages: [{ id: 'm1', author: { _account_id: reviewerId }, date: '2026-01-01 12:00:00.000000000', message: 'Patch Set 1: Code-Review-1', _revision_number: 1 }],
  }
}

test('in-flight attachReviewDeltas cannot repopulate deltaCache after clearDeltaCache and isolates accounts', async () => {
  clearDeltaCache()
  let resolveSlow!: (res: Response) => void
  let calls = 0
  const client = new GerritClient('https://gerrit.example', 'alice', 'pw', async () => {
    calls++
    if (calls === 1) return new Promise<Response>(r => { resolveSlow = r })
    return new Response(")]}'\n" + JSON.stringify({ 'a.ts': { lines_inserted: 7, lines_deleted: 3 } }))
  })

  // Start a delta fetch for account 1, then clearDeltaCache() while it is in flight.
  const firstChange = reviewedChange(101, 1)
  const inflight = attachReviewDeltas(client, [firstChange], 1, ['u1'])
  clearDeltaCache()
  resolveSlow(new Response(")]}'\n" + JSON.stringify({ 'a.ts': { lines_inserted: 99, lines_deleted: 1 } })))
  await inflight
  assert.equal(calls, 1)

  // Subsequent fetch for account 1 must NOT reuse the cleared in-flight value.
  const secondChange = reviewedChange(101, 1)
  await attachReviewDeltas(client, [secondChange], 1, ['u1'])
  assert.equal(calls, 2)
  assert.deepEqual(secondChange.review_delta, { basePatchSet: 1, patchSet: 2, insertions: 7, deletions: 3 })

  // A different account on the same server must not hit account 1's deltaCache entry.
  const otherAccountChange = reviewedChange(101, 2)
  await attachReviewDeltas(client, [otherAccountChange], 2, ['u2'])
  assert.equal(calls, 3)
})
