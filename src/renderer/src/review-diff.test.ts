import { test } from 'node:test'
import assert from 'node:assert/strict'
import { decodeIntralineSpans, gerritDiff, type ReviewDiffChange } from './review-diff.ts'
import { diffContents } from './review.ts'

function isBeforeOrEqual(aLine: number, aCol: number, bLine: number, bCol: number): boolean {
  return aLine < bLine || (aLine === bLine && aCol <= bCol)
}

/** Verify Monaco's RangeMapping.assertSorted contract on every emitted inner change. */
function assertMonotonic(changes: ReviewDiffChange[]) {
  for (const change of changes) {
    for (let i = 1; i < change.innerChanges.length; i++) {
      const prev = change.innerChanges[i - 1]!
      const cur = change.innerChanges[i]!
      assert.ok(
        isBeforeOrEqual(prev.original.endLineNumber, prev.original.endColumn, cur.original.startLineNumber, cur.original.startColumn),
        `original range regressed: ${JSON.stringify(prev.original)} -> ${JSON.stringify(cur.original)}`,
      )
      assert.ok(
        isBeforeOrEqual(prev.modified.endLineNumber, prev.modified.endColumn, cur.modified.startLineNumber, cur.modified.startColumn),
        `modified range regressed: ${JSON.stringify(prev.modified)} -> ${JSON.stringify(cur.modified)}`,
      )
    }
  }
}

test('decodes Gerrit intraline skip/mark spans across single, multi-line, empty, UTF-16, and boundary inputs', () => {
  assert.deepEqual(
    decodeIntralineSpans(['const retryLimit = 2;'], 8, [[19, 1]]),
    [{ startLineNumber: 8, startColumn: 20, endLineNumber: 8, endColumn: 21 }],
  )
  assert.deepEqual(
    decodeIntralineSpans(['\tconst retryLimit = 3;'], 8, [[0, 1], [19, 1]]),
    [
      { startLineNumber: 8, startColumn: 1, endLineNumber: 8, endColumn: 2 },
      { startLineNumber: 8, startColumn: 21, endLineNumber: 8, endColumn: 22 },
    ],
  )
  // Multi-line span crossing implied '\n' between lines splits per line and skips pure newlines.
  assert.deepEqual(
    decodeIntralineSpans(['foo', 'bar', 'baz'], 10, [[2, 4], [2, 4]]),
    [
      { startLineNumber: 10, startColumn: 3, endLineNumber: 10, endColumn: 4 },
      { startLineNumber: 11, startColumn: 1, endLineNumber: 11, endColumn: 3 },
      { startLineNumber: 12, startColumn: 1, endLineNumber: 12, endColumn: 4 },
    ],
  )
  // Pure newline skip + newly inserted line produces no highlight on the unchanged line.
  assert.deepEqual(
    decodeIntralineSpans(['if (a >= b) {', '  flush();', '  return;'], 45, [[6, 1], [17, 10]]),
    [
      { startLineNumber: 45, startColumn: 7, endLineNumber: 45, endColumn: 8 },
      { startLineNumber: 47, startColumn: 1, endLineNumber: 47, endColumn: 10 },
    ],
  )
  // Empty lines inside a chunk count as 1 implied '\n' and emit no empty range.
  assert.deepEqual(
    decodeIntralineSpans(['', 'hello'], 3, [[0, 4]]),
    [{ startLineNumber: 4, startColumn: 1, endLineNumber: 4, endColumn: 4 }],
  )
  // Out-of-bounds / EOF marks clamp to line end; negative values clamp to 0.
  assert.deepEqual(
    decodeIntralineSpans(['abc'], 1, [[-5, 2], [0, 99]]),
    [
      { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 3 },
      { startLineNumber: 1, startColumn: 3, endLineNumber: 1, endColumn: 4 },
    ],
  )
  // UTF-16 surrogate pairs (emoji = 2 code units, matching Java char / JS string.length).
  assert.deepEqual(
    decodeIntralineSpans(['a😀b'], 1, [[1, 2]]),
    [{ startLineNumber: 1, startColumn: 2, endLineNumber: 1, endColumn: 4 }],
  )
})

test('preserves Gerrit diff anchors, isolated whitespace edits, and rebase separation', () => {
  const file = diffContents({
    intraline_status: 'OK',
    content: [
      { ab: ['function existing() {'] },
      { a: ['  return false;'], b: ['  return true;'], edit_a: [[9, 5]], edit_b: [[9, 4]] },
      { ab: ['}', ''] },
      { b: ['function rebasedFunction() {', '  return false;', '}', ''], due_to_rebase: true },
    ],
  })
  assertMonotonic(file.diff.changes)
  assert.deepEqual(file.diff.changes.map(c => [c.original, c.modified]), [[[2, 3], [2, 3]], [[5, 5], [5, 9]]])
  assert.deepEqual(file.diff.changes[0]!.innerChanges, [{
    original: { startLineNumber: 2, startColumn: 10, endLineNumber: 2, endColumn: 15 },
    modified: { startLineNumber: 2, startColumn: 10, endLineNumber: 2, endColumn: 14 },
  }])
  assert.deepEqual(file.diff.changes[1]!.innerChanges, [])
  assert.deepEqual(file.diff.rebaseChanges, [{ pane: 'modified', start: 5, end: 8 }])
})

test('joins adjacent Gerrit chunks for Monaco while preserving each chunk intraline highlights', () => {
  const result = gerritDiff({
    intraline_status: 'OK',
    content: [
      { ab: ['// context'] },
      { a: ['const upstream = "old";'], b: ['const upstream = "new";'], edit_a: [[18, 3]], edit_b: [[18, 3]], due_to_rebase: true },
      { a: ['const local = 0;'], b: ['const local = 1;'], edit_a: [[14, 1]], edit_b: [[14, 1]] },
      { ab: ['// tail'] },
    ],
  })
  assertMonotonic(result.changes)
  assert.equal(result.identical, false)
  assert.equal(result.changes.length, 1)
  assert.deepEqual(result.changes[0]!.original, [2, 4])
  assert.deepEqual(result.changes[0]!.modified, [2, 4])
  assert.deepEqual(result.changes[0]!.innerChanges, [
    {
      original: { startLineNumber: 2, startColumn: 19, endLineNumber: 2, endColumn: 22 },
      modified: { startLineNumber: 2, startColumn: 19, endLineNumber: 2, endColumn: 22 },
    },
    {
      original: { startLineNumber: 3, startColumn: 15, endLineNumber: 3, endColumn: 16 },
      modified: { startLineNumber: 3, startColumn: 15, endLineNumber: 3, endColumn: 16 },
    },
  ])
})

test('common whitespace-ignored chunks separate hunks and suppress highlights', () => {
  const body = ['  const payload = prepare(event);', '  send(payload);']
  const indented = body.map(line => '\t' + line)
  const file = diffContents({
    intraline_status: 'OK',
    content: [
      { ab: ['function deliver(events: Event[]) {'] },
      { b: ['  for (const event of events) {'] },
      { a: body, b: indented, common: true },
      { b: ['  }'] },
      { ab: ['}', ''] },
      { a: ['const retryLimit = 2;'], b: ['\tconst retryLimit = 3;'], edit_a: [[19, 1]], edit_b: [[20, 1]] },
    ],
  })
  assertMonotonic(file.diff.changes)
  assert.deepEqual(file.diff.changes.map(c => [c.original, c.modified]), [
    [[2, 2], [2, 3]],
    [[4, 4], [5, 6]],
    [[6, 7], [8, 9]],
  ])
  // Leading tab on line 8 is isolated/ignored by Gerrit; only '2' -> '3' is highlighted.
  assert.deepEqual(file.diff.changes[2]!.innerChanges, [{
    original: { startLineNumber: 6, startColumn: 20, endLineNumber: 6, endColumn: 21 },
    modified: { startLineNumber: 8, startColumn: 21, endLineNumber: 8, endColumn: 22 },
  }])
  // Both displayed files keep their actual source indentation.
  assert.ok(file.original.includes('  send(payload);'))
  assert.ok(file.modified.includes('\t  send(payload);'))
})

test('pairs asymmetric same-line, cross-line, and late-line spans monotonically with top alignment', () => {
  // Multi-line insertion in b beyond a.length
  const extraB = gerritDiff({
    intraline_status: 'OK',
    content: [{
      a: ['    if (count > max) {', '      flush();'],
      b: ['    if (count >= max) {', '      flush();', '      return;'],
      edit_b: [[15, 1], [23, 14]],
    }],
  })
  assertMonotonic(extraB.changes)
  assert.deepEqual(extraB.changes[0]!.innerChanges, [
    {
      original: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 },
      modified: { startLineNumber: 1, startColumn: 16, endLineNumber: 1, endColumn: 17 },
    },
    {
      original: { startLineNumber: 1, startColumn: 23, endLineNumber: 1, endColumn: 23 },
      modified: { startLineNumber: 3, startColumn: 1, endLineNumber: 3, endColumn: 14 },
    },
  ])

  // Cross-line regression: b edits line 2 (a empty on line 2) then line 3 (> a.length)
  const crossLineB = gerritDiff({
    intraline_status: 'OK',
    content: [{ a: ['foo', 'bar'], b: ['foo', 'barX', 'baz'], edit_b: [[7, 1], [1, 3]] }],
  })
  assertMonotonic(crossLineB.changes)
  assert.deepEqual(crossLineB.changes[0]!.innerChanges, [
    { original: { startLineNumber: 2, startColumn: 1, endLineNumber: 2, endColumn: 1 }, modified: { startLineNumber: 2, startColumn: 4, endLineNumber: 2, endColumn: 5 } },
    { original: { startLineNumber: 2, startColumn: 4, endLineNumber: 2, endColumn: 4 }, modified: { startLineNumber: 3, startColumn: 1, endLineNumber: 3, endColumn: 4 } },
  ])

  // Same-line asymmetric spans: more edits on A than B (and vice versa) never jump back to col 1
  const sameLine = gerritDiff({
    intraline_status: 'OK',
    content: [{ a: ['ab cd ef'], b: ['xx cd yy'], edit_a: [[0, 2], [4, 2]], edit_b: [[6, 2]] }],
  })
  assertMonotonic(sameLine.changes)
  assert.deepEqual(sameLine.changes[0]!.innerChanges, [
    { original: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 3 }, modified: { startLineNumber: 1, startColumn: 7, endLineNumber: 1, endColumn: 9 } },
    { original: { startLineNumber: 1, startColumn: 7, endLineNumber: 1, endColumn: 9 }, modified: { startLineNumber: 1, startColumn: 9, endLineNumber: 1, endColumn: 9 } },
  ])

  // Late edit on A beyond b.length prepends a (origStart,1)<->(modStart,1) top anchor
  const lateA = gerritDiff({
    intraline_status: 'OK',
    content: [{ a: ['alpha', 'beta', 'keep drop tail'], b: ['alpha'], edit_a: [[16, 4]] }],
  })
  assertMonotonic(lateA.changes)
  assert.deepEqual(lateA.changes[0]!.innerChanges[0], {
    original: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 },
    modified: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 },
  })
  assert.deepEqual(lateA.changes[0]!.innerChanges[1], {
    original: { startLineNumber: 3, startColumn: 6, endLineNumber: 3, endColumn: 10 },
    modified: { startLineNumber: 1, startColumn: 6, endLineNumber: 1, endColumn: 6 },
  })

  // Late edit when a[0] is empty anchors on the first non-empty shared line (rel = 1)
  const lateEmptyHead = gerritDiff({
    intraline_status: 'OK',
    content: [{ a: ['', 'alpha', 'keep drop tail'], b: ['', 'alpha'], edit_a: [[12, 4]] }],
  })
  assertMonotonic(lateEmptyHead.changes)
  assert.deepEqual(lateEmptyHead.changes[0]!.innerChanges, [
    {
      original: { startLineNumber: 2, startColumn: 1, endLineNumber: 2, endColumn: 1 },
      modified: { startLineNumber: 2, startColumn: 1, endLineNumber: 2, endColumn: 1 },
    },
    {
      original: { startLineNumber: 3, startColumn: 6, endLineNumber: 3, endColumn: 10 },
      modified: { startLineNumber: 2, startColumn: 6, endLineNumber: 2, endColumn: 6 },
    },
  ])

  // Late edit on B beyond a.length also prepends a top anchor
  const lateB = gerritDiff({
    intraline_status: 'OK',
    content: [{ a: ['alpha'], b: ['alpha', 'beta', '  baz'], edit_b: [[13, 3]] }],
  })
  assertMonotonic(lateB.changes)
  assert.deepEqual(lateB.changes[0]!.innerChanges[0], {
    original: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 },
    modified: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 },
  })
})

test('handles trailing-whitespace-only deletion, timeout fallback, unequal common guard, and added/deleted/empty files', () => {
  const trailing = gerritDiff({
    intraline_status: 'OK',
    content: [{ a: ['foo   '], b: ['foo'], edit_a: [[3, 3]] }],
  })
  assertMonotonic(trailing.changes)
  assert.deepEqual(trailing.changes[0]!.innerChanges, [{
    original: { startLineNumber: 1, startColumn: 4, endLineNumber: 1, endColumn: 7 },
    modified: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 },
  }])

  for (const status of ['TIMEOUT', 'FAILURE'] as const) {
    const fallback = gerritDiff({
      intraline_status: status,
      content: [{ a: ['old'], b: ['new'], edit_a: [[0, 3]], edit_b: [[0, 3]] }],
    })
    assert.deepEqual(fallback.changes, [{ original: [1, 2], modified: [1, 2], innerChanges: [] }])
  }

  // Malformed common chunk with unequal line counts must not skip and drift line alignment.
  const unequalCommon = gerritDiff({ content: [{ a: ['one', 'two'], b: ['one'], common: true }] })
  assert.deepEqual(unequalCommon.changes, [{ original: [1, 3], modified: [1, 2], innerChanges: [] }])

  assert.deepEqual(gerritDiff({ content: [{ b: ['one', 'two'] }] }), {
    identical: false,
    changes: [{ original: [1, 1], modified: [1, 3], innerChanges: [] }],
  })
  assert.deepEqual(gerritDiff({ content: [{ a: ['one', 'two'] }] }), {
    identical: false,
    changes: [{ original: [1, 3], modified: [1, 1], innerChanges: [] }],
  })
  assert.deepEqual(gerritDiff({ content: [{ ab: ['same'] }] }), {
    identical: true,
    changes: [],
  })
  assert.deepEqual(gerritDiff({ content: [{ a: ['same  '], b: ['same'], common: true }] }), {
    identical: false,
    changes: [],
  })
})
