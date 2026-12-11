import { test } from 'node:test'
import assert from 'node:assert/strict'

;(globalThis as unknown as { window: { location: { hash: string } } }).window = { location: { hash: '' } }
const { accountFor, clearNameCache, nameFor, rememberAccounts } = await import('./names.ts')

test('clearNameCache prevents cross-server numeric account ID and username collisions', () => {
  clearNameCache()
  rememberAccounts([{ _account_id: 1001, name: 'Server A Alice', username: 'alice', email: 'alice@a.test' }])
  assert.equal(accountFor('1001')?.email, 'alice@a.test')
  assert.equal(nameFor('alice'), 'Server A Alice')

  clearNameCache()
  assert.equal(accountFor('1001'), null)
  assert.equal(nameFor('alice'), 'alice')

  rememberAccounts([{ _account_id: 1001, name: 'Server B Alice', username: 'alice', email: 'alice@b.test' }])
  assert.equal(accountFor('1001')?.email, 'alice@b.test')
  assert.equal(nameFor('alice'), 'Server B Alice')

  // Fresh account updates overwrite stale entries rather than staying write-once.
  rememberAccounts([{ _account_id: 1001, name: 'Server B Alice Renamed', username: 'alice', email: 'alice@b.test' }])
  assert.equal(nameFor('alice'), 'Server B Alice Renamed')
  clearNameCache()
})
