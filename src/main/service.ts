// Everything the UI can ask for, independent of Electron. The Electron main
// process exposes it over IPC; src/server exposes it over local HTTP for
// running the UI in a browser (e.g. over VS Code port forwarding).
import { createHmac, randomBytes } from 'node:crypto'
import { GerritClient, GerritError, type FetchLike } from './gerrit.ts'
import { clearDeltaCache, fetchChange, fetchDashboard } from './dashboard.ts'
import { IN_PERSON_REVIEW_KEY, READY_TO_MERGE_KEY, READY_TO_MERGE_TAG, REVIEW_REQUESTED_KEY, SEQUENCE_TAG } from '../shared/constants.ts'
import { accountKey, accountKeys, mergerTag, preferredKey, requestedPatchSetsValue, reviewerTag, teamMembers } from '../shared/model.ts'
import type { ReviewWhitespace } from '../shared/review-preferences.ts'
import { normalizeServerUrl } from '../shared/url.ts'
import { allowLocalTestHttp } from './transport-policy.ts'
import type {
  AccountInfo,
  ChangeAction,
  ChangeInfo,
  ChangeInspection,
  ChangeLink,
  ReviewDiff,
  ReviewBlame,
  FixSuggestion,
  ReviewDiscussion,
  ReviewCommentPosition,
  ReviewComment,
  DraftCommentInput,
  SubmitReviewInput,
  FileInfo,
  DashboardData,
  SettingsInput,
  SettingsStatus,
  SuggestedReviewerInfo,
} from '../shared/types.ts'

export interface Credentials {
  serverUrl: string
  username: string
  password: string
}

export interface SettingsStore {
  getStatus(): Promise<SettingsStatus>
  getCredentials(): Promise<Credentials | null>
  getConnectionGeneration?(): number
  save(input: SettingsInput): Promise<void>
  patch?(input: Partial<SettingsInput>): Promise<SettingsStatus>
}

export interface Service {
  getSettings(): Promise<SettingsStatus>
  saveSettings(input: SettingsInput): Promise<void>
  patchSettings(input: Partial<SettingsInput>): Promise<SettingsStatus>
  testConnection(): Promise<AccountInfo>
  fetchDashboard(): Promise<DashboardData>
  /** One change, fresh from Gerrit, for updating the board after an action on it. */
  fetchChange(id: number): Promise<ChangeInfo>
  reviewBlame(link: ChangeLink, path: string): Promise<ReviewBlame[]>
  previewReviewFix(id: number, patchSet: number, fix: FixSuggestion): Promise<Record<string, ReviewDiff>>
  applyProvidedReviewFix(id: number, patchSet: number, fix: FixSuggestion): Promise<void>
  reviewFiles(link: ChangeLink): Promise<Record<string, FileInfo>>
  reviewDiff(link: ChangeLink, path: string, whitespace?: ReviewWhitespace): Promise<ReviewDiff>
  reviewPatchSets(id: number): Promise<number[]>
  reviewReviewedFiles(link: ChangeLink): Promise<string[]>
  setReviewFileReviewed(link: ChangeLink, path: string, reviewed: boolean): Promise<void>
  reviewDiscussion(id: number): Promise<ReviewDiscussion>
  reviewCommentPositions(link: ChangeLink): Promise<ReviewCommentPosition[]>
  saveReviewDraft(id: number, patchSet: number, input: DraftCommentInput): Promise<ReviewComment>
  deleteReviewDraft(id: number, patchSet: number, draftId: string): Promise<void>
  deleteReviewComment(id: number, patchSet: number, commentId: string, reason: string): Promise<ReviewComment>
  applyReviewFix(id: number, patchSet: number, fixId: string): Promise<void>
  submitReview(link: ChangeLink, input: SubmitReviewInput): Promise<void>
  act(action: ChangeAction): Promise<void>
  suggestReviewers(id: number, q: string): Promise<SuggestedReviewerInfo[]>
  suggestAccounts(q: string): Promise<AccountInfo[]>
  /** Accounts for usernames or email addresses; keys with no account are left out. */
  lookupAccounts(keys: string[]): Promise<AccountInfo[]>
  changeUrl(link: ChangeLink): Promise<string>
  /** One change read from NoteDb, plus the signed-in account, for the Debug page. */
  inspectChange(id: number): Promise<ChangeInspection>
  /** The account the board is shown as instead of the signed-in one (Debug page), or null. */
  getPretend(): Promise<AccountInfo | null>
  /** Show the board as `key` sees it, read-only, or stop with null. Resolves with the account. */
  setPretend(key: string | null): Promise<AccountInfo | null>
}

const ACCOUNT_CACHE_MAX = 2000
const MAX_CONCURRENCY = 6
const MAX_REVIEWER_BATCH = 50
const MAX_SEQUENCE_BATCH = 100
const MAX_LOOKUP_KEYS = 200

function requireChangeId(id: unknown): number {
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) throw new Error('Invalid change id')
  return id
}

function requireNonEmptyString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) throw new Error(`Invalid ${label}`)
  return value
}

function requireStringBatch(values: unknown, label: string, max: number): string[] {
  if (!Array.isArray(values)) throw new Error(`Invalid ${label}`)
  if (values.length > max) throw new Error(`Too many ${label} (maximum ${max})`)
  return values.map(v => requireNonEmptyString(v, label))
}

function requireIdBatch(values: unknown, label: string, max: number): number[] {
  if (!Array.isArray(values)) throw new Error(`Invalid ${label}`)
  if (values.length > max) throw new Error(`Too many ${label} (maximum ${max})`)
  const unique: number[] = []
  const seen = new Set<number>()
  for (const v of values) {
    const id = requireChangeId(v)
    if (!seen.has(id)) {
      seen.add(id)
      unique.push(id)
    }
  }
  return unique
}

async function mapBounded<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let index = 0
  let firstError: unknown
  let hasError = false
  const worker = async () => {
    while (index < items.length) {
      const i = index++
      try {
        results[i] = await fn(items[i]!)
      } catch (e) {
        if (!hasError) {
          firstError = e
          hasError = true
        }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  if (hasError) throw firstError
  return results
}

/** Turn a failed /accounts/self call into something a user can act on. */
export function explainConnectionError(e: unknown): string {
  const err = e as GerritError
  const msg = err.message ?? String(e)
  if (!(err instanceof GerritError)) return msg
  switch (err.status) {
    case 404:
      return `${msg}\nThe server answered, but not at that path. Include the prefix Gerrit is mounted under, such as https://host/gerrit1. Pasting any change URL works too; the app trims it.`
    case 401:
    case 403:
      return `${msg}\nCheck the username and HTTP password (generated in Gerrit under Settings, HTTP Credentials). On LDAP-backed servers with gitBasicAuthPolicy=LDAP, use your LDAP password instead.`
    case 0:
      if (/ERR_CERT|ERR_SSL|CERT|certificate|SELF_SIGNED|UNABLE_TO_VERIFY/i.test(msg)) {
        return `${msg}\nThe operating system does not trust the server's TLS certificate. Install the CA in the system trust store and relaunch: macOS Keychain (System or login, marked Always Trust), the Windows certificate store, or on Linux the NSS database: certutil -d sql:$HOME/.pki/nssdb -A -t "C,," -n "Private CA" -i ca.crt`
      }
      return `${msg}\nCheck the host name, VPN, and proxy.`
    default:
      return msg
  }
}

export interface ServiceOptions {
  /** Optional caller-scoped expected connection generation (e.g. AsyncLocalStorage in Electron IPC). */
  getExpectedConnectionGeneration?: () => number | undefined
  /** Optional composite connection generation matching getExpectedConnectionGeneration. */
  getCurrentConnectionGeneration?: () => number
}

export function createService(store: SettingsStore, fetchImpl: FetchLike, options: ServiceOptions = {}): Service {
  // Who the board is shown as, when not the signed-in user: set on the Debug
  // page, kept for the life of the process only. Every client handed out
  // while it is set is read-only (see GerritClient.pretendAs).
  let pretend: AccountInfo | null = null
  let switchingPretend = false
  let activeActions = 0
  let actionsDrained: (() => void) | undefined

  // Session caches scoped to the active credential identity so redundant
  // GET /accounts/self and GET /accounts/{key}/detail round-trips are skipped.
  // An ephemeral per-process HMAC key ensures plaintext passwords are never
  // retained in long-lived heap memory as cache keys.
  const cacheHmacKey = randomBytes(32)
  let cacheGeneration = 0
  let selfCacheKey: string | null = null
  let selfCachePromise: Promise<AccountInfo> | null = null
  let accountCacheIdentity: string | null = null
  const accountCache = new Map<string, AccountInfo>()

  function clearSessionCaches(): void {
    cacheGeneration++
    selfCacheKey = null
    selfCachePromise = null
    accountCacheIdentity = null
    accountCache.clear()
    clearDeltaCache()
  }

  function identityFor(creds: Credentials): string {
    return `${creds.serverUrl}\0${creds.username}`
  }

  function credentialFingerprint(creds: Credentials): string {
    return createHmac('sha256', cacheHmacKey)
      .update(`${creds.serverUrl.length}:${creds.serverUrl}\0${creds.username.length}:${creds.username}\0${creds.password}`)
      .digest('hex')
  }

  function ensureAccountCache(identity: string): void {
    if (accountCacheIdentity === identity) return
    accountCacheIdentity = identity
    accountCache.clear()
  }

  function rememberAccounts(identity: string, accounts: Iterable<AccountInfo | undefined | null>, gen: number): void {
    if (gen !== cacheGeneration) return
    ensureAccountCache(identity)
    for (const account of accounts) {
      if (!account || !Number.isFinite(account._account_id) || account._account_id <= 0) continue
      if (accountCache.size >= ACCOUNT_CACHE_MAX) accountCache.clear()
      accountCache.set(String(account._account_id), account)
      for (const key of accountKeys(account)) accountCache.set(key, account)
    }
  }

  function rememberChangeAccounts(identity: string, changes: ChangeInfo[], gen: number): void {
    if (gen !== cacheGeneration) return
    const accounts: AccountInfo[] = []
    for (const c of changes) {
      accounts.push(c.owner)
      if (c.reviewers?.REVIEWER) accounts.push(...c.reviewers.REVIEWER)
      if (c.reviewers?.CC) accounts.push(...c.reviewers.CC)
    }
    rememberAccounts(identity, accounts, gen)
  }

  function cachedAccount(identity: string, ref: string): AccountInfo | null {
    if (accountCacheIdentity !== identity) return null
    const trimmed = ref.trim()
    return accountCache.get(trimmed) ?? accountCache.get(accountKey(trimmed)) ?? null
  }

  async function resolveAccount(g: GerritClient, identity: string, ref: string, gen: number): Promise<AccountInfo> {
    const hit = cachedAccount(identity, ref)
    if (hit) return hit
    const account = await g.account(ref)
    rememberAccounts(identity, [account], gen)
    return account
  }

  async function usernameFor(g: GerritClient, identity: string, key: string, gen: number): Promise<string> {
    try {
      return preferredKey(await resolveAccount(g, identity, key, gen)) ?? key
    } catch (e) {
      if ((e as GerritError).status === 404) return key
      throw e
    }
  }

  const currentConnGen = (): number => options.getCurrentConnectionGeneration?.() ?? store.getConnectionGeneration?.() ?? 0

  /** A client as the signed-in user, whatever the Debug page says. */
  async function realClient(opts: { useSelfCache?: boolean } = {}): Promise<{ client: GerritClient; credDigest: string; identity: string; gen: number; connGen: number }> {
    const gen = cacheGeneration
    const startConnGen = options.getExpectedConnectionGeneration?.() ?? currentConnGen()
    const creds = await store.getCredentials()
    const endConnGen = currentConnGen()
    if (endConnGen !== startConnGen || gen !== cacheGeneration) {
      throw new Error('Connection changed. The old request was discarded.')
    }
    if (!creds) throw new Error('Gerrit server and credentials are not configured')
    const g = new GerritClient(creds.serverUrl, creds.username, creds.password, fetchImpl)
    const identity = identityFor(creds)
    const credDigest = credentialFingerprint(creds)
    if (opts.useSelfCache !== false) {
      g.selfLoader = () => {
        if (gen === cacheGeneration && selfCacheKey === credDigest && selfCachePromise) return selfCachePromise
        const raw = new GerritClient(creds.serverUrl, creds.username, creds.password, fetchImpl)
        const pending = raw.self().then(
          (account) => {
            rememberAccounts(identity, [account], gen)
            return account
          },
          (error) => {
            if (selfCachePromise === pending) {
              selfCacheKey = null
              selfCachePromise = null
            }
            throw error
          },
        )
        if (gen === cacheGeneration) {
          selfCacheKey = credDigest
          selfCachePromise = pending
        }
        return pending
      }
    }
    return { client: g, credDigest, identity, gen, connGen: endConnGen }
  }

  async function clientWithIdentity(): Promise<{ client: GerritClient; identity: string; gen: number }> {
    const { client: g, identity, gen } = await realClient()
    g.pretendAs = pretend
    return { client: g, identity, gen }
  }

  async function client(): Promise<GerritClient> {
    return (await clientWithIdentity()).client
  }

  async function withWrite<T>(run: () => Promise<T>): Promise<T> {
    if (pretend) throw new Error(`Nothing was changed: the board is shown as ${pretend.name ?? pretend.username ?? pretend._account_id} and read-only. Stop pretending in Settings › Debug first.`)
    if (switchingPretend) throw new Error('Nothing was changed: waiting for outstanding actions before switching the board. Try again when the switch finishes.')
    // Register before the first await, including time spent obtaining credentials.
    activeActions++
    try {
      return await run()
    } finally {
      activeActions--
      if (activeActions === 0) {
        actionsDrained?.()
        actionsDrained = undefined
      }
    }
  }

  return {
    getSettings: () => store.getStatus(),
    saveSettings: async (input) => {
      const before = pretend ? await store.getStatus().catch(() => null) : null
      const beforeConnGen = store.getConnectionGeneration?.()
      await store.save(input)
      if (pretend) {
        const afterConnGen = store.getConnectionGeneration?.()
        if (beforeConnGen !== undefined && afterConnGen !== undefined) {
          if (beforeConnGen !== afterConnGen) pretend = null
        } else {
          let normalizedUrl = input.serverUrl.trim()
          try { normalizedUrl = normalizeServerUrl(input.serverUrl, allowLocalTestHttp()) } catch { /* keep raw */ }
          if (!before || before.serverUrl !== normalizedUrl || before.username !== input.username.trim()) {
            pretend = null
          }
        }
      }
      clearSessionCaches()
    },
    patchSettings: async (input) => {
      const before = pretend ? await store.getStatus().catch(() => null) : null
      const beforeConnGen = store.getConnectionGeneration?.()
      const saved = store.patch
        ? await store.patch(input)
        : (await store.save({ ...await store.getStatus(), ...input }), await store.getStatus())
      if (pretend) {
        const afterConnGen = store.getConnectionGeneration?.()
        if (beforeConnGen !== undefined && afterConnGen !== undefined) {
          if (beforeConnGen !== afterConnGen) pretend = null
        } else if (!before || before.serverUrl !== saved.serverUrl || before.username !== saved.username) {
          pretend = null
        }
      }
      if ('serverUrl' in input || 'username' in input || 'password' in input) clearSessionCaches()
      return saved
    },

    async testConnection() {
      const { client: g, credDigest, identity, gen } = await realClient({ useSelfCache: false })
      try {
        const account = await g.self()
        if (gen === cacheGeneration) {
          selfCacheKey = credDigest
          selfCachePromise = Promise.resolve(account)
          rememberAccounts(identity, [account], gen)
        }
        return account
      } catch (e) {
        if (gen === cacheGeneration) {
          selfCacheKey = null
          selfCachePromise = null
        }
        throw new Error(explainConnectionError(e))
      }
    },

    async fetchDashboard() {
      const [{ client: g, identity, gen }, status] = await Promise.all([clientWithIdentity(), store.getStatus()])
      const data = await fetchDashboard(g, status.projects, teamMembers(status))
      if (!g.pretendAs) rememberAccounts(identity, [data.self], gen)
      rememberChangeAccounts(identity, [...data.open, ...data.merged], gen)
      return data
    },

    async fetchChange(id) {
      const { client: g, identity, gen } = await clientWithIdentity()
      const c = await fetchChange(g, id)
      rememberChangeAccounts(identity, [c], gen)
      return c
    },

    reviewBlame: async (link, path) => (await client()).blame(link, path),
    previewReviewFix: async (id, patchSet, fix) => (await client()).previewFix(id, patchSet, fix),
    applyProvidedReviewFix: (id, patchSet, fix) => withWrite(async () => (await client()).applyProvidedFix(id, patchSet, fix)),
    reviewFiles: async (link) => (await client()).files(link.id, link.patchSet!, link.basePatchSet),
    reviewDiff: async (link, path, whitespace) => (await client()).diff(link, path, whitespace),
    reviewPatchSets: async (id) => Object.values((await (await client()).change(id)).revisions ?? {}).map((r) => r._number).sort((a, b) => a - b),
    reviewReviewedFiles: async (link) => (await client()).reviewedFiles(link),
    setReviewFileReviewed: (link, path, reviewed) => withWrite(async () => (await client()).setFileReviewed(link, path, reviewed)),

    async reviewCommentPositions(link) {
      if (!Number.isInteger(link.patchSet) || link.patchSet! < 1) throw new Error('A patch set is required for comment mapping')
      const g = await client()
      const revisions = [...new Set([link.patchSet!, ...(link.basePatchSet ? [link.basePatchSet] : [])])]
      const results = await Promise.all(revisions.map(async patchSet => {
        const maps = await Promise.all([g.portedComments(link.id, patchSet), pretend ? Promise.resolve({}) : g.portedComments(link.id, patchSet, true)])
        return maps.flatMap(map => Object.entries(map).flatMap(([path, list]) => list.map(c => ({ id: c.id, anchor: { patchSet, path, side: c.side ?? 'REVISION', parent: c.parent, line: c.line, range: c.range } }))))
      }))
      return results.flat()
    },
    async reviewDiscussion(id) {
      const g = await client()
      const [comments, drafts, self, change, capabilities] = await Promise.all([
        g.comments(id), pretend ? Promise.resolve({}) : g.comments(id, true), g.self(), g.change(id),
        pretend ? Promise.resolve({}) : g.capabilities().catch((e: GerritError) => { if (e.status === 403 || e.status === 404) return {}; throw e }),
      ])
      const flatten = (map: Record<string, ReviewComment[]>) => Object.entries(map).flatMap(([path, list]) => list.map((c) => ({ ...c, path })))
      return { comments: flatten(comments), drafts: flatten(drafts), self, updated: change.updated, reviewers: change.reviewers, attention: change.attention_set, owner: change.owner,
        permittedLabels: pretend ? {} : change.permitted_labels ?? {}, labels: change.labels ?? {},
        latestPatchSet: Math.max(0, ...Object.values(change.revisions ?? {}).map((r) => r._number)),
        readOnly: Boolean(pretend), canDeletePublished: Boolean((capabilities as Record<string, boolean>).administrateServer),
      }
    },
    saveReviewDraft: (id, patchSet, input) => withWrite(async () => (await client()).saveDraft(id, patchSet, input)),
    deleteReviewDraft: (id, patchSet, draftId) => withWrite(async () => (await client()).deleteDraft(id, patchSet, draftId)),
    deleteReviewComment: (id, patchSet, commentId, reason) => withWrite(async () => (await client()).deleteComment(id, patchSet, commentId, reason)),
    applyReviewFix: (id, patchSet, fixId) => withWrite(async () => (await client()).applyFix(id, patchSet, fixId)),
    submitReview: (link, input) => withWrite(async () => (await client()).submitReview(link, input)),

    async act(action) {
      return withWrite(async () => {
        const { client: g, identity, gen } = await clientWithIdentity()
        switch (action.type) {
          case 'requestReview':
            // A ready-to-merge tag (and the merger named with it) from an earlier
            // patch set has no meaning once the author restarts the review, so
            // it goes with the request.
            if (action.clearTags?.length) await g.setHashtags(action.id, undefined, action.clearTags)
            // The patch set joins the ones asked before, so the rounds stay on record.
            // The kind goes with the request: an in-person one records its patch set, a pass-around one drops any earlier record.
            await g.setCustomKeyedValues(
              action.id,
              { [REVIEW_REQUESTED_KEY]: requestedPatchSetsValue(action.history, action.patchSet), ...(action.inPerson ? { [IN_PERSON_REVIEW_KEY]: String(action.patchSet) } : {}) },
              [...(action.inPerson ? [] : [IN_PERSON_REVIEW_KEY]), ...(action.clearTags?.length ? [READY_TO_MERGE_KEY] : [])],
            )
            return
          case 'setReviewKind':
            // The round stays as it is; only the kind of the open request changes.
            await g.setCustomKeyedValues(action.id, action.inPerson ? { [IN_PERSON_REVIEW_KEY]: String(action.patchSet) } : {}, action.inPerson ? [] : [IN_PERSON_REVIEW_KEY])
            return
          case 'requestMerge': {
            // The state tag and the addressee go in one request; a previous
            // merger tag leaves in the same one, so exactly one person is named.
            const tag = mergerTag(await usernameFor(g, identity, action.merger, gen))
            const remove = (action.replace ?? []).filter((t) => t !== tag)
            await g.setHashtags(action.id, [READY_TO_MERGE_TAG, tag], remove)
            // The patch set the tag is for. Only the owner can write it, which
            // is who asks; the clears leave it behind, since the tag gates it.
            await g.setCustomKeyedValues(action.id, { [READY_TO_MERGE_KEY]: String(action.patchSet) })
            return
          }
          case 'withdrawReview': {
            // The latest round comes off the list; earlier ones stay on record.
            // The kind marker is for the open request only, so it goes too.
            const keep = action.history.slice(0, -1)
            await g.setCustomKeyedValues(action.id, keep.length > 0 ? { [REVIEW_REQUESTED_KEY]: keep.join(',') } : {}, [...(keep.length > 0 ? [] : [REVIEW_REQUESTED_KEY]), IN_PERSON_REVIEW_KEY])
            return
          }
          case 'setWip':
            await (action.wip ? g.setWip(action.id) : g.setReady(action.id))
            return
          case 'setPrivate':
            await g.setPrivate(action.id, action.private)
            if (action.private) await g.setHashtags(action.id, [], [SEQUENCE_TAG])
            return
          case 'abandon':
            if (action.message !== undefined && typeof action.message !== 'string') throw new Error('Invalid abandon message')
            await g.abandon(requireChangeId(action.id), action.message)
            return
          case 'hashtag':
            if (action.add?.includes(SEQUENCE_TAG) && (await g.change(action.id)).is_private) {
              throw new Error('Private changes cannot be added to a sequence. Make the change public first.')
            }
            await g.setHashtags(action.id, action.add, action.remove)
            return
          case 'setSequence': {
            requireChangeId(action.id)
            const add = requireIdBatch(action.add, 'sequence additions', MAX_SEQUENCE_BATCH)
            const remove = requireIdBatch(action.remove, 'sequence removals', MAX_SEQUENCE_BATCH)
            if (add.length + remove.length > MAX_SEQUENCE_BATCH) {
              throw new Error(`Too many sequence changes (maximum ${MAX_SEQUENCE_BATCH})`)
            }
            const addSet = new Set(add)
            if (remove.some(n => addSet.has(n))) {
              throw new Error('Sequence additions and removals cannot overlap.')
            }
            // Check all additions before the first write to avoid a partial sequence.
            const members = await mapBounded(add, MAX_CONCURRENCY, n => g.change(n))
            if (members.some(c => c.is_private)) {
              throw new Error('Private changes cannot be added to a sequence. Make the changes public first.')
            }
            // Each target is a distinct change, so tag writes can proceed with bounded concurrency.
            const writes: Array<() => Promise<unknown>> = [
              ...add.map((n) => () => g.setHashtags(n, [SEQUENCE_TAG])),
              ...remove.map((n) => () => g.setHashtags(n, [], [SEQUENCE_TAG])),
            ]
            await mapBounded(writes, MAX_CONCURRENCY, async (run) => { await run() })
            return
          }
          case 'addReviewer':
            await g.addReviewer(action.id, requireNonEmptyString(action.reviewer, 'reviewer'))
            return
          case 'addReviewers': {
            const id = requireChangeId(action.id)
            const reviewers = requireStringBatch(action.reviewers, 'reviewers', MAX_REVIEWER_BATCH)
            for (const reviewer of reviewers) {
              await g.addReviewer(id, reviewer)
            }
            return
          }
          case 'removeReviewer':
            await g.removeReviewer(action.id, action.accountId)
            return
          case 'addPrimaryReviewer': {
            // The tag names a person, so the input has to be one account. The
            // lookup also turns whatever was typed into the username (or the
            // email of an account without one), which is what the tag stores.
            const reviewer = requireNonEmptyString(action.reviewer, 'reviewer')
            let account: AccountInfo
            try {
              account = await resolveAccount(g, identity, reviewer, gen)
            } catch (e) {
              if ((e as GerritError).status === 404) throw new Error(`No account matches "${reviewer}". A primary reviewer is one person; groups cannot be tagged.`)
              throw e
            }
            const key = preferredKey(account)
            if (!key) throw new Error(`${account.name ?? reviewer} has neither a username nor an email address, so there is nothing to tag.`)
            // Adding an existing reviewer is a no-op in Gerrit, so no check first.
            await g.addReviewer(action.id, String(account._account_id))
            await g.setHashtags(action.id, [reviewerTag(key)])
            return
          }
          case 'addPrimaryReviewers': {
            const id = requireChangeId(action.id)
            const reviewers = requireStringBatch(action.reviewers, 'reviewers', MAX_REVIEWER_BATCH)
            const skipAdd = action.skipAdd === undefined ? [] : requireStringBatch(action.skipAdd, 'skipAdd', MAX_REVIEWER_BATCH)
            // Resolve and validate every account before mutating so a typo or
            // group fails cleanly without partial writes.
            const resolved = await mapBounded(reviewers, MAX_CONCURRENCY, async (reviewer) => {
              let account: AccountInfo
              try {
                account = await resolveAccount(g, identity, reviewer, gen)
              } catch (e) {
                if ((e as GerritError).status === 404) throw new Error(`No account matches "${reviewer}". A primary reviewer is one person; groups cannot be tagged.`)
                throw e
              }
              const key = preferredKey(account)
              if (!key) throw new Error(`${account.name ?? reviewer} has neither a username nor an email address, so there is nothing to tag.`)
              return { reviewer, account, key }
            })
            const skip = new Set(skipAdd.map(accountKey))
            const addedIds = new Set<number>()
            const tags: string[] = []
            for (const item of resolved) {
              const tag = reviewerTag(item.key)
              if (!tags.includes(tag)) tags.push(tag)
              const already = skip.has(accountKey(item.reviewer)) || skip.has(String(item.account._account_id)) || accountKeys(item.account).some(k => skip.has(k))
              if (already || addedIds.has(item.account._account_id)) continue
              addedIds.add(item.account._account_id)
              await g.addReviewer(id, String(item.account._account_id))
            }
            if (tags.length) await g.setHashtags(id, tags)
            return
          }
          case 'removePrimaryReviewer': {
            // The tag is what makes the person primary and anyone may edit it;
            // the reviewer row in Gerrit belongs to the owner, so that step may
            // be refused and the person then stays on the change as a plain
            // reviewer.
            await g.setHashtags(action.id, [], [reviewerTag(action.key)])
            if (action.accountId === undefined) return
            try {
              await g.removeReviewer(action.id, action.accountId)
            } catch (e) {
              if ((e as GerritError).status !== 403) throw e
            }
            return
          }
        }
      })
    },

    suggestReviewers: async (id, q) => {
      const { client: g, identity, gen } = await clientWithIdentity()
      const suggestions = await g.suggestReviewers(id, q)
      rememberAccounts(identity, suggestions.map(s => s.account), gen)
      return suggestions
    },
    suggestAccounts: async (q) => {
      const { client: g, identity, gen } = await clientWithIdentity()
      const accounts = await g.suggestAccounts(q)
      rememberAccounts(identity, accounts, gen)
      return accounts
    },
    lookupAccounts: async (keys) => {
      if (!Array.isArray(keys)) throw new Error('Invalid account keys')
      if (keys.length > MAX_LOOKUP_KEYS) throw new Error(`Too many account keys (maximum ${MAX_LOOKUP_KEYS})`)
      if (!keys.length) return []
      const { client: g, identity, gen } = await clientWithIdentity()
      const found: AccountInfo[] = []
      const seenIds = new Set<number>()
      const missing: string[] = []
      for (const key of keys) {
        if (typeof key !== 'string' || key.trim().length === 0) continue
        const hit = cachedAccount(identity, key)
        if (hit) {
          if (!seenIds.has(hit._account_id)) {
            seenIds.add(hit._account_id)
            found.push(hit)
          }
        } else {
          missing.push(key)
        }
      }
      if (missing.length) {
        const fetched = await g.accountsByKey(missing)
        rememberAccounts(identity, fetched, gen)
        for (const account of fetched) {
          if (!seenIds.has(account._account_id)) {
            seenIds.add(account._account_id)
            found.push(account)
          }
        }
      }
      return found
    },
    changeUrl: async (link) => (await client()).changeUrl(link),
    async inspectChange(id) {
      const { client: g, identity, gen } = await clientWithIdentity()
      const [self, change] = await Promise.all([g.self(), g.change(id)])
      if (!g.pretendAs) rememberAccounts(identity, [self], gen)
      rememberChangeAccounts(identity, [change], gen)
      return { self, change }
    },

    getPretend: async () => pretend,
    async setPretend(key) {
      if (switchingPretend) throw new Error('The board is already switching. Wait for the switch to finish.')
      // Close admission before waiting, so new actions cannot prolong the wait
      // or retain a writable client across the mode change.
      switchingPretend = true
      try {
        if (activeActions > 0) await new Promise<void>((resolve) => { actionsDrained = resolve })
        if (key === null || key.trim() === '') {
          pretend = null
          return null
        }
        const { client: g, identity, gen, connGen } = await realClient()
        let resolved: AccountInfo
        try {
          resolved = await resolveAccount(g, identity, key.trim(), gen)
        } catch (e) {
          if ((e as GerritError).status === 404) throw new Error(`No account matches "${key}". Enter a username, an email address or an account id.`)
          throw e
        }
        if (gen !== cacheGeneration || currentConnGen() !== connGen) {
          throw new Error('Connection changed while switching the board. Try again.')
        }
        pretend = resolved
        return pretend
      } finally {
        switchingPretend = false
      }
    },
  }
}
