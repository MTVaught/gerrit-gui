// Display names for the usernames and email addresses the application stores:
// the merger tag on a change and the entries in Settings. The accounts behind
// them are usually not in the change data, so they are looked up once per
// session and cached. Until the answer is in, the key itself is shown.
import { useEffect, useState } from 'react'
import type { AccountInfo } from '../../shared/types.ts'
import { accountKey, accountKeys, displayName } from '../../shared/model.ts'
import { api } from './api.ts'

const NAME_CACHE_MAX = 2000
const cache = new Map<string, AccountInfo | null>()
const byId = new Map<number, AccountInfo>()
const pending = new Set<string>()
const listeners = new Set<() => void>()
let generation = 0

function notify(): void {
  for (const l of listeners) l()
}

/** Discard cached accounts when switching Gerrit server or credentials. */
export function clearNameCache(): void {
  generation++
  cache.clear()
  byId.clear()
  pending.clear()
  notify()
}

/** Seed the cache from accounts that came with the change data, so those never need a lookup. */
export function rememberAccounts(accounts: AccountInfo[]): void {
  for (const a of accounts) {
    if (cache.size >= NAME_CACHE_MAX || byId.size >= NAME_CACHE_MAX) {
      cache.clear()
      byId.clear()
    }
    if (Number.isFinite(a._account_id) && a._account_id > 0) byId.set(a._account_id, a)
    for (const k of accountKeys(a)) cache.set(k, a)
  }
}

async function lookup(keys: string[]): Promise<void> {
  const missing = keys.filter((k) => !cache.has(k) && !pending.has(k))
  if (missing.length === 0) return
  const gen = generation
  for (const k of missing) pending.add(k)
  try {
    const found = await api.lookupAccounts(missing)
    if (gen !== generation) return
    if (cache.size >= NAME_CACHE_MAX || byId.size >= NAME_CACHE_MAX) {
      cache.clear()
      byId.clear()
    }
    for (const a of found) {
      if (Number.isFinite(a._account_id) && a._account_id > 0) byId.set(a._account_id, a)
      for (const k of accountKeys(a)) cache.set(k, a)
    }
    // A key with no account stays unresolved; it shows as typed and is not asked for again.
    for (const k of missing) if (!cache.has(k)) cache.set(k, null)
  } catch {
    // No connection; the keys show as typed and are tried again on the next render that needs them.
  } finally {
    if (gen === generation) {
      for (const k of missing) pending.delete(k)
      notify()
    }
  }
}

/** The account for a stored key or numeric account ID, when it is known. */
export function accountFor(key: string): AccountInfo | null {
  const hit = cache.get(accountKey(key))
  if (hit) return hit
  const trimmed = key.trim()
  return /^\d+$/.test(trimmed) ? (byId.get(Number(trimmed)) ?? null) : null
}

/** The display name for a stored key, or the key itself until it is resolved. */
export function nameFor(key: string): string {
  const a = accountFor(key)
  return a ? displayName(a) : key
}

/**
 * Subscribe to the cache for these keys: triggers the lookups and re-renders
 * when any of them resolves. Returns `nameFor`, bound to the current cache.
 */
export function useNames(keys: string[]): (key: string) => string {
  const [, setTick] = useState(0)
  const wanted = keys.map(accountKey).join('\n')
  useEffect(() => {
    const l = () => setTick((t) => t + 1)
    listeners.add(l)
    void lookup(wanted ? wanted.split('\n') : [])
    return () => {
      listeners.delete(l)
    }
  }, [wanted])
  return nameFor
}
