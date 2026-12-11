const http = require('node:http')

const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

function gerritJson(res, value, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(")]}'\n" + JSON.stringify(value))
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8')
      try { resolve(text ? JSON.parse(text) : {}) } catch (e) { reject(e) }
    })
    req.on('error', reject)
  })
}

async function startResponsivenessServer({ writeDelayMs = 1200, detailDelayMs = 350 } = {}) {
  const alice = { _account_id: 101, name: 'Alice Patel', username: 'alice', email: 'alice@example.com' }
  const bob = { _account_id: 102, name: 'Bob Lin', username: 'bob', email: 'bob@example.com' }
  const carol = { _account_id: 103, name: 'Carol Diaz', username: 'carol', email: 'carol@example.com' }
  const dave = { _account_id: 104, name: 'Dave Kim', username: 'dave', email: 'dave@example.com' }
  const accounts = [alice, bob, carol, dave]

  const stamp = (offsetSec = 0) => new Date(Date.now() - 3600_000 + offsetSec * 1000).toISOString().replace('T', ' ').replace('Z', '000000')

  const changes = new Map([
    [4101, {
      id: 'platform~main~I4101',
      change_id: 'I4101',
      _number: 4101,
      project: 'platform',
      branch: 'main',
      subject: 'Add streaming cache for reviewer lookups',
      status: 'NEW',
      owner: alice,
      work_in_progress: true,
      is_private: false,
      mergeable: true,
      insertions: 84,
      deletions: 19,
      created: stamp(-7200),
      updated: stamp(0),
      hashtags: [],
      reviewers: { REVIEWER: [] },
      labels: { 'Code-Review': { all: [] }, Verified: { all: [] } },
      current_revision: 'rev4101ps2',
      revisions: {
        rev4101ps1: { _number: 1, created: stamp(-7200) },
        rev4101ps2: { _number: 2, created: stamp(-1800), commit: { subject: 'Add streaming cache for reviewer lookups', message: 'Add streaming cache for reviewer lookups\n\nChange-Id: I4101' } },
      },
      custom_keyed_values: {},
      messages: [],
    }],
    [4102, {
      id: 'platform~main~I4102',
      change_id: 'I4102',
      _number: 4102,
      project: 'platform',
      branch: 'main',
      subject: 'Reduce NoteDb lock contention on batch hashtag updates',
      status: 'NEW',
      owner: alice,
      work_in_progress: false,
      is_private: false,
      mergeable: true,
      insertions: 42,
      deletions: 11,
      created: stamp(-5400),
      updated: stamp(10),
      hashtags: ['reviewer:bob'],
      reviewers: { REVIEWER: [bob] },
      labels: { 'Code-Review': { all: [{ ...bob, value: 0 }] }, Verified: { all: [] } },
      current_revision: 'rev4102ps1',
      revisions: {
        rev4102ps1: { _number: 1, created: stamp(-5400), commit: { subject: 'Reduce NoteDb lock contention on batch hashtag updates', message: 'Reduce NoteDb lock contention on batch hashtag updates\n\nChange-Id: I4102' } },
      },
      custom_keyed_values: {},
      messages: [],
    }],
    [4103, {
      id: 'platform~main~I4103',
      change_id: 'I4103',
      _number: 4103,
      project: 'platform',
      branch: 'main',
      subject: 'Fix stale mergeability indicator after rebase',
      status: 'NEW',
      owner: alice,
      work_in_progress: true,
      is_private: false,
      mergeable: true,
      insertions: 27,
      deletions: 6,
      created: stamp(-3600),
      updated: stamp(20),
      hashtags: ['reviewer:carol'],
      reviewers: { REVIEWER: [carol] },
      labels: { 'Code-Review': { all: [{ ...carol, value: 0 }] }, Verified: { all: [] } },
      current_revision: 'rev4103ps3',
      revisions: {
        rev4103ps1: { _number: 1, created: stamp(-3600) },
        rev4103ps2: { _number: 2, created: stamp(-2400) },
        rev4103ps3: { _number: 3, created: stamp(-900), commit: { subject: 'Fix stale mergeability indicator after rebase', message: 'Fix stale mergeability indicator after rebase\n\nChange-Id: I4103' } },
      },
      custom_keyed_values: {},
      messages: [],
    }],
  ])

  const state = {
    writeDelayMs,
    detailDelayMs,
    failReadyIds: new Set([4103]),
    inFlightWrites: 0,
    requests: [],
    changes,
  }

  function touch(c) {
    c.updated = new Date().toISOString().replace('T', ' ').replace('Z', '000000')
  }

  function findAccount(ref) {
    const t = decodeURIComponent(ref).trim().toLowerCase()
    return accounts.find(a => String(a._account_id) === t || a.username === t || a.email === t) ?? null
  }

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1')
    const pathname = u.pathname
    const method = req.method
    const entry = { method, path: pathname, query: u.search, startedAt: Date.now(), finishedAt: 0 }
    state.requests.push(entry)

    try {
      if (method === 'GET' && pathname === '/a/accounts/self') {
        entry.finishedAt = Date.now()
        return gerritJson(res, alice)
      }

      if (method === 'GET' && pathname === '/a/accounts/') {
        const q = (u.searchParams.get('q') ?? '').toLowerCase()
        const matched = accounts.filter(a => q.includes(a.username) || q.includes(a.email) || q.includes(a.name.toLowerCase()))
        entry.finishedAt = Date.now()
        return gerritJson(res, matched)
      }

      const acctMatch = /^\/a\/accounts\/([^/]+)\/detail$/.exec(pathname)
      if (method === 'GET' && acctMatch) {
        const found = findAccount(acctMatch[1])
        entry.finishedAt = Date.now()
        if (!found) { res.writeHead(404); res.end('Not found'); return }
        return gerritJson(res, found)
      }

      if (method === 'GET' && pathname === '/a/changes/') {
        const queries = u.searchParams.getAll('q')
        const open = [...changes.values()].map(c => structuredClone(c))
        const result = queries.map((_, i) => (i === 0 ? open : []))
        entry.finishedAt = Date.now()
        return gerritJson(res, queries.length === 1 ? result[0] : result)
      }

      const detailMatch = /^\/a\/changes\/(\d+)\/detail$/.exec(pathname)
      if (method === 'GET' && detailMatch) {
        if (state.detailDelayMs > 0) await delay(state.detailDelayMs)
        const c = changes.get(Number(detailMatch[1]))
        entry.finishedAt = Date.now()
        if (!c) { res.writeHead(404); res.end('Not found'); return }
        return gerritJson(res, structuredClone(c))
      }

      const suggestMatch = /^\/a\/changes\/(\d+)\/suggest_reviewers$/.exec(pathname)
      if (method === 'GET' && suggestMatch) {
        const q = (u.searchParams.get('q') ?? '').toLowerCase()
        const list = accounts
          .filter(a => a._account_id !== alice._account_id && (a.name.toLowerCase().includes(q) || a.username.includes(q) || a.email.includes(q)))
          .map(account => ({ account, count: 1 }))
        entry.finishedAt = Date.now()
        return gerritJson(res, list)
      }

      const writeMatch = /^\/a\/changes\/(\d+)\/(reviewers|hashtags|custom_keyed_values|wip|ready|private|private\.delete)$/.exec(pathname)
      if (method === 'POST' && writeMatch) {
        const id = Number(writeMatch[1])
        const op = writeMatch[2]
        const body = await readJson(req)
        entry.body = body
        state.inFlightWrites++
        try {
          if (state.writeDelayMs > 0) await delay(state.writeDelayMs)
          const c = changes.get(id)
          if (!c) { res.writeHead(404); res.end('Not found'); return }
          if (op === 'ready' && state.failReadyIds.has(id)) {
            res.writeHead(403, { 'Content-Type': 'text/plain' })
            res.end('Simulated Gerrit 403: cannot mark change active')
            return
          }
          if (op === 'reviewers') {
            const acct = findAccount(String(body.reviewer ?? ''))
            if (!acct) { res.writeHead(404); res.end('Account not found'); return }
            if (!c.reviewers.REVIEWER.some(r => r._account_id === acct._account_id)) {
              c.reviewers.REVIEWER.push(acct)
            }
            touch(c)
            return gerritJson(res, { input: body.reviewer, reviewers: [acct] })
          }
          if (op === 'hashtags') {
            const remove = new Set(body.remove ?? [])
            c.hashtags = c.hashtags.filter(t => !remove.has(t))
            for (const tag of body.add ?? []) if (!c.hashtags.includes(tag)) c.hashtags.push(tag)
            touch(c)
            return gerritJson(res, c.hashtags)
          }
          if (op === 'custom_keyed_values') {
            for (const k of body.remove ?? []) delete c.custom_keyed_values[k]
            for (const [k, v] of Object.entries(body.add ?? {})) c.custom_keyed_values[k] = v
            touch(c)
            return gerritJson(res, c.custom_keyed_values)
          }
          if (op === 'wip') { c.work_in_progress = true; touch(c); res.writeHead(204); res.end(); return }
          if (op === 'ready') { c.work_in_progress = false; touch(c); res.writeHead(204); res.end(); return }
          if (op === 'private') { c.is_private = true; touch(c); res.writeHead(204); res.end(); return }
          if (op === 'private.delete') { c.is_private = false; touch(c); res.writeHead(204); res.end(); return }
        } finally {
          state.inFlightWrites--
          entry.finishedAt = Date.now()
        }
      }

      res.writeHead(404)
      res.end(`Unhandled ${method} ${pathname}`)
    } catch (error) {
      res.writeHead(500)
      res.end(String(error))
    }
  })

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  return {
    url: `http://127.0.0.1:${port}`,
    state,
    close: () => new Promise(resolve => server.close(resolve)),
  }
}

module.exports = { startResponsivenessServer }
