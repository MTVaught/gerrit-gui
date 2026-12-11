import { test } from 'node:test'
import assert from 'node:assert/strict'
import { GerritClient } from './gerrit.ts'
import { fileSettings } from '../server/file-settings.ts'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { DraftCommentInput } from '../shared/types.ts'

test('review requests full context, intraline diffs, selected whitespace, and pins both patch sets', async () => {
  const urls: URL[] = []
  const g = new GerritClient('https://gerrit.test', 'alice', 'test', async (url) => {
    urls.push(new URL(url))
    return new Response(")]}'\n" + JSON.stringify({ content: [{ ab: ['whole', 'file'] }] }))
  })
  const link = { id: 42, project: 'test', patchSet: 5, basePatchSet: 2 }
  assert.equal((await g.diff(link, 'dir/a #%.ts')).content[0]!.ab!.length, 2)
  assert.equal(decodeURIComponent(urls[0]!.pathname), '/a/changes/42/revisions/5/files/dir/a #%.ts/diff')
  assert.equal(urls[0]!.searchParams.get('context'), 'ALL')
  assert.equal(urls[0]!.searchParams.get('intraline'), 'true')
  assert.equal(urls[0]!.searchParams.get('whitespace'), 'IGNORE_NONE')
  assert.equal(urls[0]!.searchParams.get('base'), '2')
  for (const mode of ['IGNORE_TRAILING', 'IGNORE_LEADING_AND_TRAILING', 'IGNORE_ALL'] as const) {
    await g.diff(link, 'dir/a #%.ts', mode)
    assert.equal(urls.at(-1)!.searchParams.get('intraline'), 'true')
    assert.equal(urls.at(-1)!.searchParams.get('whitespace'), mode)
  }
  await assert.rejects(g.diff(link, 'dir/a #%.ts', 'INVALID' as never), /Invalid whitespace policy/)
  await g.files(42, 5)
  assert.equal(urls.at(-1)!.searchParams.has('base'), false)
  await g.files(42, 5, 2)
  assert.equal(urls.at(-1)!.searchParams.get('base'), '2')
})

test('incomplete and binary diffs fail instead of pretending to show the whole file', async () => {
  for (const result of [{ content: [{ skip: 5 }] }, { binary: true, content: [] }]) {
    const g = new GerritClient('https://gerrit.test', 'alice', 'test', async () => new Response(JSON.stringify(result)))
    await assert.rejects(g.diff({ id: 1, project: 'test', patchSet: 1 }, 'file'))
  }
})

test('whole-file skip under whitespace ignore recovers full file via IGNORE_NONE', async () => {
  const requests: URL[] = []
  const g = new GerritClient('https://gerrit.test', 'alice', 'test', async (url) => {
    const parsed = new URL(url)
    requests.push(parsed)
    const ws = parsed.searchParams.get('whitespace')
    if (ws !== 'IGNORE_NONE') {
      return new Response(")]}'\n" + JSON.stringify({
        meta_a: { name: 'src/ws.ts', lines: 4 },
        meta_b: { name: 'src/ws.ts', lines: 4 },
        intraline_status: 'OK',
        content: [{ skip: 4 }],
      }))
    }
    return new Response(")]}'\n" + JSON.stringify({
      meta_a: { name: 'src/ws.ts', lines: 4 },
      meta_b: { name: 'src/ws.ts', lines: 4 },
      intraline_status: 'OK',
      content: [
        { ab: ['function f() {'] },
        { a: ['  return 1  '], b: ['\treturn 1'], edit_a: [[0, 2], [8, 2]], edit_b: [[0, 1]] },
        { ab: ['}', ''] },
      ],
    }))
  })
  const link = { id: 42, project: 'test', patchSet: 5, basePatchSet: 2 }
  for (const mode of ['IGNORE_LEADING_AND_TRAILING', 'IGNORE_ALL'] as const) {
    const diff = await g.diff(link, 'src/ws.ts', mode)
    assert.deepEqual(diff.content, [
      { ab: ['function f() {'] },
      { common: true, a: ['  return 1  '], b: ['\treturn 1'] },
      { ab: ['}', ''] },
    ])
  }
  assert.deepEqual(
    requests.map((u) => [u.searchParams.get('base'), u.searchParams.get('whitespace')]),
    [
      ['2', 'IGNORE_LEADING_AND_TRAILING'],
      ['2', 'IGNORE_NONE'],
      ['2', 'IGNORE_ALL'],
      ['2', 'IGNORE_NONE'],
    ],
  )
})

test('whole-file skip under whitespace ignore handles IGNORE_NONE line misalignment and trailing-only policy', async () => {
  const g = new GerritClient('https://gerrit.test', 'alice', 'test', async (url) => {
    const ws = new URL(url).searchParams.get('whitespace')
    if (ws !== 'IGNORE_NONE') return new Response(JSON.stringify({ meta_a: { name: 'a.ts', lines: 2 }, meta_b: { name: 'a.ts', lines: 2 }, content: [{ skip: 2 }] }))
    return new Response(JSON.stringify({
      meta_a: { name: 'a.ts', lines: 2 },
      meta_b: { name: 'a.ts', lines: 2 },
      content: [{ a: ['  a'] }, { ab: ['a'] }, { b: ['  a'] }],
    }))
  })
  const diff = await g.diff({ id: 7, project: 'demo', patchSet: 3, basePatchSet: 1 }, 'a.ts', 'IGNORE_ALL')
  assert.deepEqual(diff.content, [{ common: true, a: ['  a', 'a'], b: ['a', '  a'] }])

  const trailing = new GerritClient('https://gerrit.test', 'alice', 'test', async (url) => {
    const ws = new URL(url).searchParams.get('whitespace')
    if (ws === 'IGNORE_TRAILING') return new Response(JSON.stringify({ meta_a: { name: 'b.ts', lines: 2 }, meta_b: { name: 'b.ts', lines: 2 }, content: [{ skip: 2 }] }))
    return new Response(JSON.stringify({
      meta_a: { name: 'b.ts', lines: 2 },
      meta_b: { name: 'b.ts', lines: 2 },
      content: [{ a: ['const x = 1   \r'], b: ['const x = 1'] }, { ab: [''] }],
    }))
  })
  const trailingDiff = await trailing.diff({ id: 7, project: 'demo', patchSet: 3, basePatchSet: 1 }, 'b.ts', 'IGNORE_TRAILING')
  assert.deepEqual(trailingDiff.content, [
    { common: true, a: ['const x = 1   \r'], b: ['const x = 1'] },
    { ab: [''] },
  ])
})

test('whole-file skip on rebased patchset comparison preserves rebase edits while hiding whitespace-only edits', async () => {
  const g = new GerritClient('https://gerrit.test', 'alice', 'test', async (url) => {
    const ws = new URL(url).searchParams.get('whitespace')
    if (ws !== 'IGNORE_NONE') {
      // Gerrit drops allDueToRebase files when whitespace edits disappear, yielding whole-file skip with unequal meta line counts.
      return new Response(JSON.stringify({
        meta_a: { name: 'rebased.ts', lines: 4 },
        meta_b: { name: 'rebased.ts', lines: 6 },
        content: [{ skip: 4 }],
      }))
    }
    return new Response(JSON.stringify({
      meta_a: { name: 'rebased.ts', lines: 4 },
      meta_b: { name: 'rebased.ts', lines: 6 },
      content: [
        { b: ['// upstream 1', '// upstream 2'], due_to_rebase: true },
        { ab: ['function f() {'] },
        { a: ['  return 1'], b: ['    return 1'], edit_a: [[0, 2]], edit_b: [[0, 4]] },
        { ab: ['}', ''] },
      ],
    }))
  })
  const diff = await g.diff({ id: 10, project: 'demo', patchSet: 4, basePatchSet: 2 }, 'rebased.ts', 'IGNORE_ALL')
  assert.deepEqual(diff.content, [
    { b: ['// upstream 1', '// upstream 2'], due_to_rebase: true },
    { ab: ['function f() {'] },
    { common: true, a: ['  return 1'], b: ['    return 1'] },
    { ab: ['}', ''] },
  ])
})

test('whole-file skip on identical patchset-to-patchset file falls back to revision content only when bytes match', async () => {
  const body = 'line 1\nline 2\n'
  const b64 = Buffer.from(body, 'utf8').toString('base64')
  const g = new GerritClient('https://gerrit.test', 'alice', 'test', async (url) => {
    const pathname = decodeURIComponent(new URL(url).pathname)
    if (pathname.endsWith('/diff')) {
      return new Response(JSON.stringify({
        meta_a: { name: 'old/mode.sh', lines: 3 },
        meta_b: { name: 'new/mode.sh', lines: 3 },
        content: [{ skip: 3 }],
      }))
    }
    if (pathname === '/a/changes/9/revisions/1/files/old/mode.sh/content') return new Response(b64)
    if (pathname === '/a/changes/9/revisions/2/files/new/mode.sh/content') return new Response(b64)
    return new Response('not found', { status: 404 })
  })
  const diff = await g.diff({ id: 9, project: 'demo', patchSet: 2, basePatchSet: 1 }, 'new/mode.sh', 'IGNORE_NONE')
  assert.deepEqual(diff.content, [{ ab: ['line 1', 'line 2', ''] }])

  // Different content (e.g. Gerrit diff timeout) must still fail instead of pretending the file is unchanged.
  const differing = new GerritClient('https://gerrit.test', 'alice', 'test', async (url) => {
    const pathname = decodeURIComponent(new URL(url).pathname)
    if (pathname.endsWith('/diff')) {
      return new Response(JSON.stringify({
        meta_a: { name: 'huge.ts', lines: 2 },
        meta_b: { name: 'huge.ts', lines: 2 },
        content: [{ skip: 2 }],
      }))
    }
    if (pathname.includes('/revisions/1/')) return new Response(Buffer.from('a\n', 'utf8').toString('base64'))
    return new Response(Buffer.from('b\n', 'utf8').toString('base64'))
  })
  await assert.rejects(
    differing.diff({ id: 9, project: 'demo', patchSet: 2, basePatchSet: 1 }, 'huge.ts', 'IGNORE_NONE'),
    /Gerrit did not return the full file/,
  )

  // Partial skip must still reject without retrying.
  let partialCalls = 0
  const partial = new GerritClient('https://gerrit.test', 'alice', 'test', async () => {
    partialCalls++
    return new Response(JSON.stringify({ content: [{ ab: ['keep'] }, { skip: 5 }] }))
  })
  await assert.rejects(
    partial.diff({ id: 9, project: 'demo', patchSet: 2, basePatchSet: 1 }, 'partial.ts', 'IGNORE_ALL'),
    /Gerrit did not return the full file/,
  )
  assert.equal(partialCalls, 1)

  // Magic paths must not use /content fallback since /content omits commit headers.
  const commitMsg = new GerritClient('https://gerrit.test', 'alice', 'test', async (url) => {
    const pathname = decodeURIComponent(new URL(url).pathname)
    if (pathname.endsWith('/diff')) {
      return new Response(JSON.stringify({
        meta_a: { name: '/COMMIT_MSG', lines: 2 },
        meta_b: { name: '/COMMIT_MSG', lines: 2 },
        content: [{ skip: 2 }],
      }))
    }
    throw new Error(`unexpected request: ${pathname}`)
  })
  await assert.rejects(
    commitMsg.diff({ id: 9, project: 'demo', patchSet: 2, basePatchSet: 1 }, '/COMMIT_MSG', 'IGNORE_NONE'),
    /Gerrit did not return the full file/,
  )
})

test('beta defaults off and persists opt-in across reopening settings', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'review-settings-'))
  try {
    const file = path.join(dir, 'settings.json')
    const store = fileSettings(file)
    const initial = await store.getStatus()
    assert.equal(initial.localReview, false)
    await store.save({ ...initial, localReview: true })
    assert.equal((await fileSettings(file).getStatus()).localReview, true)
    await store.save({ ...initial, localReview: false })
    assert.equal((await store.getStatus()).localReview, false)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('reviewed flags are Gerrit state, scoped to revision and encoded file path', async () => {
  const calls: { url: URL; method: string }[] = []
  const g = new GerritClient('https://gerrit.test', 'alice', 'test', async (url, init) => {
    calls.push({ url: new URL(url), method: init.method! })
    return init.method === 'GET' ? new Response(JSON.stringify(['dir/a #%.ts'])) : new Response(null, { status: 204 })
  })
  const link = { id: 42, project: 'test', patchSet: 3, basePatchSet: 1 }
  assert.deepEqual(await g.reviewedFiles(link), ['dir/a #%.ts'])
  assert.equal(calls[0]!.url.searchParams.has('reviewed'), true)
  assert.equal(calls[0]!.url.searchParams.has('base'), false)
  await g.setFileReviewed(link, 'dir/a #%.ts', true)
  await g.setFileReviewed(link, 'dir/a #%.ts', false)
  assert.equal(decodeURIComponent(calls[1]!.url.pathname), '/a/changes/42/revisions/3/files/dir/a #%.ts/reviewed')
  assert.deepEqual(calls.map((c) => c.method), ['GET', 'PUT', 'PUT', 'DELETE'])
  assert.equal(decodeURIComponent(calls[2]!.url.pathname), '/a/changes/42/revisions/3/files//GERRIT_GUI_UNREVIEWED/reviewed')
  g.pretendAs = { _account_id: 7, name: 'Someone else' }
  await assert.rejects(g.setFileReviewed(link, 'file', true), /refused/)
  await assert.rejects(g.setFileReviewed(link, 'file', false), /refused/)
  assert.equal(calls.length, 4, 'no writes escape pretend mode')
})

test('clearing the last reviewed file does not copy older patch-set flags back', async () => {
  const marker = '/GERRIT_GUI_UNREVIEWED'
  const flags = new Map([[2, new Set(['a.ts', 'b.ts'])], [3, new Set(['a.ts', 'b.ts'])]])
  const calls: { patchSet: number; method: string; path?: string }[] = []
  const fetchImpl: import('./gerrit.ts').FetchLike = async (url, init) => {
    const route = decodeURIComponent(new URL(url).pathname)
    const patchSet = Number(route.match(/revisions\/(\d+)/)![1])
    const path = route.match(/files\/(.+)\/reviewed$/)?.[1]
    calls.push({ patchSet, method: init.method!, path })
    if (init.method === 'GET') {
      // Gerrit finds the latest nonempty patch set, then copies unchanged files.
      const source = [...flags.keys()].sort((a, b) => b - a).find(ps => ps <= patchSet && flags.get(ps)!.size)
      if (source !== undefined && source !== patchSet) flags.set(patchSet, new Set([...flags.get(source)!].filter(file => file !== marker)))
      return new Response(JSON.stringify([...(flags.get(patchSet) ?? [])]))
    }
    const paths = flags.get(patchSet) ?? new Set<string>()
    if (init.method === 'PUT') paths.add(path!); else paths.delete(path!)
    flags.set(patchSet, paths)
    return new Response(null, { status: 204 })
  }
  const link = { id: 42, project: 'test', patchSet: 3, basePatchSet: 2 }
  const client = () => new GerritClient('https://gerrit.test', 'alice', 'test', fetchImpl)
  const g = client()
  for (const path of await g.reviewedFiles(link)) await g.setFileReviewed(link, path, false)
  assert.deepEqual(await g.reviewedFiles(link), [])
  assert.deepEqual(await client().reviewedFiles(link), [], 'a new client also sees the saved reset')
  assert.deepEqual([...flags.get(2)!], ['a.ts', 'b.ts'], 'older patch set is unchanged')
  assert.ok(calls.every(call => call.patchSet === 3))
  assert.deepEqual([...flags.get(3)!], [marker], 'only the internal marker remains')
  await g.setFileReviewed(link, 'a.ts', true)
  assert.deepEqual(await g.reviewedFiles(link), ['a.ts'], 'normal marking resumes and hides the marker')
  await g.setFileReviewed(link, 'a.ts', false)
  assert.deepEqual(await g.reviewedFiles(link), [], 'clearing one last file is also durable')
})

test('a failed empty-state marker prevents deletion and preserves the error', async () => {
  const methods: string[] = []
  const g = new GerritClient('https://gerrit.test', 'alice', 'test', async (_url, init) => {
    methods.push(init.method!)
    return new Response('marker unavailable', { status: 503 })
  })
  await assert.rejects(g.setFileReviewed({ id: 42, project: 'test', patchSet: 3 }, 'a.ts', false), /503 marker unavailable/)
  assert.deepEqual(methods, ['PUT'], 'the file must stay reviewed if the marker cannot be saved')
})

test('comment CRUD preserves encoded IDs, range coordinates, draft privacy and publish scope', async () => {
  const calls: { url: URL; method: string; body: any }[] = []
  const g = new GerritClient('https://gerrit.test', 'alice', 'test', async (url, init) => {
    calls.push({ url: new URL(url), method: init.method!, body: init.body ? JSON.parse(init.body as string) : undefined })
    if (init.method === 'DELETE') return new Response(null, { status: 204 })
    return new Response(JSON.stringify({ id: 'draft%2Fid', message: 'Draft', updated: 'now' }))
  })
  const input = { path: 'dir/a #%.ts', side: 'PARENT' as const, parent: 2, line: 12, range: { start_line: 10, start_character: 2, end_line: 12, end_character: 7 }, message: 'Draft', unresolved: true, in_reply_to: 'published%2Fid', fix_suggestions: [{ description: 'Preserve fix', replacements: [] }] }
  assert.equal((await g.saveDraft(42, 5, input)).patch_set, 5)
  await g.saveDraft(42, 5, { ...input, id: 'draft%2Fid', message: 'Edited' })
  await g.deleteDraft(42, 5, 'draft%2Fid')
  await g.submitReview({ id: 42, project: 'p', patchSet: 5 }, { labels: { 'Code-Review': 1 }, drafts: 'PUBLISH_ALL_REVISIONS', draft_ids_to_publish: ['draft%2Fid'], notify: 'NONE' })
  assert.deepEqual(calls.map(c => [c.method, c.url.pathname]), [['PUT', '/a/changes/42/revisions/5/drafts'], ['PUT', '/a/changes/42/revisions/5/drafts/draft%2Fid'], ['DELETE', '/a/changes/42/revisions/5/drafts/draft%2Fid'], ['POST', '/a/changes/42/revisions/5/review']])
  assert.deepEqual(calls[0]!.body, input)
  assert.equal('id' in calls[1]!.body, false)
  assert.deepEqual(calls[3]!.body.draft_ids_to_publish, ['draft%2Fid'])
  g.pretendAs = { _account_id: 7 }
  await assert.rejects(g.saveDraft(42, 5, input), /refused/)
  await assert.rejects(g.deleteDraft(42, 5, 'id'), /refused/)
  await assert.rejects(g.submitReview({ id: 42, project: 'p', patchSet: 5 }, { labels: {}, drafts: 'KEEP', notify: 'NONE' }), /refused/)
  assert.equal(calls.length, 4)
})

test('overall draft creation and update omit source positions without changing their input', async () => {
  const calls: { path: string; body: unknown }[] = []
  const g = new GerritClient('https://gerrit.test', 'bob', 'test', async (url, init) => {
    const body = JSON.parse(String(init.body))
    assert.equal(['side', 'line', 'range', 'parent'].some(key => key in body), false, 'valid overall REST payload')
    calls.push({ path: new URL(url).pathname, body })
    return new Response(JSON.stringify({ id: 'summary%2Fid', updated: '2026-10-26 14:13:53.072000000', message: body.message }))
  })
  const input: DraftCommentInput = {
    path: '/PATCHSET_LEVEL', side: 'REVISION', line: 1, parent: 2,
    range: { start_line: 1, start_character: 0, end_line: 1, end_character: 6 },
    message: 'Overall review', unresolved: false,
  }
  const original = structuredClone(input)
  const created = await g.saveDraft(42, 2, input)
  assert.equal(created.id, 'summary%2Fid')
  assert.equal(created.path, '/PATCHSET_LEVEL')
  assert.equal(created.patch_set, 2)
  const edit = { ...input, id: created.id, message: 'Updated review' }
  await g.saveDraft(42, 2, edit)
  assert.deepEqual(input, original)
  assert.deepEqual(edit, { ...original, id: created.id, message: 'Updated review' })
  assert.deepEqual(calls, [
    { path: '/a/changes/42/revisions/2/drafts', body: { path: '/PATCHSET_LEVEL', message: 'Overall review', unresolved: false } },
    { path: '/a/changes/42/revisions/2/drafts/summary%2Fid', body: { path: '/PATCHSET_LEVEL', message: 'Updated review', unresolved: false } },
  ])
})

test('published comment redaction and suggested fixes use revision-pinned Gerrit endpoints', async () => {
  const calls: { method: string; path: string; body: unknown }[] = []
  const g = new GerritClient('https://gerrit.test', 'alice', 'test', async (url, init) => {
    calls.push({ method: init.method!, path: new URL(url).pathname, body: init.body ? JSON.parse(init.body as string) : undefined })
    return new Response(JSON.stringify({ id: 'published', updated: 'now' }))
  })
  await g.deleteComment(42, 2, 'comment%2Fid', 'Remove personal data')
  await g.applyFix(42, 2, 'fix/id')
  assert.deepEqual(calls, [
    { method: 'POST', path: '/a/changes/42/revisions/2/comments/comment%2Fid/delete', body: { reason: 'Remove personal data' } },
    { method: 'POST', path: '/a/changes/42/revisions/2/fixes/fix%2Fid/apply', body: undefined },
  ])
})
