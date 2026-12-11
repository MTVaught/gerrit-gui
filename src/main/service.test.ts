import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createService, type SettingsStore } from './service.ts'
import { GerritClient, type FetchLike } from './gerrit.ts'
import { allowLocalTestHttp, setPackagedApp } from './transport-policy.ts'
import { dashboardQueries, slackUrl } from '../shared/model.ts'

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((r) => { resolve = r })
  return { promise, resolve }
}

const bob = { _account_id: 2, username: 'bob' }
const credentials = { serverUrl: 'https://gerrit.test', username: 'alice', password: 'test' }
function service(fetchImpl: FetchLike, getCredentials: SettingsStore['getCredentials'] = async () => credentials) {
  return createService({
    getCredentials,
    getStatus: async () => { throw new Error('unused') },
    save: async () => { throw new Error('unused') },
  }, fetchImpl)
}

test('sequence actions check every member before writing tags and reject private changes', async () => {
  const writes: string[] = []
  const svc = service(async (url, init) => {
    if (init.method === 'GET') return new Response(JSON.stringify({ is_private: url.includes('/changes/2/') }))
    writes.push(url)
    return new Response('{}')
  })
  await assert.rejects(svc.act({ type: 'setSequence', id: 1, add: [1, 2], remove: [3] }), /Private changes cannot/)
  assert.deepEqual(writes, [], 'a private member prevents all writes, including removals')
  await assert.rejects(svc.act({ type: 'hashtag', id: 2, add: ['sequence'] }), /Private changes cannot/)
  assert.deepEqual(writes, [])
  await svc.act({ type: 'setSequence', id: 1, add: [1], remove: [3] })
  assert.equal(writes.length, 2, 'public additions and tag removals still work')
})

test('making a change private also removes its sequence tag', async () => {
  const writes: { url: string; method: string; body: unknown }[] = []
  const svc = service(async (url, init) => {
    writes.push({ url, method: init.method!, body: JSON.parse(String(init.body ?? '{}')) })
    return new Response('{}')
  })
  await svc.act({ type: 'setPrivate', id: 1, private: true })
  assert.equal(writes.length, 2)
  assert.ok(writes[0]!.url.endsWith('/private'))
  assert.ok(writes[1]!.url.endsWith('/hashtags'))
  assert.deepEqual(writes[1]!.body, { add: [], remove: ['sequence'] })
  writes.length = 0
  await svc.act({ type: 'setPrivate', id: 1, private: false })
  assert.equal(writes.length, 1, 'making a change public does not restore the old sequence tag')
})

test('pretend waits for every write in outstanding actions and closes admission while waiting', async () => {
  const firstStarted = deferred()
  const firstRelease = deferred()
  const secondStarted = deferred()
  const secondRelease = deferred()
  const writes: string[] = []
  const svc = service(async (url, init) => {
    if (init.method === 'GET') return new Response(JSON.stringify(bob))
    assert.equal(await svc.getPretend(), null, 'writes finish before the mode changes')
    writes.push(url)
    if (url.includes('/changes/1/')) {
      firstStarted.resolve()
      await firstRelease.promise
    }
    if (url.includes('/changes/3/')) {
      secondStarted.resolve()
      await secondRelease.promise
    }
    return new Response('{}')
  })
  const sequence = svc.act({ type: 'setSequence', id: 1, add: [1, 2], remove: [] })
  const other = svc.act({ type: 'hashtag', id: 3, add: ['tag'] })
  await Promise.all([firstStarted.promise, secondStarted.promise])
  const switching = svc.setPretend('bob')
  await assert.rejects(svc.act({ type: 'hashtag', id: 4, add: ['tag'] }), /waiting for outstanding actions/)
  await assert.rejects(svc.setPretend(null), /already switching/)
  firstRelease.resolve()
  await sequence
  assert.equal(await svc.getPretend(), null, 'the other action still needs to finish')
  secondRelease.resolve()
  await other
  assert.deepEqual(await switching, bob)
  assert.equal(writes.length, 3)
  await assert.rejects(svc.act({ type: 'hashtag', id: 4, add: ['tag'] }), /read-only/)
  await svc.setPretend(null)
  await svc.act({ type: 'hashtag', id: 4, add: ['tag'] })
  assert.equal(writes.length, 4)
})

test('pretend also waits for actions still obtaining credentials', async () => {
  const credentialsRelease = deferred()
  let calls = 0
  let writes = 0
  const svc = service(async (_url, init) => {
    if (init.method === 'GET') return new Response(JSON.stringify(bob))
    assert.equal(await svc.getPretend(), null)
    writes++
    return new Response('{}')
  }, async () => {
    if (++calls === 1) await credentialsRelease.promise
    return credentials
  })
  const action = svc.act({ type: 'hashtag', id: 1, add: ['tag'] })
  const switching = svc.setPretend('bob')
  assert.equal(await svc.getPretend(), null)
  credentialsRelease.resolve()
  await action
  assert.deepEqual(await switching, bob)
  assert.equal(writes, 1)
})

test('failed outstanding actions release the switch; failed lookups restore admission', async () => {
  const writeStarted = deferred()
  const writeRelease = deferred()
  let failWrite = true
  const svc = service(async (url, init) => {
    if (init.method === 'GET') {
      return url.includes('/missing/')
        ? new Response('not found', { status: 404 })
        : new Response(JSON.stringify(bob))
    }
    if (failWrite) {
      writeStarted.resolve()
      await writeRelease.promise
      throw new Error('write failed')
    }
    return new Response('{}')
  })
  const actionFailed = assert.rejects(svc.act({ type: 'hashtag', id: 1, add: ['tag'] }), /write failed/)
  await writeStarted.promise
  const switchFailed = assert.rejects(svc.setPretend('missing'), /No account matches/)
  writeRelease.resolve()
  await Promise.all([actionFailed, switchFailed])
  assert.equal(await svc.getPretend(), null)
  failWrite = false
  await svc.act({ type: 'hashtag', id: 1, add: ['tag'] })
  assert.deepEqual(await svc.setPretend('bob'), bob)
})

test('reviewed flag writes drain before pretend mode and cannot enter while switching', async () => {
  const started = deferred()
  const release = deferred()
  let writes = 0
  const svc = service(async (_url, init) => {
    if (init.method === 'GET') return new Response(JSON.stringify(bob))
    writes++
    started.resolve()
    await release.promise
    return new Response(null, { status: 204 })
  })
  const link = { id: 1, project: 'test', patchSet: 3 }
  const marking = svc.setReviewFileReviewed(link, 'file', true)
  await started.promise
  const switching = svc.setPretend('bob')
  await assert.rejects(svc.setReviewFileReviewed(link, 'another', true), /waiting for outstanding actions/)
  release.resolve()
  await marking
  assert.deepEqual(await switching, bob)
  await assert.rejects(svc.setReviewFileReviewed(link, 'file', false), /read-only/)
  assert.equal(writes, 1)
})

test('comment and review writes participate in the impersonation write barrier', async () => {
  const started = deferred(), release = deferred()
  let writes = 0
  const svc = service(async (_url, init) => {
    if (init.method === 'GET') return new Response(JSON.stringify(bob))
    writes++; started.resolve(); await release.promise
    return new Response(JSON.stringify({ id: 'draft', updated: 'now' }))
  })
  const draft = svc.saveReviewDraft(1, 3, { path: 'file', line: 10000, message: 'unchanged line', unresolved: true })
  await started.promise
  const switching = svc.setPretend('bob')
  await assert.rejects(svc.deleteReviewDraft(1, 3, 'draft'), /waiting/)
  release.resolve(); await draft; await switching
  await assert.rejects(svc.saveReviewDraft(1, 3, { path: 'file', message: 'reply', unresolved: true }), /read-only/)
  await assert.rejects(svc.deleteReviewDraft(1, 3, 'draft'), /read-only/)
  await assert.rejects(svc.deleteReviewComment(1, 3, 'published', 'reason'), /read-only/)
  await assert.rejects(svc.applyReviewFix(1, 3, 'fix'), /read-only/)
  await assert.rejects(svc.submitReview({ id: 1, project: 'p', patchSet: 3 }, { labels: {}, drafts: 'PUBLISH_ALL_REVISIONS', notify: 'ALL' }), /read-only/)
  assert.equal(writes, 1)
})

test('ported comments and private drafts are mapped for both comparison revisions', async () => {
  const requests: string[] = []
  const svc = service(async (url) => {
    requests.push(url)
    return new Response(JSON.stringify({ 'new.ts': [{ id: url.includes('ported_drafts') ? 'draft' : 'published', patch_set: 1, line: 7, side: 'REVISION' }] }))
  })
  const positions = await svc.reviewCommentPositions({ id: 42, project: 'p', patchSet: 5, basePatchSet: 2 })
  assert.equal(requests.length, 4)
  assert.ok(requests.some(url => url.endsWith('/revisions/5/ported_comments')))
  assert.ok(requests.some(url => url.endsWith('/revisions/2/ported_drafts')))
  assert.deepEqual(positions.map(p => [p.id, p.anchor.patchSet, p.anchor.path, p.anchor.line]), [['published', 5, 'new.ts', 7], ['draft', 5, 'new.ts', 7], ['published', 2, 'new.ts', 7], ['draft', 2, 'new.ts', 7]])
  await assert.rejects(svc.reviewCommentPositions({ id: 42, project: 'p' }), /patch set/)
})

test('pretend comment mapping never fetches private drafts', async () => {
  const requests: string[] = []
  const svc = service(async url => {
    requests.push(url)
    return new Response(JSON.stringify(url.includes('/accounts/') ? bob : {}))
  })
  await svc.setPretend('bob')
  await svc.reviewCommentPositions({ id: 42, project: 'p', patchSet: 5 })
  assert.ok(requests.some(url => url.includes('ported_comments')))
  assert.ok(!requests.some(url => url.includes('ported_drafts')))
})

test('review detail APIs preserve file paths and separate fix previews from writes', async () => {
  const requests: { url: string; method: string; body: unknown }[] = []
  const svc = service(async (url, init) => {
    requests.push({ url, method: init.method!, body: init.body ? JSON.parse(init.body as string) : null })
    return new Response(JSON.stringify(url.includes('/accounts/bob') ? bob : url.includes('/blame') ? [] : {}))
  })
  const link = { id: 42, project: 'p', patchSet: 3 }
  const fix = { description: 'Fix', replacements: [{ path: 'src/a file.ts', range: { start_line: 2, start_character: 0, end_line: 2, end_character: 8 }, replacement: 'new()' }] }
  assert.equal('reviewDiffPreferences' in svc, false)
  assert.equal('saveReviewDiffPreferences' in svc, false)
  await svc.reviewBlame(link, 'src/a file.ts')
  await svc.previewReviewFix(42, 2, fix)
  await svc.previewReviewFix(42, 2, { ...fix, fix_id: 'fix/id' })
  await svc.applyProvidedReviewFix(42, 2, fix)
  assert.ok(requests.some(r => r.url.endsWith('/files/src%2Fa%20file.ts/blame')))
  assert.ok(requests.some(r => r.url.endsWith('/fixes/fix%2Fid/preview') && r.method === 'GET'))
  assert.ok(requests.some(r => r.url.endsWith('/revisions/2/fix:preview') && r.method === 'POST'))
  assert.deepEqual(requests.find(r => r.url.endsWith('/revisions/current/fix:apply'))?.body, { originalPatchsetForFix: 2, fix_replacement_infos: fix.replacements })
  await svc.setPretend('bob')
  await svc.previewReviewFix(42, 2, fix)
  await assert.rejects(svc.applyProvidedReviewFix(42, 2, fix), /read-only/)
})

test('a rejected reviewer is reported even when Gerrit returns HTTP 200', async () => {
  const svc = service(async () => new Response(JSON.stringify({ reviewers: { 'missing@example.com': { error: 'Account not found' } } })))
  await assert.rejects(svc.submitReview({ id: 42, project: 'p', patchSet: 3 }, { labels: {}, drafts: 'KEEP', notify: 'NONE', reviewers: [{ reviewer: 'missing@example.com' }] }), /missing@example.com: Account not found/)
})

test('session caches eliminate redundant self and account lookups while testConnection stays live', async () => {
  const alice = { _account_id: 1, username: 'alice', email: 'alice@example.com' }
  const carol = { _account_id: 3, username: 'carol', email: 'carol@example.com' }
  const requests: { method: string; path: string; body?: unknown }[] = []
  let activeCreds = { ...credentials }
  const svc = createService({
    getCredentials: async () => activeCreds,
    getStatus: async () => ({
      serverUrl: activeCreds.serverUrl, username: activeCreds.username, projects: [], teams: [], primaryTeam: '', mergers: [],
      theme: 'system', diffTheme: 'application', localReview: false, badgeStyle: 'color', showZeroCounts: false,
      trayCategories: ['review', 'fix', 'ready', 'merge'],
      showAppBadge: true, showTrayCounts: true, trayClickAction: 'menu', compactOnTop: true, slackWorkspaces: [],
      hasPassword: true, encrypted: true,
    }),
    save: async () => undefined,
  }, async (url, init) => {
    const path = new URL(url).pathname
    requests.push({ method: init.method ?? 'GET', path, body: init.body ? JSON.parse(String(init.body)) : undefined })
    if (path === '/a/accounts/self') return new Response(JSON.stringify(alice))
    if (path === '/a/changes/') return new Response(JSON.stringify([
      [{ id: 'p~1', _number: 1, project: 'p', branch: 'main', subject: 's', status: 'NEW', owner: alice, created: '', updated: '', mergeable: true, reviewers: { REVIEWER: [bob] } }],
      [], [],
    ]))
    if (path === '/a/changes/1/detail') return new Response(JSON.stringify({ id: 'p~1', _number: 1, project: 'p', branch: 'main', subject: 's', status: 'NEW', owner: alice, created: '', updated: '', mergeable: true, reviewers: { REVIEWER: [bob] } }))
    if (path === '/a/changes/1/suggest_reviewers') return new Response(JSON.stringify([{ account: carol, count: 1 }]))
    if (path === '/a/accounts/missing/detail') return new Response('not found', { status: 404 })
    return new Response('{}')
  })

  await svc.fetchDashboard()
  await svc.fetchChange(1)
  await svc.fetchDashboard()
  assert.equal(requests.filter(r => r.path === '/a/accounts/self').length, 1, 'self is cached across dashboard and detail reads')

  // Bob came from fetchDashboard; Carol comes from suggestReviewers.
  await svc.suggestReviewers(1, 'car')
  await svc.act({ type: 'addPrimaryReviewer', id: 1, reviewer: 'bob' })
  await svc.act({ type: 'addPrimaryReviewer', id: 1, reviewer: '3' })
  await svc.act({ type: 'requestMerge', id: 1, merger: 'carol@example.com', patchSet: 1 })
  assert.equal(requests.filter(r => r.path.startsWith('/a/accounts/') && r.path.endsWith('/detail')).length, 0, 'cached accounts skip GET /accounts/{key}/detail')

  // Unknown accounts are never cached as hits and still reject with 404.
  await assert.rejects(svc.act({ type: 'addPrimaryReviewer', id: 1, reviewer: 'missing' }), /No account matches/)

  // testConnection always hits /accounts/self live; changing credentials invalidates self cache.
  await svc.testConnection()
  assert.equal(requests.filter(r => r.path === '/a/accounts/self').length, 2)
  activeCreds = { ...credentials, password: 'rotated' }
  await svc.fetchChange(1)
  assert.equal(requests.filter(r => r.path === '/a/accounts/self').length, 3)
})

test('addPrimaryReviewers batches hashtags into one write and skips addReviewer for existing reviewers', async () => {
  const carol = { _account_id: 3, username: 'carol', email: 'carol@example.com' }
  const requests: { method: string; path: string; body?: unknown }[] = []
  const svc = service(async (url, init) => {
    const path = new URL(url).pathname
    requests.push({ method: init.method ?? 'GET', path, body: init.body ? JSON.parse(String(init.body)) : undefined })
    if (path === '/a/accounts/bob/detail') return new Response(JSON.stringify(bob))
    if (path === '/a/accounts/carol/detail') return new Response(JSON.stringify(carol))
    if (path === '/a/accounts/group/detail') return new Response('not found', { status: 404 })
    return new Response('{}')
  })

  // Validation runs before any write so a bad entry causes zero mutations.
  await assert.rejects(svc.act({ type: 'addPrimaryReviewers', id: 7, reviewers: ['bob', 'group'] }), /No account matches "group"/)
  assert.equal(requests.filter(r => r.method === 'POST').length, 0)

  requests.length = 0
  await svc.act({ type: 'addPrimaryReviewers', id: 7, reviewers: ['bob', 'carol'], skipAdd: ['bob'] })
  const posts = requests.filter(r => r.method === 'POST')
  assert.equal(posts.length, 2, 'only carol needs addReviewer, and both tags go in one hashtags POST')
  assert.equal(posts[0]!.path, '/a/changes/7/reviewers')
  assert.deepEqual(posts[0]!.body, { reviewer: '3' })
  assert.equal(posts[1]!.path, '/a/changes/7/hashtags')
  assert.deepEqual(posts[1]!.body, { add: ['reviewer:bob', 'reviewer:carol'], remove: [] })
})

test('setSequence runs cross-change hashtag writes with bounded concurrency', async () => {
  let active = 0
  let maxActive = 0
  const svc = service(async (url, init) => {
    if (init.method === 'GET') return new Response(JSON.stringify({ is_private: false }))
    maxActive = Math.max(maxActive, ++active)
    await new Promise(resolve => setTimeout(resolve, 10))
    active--
    return new Response('[]')
  })
  const ids = [1, 2, 3, 4, 5, 6, 7, 8]
  await svc.act({ type: 'setSequence', id: 1, add: ids, remove: [] })
  assert.ok(maxActive > 1 && maxActive <= 6, `expected bounded concurrency 2..6, got ${maxActive}`)
})

test('GerritClient rejects path traversal and strips account query injection payloads', async () => {
  const seenUrls: string[] = []
  const client = new GerritClient('https://gerrit.test', 'alice', 'pw', async url => {
    seenUrls.push(url)
    return new Response('[]')
  })
  await assert.rejects(async () => await client.removeReviewer(42, '../../../changes/99/submit?' as unknown as number), /Invalid account id/)
  await assert.rejects(async () => await client.removeReviewer(42, 0), /Invalid account id/)
  await assert.rejects(async () => await client.change('42/submit' as unknown as number), /Invalid change id/)
  await assert.rejects(async () => await client.deleteDraft(42, 1, '../../comments/x'), /Invalid draft id/)
  await assert.rejects(async () => await client.deleteDraft(42, 1, 'id%2e%2e%2fsubmit'), /Invalid draft id/)
  await assert.rejects(async () => await client.deleteDraft(42, 1, 'id%252e%252e'), /Invalid draft id/)
  await assert.rejects(async () => await client.deleteDraft(42, 1, 'id%3fadmin=1'), /Invalid draft id/)
  await assert.rejects(async () => await client.deleteComment(42, 1, '../other?x=1', 'reason'), /Invalid comment id/)
  await assert.rejects(async () => await client.diff({ id: 42, project: 'p', patchSet: 1 }, '..'), /Invalid file path/)
  await assert.rejects(async () => await client.setFileReviewed({ id: 42, project: 'p', patchSet: 1 }, '..', true), /Invalid file path/)
  await assert.rejects(async () => await client.blame({ id: 42, project: 'p', patchSet: 1 }, '..'), /Invalid file path/)
  await assert.rejects(async () => await client.account('..'), /Invalid account id/)
  await assert.rejects(async () => await client.mergeability(42, '..'), /Invalid revision/)
  assert.equal(seenUrls.length, 0, 'invalid paths never issue outbound HTTP requests')

  await client.suggestAccounts('alice" OR is:inactive')
  assert.equal(new URL(seenUrls.pop()!).searchParams.get('q'), 'is:active "alice\\" OR is:inactive"')

  await client.accountsByKey(['bob', 'x OR is:active', '-alice', '"evil" OR is:active', 'carol+dev@example.com'])
  assert.equal(seenUrls.length, 1)
  const q = new URL(seenUrls[0]!).searchParams.get('q')
  assert.equal(q, 'username:bob OR email:carol+dev@example.com')

  seenUrls.length = 0
  assert.deepEqual(await client.accountsByKey(['x OR is:active', '-bob']), [])
  assert.equal(seenUrls.length, 0, 'only unsafe keys issues zero requests')
})

test('failed testConnection clears self cache and credential changes clear pretend and discard stale in-flight caches', async () => {
  let activeCreds = { serverUrl: 'https://server-a.test', username: 'alice', password: 'pw1' }
  let failSelf = false
  let selfCalls = 0
  const holdServerA = deferred()
  const serverAAccount = { _account_id: 2, username: 'bob', email: 'bob@server-a.test' }
  const serverBAccount = { _account_id: 2, username: 'bob-b', email: 'bob@server-b.test' }
  const aliceA = { _account_id: 1, username: 'alice', email: 'alice@server-a.test' }
  const aliceB = { _account_id: 1, username: 'alice', email: 'alice@server-b.test' }
  const detailCalls: string[] = []

  const svc = createService({
    getCredentials: async () => activeCreds,
    getStatus: async () => ({
      serverUrl: activeCreds.serverUrl, username: activeCreds.username, projects: [], teams: [], primaryTeam: '', mergers: [],
      theme: 'system', diffTheme: 'application', localReview: false, badgeStyle: 'color', showZeroCounts: false,
      trayCategories: ['review', 'fix', 'ready', 'merge'],
      showAppBadge: true, showTrayCounts: true, trayClickAction: 'menu', compactOnTop: true, slackWorkspaces: [],
      hasPassword: true, encrypted: true,
    }),
    save: async (input) => { activeCreds = { serverUrl: input.serverUrl, username: input.username, password: input.password || activeCreds.password } },
  }, async (url, init) => {
    const u = new URL(url)
    if (u.pathname === '/a/accounts/self') {
      selfCalls++
      if (u.hostname === 'server-a.test' && failSelf) return new Response('Unauthorized', { status: 401 })
      if (u.hostname === 'server-a.test' && selfCalls === 4) await holdServerA.promise
      return new Response(JSON.stringify(u.hostname === 'server-a.test' ? aliceA : aliceB))
    }
    if (u.pathname === '/a/accounts/bob/detail') {
      detailCalls.push(u.hostname)
      return new Response(JSON.stringify(u.hostname === 'server-a.test' ? serverAAccount : serverBAccount))
    }
    if (u.pathname === '/a/changes/') return new Response(JSON.stringify([[], [], []]))
    return new Response('{}')
  })

  // Warm cache on Server A, then fail testConnection: cache must be cleared.
  await svc.fetchDashboard()
  assert.equal(selfCalls, 1)
  failSelf = true
  await assert.rejects(svc.testConnection(), /401/)
  failSelf = false
  await svc.fetchDashboard()
  assert.equal(selfCalls, 3, 'failed testConnection invalidated cached self')

  // Start pretend on Server A, then switch to Server B via saveSettings: pretend resets and Server A cannot poison Server B.
  await svc.setPretend('bob')
  assert.equal((await svc.getPretend())?.email, 'bob@server-a.test')
  const staleTest = svc.testConnection()
  await svc.saveSettings({
    serverUrl: 'https://server-b.test', username: 'alice', password: 'pw2',
    projects: [], teams: [], primaryTeam: '', mergers: [],
    theme: 'system', diffTheme: 'application', localReview: false, badgeStyle: 'color', showZeroCounts: false,
    trayCategories: ['review', 'fix', 'ready', 'merge'],
    showAppBadge: true, showTrayCounts: true, trayClickAction: 'menu', compactOnTop: true, slackWorkspaces: [],
  })
  assert.equal(await svc.getPretend(), null, 'switching servers clears pretend mode')
  holdServerA.resolve()
  await staleTest

  // Looking up 'bob' on Server B must hit Server B (not Server A's stale cache).
  await svc.act({ type: 'addPrimaryReviewer', id: 5, reviewer: 'bob' })
  assert.deepEqual(detailCalls, ['server-a.test', 'server-b.test'])
})

test('batch actions validate types, IDs, caps, disjointness, and bound lookup concurrency', async () => {
  let activeLookups = 0
  let maxLookups = 0
  const svc = service(async (url, init) => {
    if (init.method === 'GET' && url.includes('/accounts/')) {
      maxLookups = Math.max(maxLookups, ++activeLookups)
      await new Promise(resolve => setTimeout(resolve, 10))
      activeLookups--
      const user = decodeURIComponent(url.split('/accounts/')[1]!.split('/')[0]!)
      return new Response(JSON.stringify({ _account_id: Number(user.slice(1)), username: user }))
    }
    return new Response('{}')
  })

  await assert.rejects(svc.act({ type: 'addReviewers', id: 1, reviewers: 'bob' as unknown as string[] }), /Invalid reviewers/)
  await assert.rejects(svc.act({ type: 'addReviewers', id: 1, reviewers: Array.from({ length: 51 }, (_, i) => `u${i}`) }), /Too many reviewers/)
  await assert.rejects(svc.act({ type: 'addPrimaryReviewers', id: 1, reviewers: [''] }), /Invalid reviewers/)
  await assert.rejects(svc.act({ type: 'setSequence', id: 1, add: [1, 2], remove: [2, 3] }), /cannot overlap/)
  await assert.rejects(svc.act({ type: 'setSequence', id: 1, add: Array.from({ length: 101 }, (_, i) => i + 1), remove: [] }), /Too many sequence additions/)
  await assert.rejects(svc.lookupAccounts(Array.from({ length: 201 }, (_, i) => `u${i}`)), /Too many account keys/)

  // Account lookups in addPrimaryReviewers are bounded to 6 concurrent requests.
  const reviewers = Array.from({ length: 10 }, (_, i) => `u${i + 1}`)
  await svc.act({ type: 'addPrimaryReviewers', id: 7, reviewers })
  assert.ok(maxLookups > 1 && maxLookups <= 6, `expected bounded lookup concurrency 2..6, got ${maxLookups}`)
})

test('packaged transport policy disables local HTTP opt-in, dashboardQueries escapes operators, and slackUrl rejects credentials', () => {
  const prev = process.env['GERRIT_GUI_ALLOW_LOCAL_TEST_HTTP']
  try {
    process.env['GERRIT_GUI_ALLOW_LOCAL_TEST_HTTP'] = '1'
    setPackagedApp(false)
    assert.equal(allowLocalTestHttp(), true)
    setPackagedApp(true)
    assert.equal(allowLocalTestHttp(), false)
  } finally {
    setPackagedApp(false)
    if (prev === undefined) delete process.env['GERRIT_GUI_ALLOW_LOCAL_TEST_HTTP']
    else process.env['GERRIT_GUI_ALLOW_LOCAL_TEST_HTTP'] = prev
  }

  const q = dashboardQueries(['demo OR is:private'], ['bob OR is:open'], ['carol" OR is:private'], 'self OR is:private')
  assert.ok(!q.direct.includes('owner:self OR is:private'), 'unsafe selfRef falls back to self')
  assert.ok(q.direct.includes('hashtag:"reviewer:bob or is:open"'))
  assert.ok(q.wipScan.includes('project:"demo OR is:private"'))
  assert.ok(q.team.includes('owner:"carol\\" or is:private"'))

  assert.equal(slackUrl('https://user:pass@acme.slack.com/archives/C123'), null)
  assert.equal(slackUrl('https://acme.slack.com/archives/C123'), 'https://acme.slack.com/archives/C123')
})

test('same-identity patchSettings preserves pretend mode while server/username change clears it', async () => {
  let activeCreds = { serverUrl: 'https://server-a.test', username: 'alice', password: 'pw1' }
  const svc = createService({
    getCredentials: async () => activeCreds,
    getStatus: async () => ({
      serverUrl: activeCreds.serverUrl, username: activeCreds.username, projects: [], teams: [], primaryTeam: '', mergers: [],
      theme: 'system', diffTheme: 'application', localReview: false, badgeStyle: 'color', showZeroCounts: false,
      trayCategories: ['review', 'fix', 'ready', 'merge'],
      showAppBadge: true, showTrayCounts: true, trayClickAction: 'menu', compactOnTop: true, slackWorkspaces: [],
      hasPassword: true, encrypted: true,
    }),
    save: async (input) => { activeCreds = { serverUrl: input.serverUrl, username: input.username, password: input.password || activeCreds.password } },
  }, async () => new Response(JSON.stringify(bob)))

  await svc.setPretend('bob')
  assert.deepEqual(await svc.getPretend(), bob)
  // Rotating password for the same (serverUrl, username) keeps pretend active.
  await svc.patchSettings({ serverUrl: 'https://server-a.test', username: 'alice', password: 'pw2' })
  assert.deepEqual(await svc.getPretend(), bob)
  // Switching server clears pretend mode.
  await svc.patchSettings({ serverUrl: 'https://server-b.test', username: 'alice', password: 'pw3' })
  assert.equal(await svc.getPretend(), null)
})

test('concurrent server switch cancels in-flight getCredentials and setPretend before sending requests', async () => {
  let connGen = 0
  let activeCreds = { serverUrl: 'https://server-a.test', username: 'alice', password: 'pw1' }
  const holdCreds = deferred()
  let holdNextCreds = false
  const holdPretendLookup = deferred()
  let sentToServerB = 0

  const svc = createService({
    getConnectionGeneration: () => connGen,
    getCredentials: async () => {
      if (holdNextCreds) { holdNextCreds = false; await holdCreds.promise }
      return activeCreds
    },
    getStatus: async () => ({
      serverUrl: activeCreds.serverUrl, username: activeCreds.username, projects: [], teams: [], primaryTeam: '', mergers: [],
      theme: 'system', diffTheme: 'application', localReview: false, badgeStyle: 'color', showZeroCounts: false,
      trayCategories: ['review', 'fix', 'ready', 'merge'],
      showAppBadge: true, showTrayCounts: true, trayClickAction: 'menu', compactOnTop: true, slackWorkspaces: [],
      hasPassword: true, encrypted: true,
    }),
    save: async (input) => {
      if (input.serverUrl !== activeCreds.serverUrl || input.username !== activeCreds.username) connGen++
      activeCreds = { serverUrl: input.serverUrl, username: input.username, password: input.password || activeCreds.password }
    },
  }, async (url) => {
    const u = new URL(url)
    if (u.hostname === 'server-b.test') sentToServerB++
    if (u.pathname.includes('/accounts/bob/detail')) {
      await holdPretendLookup.promise
      return new Response(JSON.stringify(bob))
    }
    return new Response('{}')
  })

  // Stale write waiting in getCredentials must abort when connectionGeneration advances mid-await.
  holdNextCreds = true
  const staleWrite = svc.act({ type: 'setWip', id: 42, wip: true })
  await Promise.resolve()
  connGen++
  activeCreds = { serverUrl: 'https://server-b.test', username: 'alice', password: 'pw2' }
  holdCreds.resolve()
  await assert.rejects(staleWrite, /Connection changed/)
  assert.equal(sentToServerB, 0, 'stale write must never reach Server B')

  // In-flight setPretend lookup must not assign pretend after a server switch.
  activeCreds = { serverUrl: 'https://server-a.test', username: 'alice', password: 'pw1' }
  const switching = svc.setPretend('bob')
  await Promise.resolve()
  await Promise.resolve()
  connGen++
  holdPretendLookup.resolve()
  await assert.rejects(switching, /Connection changed/)
  assert.equal(await svc.getPretend(), null)

  // Normalized same-identity saveSettings preserves pretend mode.
  const svc2 = createService({
    getCredentials: async () => ({ serverUrl: 'https://server-a.test', username: 'alice', password: 'pw1' }),
    getStatus: async () => ({
      serverUrl: 'https://server-a.test', username: 'alice', projects: [], teams: [], primaryTeam: '', mergers: [],
      theme: 'system', diffTheme: 'application', localReview: false, badgeStyle: 'color', showZeroCounts: false,
      trayCategories: ['review', 'fix', 'ready', 'merge'],
      showAppBadge: true, showTrayCounts: true, trayClickAction: 'menu', compactOnTop: true, slackWorkspaces: [],
      hasPassword: true, encrypted: true,
    }),
    save: async () => undefined,
  }, async () => new Response(JSON.stringify(bob)))
  await svc2.setPretend('bob')
  await svc2.saveSettings({
    serverUrl: 'https://server-a.test/', username: ' alice ', projects: [], teams: [], primaryTeam: '', mergers: [],
    theme: 'dark', diffTheme: 'application', localReview: false, badgeStyle: 'color', showZeroCounts: false,
    trayCategories: ['review', 'fix', 'ready', 'merge'],
    showAppBadge: true, showTrayCounts: true, trayClickAction: 'menu', compactOnTop: true, slackWorkspaces: [],
  })
  assert.deepEqual(await svc2.getPretend(), bob)
})

test('GerritClient cancels streaming responses exceeding MAX_RESPONSE_BYTES', async () => {
  let chunksPulled = 0
  let cancelled = false
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      chunksPulled++
      controller.enqueue(new Uint8Array(10 * 1024 * 1024))
    },
    cancel() { cancelled = true },
  })
  const client = new GerritClient('https://gerrit.test', 'alice', 'pw', async () => new Response(stream))
  await assert.rejects(client.self(), /response exceeds/)
  assert.equal(cancelled, true)
  assert.ok(chunksPulled <= 7, `stream aborted promptly at ${chunksPulled} chunks`)
})

test('same-origin path prefix switch bumps connectionGeneration, clears pretend, and rejects stale scoped writes', async () => {
  const { mkdtempSync, rmSync, writeFileSync, readFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { settingsStore } = await import('./settings-store.ts')
  const dir = mkdtempSync(join(tmpdir(), 'gerrit-sec-r1-'))
  try {
    const file = join(dir, 'settings.json')
    // Legacy plaintext password should be migrated by getReviewPreferences/patchReviewPreferences.
    writeFileSync(file, JSON.stringify({ serverUrl: 'https://corp.example/gerrit1', username: 'alice', password: 'legacy-plaintext-secret' }), { mode: 0o600 })
    const store = settingsStore(file)
    await store.getReviewPreferences()
    const afterPrefRead = JSON.parse(readFileSync(file, 'utf8'))
    assert.equal(afterPrefRead.password, undefined, 'getReviewPreferences migrates/strips legacy plaintext secrets')
    await store.patchReviewPreferences({ fontSize: 15 })
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).password, undefined)

    // Same-origin mount path switch (/gerrit1 -> /gerrit2) bumps connectionGeneration and clears pretend.
    let expectedGen: number | undefined
    const svc = createService(store, async () => new Response(JSON.stringify(bob)), {
      getExpectedConnectionGeneration: () => expectedGen,
      getCurrentConnectionGeneration: () => store.getConnectionGeneration(),
    })
    const genBefore = store.getConnectionGeneration()
    await svc.setPretend('bob')
    assert.deepEqual(await svc.getPretend(), bob)
    await svc.patchSettings({ serverUrl: 'https://corp.example/gerrit2' })
    assert.equal(store.getConnectionGeneration(), genBefore + 1, 'same-origin path change increments connectionGeneration')
    assert.equal(await svc.getPretend(), null, 'same-origin path change clears pretend')

    // A caller still scoped to the old generation is rejected before hitting the new server.
    expectedGen = genBefore
    await assert.rejects(svc.saveReviewDraft(42, 1, { path: 'a.ts', line: 1, message: 'confidential', unresolved: true }), /Connection changed/)
    expectedGen = undefined
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('abandon posts to Gerrit with an optional message and respects read-only pretend mode', async () => {
  const writes: { url: string; method: string; body: unknown }[] = []
  const svc = service(async (url, init) => {
    if (init.method === 'GET') return new Response(JSON.stringify(bob))
    writes.push({ url, method: init.method!, body: JSON.parse(String(init.body ?? '{}')) })
    return new Response(JSON.stringify({ _number: 42, status: 'ABANDONED' }))
  })
  await svc.act({ type: 'abandon', id: 42 })
  await svc.act({ type: 'abandon', id: 42, message: 'No longer needed' })
  assert.equal(writes.length, 2)
  assert.ok(writes[0]!.url.endsWith('/changes/42/abandon'))
  assert.equal(writes[0]!.method, 'POST')
  assert.deepEqual(writes[0]!.body, {})
  assert.ok(writes[1]!.url.endsWith('/changes/42/abandon'))
  assert.deepEqual(writes[1]!.body, { message: 'No longer needed' })
  await svc.setPretend('bob')
  await assert.rejects(svc.act({ type: 'abandon', id: 42 }), /read-only/)
  assert.equal(writes.length, 2)
})
