import type { ReviewBlame, FixSuggestion, AccountInfo, ChangeInfo, ChangeLink, ReviewDiff, ReviewDiffChunk, FileInfo, SuggestedReviewerInfo, ReviewComment, DraftCommentInput, SubmitReviewInput } from '../shared/types.ts'
import { whitespaceOptions, type ReviewWhitespace } from '../shared/review-preferences.ts'
import { changePath, validateServerUrl } from '../shared/url.ts'
import { allowLocalTestHttp } from './transport-policy.ts'

const XSSI_PREFIX = ")]}'"
// Gerrit copies older reviewed flags when a patch set has no review rows.
// This reserved pseudo-path keeps an explicit empty state without marking a file.
const UNREVIEWED_MARKER = '/GERRIT_GUI_UNREVIEWED'
const SAFE_ACCOUNT_KEY = /^[\p{L}\p{N}._%+@-]+$/u
const REQUEST_TIMEOUT_MS = 30_000
const MAX_RESPONSE_BYTES = 50 * 1024 * 1024
const VALID_WHITESPACE = new Set<string>(whitespaceOptions.map(([mode]) => mode))

async function readBoundedText(res: Response, maxBytes: number): Promise<string> {
  const contentLength = Number(res.headers?.get?.('content-length'))
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new Error(`response exceeds ${maxBytes} bytes`)
  }
  if (!res.body || typeof res.body.getReader !== 'function') {
    const text = await res.text()
    if (Buffer.byteLength(text, 'utf8') > maxBytes) throw new Error(`response exceeds ${maxBytes} bytes`)
    return text
  }
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined)
        throw new Error(`response exceeds ${maxBytes} bytes`)
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks, total).toString('utf8')
}

function requireChangeId(id: number): number {
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 0) throw new Error('Invalid change id')
  return id
}

function requirePositiveInt(value: number, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw new Error(`Invalid ${label}`)
  return value
}

function requireEncodedId(value: string, label: string): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value === '.' ||
    value === '..' ||
    value.includes('..') ||
    /[/\\?#\s\x00-\x1f\x7f]/.test(value) ||
    /%(?:5c|2e|3f|23|25|00)/i.test(value)
  ) {
    throw new Error(`Invalid ${label}`)
  }
  return value
}

function encodePathSegment(value: string, label: string): string {
  if (typeof value !== 'string' || value.length === 0 || value === '.' || value === '..') {
    throw new Error(`Invalid ${label}`)
  }
  return encodeURIComponent(value)
}

function isWholeFileSkip(content: ReviewDiffChunk[]): boolean {
  return content.length > 0 && content.every((c) => typeof c.skip === 'number' && c.skip > 0 && !c.ab && !c.a && !c.b)
}

function normalizeWhitespace(line: string, whitespace: Exclude<ReviewWhitespace, 'IGNORE_NONE'>): string {
  switch (whitespace) {
    case 'IGNORE_TRAILING':
      return line.replace(/[ \t\r]+$/, '')
    case 'IGNORE_LEADING_AND_TRAILING':
      return line.replace(/^[ \t\r]+|[ \t\r]+$/g, '').replace(/[ \t\r]+/g, ' ')
    case 'IGNORE_ALL':
      return line.replace(/[ \t\r]+/g, '')
  }
}

function linesEqualForWhitespace(a: string[], b: string[], whitespace: Exclude<ReviewWhitespace, 'IGNORE_NONE'>): boolean {
  return a.length === b.length && a.every((line, index) => normalizeWhitespace(line, whitespace) === normalizeWhitespace(b[index]!, whitespace))
}

function toCommonChunks(orig: string[], mod: string[]): ReviewDiffChunk[] {
  const chunks: ReviewDiffChunk[] = []
  for (let i = 0; i < orig.length; i++) {
    const aLine = orig[i]!
    const bLine = mod[i]!
    const last = chunks.at(-1)
    if (aLine === bLine) {
      if (last?.ab) last.ab.push(aLine)
      else chunks.push({ ab: [aLine] })
    } else if (last?.common && last.a && last.b) {
      last.a.push(aLine)
      last.b.push(bLine)
    } else {
      chunks.push({ common: true, a: [aLine], b: [bLine] })
    }
  }
  return chunks
}

/**
 * Gerrit's DiffContentCalculator omits all lines (`content: [{ skip: N }]`) whenever
 * edits are empty and the two sides are distinct Text objects (e.g. whitespace-only
 * changes under a whitespace-ignore policy, or rebased files whose only non-rebase
 * changes disappear under that policy). Recover full file text from IGNORE_NONE and
 * mark whitespace-equivalent spans as common chunks without altering line alignment.
 */
function applyWhitespaceToExactDiff(exact: ReviewDiff, whitespace: Exclude<ReviewWhitespace, 'IGNORE_NONE'>): ReviewDiff {
  const result: ReviewDiffChunk[] = []
  let span: ReviewDiffChunk[] = []

  const flushSpan = () => {
    if (!span.length) return
    const orig: string[] = []
    const mod: string[] = []
    for (const chunk of span) {
      for (const line of chunk.ab ?? chunk.a ?? []) orig.push(line)
      for (const line of chunk.ab ?? chunk.b ?? []) mod.push(line)
    }
    if (linesEqualForWhitespace(orig, mod, whitespace)) {
      for (const item of toCommonChunks(orig, mod)) result.push(item)
    } else {
      for (const chunk of span) {
        if (!chunk.ab && chunk.a && chunk.b && linesEqualForWhitespace(chunk.a, chunk.b, whitespace)) {
          for (const item of toCommonChunks(chunk.a, chunk.b)) result.push(item)
        } else {
          result.push(chunk)
        }
      }
    }
    span = []
  }

  for (const chunk of exact.content) {
    const rebaseBoundary = Boolean(
      chunk.due_to_rebase
      && !chunk.ab
      && !(chunk.a && chunk.b && linesEqualForWhitespace(chunk.a, chunk.b, whitespace)),
    )
    if (rebaseBoundary) {
      flushSpan()
      result.push(chunk)
    } else {
      span.push(chunk)
    }
  }
  flushSpan()
  return { ...exact, content: result }
}

export class GerritError extends Error {
  status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>

export interface MergeableInfo {
  mergeable: boolean
}

/**
 * What the board needs on every change: labels, accounts, the current
 * revision and its commit message, hashtags, keyed values and messages.
 * ALL_REVISIONS adds the SHA of every patch set, so a change built on an
 * older patch set of another is still linked to it.
 */
const CHANGE_OPTIONS = ['DETAILED_LABELS', 'DETAILED_ACCOUNTS', 'CURRENT_REVISION', 'CURRENT_COMMIT', 'ALL_REVISIONS', 'SUBMITTABLE', 'SUBMIT_REQUIREMENTS', 'CURRENT_ACTIONS', 'CUSTOM_KEYED_VALUES', 'MESSAGES']

/**
 * Minimal Gerrit REST client using HTTP-password basic auth on /a/ endpoints.
 *
 * Takes a fetch implementation so the Electron app can pass `net.fetch`
 * (Chromium's stack: OS certificate store, system proxy) while tests use
 * Node's global fetch.
 */
export class GerritClient {
  private readonly base: string
  private readonly auth: string
  private readonly fetchImpl: FetchLike
  /**
   * Set, the client answers `self()` with this account and refuses every
   * request that is not a GET, so the board can be looked at as that person
   * sees it without anything being written in their name or the user's own.
   * The requests still go out with the user's credentials: what the server
   * lets the user see or do (private changes, +2 rights) is unchanged.
   */
  pretendAs: AccountInfo | null = null
  /** Optional session-scoped self loader supplied by Service to avoid redundant GET /accounts/self calls. */
  selfLoader?: () => Promise<AccountInfo>

  constructor(serverUrl: string, username: string, password: string, fetchImpl: FetchLike = (u, i) => fetch(u, i)) {
    // Validate before creating the Authorization header, including credentials
    // from old settings, environment overrides, and direct client callers.
    this.base = validateServerUrl(serverUrl, allowLocalTestHttp()).href.replace(/\/+$/, '')
    this.auth = 'Basic ' + Buffer.from(`${username}:${password}`).toString('base64')
    this.fetchImpl = fetchImpl
  }

  /** Normalized server base URL, for scoping per-server caches. */
  get serverKey(): string {
    return this.base
  }

  private async req<T>(method: string, path: string, body?: unknown, query?: URLSearchParams): Promise<T> {
    // This POST computes a diff and does not create or modify a change edit.
    const fixPreview = method === 'POST' && /^\/changes\/\d+\/revisions\/\d+\/fix:preview$/.test(path)
    if (this.pretendAs && method !== 'GET' && !fixPreview) throw new GerritError(`${method} ${path} refused: the board is read-only while shown as ${this.pretendAs.username ?? this.pretendAs._account_id}`, 0)
    const url = `${this.base}/a${path}${query ? '?' + query.toString() : ''}`
    let res: Response
    try {
      res = await this.fetchImpl(url, {
        method,
        // Do not send credentials through redirects, including TLS downgrades.
        redirect: 'error',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        headers: {
          Authorization: this.auth,
          Accept: 'application/json',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      })
    } catch (e) {
      // Node's fetch hides the useful part (DNS, TLS, refused) in `cause`;
      // Electron's net.fetch puts a net::ERR_* code in the message itself.
      const cause = (e as { cause?: { code?: string; message?: string } }).cause
      const detail = [cause?.code, cause?.message ?? (e as Error).message].filter(Boolean).join(' ')
      throw new GerritError(`Cannot reach ${url}: ${detail}`, 0)
    }
    let text: string
    try {
      text = await readBoundedText(res, MAX_RESPONSE_BYTES)
    } catch (e) {
      throw new GerritError(`${method} ${path}: ${(e as Error).message}`, res.status)
    }
    if (!res.ok) {
      throw new GerritError(`${method} ${path}: ${res.status} ${text.trim() || res.statusText}`, res.status)
    }
    if (res.status === 204 || text.length === 0) return undefined as T
    const json = text.startsWith(XSSI_PREFIX) ? text.slice(XSSI_PREFIX.length) : text
    return JSON.parse(json) as T
  }

  self(): Promise<AccountInfo> {
    if (this.pretendAs) return Promise.resolve(this.pretendAs)
    return this.selfLoader ? this.selfLoader() : this.req('GET', '/accounts/self')
  }

  /** What the search queries call the signed-in user: `self`, or the account id of the person the board is shown as. */
  selfRef(): string {
    return this.pretendAs ? String(this.pretendAs._account_id) : 'self'
  }

  /** Runs several searches in one request; returns one array per query. */
  async queryChanges(queries: string[], limit = 300): Promise<ChangeInfo[][]> {
    const q = new URLSearchParams()
    for (const s of queries) q.append('q', s)
    q.set('n', String(limit))
    for (const o of CHANGE_OPTIONS) q.append('o', o)
    const result = await this.req<ChangeInfo[] | ChangeInfo[][]>('GET', '/changes/', undefined, q)
    // Gerrit returns a flat array for a single q= and an array of arrays for several.
    return queries.length === 1 ? [result as ChangeInfo[]] : (result as ChangeInfo[][])
  }

  /**
   * One change with the same fields as a search result, read from NoteDb
   * rather than the index, so a write made a moment ago is already in it.
   */
  change(id: number): Promise<ChangeInfo> {
    const q = new URLSearchParams()
    for (const o of CHANGE_OPTIONS) q.append('o', o)
    return this.req('GET', `/changes/${requireChangeId(id)}/detail`, undefined, q)
  }

  /** Check one revision against the destination branch. This is not submit approval. */
  mergeability(id: number, revision: string): Promise<MergeableInfo> {
    return this.req('GET', `/changes/${requireChangeId(id)}/revisions/${encodePathSegment(revision, 'revision')}/mergeable`)
  }

  /**
   * The files patch set `patchSet` changed against patch set `base`, with
   * their line counts. Both are patch set numbers; Gerrit takes them as
   * revision ids. Keys starting with "/" are the commit message and merge list.
   */
  files(id: number, patchSet: number, base?: number): Promise<Record<string, FileInfo>> {
    const params: Record<string, string> = base === undefined ? {} : { base: String(requirePositiveInt(base, 'base patch set')) }
    return this.req('GET', `/changes/${requireChangeId(id)}/revisions/${requirePositiveInt(patchSet, 'patch set')}/files`, undefined, new URLSearchParams(params))
  }

  private async fetchRawDiff(id: number, patchSet: number, basePatchSet: number | undefined, path: string, whitespace: ReviewWhitespace): Promise<ReviewDiff> {
    const query = new URLSearchParams({ context: 'ALL', intraline: 'true', whitespace })
    if (basePatchSet !== undefined) query.set('base', String(basePatchSet))
    return this.req<ReviewDiff>('GET', `/changes/${id}/revisions/${patchSet}/files/${encodePathSegment(path, 'file path')}/diff`, undefined, query)
  }

  private async fetchFileContent(id: number, patchSet: number, path: string): Promise<Buffer | null> {
    let encoded: string
    try {
      encoded = encodePathSegment(path, 'file path')
    } catch {
      return null
    }
    const url = `${this.base}/a/changes/${id}/revisions/${patchSet}/files/${encoded}/content`
    try {
      const res = await this.fetchImpl(url, {
        method: 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        headers: { Authorization: this.auth },
      })
      if (!res.ok) return null
      const text = await readBoundedText(res, MAX_RESPONSE_BYTES)
      const cleaned = text.replace(/\s+/g, '')
      if (cleaned.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned)) return null
      return Buffer.from(cleaned, 'base64')
    } catch {
      return null
    }
  }

  private async tryIdenticalRevisionContent(id: number, basePatchSet: number, patchSet: number, path: string, diff: ReviewDiff): Promise<ReviewDiff | null> {
    if (path.startsWith('/')) return null
    const expectedLines = diff.meta_a?.lines
    if (typeof expectedLines !== 'number' || expectedLines !== diff.meta_b?.lines) return null
    const skippedLines = diff.content.reduce((sum, chunk) => sum + (chunk.skip ?? 0), 0)
    if (skippedLines !== expectedLines) return null
    const [bufA, bufB] = await Promise.all([
      this.fetchFileContent(id, basePatchSet, diff.meta_a?.name || path),
      this.fetchFileContent(id, patchSet, diff.meta_b?.name || path),
    ])
    if (!bufA || !bufB || !bufA.equals(bufB) || bufA.includes(0)) return null
    const text = bufA.toString('utf8')
    const lines = text.length === 0 ? [] : text.split('\n')
    if (lines.length !== expectedLines) return null
    return { ...diff, content: lines.length ? [{ ab: lines }] : [] }
  }

  /** Full context means both sides are complete, including every unchanged line. */
  async diff(link: ChangeLink, path: string, whitespace: ReviewWhitespace = 'IGNORE_NONE'): Promise<ReviewDiff> {
    const id = requireChangeId(link.id)
    if (!Number.isInteger(link.patchSet) || link.patchSet! < 1) throw new Error('A patch set is required for local review')
    if (!VALID_WHITESPACE.has(whitespace)) throw new Error(`Invalid whitespace policy: ${String(whitespace)}`)
    const basePatchSet = link.basePatchSet !== undefined ? requirePositiveInt(link.basePatchSet, 'base patch set') : undefined
    let diff = await this.fetchRawDiff(id, link.patchSet!, basePatchSet, path, whitespace)
    if (diff.binary) throw new Error('Binary files cannot be displayed in local review. Open this change in Gerrit.')
    if (!Array.isArray(diff.content)) throw new Error('Gerrit did not return the full file. Open this change in Gerrit.')
    if (diff.content.some((c) => c.skip)) {
      if (isWholeFileSkip(diff.content)) {
        if (whitespace !== 'IGNORE_NONE') {
          const exact = await this.fetchRawDiff(id, link.patchSet!, basePatchSet, path, 'IGNORE_NONE')
          if (exact.binary) throw new Error('Binary files cannot be displayed in local review. Open this change in Gerrit.')
          if (Array.isArray(exact.content) && !exact.content.some((c) => c.skip)) {
            return applyWhitespaceToExactDiff(exact, whitespace)
          }
          if (Array.isArray(exact.content) && isWholeFileSkip(exact.content)) diff = exact
          else throw new Error('Gerrit did not return the full file. Open this change in Gerrit.')
        }
        if (basePatchSet !== undefined) {
          const identical = await this.tryIdenticalRevisionContent(id, basePatchSet, link.patchSet!, path, diff)
          if (identical) return identical
        }
      }
      throw new Error('Gerrit did not return the full file. Open this change in Gerrit.')
    }
    return diff
  }

  async reviewedFiles(link: ChangeLink): Promise<string[]> {
    const paths = await this.req<string[]>('GET', `/changes/${requireChangeId(link.id)}/revisions/${requirePositiveInt(link.patchSet!, 'patch set')}/files`, undefined, new URLSearchParams({ reviewed: '' }))
    return paths.filter(path => path !== UNREVIEWED_MARKER)
  }

  async setFileReviewed(link: ChangeLink, path: string, reviewed: boolean): Promise<void> {
    const files = `/changes/${requireChangeId(link.id)}/revisions/${requirePositiveInt(link.patchSet!, 'patch set')}/files`
    const segment = encodePathSegment(path, 'file path')
    // Save before deleting so another window cannot trigger inheritance in between.
    if (!reviewed) await this.req('PUT', `${files}/${encodeURIComponent(UNREVIEWED_MARKER)}/reviewed`)
    await this.req(reviewed ? 'PUT' : 'DELETE', `${files}/${segment}/reviewed`)
  }

  blame(link: ChangeLink, path: string): Promise<ReviewBlame[]> {
    return this.req('GET', `/changes/${requireChangeId(link.id)}/revisions/${requirePositiveInt(link.patchSet!, 'patch set')}/files/${encodePathSegment(path, 'file path')}/blame`)
  }
  previewFix(id: number, patchSet: number, fix: FixSuggestion): Promise<Record<string, ReviewDiff>> {
    const changeId = requireChangeId(id)
    const ps = requirePositiveInt(patchSet, 'patch set')
    return fix.fix_id ? this.req('GET', `/changes/${changeId}/revisions/${ps}/fixes/${encodePathSegment(fix.fix_id, 'fix id')}/preview`)
      : this.req('POST', `/changes/${changeId}/revisions/${ps}/fix:preview`, { fix_replacement_infos: fix.replacements })
  }
  async applyProvidedFix(id: number, patchSet: number, fix: FixSuggestion): Promise<void> {
    await this.req('POST', `/changes/${requireChangeId(id)}/revisions/current/fix:apply`, { originalPatchsetForFix: requirePositiveInt(patchSet, 'patch set'), fix_replacement_infos: fix.replacements })
  }
  comments(id: number, drafts = false): Promise<Record<string, ReviewComment[]>> {
    return this.req('GET', `/changes/${requireChangeId(id)}/${drafts ? 'drafts' : 'comments'}`, undefined, new URLSearchParams({ 'enable-context': 'true', 'context-padding': '2' }))
  }
  portedComments(id: number, patchSet: number, drafts = false): Promise<Record<string, ReviewComment[]>> {
    return this.req('GET', `/changes/${requireChangeId(id)}/revisions/${requirePositiveInt(patchSet, 'patch set')}/${drafts ? 'ported_drafts' : 'ported_comments'}`)
  }
  capabilities(): Promise<Record<string, boolean>> { return this.req('GET', '/accounts/self/capabilities') }
  async saveDraft(id: number, patchSet: number, input: DraftCommentInput): Promise<ReviewComment> {
    const changeId = requireChangeId(id)
    const ps = requirePositiveInt(patchSet, 'patch set')
    const { id: draftId, ...body } = input
    if (body.path === '/PATCHSET_LEVEL') {
      // Overall drafts have no source position, even when their display anchor does.
      delete body.side
      delete body.line
      delete body.range
      delete body.parent
    }
    // IDs returned by Gerrit are already URL encoded, unlike file paths.
    const suffix = draftId ? '/' + requireEncodedId(draftId, 'draft id') : ''
    const draft = await this.req<ReviewComment>('PUT', `/changes/${changeId}/revisions/${ps}/drafts${suffix}`, body)
    return { ...draft, path: draft.path ?? input.path, patch_set: ps }
  }
  deleteDraft(id: number, patchSet: number, draftId: string): Promise<void> {
    return this.req('DELETE', `/changes/${requireChangeId(id)}/revisions/${requirePositiveInt(patchSet, 'patch set')}/drafts/${requireEncodedId(draftId, 'draft id')}`)
  }
  async deleteComment(id: number, patchSet: number, commentId: string, reason: string): Promise<ReviewComment> {
    const ps = requirePositiveInt(patchSet, 'patch set')
    const result = await this.req<ReviewComment>('POST', `/changes/${requireChangeId(id)}/revisions/${ps}/comments/${requireEncodedId(commentId, 'comment id')}/delete`, { reason })
    return { ...result, patch_set: ps }
  }
  async applyFix(id: number, patchSet: number, fixId: string): Promise<void> {
    await this.req('POST', `/changes/${requireChangeId(id)}/revisions/${requirePositiveInt(patchSet, 'patch set')}/fixes/${encodePathSegment(fixId, 'fix id')}/apply`)
  }
  async submitReview(link: ChangeLink, input: SubmitReviewInput): Promise<void> {
    const result = await this.req<{ reviewers?: Record<string, { error?: string; confirm?: boolean }> }>('POST', `/changes/${requireChangeId(link.id)}/revisions/${requirePositiveInt(link.patchSet!, 'patch set')}/review`, input)
    const errors = Object.entries(result.reviewers ?? {}).flatMap(([reviewer, value]) => value.error ? [`${reviewer}: ${value.error}`] : value.confirm ? [`${reviewer}: Gerrit requires confirmation before adding this group. Add it in Gerrit, then retry.`] : [])
    if (errors.length) throw new Error(errors.join('\n'))
  }

  setReady(id: number) {
    return this.req<void>('POST', `/changes/${requireChangeId(id)}/ready`, {})
  }

  setWip(id: number) {
    return this.req<void>('POST', `/changes/${requireChangeId(id)}/wip`, {})
  }

  /** Gerrit's private flag: on, only the owner, reviewers and CCs can see the change. */
  setPrivate(id: number, isPrivate: boolean) {
    return this.req<void>('POST', `/changes/${requireChangeId(id)}/${isPrivate ? 'private' : 'private.delete'}`, {})
  }

  /** Abandon an open change in Gerrit, with an optional reason message. */
  abandon(id: number, message?: string) {
    return this.req<ChangeInfo>('POST', `/changes/${requireChangeId(id)}/abandon`, message ? { message } : {})
  }

  vote(id: number, label: string, value: number, message?: string) {
    return this.req<unknown>('POST', `/changes/${requireChangeId(id)}/revisions/current/review`, {
      labels: { [label]: value },
      message: message || undefined,
    })
  }

  setHashtags(id: number, add: string[] = [], remove: string[] = []) {
    return this.req<string[]>('POST', `/changes/${requireChangeId(id)}/hashtags`, { add, remove })
  }

  /** Change-level key/value metadata. Writable by the change owner and admins. */
  setCustomKeyedValues(id: number, add: Record<string, string> = {}, remove: string[] = []) {
    return this.req<Record<string, string>>('POST', `/changes/${requireChangeId(id)}/custom_keyed_values`, { add, remove })
  }

  submit(id: number) {
    return this.req<ChangeInfo>('POST', `/changes/${requireChangeId(id)}/submit`, {})
  }

  addReviewer(id: number, reviewer: string) {
    return this.req<unknown>('POST', `/changes/${requireChangeId(id)}/reviewers`, { reviewer })
  }

  /**
   * One account by id, username, email or "Name <email>": what the primary
   * reviewer tag is written from. A group or an unknown name is a 404.
   */
  account(id: string): Promise<AccountInfo> {
    return this.req('GET', `/accounts/${encodePathSegment(id, 'account id')}/detail`)
  }

  removeReviewer(id: number, accountId: number) {
    return this.req<void>('POST', `/changes/${requireChangeId(id)}/reviewers/${requirePositiveInt(accountId, 'account id')}/delete`, {})
  }

  suggestReviewers(id: number, q: string): Promise<SuggestedReviewerInfo[]> {
    const params = new URLSearchParams({ q, n: '8', 'reviewer-state': 'REVIEWER' })
    return this.req('GET', `/changes/${requireChangeId(id)}/suggest_reviewers`, undefined, params)
  }

  /** Account search for the team picker in Settings: name, username or email prefix. */
  suggestAccounts(q: string): Promise<AccountInfo[]> {
    const cleaned = q.trim().replace(/[\x00-\x1f\x7f]/g, '')
    if (!cleaned) return Promise.resolve([])
    const escaped = cleaned.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
    const params = new URLSearchParams({ q: `is:active "${escaped}"`, n: '8' })
    params.append('o', 'DETAILS')
    return this.req('GET', '/accounts/', undefined, params)
  }

  /**
   * The accounts behind usernames or email addresses, for showing a name for
   * a merger tag or a Settings entry. One query for all of them.
   */
  accountsByKey(keys: string[]): Promise<AccountInfo[]> {
    const safe = keys
      .filter((k): k is string => typeof k === 'string')
      .map((k) => k.trim())
      .filter((k) => k.length > 0 && k.length <= 254 && !k.startsWith('-') && SAFE_ACCOUNT_KEY.test(k))
    const terms = safe.map((k) => (k.includes('@') ? `email:${k}` : `username:${k}`))
    if (terms.length === 0) return Promise.resolve([])
    const params = new URLSearchParams({ q: terms.join(' OR '), n: String(terms.length + 5) })
    params.append('o', 'DETAILS')
    return this.req('GET', '/accounts/', undefined, params)
  }

  changeUrl(link: ChangeLink): string {
    return this.base + changePath(link)
  }
}
