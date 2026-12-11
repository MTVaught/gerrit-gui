import type {
  AccountInfo,
  ActionCategory,
  ActionCounts,
  ActionMenu,
  ChangeInfo,
  ChangeLink,
  ChangeView,
  DashboardData,
  MergerRule,
  ReviewDelta,
  ReviewState,
  ReviewerStatus,
  SlackWorkspace,
  TabId,
  Team,
} from './types.ts'
import { WORKFLOW_COLORS } from './workflow-colors.ts'
import { CODE_REVIEW, IN_PERSON_REVIEW_KEY, MERGER_TAG_PREFIX, PRIORITY_TAG, READY_TO_MERGE_TAG, REVIEWER_TAG_PREFIX, REVIEW_REQUESTED_KEY, READY_TO_MERGE_KEY, SEQUENCE_TAG, SLACK_TAG_PREFIX, VERIFIED } from './constants.ts'

export function isBot(a: AccountInfo): boolean {
  return a.tags?.includes('SERVICE_USER') ?? false
}

export function displayName(a: AccountInfo | undefined): string {
  if (!a) return '?'
  return a.name || a.username || a.email || `#${a._account_id}`
}

/** Code-Review votes on the current patch set, keyed by account id. */
export function currentVotes(change: ChangeInfo): Map<number, number> {
  const votes = new Map<number, number>()
  for (const a of change.labels?.[CODE_REVIEW]?.all ?? []) {
    votes.set(a._account_id, a.value ?? 0)
  }
  return votes
}

/** Someone (usually CI) voted Verified +1 or more on the current patch set, and nobody vetoed it. */
export function isVerified(change: ChangeInfo): boolean {
  const votes = (change.labels?.[VERIFIED]?.all ?? []).map((a) => a.value ?? 0)
  return votes.some((v) => v > 0) && !votes.some((v) => v < 0)
}

/** The Verified vote that counts: a veto beats a pass; 0 when nobody voted. */
export function verifiedVote(change: ChangeInfo): -1 | 0 | 1 {
  const votes = (change.labels?.[VERIFIED]?.all ?? []).map((a) => a.value ?? 0)
  return votes.some((v) => v < 0) ? -1 : votes.some((v) => v > 0) ? 1 : 0
}

export function humanReviewers(change: ChangeInfo): AccountInfo[] {
  return (change.reviewers?.REVIEWER ?? []).filter(
    (r) => !isBot(r) && r._account_id !== change.owner._account_id,
  )
}

/** Trim, lower-case and de-duplicate a team list as typed in Settings. */
export function normalizeTeam(team: string[]): string[] {
  const out: string[] = []
  for (const raw of team) {
    const t = raw.trim().toLowerCase()
    if (t && !out.includes(t)) out.push(t)
  }
  return out
}

/** Whether the account's username or email is in a team's list, case-insensitively. */
function isListed(a: AccountInfo, members: string[]): boolean {
  const keys = [a.username, a.email].filter((k): k is string => Boolean(k)).map((k) => k.toLowerCase())
  return members.some((t) => keys.includes(t))
}

/** The teams from Settings and which of them is the user's own. */
export interface TeamSetup {
  teams: Team[]
  /** The name of one of `teams`, or "" for none. */
  primaryTeam: string
}

export const NO_TEAMS: TeamSetup = { teams: [], primaryTeam: '' }

/**
 * Trim the names, drop teams without one, keep the first of two teams with
 * the same name, and normalize each people list. A team may be empty: the
 * editor adds the name first and the people after.
 */
export function normalizeTeams(teams: Team[]): Team[] {
  const out: Team[] = []
  for (const t of teams) {
    const name = t.name.trim()
    if (!name || out.some((o) => o.name === name)) continue
    out.push({ name, members: normalizeTeam(t.members), watched: t.watched === true })
  }
  return out
}

/** The primary team as stored: the name when it is one of the teams, "" otherwise. */
export function normalizePrimaryTeam(name: string | undefined, teams: Team[]): string {
  const n = (name ?? '').trim()
  return teams.some((t) => t.name === n) ? n : ''
}

/**
 * The teams as a settings file holds them. A file from before teams had
 * names has one `team` list: that becomes the primary team, named "Team",
 * so nothing moves on the board after the update.
 */
export function storedTeams(s: { team?: string[]; teams?: Team[]; primaryTeam?: string }): TeamSetup {
  if (s.teams === undefined && s.team && s.team.length > 0) return { teams: [{ name: 'Team', members: s.team, watched: true }], primaryTeam: 'Team' }
  const teams = normalizeTeams(s.teams ?? [])
  return { teams, primaryTeam: normalizePrimaryTeam(s.primaryTeam, teams) }
}

/** The watched teams: those ticked in Settings, and the user's own team whatever its tick. */
export function watchedTeams(setup: TeamSetup): Team[] {
  return setup.teams.filter((t) => t.watched || t.name === setup.primaryTeam)
}

/** Everyone on a watched team, each once: what the dashboard fetches the open changes of. */
export function teamMembers(setup: TeamSetup): string[] {
  return normalizeTeam(watchedTeams(setup).flatMap((t) => t.members))
}

/** Everyone on any team, each once, for the reviewer picker. */
export function allMembers(teams: Team[]): string[] {
  return normalizeTeam(teams.flatMap((t) => t.members))
}

/** Which team the team tab lists: one watched team by name, or `undefined` for all of them together. */
export type TeamPick = string | undefined

/** What the team tab is called: the user's own team, or Watched when there is none. */
export function teamTabLabel(setup: TeamSetup): string {
  return setup.primaryTeam || 'Watched'
}

/** The default list on the team tab: the user's own team, or every watched team together. */
export function defaultTeamPick(setup: TeamSetup): TeamPick {
  return setup.primaryTeam || undefined
}

/** The entries of the team tab's menu: each watched team, then all of them together as Watched. Empty with one team only. */
export function teamPicks(setup: TeamSetup): { pick: TeamPick; label: string }[] {
  const watched = watchedTeams(setup)
  if (watched.length < 2) return []
  return [...watched.map((t) => ({ pick: t.name, label: t.name })), { pick: undefined, label: 'Watched' }]
}

/** Does a project pattern from Settings (exact name, prefix ending in "*", or "*") match a project? */
export function projectMatches(pattern: string, project: string): boolean {
  const p = pattern.trim()
  if (p === '*') return true
  if (p.endsWith('*')) return project.startsWith(p.slice(0, -1))
  return p === project
}

/** Trim the patterns, normalize the people, drop empty rows. */
export function normalizeMergers(rules: MergerRule[]): MergerRule[] {
  return rules
    .map((r) => ({ project: r.project.trim(), people: normalizeTeam(r.people) }))
    .filter((r) => r.project.length > 0 && r.people.length > 0)
}

/**
 * Does a saved mergers list reflect the rows being edited? The editor keeps
 * rows the save path drops (no project yet, nobody yet), so the two are
 * compared after normalizing the edited rows. True means the saved list is
 * the editor's own write coming back and the edited rows should stay; false
 * means the list changed elsewhere and the editor should show it.
 */
export function mergersReflect(edited: MergerRule[], saved: MergerRule[]): boolean {
  return JSON.stringify(normalizeMergers(edited)) === JSON.stringify(normalizeMergers(saved))
}

/**
 * The people to offer as mergers for a project: every matching rule, the
 * most specific first (exact name, then the longest prefix, then "*"), each
 * person once.
 */
export function mergersFor(project: string, rules: MergerRule[]): string[] {
  const specificity = (p: string) => (p === '*' ? 0 : p.endsWith('*') ? p.length : Number.MAX_SAFE_INTEGER)
  const out: string[] = []
  for (const r of rules.filter((r) => projectMatches(r.project, project)).sort((a, b) => specificity(b.project) - specificity(a.project))) {
    for (const p of r.people) if (!out.includes(p)) out.push(p)
  }
  return out
}

/** The rules with `person` added to the row for `project`, or a new exact row for it. */
export function addMerger(rules: MergerRule[], project: string, person: string): MergerRule[] {
  const key = accountKey(person)
  const i = rules.findIndex((r) => r.project === project)
  if (i < 0) return normalizeMergers([...rules, { project, people: [key] }])
  return normalizeMergers(rules.map((r, j) => (j === i ? { ...r, people: [...r.people, key] } : r)))
}

export function hasTag(change: ChangeInfo, tag: string): boolean {
  return change.hashtags?.includes(tag) ?? false
}

export function isPriority(change: ChangeInfo): boolean {
  return change.status !== 'MERGED' && hasTag(change, PRIORITY_TAG)
}

/** The `merger:` hashtags on a change, as written; usually none or one. */
export function mergerTags(change: ChangeInfo): string[] {
  return (change.hashtags ?? []).filter((t) => t.startsWith(MERGER_TAG_PREFIX) && t.length > MERGER_TAG_PREFIX.length)
}

/** The tag for one person: `merger:alice`. */
export function mergerTag(merger: string): string {
  return MERGER_TAG_PREFIX + accountKey(merger)
}

/** Who the author asked to merge: the first `merger:` tag, or null. */
export function requestedMerger(change: ChangeInfo): string | null {
  const t = mergerTags(change)[0]
  return t ? accountKey(t.slice(MERGER_TAG_PREFIX.length)) : null
}

/** The `reviewer:` hashtags on a change, as written: one per primary reviewer. */
export function reviewerTags(change: ChangeInfo): string[] {
  return (change.hashtags ?? []).filter((t) => t.startsWith(REVIEWER_TAG_PREFIX) && t.length > REVIEWER_TAG_PREFIX.length)
}

/** The tag for one primary reviewer: `reviewer:bob`. */
export function reviewerTag(reviewer: string): string {
  return REVIEWER_TAG_PREFIX + accountKey(reviewer)
}

/** The keys the `reviewer:` tags name, lower-case, in tag order, each once. */
export function primaryReviewerKeys(change: ChangeInfo): string[] {
  const out: string[] = []
  for (const t of reviewerTags(change)) {
    const k = accountKey(t.slice(REVIEWER_TAG_PREFIX.length))
    if (!out.includes(k)) out.push(k)
  }
  return out
}

/** The `slack:` hashtags on a change, as written; usually none or one. */
export function slackTags(change: ChangeInfo): string[] {
  return (change.hashtags ?? []).filter((t) => t.startsWith(SLACK_TAG_PREFIX) && t.length > SLACK_TAG_PREFIX.length)
}

/**
 * A link to a Slack conversation, as "Copy link" on a message gives it: an
 * https URL on slack.com or a workspace under it. Trimmed, or null when the
 * text is anything else, so a tag written by hand cannot open another site.
 */
export function slackUrl(text: string): string | null {
  const s = text.trim()
  let u: URL
  try {
    u = new URL(s)
  } catch {
    return null
  }
  if (u.protocol !== 'https:' || u.username || u.password) return null
  const host = u.hostname.toLowerCase()
  if (host !== 'slack.com' && !host.endsWith('.slack.com')) return null
  return s
}

/** The tag for one conversation: `slack:https://…`. */
export function slackTag(url: string): string {
  return SLACK_TAG_PREFIX + url.trim()
}

/** `acme` from `acme.slack.com`, or from `acme`, `https://acme.slack.com/…`; lower-case. Empty when there is nothing to keep. */
function slackDomain(text: string): string {
  let s = text.trim().toLowerCase()
  if (/^https?:\/\//.test(s)) {
    try {
      s = new URL(s).hostname
    } catch {
      return ''
    }
  }
  s = s.replace(/\/.*$/, '')
  if (s === 'slack.com') return ''
  return s.endsWith('.slack.com') ? s.slice(0, -'.slack.com'.length) : s
}

/** Trim both fields, lower-case the domain, upper-case the ID, drop rows missing one, keep the first row per domain. */
export function normalizeSlackWorkspaces(rows: SlackWorkspace[]): SlackWorkspace[] {
  const out: SlackWorkspace[] = []
  for (const r of rows) {
    const domain = slackDomain(r.domain)
    const teamId = r.teamId.trim().toUpperCase()
    if (!domain || !teamId || out.some((w) => w.domain === domain)) continue
    out.push({ domain, teamId })
  }
  return out
}

/** As mergersReflect, for the Slack workspaces list. */
export function slackWorkspacesReflect(edited: SlackWorkspace[], saved: SlackWorkspace[]): boolean {
  return JSON.stringify(normalizeSlackWorkspaces(edited)) === JSON.stringify(normalizeSlackWorkspaces(saved))
}

/** A team ID as Slack writes it: `T` and letters or digits; on Enterprise Grid the org ID, `E` and the same. */
export function isSlackTeamId(text: string): boolean {
  return /^[TE][A-Z0-9]{2,}$/.test(text.trim().toUpperCase())
}

/**
 * The `slack://` link that opens a Slack "Copy link" URL in the desktop app:
 * `slack://channel?team=T…&id=C…&message=1726500000.123456`, with the
 * `thread_ts` of a reply carried over. Null when the app cannot be told
 * where to go: the workspace of the link has no row in `workspaces`, the
 * link is not to a channel or message (a canvas, an app_redirect), or the
 * team ID is not one. The caller then opens the https link in the browser.
 */
export function slackDeepLink(url: string, workspaces: SlackWorkspace[]): string | null {
  const s = slackUrl(url)
  if (!s) return null
  const u = new URL(s)
  const domain = slackDomain(u.hostname)
  const teamId = workspaces.find((w) => w.domain === domain)?.teamId ?? ''
  if (!domain || !isSlackTeamId(teamId)) return null
  const [archives, channel, message, ...rest] = u.pathname.split('/').filter(Boolean)
  if (archives !== 'archives' || !channel || !/^[A-Z][A-Z0-9]+$/.test(channel) || rest.length > 0) return null
  const q = new URLSearchParams({ team: teamId, id: channel })
  if (message !== undefined) {
    const m = /^p(\d{10})(\d{6})$/.exec(message)
    if (!m) return null
    q.set('message', `${m[1]}.${m[2]}`)
  }
  const thread = u.searchParams.get('thread_ts')
  if (thread && /^\d+\.\d+$/.test(thread)) q.set('thread_ts', thread)
  return `slack://channel?${q.toString()}`
}

/** The Slack conversation linked to the change: the first `slack:` tag that holds a Slack link, or null. */
export function linkedSlackUrl(change: ChangeInfo): string | null {
  for (const t of slackTags(change)) {
    const url = slackUrl(t.slice(SLACK_TAG_PREFIX.length))
    if (url) return url
  }
  return null
}

/** The tags on a change that name this account, by username or email: what a demotion removes. */
export function reviewerTagsFor(change: ChangeInfo, a: AccountInfo): string[] {
  const keys = accountKeys(a)
  return reviewerTags(change).filter((t) => keys.includes(accountKey(t.slice(REVIEWER_TAG_PREFIX.length))))
}

/** A username or email address as stored in the team list and in the merger tag. */
export function accountKey(s: string): string {
  return s.trim().toLowerCase()
}

/** The keys that name this account: its username and its email, lower-case. */
export function accountKeys(a: AccountInfo): string[] {
  return [a.username, a.email].filter((k): k is string => Boolean(k)).map(accountKey)
}

/**
 * The key the application writes for an account: the username, or the email
 * of an account without one. Reads still match either, so entries and tags
 * written as emails before this rule keep working.
 */
export function preferredKey(a: AccountInfo): string | null {
  return accountKeys(a)[0] ?? null
}

/** The last patch set the author asked to have reviewed, or null if never. */
export function requestedPatchSet(change: ChangeInfo): number | null {
  return requestedPatchSets(change).at(-1) ?? null
}

/**
 * Every patch set the author asked to have reviewed, in the order asked. The
 * value is a comma-separated list; a bare number from an older version is a
 * list of one. Entries that are not positive numbers are dropped.
 */
export function requestedPatchSets(change: ChangeInfo): number[] {
  const out: number[] = []
  for (const part of (change.custom_keyed_values?.[REVIEW_REQUESTED_KEY] ?? '').split(',')) {
    const n = parseInt(part.trim(), 10)
    if (Number.isFinite(n) && n > 0 && !out.includes(n)) out.push(n)
  }
  return out
}

/** The value to write when the author asks for `patchSet`: the history with it appended. */
export function requestedPatchSetsValue(history: number[], patchSet: number): string {
  return [...history.filter((ps) => ps !== patchSet), patchSet].join(',')
}

const VOTE_MESSAGE = /\bCode-Review[+-]\d/

/**
 * Which of the requested patch sets a primary reviewer voted on. Votes on
 * earlier patch sets are gone from the labels, so they are read from the
 * change messages: a vote is a message from the reviewer on that patch set
 * that names a Code-Review value. The current patch set also counts the
 * labels, in case the messages were not sent.
 */
export function reviewedPatchSets(change: ChangeInfo, requested: number[], primaryIds: Set<number>, currentPs: number, votes: Map<number, number>): number[] {
  const voted = new Set<number>()
  for (const m of change.messages ?? []) {
    const id = m.author?._account_id
    if (id === undefined || !primaryIds.has(id)) continue
    if (m.tag?.startsWith('autogenerated:')) continue
    if (m._revision_number === undefined || !VOTE_MESSAGE.test(m.message)) continue
    voted.add(m._revision_number)
  }
  for (const [id, v] of votes) if (v !== 0 && primaryIds.has(id)) voted.add(currentPs)
  return requested.filter((ps) => voted.has(ps))
}

export function readyPatchSet(change: ChangeInfo): number | null {
  return patchSetValue(change, READY_TO_MERGE_KEY)
}

/** The patch set the author asked an in-person review for, or null if none. */
export function inPersonPatchSet(change: ChangeInfo): number | null {
  return patchSetValue(change, IN_PERSON_REVIEW_KEY)
}

function patchSetValue(change: ChangeInfo, key: string): number | null {
  const n = parseInt(change.custom_keyed_values?.[key] ?? '', 10)
  return Number.isFinite(n) && n > 0 ? n : null
}

/** Highest Code-Review vote the user may cast on this change. */
function maxPermittedVote(change: ChangeInfo): number {
  const vals = (change.permitted_labels?.[CODE_REVIEW] ?? []).map((v) => parseInt(v, 10))
  return vals.length === 0 ? 0 : Math.max(...vals)
}

/**
 * The last patch set the user reviewed: the highest one they voted or replied
 * on, from the change messages. Gerrit's own messages (new patch set, rebase,
 * ready) are tagged autogenerated and do not count, so uploading or rebasing
 * someone else's change is not a review of it.
 */
export function lastReviewedPatchSet(change: ChangeInfo, selfId: number): number | null {
  let last: number | null = null
  for (const m of change.messages ?? []) {
    if (m.author?._account_id !== selfId) continue
    if (m.tag?.startsWith('autogenerated:')) continue
    if (m._revision_number === undefined) continue
    if (last === null || m._revision_number > last) last = m._revision_number
  }
  return last
}

const VOTE_VALUE = /(?:^|\s)(-)?Code-Review(?:([+-]\d+))?/

/**
 * The Code-Review vote the user cast on patch set `ps`, read from the change
 * messages the way Gerrit writes them: "Code-Review+1" for a vote, "-Code-Review"
 * when it was taken back. The last such message on the patch set wins. Null
 * when they replied on it without voting. For the current patch set the
 * labels are authoritative, so `current` overrides the messages when set.
 */
export function votedOnPatchSet(change: ChangeInfo, selfId: number, ps: number | null, current?: { patchSet: number; vote: number }): number | null {
  if (ps === null) return null
  if (current && current.patchSet === ps && current.vote !== 0) return current.vote
  let vote: number | null = null
  for (const m of change.messages ?? []) {
    if (m.author?._account_id !== selfId || m._revision_number !== ps) continue
    if (m.tag?.startsWith('autogenerated:')) continue
    const hit = VOTE_VALUE.exec(m.message)
    if (!hit) continue
    vote = hit[1] ? 0 : hit[2] !== undefined ? parseInt(hit[2], 10) : vote
  }
  return vote
}

/** The delta the fetch attached, when it is for the span the Review button opens; a stale one from another pair is dropped. */
export function sinceReview(change: ChangeInfo, last: number | null, patchSet: number): ReviewDelta | null {
  const d = change.review_delta
  if (!d || last === null || last >= patchSet) return null
  return d.basePatchSet === last && d.patchSet === patchSet ? d : null
}

/**
 * What the Review button opens: the diff from the last patch set the user
 * reviewed to the current one, or the current patch set against base when
 * they never reviewed it or already reviewed this one.
 */
export function reviewLink(view: ChangeView): ChangeLink {
  const link: ChangeLink = { id: view.change._number, project: view.change.project, patchSet: view.patchSet }
  const last = view.lastReviewedPatchSet
  if (!view.isMine && last !== null && last < view.patchSet) link.basePatchSet = last
  return link
}

/**
 * Derive the workflow state for one change.
 *
 *  in-progress    author has not asked for review of the current patch set,
 *                 and no earlier patch set was reviewed either
 *  iterating      as in-progress, but a primary reviewer voted on an earlier
 *                 patch set the author had asked about: the author is
 *                 working through a review rather than still preparing
 *  needs-review   review requested on this patch set; a primary reviewer has
 *                 not voted yet (early -1s do not change this; the last one
 *                 decides), or nobody is tagged as primary yet
 *  in-person-review  as needs-review, but the author asked for an in-person
 *                 review: the reviewers look at the change with the author,
 *                 then vote in Gerrit the same way. Not counted in the tray.
 *  needs-changes  every primary reviewer has voted and at least one is negative
 *  approved       every primary reviewer voted +1 on the current patch set
 *  ready-to-merge approved and the author tagged this patch set for the
 *                 merger, whose +2 and submit happen together (reviewers
 *                 never +2)
 *
 * The primary reviewers are the people named by `reviewer:` hashtags. Anyone
 * else on the change in Gerrit is shown with their vote, but not waited for.
 * A tag names a person by username or email, like the merger tag; when the
 * person is not on the change in Gerrit, a stand-in account is built from
 * the tag so that they are still shown and waited for.
 *
 * WIP is not part of this. Review can happen on WIP patch sets, with
 * the WIP flag left to control when CI runs. Gerrit clears votes on a
 * new patch set, so a follow-up push the author did not re-request review for
 * drops back to in-progress (or iterating, once a round was answered) instead
 * of pinging everyone again.
 *
 * `setup` (the teams from Settings) decides only which teams the owner is
 * on, which picks the tabs the change is listed on. `selfKeys` is
 * `accountKeys(self)`: the reviewer and merger tags are matched against it.
 */
export function classify(change: ChangeInfo, selfId: number, setup: TeamSetup = NO_TEAMS, selfKeys: string[] = []): ChangeView {
  const votes = currentVotes(change)
  const everyone: ReviewerStatus[] = humanReviewers(change).map((account) => ({
    account,
    vote: votes.get(account._account_id) ?? 0,
  }))
  const ownerKeys = accountKeys(change.owner)
  const reviewers: ReviewerStatus[] = []
  const primaryIds = new Set<number>()
  for (const key of primaryReviewerKeys(change)) {
    if (ownerKeys.includes(key)) continue
    const known = everyone.find((r) => accountKeys(r.account).includes(key))
    if (known) {
      // One person tagged twice (username and email) is one primary reviewer.
      if (!primaryIds.has(known.account._account_id)) reviewers.push({ ...known, key })
      primaryIds.add(known.account._account_id)
      continue
    }
    // A bot tagged by mistake stays out, like a bot added as a reviewer.
    if ((change.reviewers?.REVIEWER ?? []).some((r) => isBot(r) && accountKeys(r).includes(key))) continue
    reviewers.push({ account: standIn(key, reviewers.length), vote: 0, key, tagOnly: true })
  }
  const otherReviewers = everyone.filter((r) => !primaryIds.has(r.account._account_id))
  const ownerVote = votes.get(change.owner._account_id) ?? 0
  if (ownerVote !== 0) otherReviewers.push({ account: change.owner, vote: ownerVote })
  const pending = reviewers.filter((r) => r.vote === 0).map((r) => r.account)
  const negatives = reviewers.filter((r) => r.vote < 0)
  const isMine = change.owner._account_id === selfId
  // The user is on their own team whether or not the list says so; other teams go by the list alone.
  const primary = setup.teams.find((t) => t.name === setup.primaryTeam)
  const ownerTeams = setup.teams.filter((t) => (t === primary && isMine) || isListed(change.owner, normalizeTeam(t.members))).map((t) => t.name)
  const watched = watchedTeams(setup).map((t) => t.name)
  const teamScoped = primary !== undefined
  const iAmPrimary = reviewers.some((r) => r.account._account_id === selfId || (r.tagOnly === true && selfKeys.includes(r.key!)))
  const iAmReviewer = iAmPrimary || everyone.some((r) => r.account._account_id === selfId)
  const myVote = votes.get(selfId) ?? 0
  const rev = change.current_revision ? change.revisions?.[change.current_revision] : undefined
  const patchSet = rev?._number ?? 0
  // The tag counts only for the patch set it was set on, like a review
  // request. A tag with no recorded patch set (older version) is stale too.
  const hasReadyTag = hasTag(change, READY_TO_MERGE_TAG)
  const readyPs = readyPatchSet(change)
  const tagged = hasReadyTag && readyPs === patchSet
  const requestedAll = requestedPatchSets(change)
  const requested = requestedAll.at(-1) ?? null
  const reviewRequested = requested !== null && requested === patchSet
  // The kind of the open request. The value is for one patch set, like the
  // ready-to-merge one, so a request on a later patch set is pass-around
  // again unless it wrote the value too.
  const inPerson = reviewRequested && inPersonPatchSet(change) === patchSet
  const reviewed = reviewedPatchSets(change, requestedAll, primaryIds, patchSet, votes)
  const open = change.status === 'NEW'
  const merger = requestedMerger(change)
  const lastReviewed = lastReviewedPatchSet(change, selfId)

  // The outcome is decided only when the last primary reviewer has voted;
  // until then a change stays under review no matter which way the early
  // votes went. With nobody tagged there is nobody to decide, so a request
  // waits until someone is.
  const everyoneVoted = reviewers.length > 0 && pending.length === 0
  let state: ReviewState
  if (change.status === 'MERGED') state = 'merged'
  else if (change.status === 'ABANDONED') state = 'abandoned'
  else if (everyoneVoted && negatives.length > 0) state = 'needs-changes'
  else if (everyoneVoted) state = tagged ? 'ready-to-merge' : 'approved'
  else if (reviewRequested) state = inPerson ? 'in-person-review' : 'needs-review'
  else if (reviewed.length > 0) state = 'iterating'
  else state = 'in-progress'

  return {
    change,
    state,
    reviewers,
    pending,
    otherReviewers,
    ownerTeams,
    ownerWatched: ownerTeams.some((t) => watched.includes(t)),
    teamScoped,
    externalOwner: teamScoped && !ownerTeams.includes(primary.name),
    wip: change.work_in_progress === true,
    isPrivate: change.is_private === true,
    verified: isVerified(change),
    verifiedVote: verifiedVote(change),
    requestedPatchSet: requested,
    requestedPatchSets: requestedAll,
    reviewedPatchSets: reviewed,
    canWithdrawReview: open && isMine && reviewRequested,
    reviewRequested,
    inPerson,
    isMine,
    iAmReviewer,
    iAmPrimary,
    needsMyReview: open && !isMine && iAmPrimary && reviewRequested && myVote === 0,
    myVote,
    patchSet,
    patchSetCreated: rev?.created ?? change.created,
    lastReviewedPatchSet: lastReviewed,
    lastReviewedVote: votedOnPatchSet(change, selfId, lastReviewed, { patchSet, vote: myVote }),
    sinceReview: sinceReview(change, lastReviewed, patchSet),
    readyPatchSet: readyPs,
    staleReadyToMerge: open && hasReadyTag && state !== 'ready-to-merge',
    requestedMerger: merger,
    mergeRequestedFromMe: merger !== null && selfKeys.includes(merger),
    slackUrl: linkedSlackUrl(change),
    canMerge: open && maxPermittedVote(change) >= 2,
  }
}

/**
 * An account for a tagged person who is not on the change in Gerrit. The id
 * is negative so it never collides with a real one; the UI resolves the name
 * from the key, as it does for the merger tag.
 */
function standIn(key: string, n: number): AccountInfo {
  return key.includes('@') ? { _account_id: -(n + 1), email: key } : { _account_id: -(n + 1), username: key }
}

/** `selfKeys` is `accountKeys(self)`: the merger tag is matched against it. */
export function classifyAll(changes: ChangeInfo[], selfId: number, setup: TeamSetup = NO_TEAMS, selfKeys: string[] = []): ChangeView[] {
  return changes.map((c) => classify(c, selfId, setup, selfKeys))
}

/**
 * The merge waits on this user: the author named them, or the tag names
 * nobody (an older version made it, or the merger tag was removed by hand)
 * and they can vote +2.
 */
export function mergeWaitsOnMe(v: ChangeView): boolean {
  return v.state === 'ready-to-merge' && (v.mergeRequestedFromMe || (v.requestedMerger === null && v.canMerge))
}

/**
 * Open changes the user is on, owned by someone outside their own team: the
 * External Reviews tab. Being on a change means reviewing it, being tagged
 * as a primary reviewer, or being asked to merge it, so a watched team's
 * change the user has no part in is not here even though it was fetched.
 * The tab is a slice of what involves the user, sorted by owner; the five
 * regular tabs go by the user's part alone, whoever owns the change, so an
 * outside owner's change the user is tagged on is on Needs Review as well.
 */
export function isExternalReview(v: ChangeView): boolean {
  return v.change.status === 'NEW' && !v.isMine && v.externalOwner && (v.iAmReviewer || v.mergeRequestedFromMe)
}

/**
 * Open changes owned by someone else on a watched team: the team tab, which
 * lists them whether or not the user is on them. With a pick, the owners on
 * that team; without one, every watched team together. Like External
 * Reviews the tab is not exclusive: a teammate's change the user reviews is
 * on Reviewing too.
 */
export function isTeamReview(v: ChangeView, pick?: TeamPick): boolean {
  if (v.change.status !== 'NEW' || v.isMine) return false
  return pick === undefined ? v.ownerWatched : v.ownerTeams.includes(pick)
}

export interface Group {
  title: string
  hint?: string
  items: ChangeView[]
  /** Sequence placement follows section order and uses the first eligible member as its anchor. */
  sequencePlacement?: 'section'
}

/** Keep sequences together in their own section; standalone families retain their state sections. */
function withSequences(groups: Group[], views: ChangeView[]): Group[] {
  const members = new Set(sequenceCards(views).flatMap(chainViews))
  const items = groups.flatMap((g) => g.items).filter((v) => members.has(v))
  return [
    { title: 'Sequences', items, sequencePlacement: 'section' as const },
    ...groups.map((g) => ({ ...g, items: g.items.filter((v) => !members.has(v)) })),
  ].filter((g) => g.items.length > 0)
}

/** One section per entry; an entry of several states is one section titled after its first. */
function byState(items: ChangeView[], order: (ReviewState | ReviewState[])[], titles?: Partial<Record<ReviewState, string>>): Group[] {
  return order
    .map((e) => {
      const states = Array.isArray(e) ? e : [e]
      return { title: titles?.[states[0]!] ?? STATE_LABEL[states[0]!], items: items.filter((v) => states.includes(v.state)) }
    })
    .filter((g) => g.items.length > 0)
}

// A reviewer is not told whether the author's unrequested patch set follows a review; that is the author's concern.
const REVIEWER_ORDER: (ReviewState | ReviewState[])[] = ['needs-changes', 'approved', 'ready-to-merge', ['in-progress', 'iterating']]
const REVIEWER_TITLES: Partial<Record<ReviewState, string>> = { 'in-progress': 'Author iterating, no review requested' }

/** Sections for the tabs that list other people's changes: the same on Reviewing, the team tab and External Reviews. */
function reviewerGroups(items: ChangeView[]): Group[] {
  return [
    { title: 'Waiting on you', items: items.filter((v) => v.needsMyReview && v.state === 'needs-review') },
    { title: 'Reviewed, waiting on others', items: items.filter((v) => !v.needsMyReview && v.state === 'needs-review') },
    // An in-person review is not split by vote: whether one has voted matters less than the meeting.
    { title: 'In Person', items: items.filter((v) => v.state === 'in-person-review') },
    ...byState(items, REVIEWER_ORDER, REVIEWER_TITLES),
  ].filter((g) => g.items.length > 0)
}

/** What the author asked of this user, and nothing asked of somebody else. A stale tag is the owner's alone. */
function mergeQueueGroups(open: ChangeView[]): Group[] {
  return [
    { title: 'Asked of you', items: open.filter((v) => v.state === 'ready-to-merge' && v.mergeRequestedFromMe) },
    {
      title: 'Tagged without a merger',
      hint: 'The ready-to-merge tag names nobody, so anyone who can vote +2 may merge these.',
      items: open.filter((v) => v.state === 'ready-to-merge' && v.requestedMerger === null && v.canMerge),
    },
    {
      title: 'Tagged but no longer approved',
      hint: 'Your changes with a ready-to-merge tag that no longer counts: a newer patch set reset the votes, or an older version wrote the tag without one. Request review again, or press Ready to Merge once approved; either writes over the tag.',
      items: open.filter((v) => v.staleReadyToMerge && v.isMine),
    },
  ].filter((g) => g.items.length > 0)
}

/**
 * The sections of one tab, before the View filter. The five regular tabs go
 * by the user's part on the change, whoever owns it. The team tab goes by
 * the owner alone; External Reviews by the owner among what the user is on.
 */
export function groupsFor(tab: TabId, views: ChangeView[], pick?: TeamPick): Group[] {
  const open = views.filter((v) => v.change.status === 'NEW')
  switch (tab) {
    case 'needs-my-review':
      // Pass-around requests first: those are read alone, at the reviewer's desk. In-person ones wait for the meeting.
      return [
        { title: 'Pass Around', items: open.filter((v) => v.needsMyReview && v.state === 'needs-review'), sequencePlacement: 'section' as const },
        { title: 'In Person', items: open.filter((v) => v.needsMyReview && v.state === 'in-person-review'), sequencePlacement: 'section' as const },
      ].filter((g) => g.items.length > 0)
    case 'reviewing':
      return withSequences(reviewerGroups(open.filter((v) => v.iAmReviewer && !v.isMine)), views)
    case 'mine': {
      // Standalone private changes stay apart at the bottom; private sequence
      // members keep their per-change lock within the Sequences section.
      const mine = open.filter((v) => v.isMine)
      return withSequences([
        ...byState(
          mine.filter((v) => !v.isPrivate),
          ['needs-changes', 'approved', 'ready-to-merge', 'needs-review', 'in-person-review', 'iterating', 'in-progress'],
          { 'needs-review': 'Pass Around', 'in-person-review': 'In Person' },
        ),
        {
          title: 'Private',
          hint: 'Visible only to you, the reviewers and the CCs. The state of each is on its row.',
          items: mine.filter((v) => v.isPrivate),
        },
      ].filter((g) => g.items.length > 0), views)
    }
    case 'merged':
      // The merger's queue above the history: what waits to be merged, then what already was.
      return [...mergeQueueGroups(open), { title: 'Merged in the last 14 days', items: views.filter((v) => v.change.status === 'MERGED') }]
    case 'team-reviews':
      return reviewerGroups(views.filter((v) => isTeamReview(v, pick)))
    case 'external-reviews':
      return reviewerGroups(views.filter(isExternalReview))
  }
}

/**
 * My Changes counts individual public open changes displayed in its cards. Other tabs count cards
 * before the View filter, with each family or sequence counted once.
 */
export function tabCounts(views: ChangeView[], teamPick?: TeamPick): Record<TabId, number> {
  const c = {} as Record<TabId, number>
  for (const tab of TAB_IDS) {
    c[tab] = tab === 'mine'
      ? myChangeSegments(views).reduce((sum, s) => sum + s.n, 0)
      : countFamilies(groupsFor(tab, views, tab === 'team-reviews' ? teamPick : undefined).flatMap((g) => g.items), views)
  }
  return c
}

const TAB_IDS: readonly TabId[] = ['needs-my-review', 'reviewing', 'mine', 'external-reviews', 'team-reviews', 'merged']

/** One colored segment in a tab count summary. */
export interface TabSegment {
  n: number
  tone: 'hot' | 'plain' | 'pos' | 'neg' | 'pending' | 'wip' | 'merge' | 'iterating'
  label: string
}

/** My Changes counts changes, independently of card placement and View filters. */
export function myChangeSegments(views: ChangeView[]): TabSegment[] {
  // Use card membership only to find the tab's complete contents. Each public
  // open member counts separately, including another owner's cherry-pick.
  const keys = cardKeys(views)
  const displayed = new Set(groupsFor('mine', views).flatMap(g => g.items).map(v => keys.get(v)))
  const counts = new Map<ReviewState, number>()
  const seen = new Set<string>()
  for (const v of views) {
    if (!displayed.has(keys.get(v)) || v.isPrivate || v.change.status !== 'NEW' || seen.has(v.change.id)) continue
    seen.add(v.change.id)
    const state = v.state === 'in-person-review' ? 'needs-review' : v.state
    counts.set(state, (counts.get(state) ?? 0) + 1)
  }
  const order: { state: ReviewState; tone: TabSegment['tone']; label: string }[] = [
    { state: 'needs-changes', tone: 'neg', label: 'needs changes' },
    { state: 'ready-to-merge', tone: 'merge', label: 'ready to merge' },
    { state: 'approved', tone: 'pos', label: 'approved' },
    { state: 'needs-review', tone: 'pending', label: 'in review' },
    { state: 'iterating', tone: 'iterating', label: 'iterating' },
    { state: 'in-progress', tone: 'wip', label: 'in progress' },
  ]
  return order.flatMap(({ state, tone, label }) => {
    const n = counts.get(state) ?? 0
    return n ? [{ n, tone, label }] : []
  })
}

/** Other tabs retain card-based counts and their existing eligibility rules. */
export function tabSegments(views: ChangeView[]): Partial<Record<TabId, TabSegment[]>> {
  const bySection = (tab: TabId, title: string) =>
    countFamilies(cardGroups(tab, views).filter((g) => g.title === title).flatMap((g) => g.items), views)
  const merged = cardGroups('merged', views)
  const segments: Partial<Record<TabId, TabSegment[]>> = {
    'needs-my-review': [
      { n: bySection('needs-my-review', 'Pass Around'), tone: 'hot', label: 'pass around' },
      { n: bySection('needs-my-review', 'In Person'), tone: 'plain', label: 'in person' },
    ],
    merged: [{ n: countFamilies(merged.filter((g) => g.title !== 'Merged in the last 14 days').flatMap((g) => g.items), views), tone: 'merge', label: 'ready to merge' }],
    mine: myChangeSegments(views),
  }
  for (const tab of Object.keys(segments) as TabId[]) segments[tab] = segments[tab]!.filter((s) => s.n > 0)
  return segments
}

/** Count cards using the whole board to keep filtered sequence families together. */
export function countFamilies(views: ChangeView[], allViews = views): number {
  const keys = cardKeys(allViews)
  return new Set(views.map((v) => keys.get(v))).size
}

/**
 * The branch that leads each family card on a tab, by family key: the most
 * urgent branch among the sections (see URGENCY), a tie going to the
 * earliest section. A family of one member is not listed; it is its own
 * card. `views` is the whole data set, merged members included, so a family
 * is sized by everything on the board, not by what this tab lists.
 */
export function familyLeads(groups: Group[], views: ChangeView[]): Map<string, ChangeView> {
  const size = new Map<string, number>()
  for (const v of views) size.set(familyKey(v.change), (size.get(familyKey(v.change)) ?? 0) + 1)
  const lead = new Map<string, ChangeView>()
  for (const g of groups) {
    for (const v of g.items) {
      const key = familyKey(v.change)
      if ((size.get(key) ?? 1) === 1) continue
      const cur = lead.get(key)
      if (!cur || urgency(v.state) < urgency(cur.state)) lead.set(key, v)
    }
  }
  return lead
}

/**
 * The sections of a tab as the board lays them out: a family is one card,
 * in the section of its lead branch only, so a card is under one header.
 * A section left with nothing under it is dropped.
 */
export function cardGroups(tab: TabId, views: ChangeView[]): Group[] {
  const groups = groupsFor(tab, views)
  const chains = sequenceCards(views)
  const inChain = new Map<ChangeView, string>()
  for (const c of chains) for (const v of chainViews(c)) inChain.set(v, c.key)
  // A change in a sequence is drawn there, so it is in no family.
  const familyGroups = groups.map((g) => ({ ...g, items: g.items.filter((v) => !inChain.has(v)) }))
  const lead = familyLeads(familyGroups, views.filter((v) => !inChain.has(v)))
  const chainLead = chainLeads(groups, chains)
  const leads = (v: ChangeView) => {
    const key = inChain.get(v)
    return key !== undefined ? chainLead.get(key) === v : (lead.get(familyKey(v.change)) ?? v) === v
  }
  return groups.map((g) => ({ ...g, items: g.items.filter(leads) })).filter((g) => g.items.length > 0)
}

export interface ActionCategoryInfo {
  id: ActionCategory
  /** Short name for the tray menu and tooltip. */
  label: string
  /** Menu bar pill color; white text passes 4.5:1 on each. */
  color: string
  /** Monochrome stand-in for the color, for the glyph badge style. */
  glyph: string
  /** Board tab that lists these changes. */
  tab: TabId
}

/** Fixed order everywhere the counts appear, so position carries meaning as well as color. */
export const ACTION_CATEGORIES: readonly ActionCategoryInfo[] = [
  { id: 'review', label: 'Needs Review', color: WORKFLOW_COLORS.review.solid, glyph: '\u25c9', tab: 'needs-my-review' },
  { id: 'fix', label: 'Needs Changes', color: WORKFLOW_COLORS.fix.solid, glyph: '\u270e', tab: 'mine' },
  { id: 'ready', label: 'Approved', color: WORKFLOW_COLORS.approved.solid, glyph: '\u25c6', tab: 'mine' },
  { id: 'merge', label: 'Ready to Merge', color: WORKFLOW_COLORS.merge.solid, glyph: '\u21e7', tab: 'merged' },
]

/** Default menu bar / tray categories: every category enabled in canonical order. */
export const DEFAULT_TRAY_CATEGORIES: readonly ActionCategory[] = ACTION_CATEGORIES.map((k) => k.id)

/**
 * Normalize the user's enabled menu bar / tray categories: drop unknown entries,
 * deduplicate, and keep canonical order. Missing or non-array values default to
 * all categories enabled; an explicit empty array stays empty.
 */
export function normalizeTrayCategories(categories?: readonly string[] | null): ActionCategory[] {
  if (!Array.isArray(categories)) return [...DEFAULT_TRAY_CATEGORIES]
  const picked = new Set(categories)
  return ACTION_CATEGORIES.filter((k) => picked.has(k.id)).map((k) => k.id)
}

/**
 * How many cards wait on this user, by the action they need to take:
 *  review  I am a primary reviewer and the author asked for a pass-around review of the current patch set
 *  fix     my change got a negative outcome; push corrections
 *  ready   my change is approved; mark it ready to merge
 *  merge   the author asked me to merge (or nobody was named and I may +2)
 * Each board card counts once per category, including sequences with several
 * Change-Id families. A card needing different actions is in each category.
 */
export function actionCounts(views: ChangeView[]): ActionCounts {
  const keys: Record<ActionCategory, Set<string>> = { review: new Set(), fix: new Set(), ready: new Set(), merge: new Set() }
  const cards = cardKeys(views)
  for (const v of views) {
    if (!countsForActions(v)) continue
    const key = cards.get(v)!
    for (const k of ACTION_CATEGORIES) if (needsAction(v, k.id)) keys[k.id].add(key)
  }
  return { review: keys.review.size, fix: keys.fix.size, ready: keys.ready.size, merge: keys.merge.size }
}

/** Each category opens a regular tab, and those list open changes. */
function countsForActions(v: ChangeView): boolean {
  return v.change.status === 'NEW'
}

/** This change needs the category's action from the user. */
export function needsAction(v: ChangeView, category: ActionCategory): boolean {
  switch (category) {
    case 'review':
      // An in-person review is arranged with the author; the tray does not nag about it.
      return v.needsMyReview && v.state === 'needs-review'
    case 'fix':
      return v.isMine && v.state === 'needs-changes'
    case 'ready':
      return v.isMine && v.state === 'approved'
    case 'merge':
      return mergeWaitsOnMe(v)
  }
}

/**
 * The changes behind each count, for the tray menu: one entry per board card,
 * so the entries match the count. Open members are listed, and a branch that
 * does not need the action carries a note saying why (the user already
 * voted, or the branch is in another state), so the family reads as it does
 * on its card. A review opens the diff the Review button opens; the other
 * categories target the change page. Native navigation applies the review
 * destination preference, resolving the current patch set for those pages.
 */
export function actionMenu(views: ChangeView[]): ActionMenu {
  const menu: ActionMenu = { review: [], fix: [], ready: [], merge: [] }
  const cards = sequenceCards(views)
  const inSequence = new Set(cards.flatMap(chainViews))
  const entries = [
    ...cards.map((c) => ({ subject: chainTitle(c), members: chainViews(c).filter(countsForActions), sequence: true })),
    ...groupByChangeId(views.filter((v) => countsForActions(v) && !inSequence.has(v))).map((f) => ({ subject: f.members[0]!.change.subject, members: f.members, sequence: false })),
  ]
  for (const f of entries) {
    for (const k of ACTION_CATEGORIES) {
      const needs = f.members.map((v) => needsAction(v, k.id))
      if (!needs.includes(true)) continue
      const lead = f.members[0]
      menu[k.id].push({
        subject: f.subject,
        ...(f.sequence ? { sequence: true } : {}),
        owner: displayName(lead.change.owner),
        members: f.members.map((v, i) => ({
          number: v.change._number,
          branch: v.change.branch,
          link: k.id === 'review' ? reviewLink(v) : { id: v.change._number, project: v.change.project },
          actionable: needs[i],
          note: needs[i] ? '' : memberNote(v, k.id),
        })),
      })
    }
  }
  return menu
}

/** Why a branch of a listed family does not need the action itself. */
function memberNote(v: ChangeView, category: ActionCategory): string {
  if (category === 'review' && v.myVote !== 0) return `you voted ${v.myVote > 0 ? '+' : ''}${v.myVote}`
  return STATE_LABEL[v.state].toLowerCase()
}

export function totalActions(c: ActionCounts): number {
  return c.review + c.fix + c.ready + c.merge
}

/** "Needs Review 3, Needs Changes 1" style summary; zero categories are left out. */
export function describeActions(c: ActionCounts): string {
  const parts = ACTION_CATEGORIES.filter((k) => c[k.id] > 0).map((k) => `${k.label} ${c[k.id]}`)
  return parts.length ? parts.join(', ') : 'Nothing waits on you'
}

/**
 * Categories to draw in the menu bar: those enabled by the user that have
 * something pending, plus, with showZero, the enabled ones a user always has
 * at some point. Merge is left out at zero even then, because only users with
 * +2 rights ever get a merge count, and for everyone else the pill would be a
 * permanent zero.
 */
export function visibleCategories(c: ActionCounts, showZero = false, enabled?: readonly ActionCategory[]): ActionCategoryInfo[] {
  const allowed = enabled === undefined ? null : new Set(enabled)
  return ACTION_CATEGORIES.filter((k) => (allowed === null || allowed.has(k.id)) && (c[k.id] > 0 || (showZero && k.id !== 'merge')))
}

/**
 * Menu bar title for the glyph style, e.g. "◉ 3  ✎ 1". Disabled categories
 * and zero categories are left out, so it is empty when nothing is pending,
 * unless showZero keeps enabled ones in place (merge excepted; see
 * visibleCategories).
 */
export function glyphTitle(c: ActionCounts, showZero = false, enabled?: readonly ActionCategory[]): string {
  return visibleCategories(c, showZero, enabled)
    .map((k) => `${k.glyph} ${c[k.id]}`)
    .join('  ')
}

export const STATE_LABEL: Record<ReviewState, string> = {
  'in-progress': 'In Progress',
  iterating: 'Iterating',
  'needs-review': 'Needs Review',
  'in-person-review': 'In-Person Review',
  'needs-changes': 'Needs Changes',
  approved: 'Approved',
  'ready-to-merge': 'Ready to Merge',
  merged: 'Merged',
  abandoned: 'Abandoned',
}

/** The change number in what a user pastes: the number itself, or a change URL such as https://host/c/project/+/1234/2. */
export function changeNumberOf(input: string): number | null {
  const s = input.trim()
  if (/^\d+$/.test(s)) return Number(s)
  const m = /\/\+\/(\d+)(?:[/?#]|$)/.exec(s) ?? /\/c\/(\d+)(?:[/?#]|$)/.exec(s) ?? /#\/c\/(\d+)/.exec(s)
  return m ? Number(m[1]) : null
}

function accountLabel(a: AccountInfo): string {
  return a.name ?? a.username ?? a.email ?? `#${a._account_id}`
}

/**
 * Why a change has the state it has: one line per step of the derivation in
 * `classify`, in the order the steps are taken, for the Debug page in
 * Settings. The words name the tags and keys as Gerrit stores them, so what
 * the page says can be checked against the change.
 */
export function explainView(v: ChangeView): string[] {
  const c = v.change
  const out: string[] = []
  if (c.status !== 'NEW') {
    out.push(`The change is ${c.status.toLowerCase()}, so its state is ${STATE_LABEL[v.state]} whatever the tags say.`)
    return out
  }
  out.push(`Current patch set: ${v.patchSet}.`)
  if (v.reviewers.length === 0) {
    out.push(`No primary reviewers: no "${REVIEWER_TAG_PREFIX}" hashtag names anyone but the owner or a bot. Nobody can decide the change, so it never becomes Approved.`)
  } else {
    const votes = v.reviewers.map((r) => `${accountLabel(r.account)} ${r.vote > 0 ? '+' : ''}${r.vote}${r.tagOnly ? ' (tagged, not a reviewer in Gerrit)' : ''}`)
    out.push(`Primary reviewers and their votes on this patch set: ${votes.join(', ')}.`)
  }
  const requested = v.requestedPatchSets
  if (v.reviewRequested) out.push(`Review requested on this patch set${v.inPerson ? ', in person' : ''} (${REVIEW_REQUESTED_KEY} = ${requested.join(',')}).`)
  else if (requested.length > 0) out.push(`The last review request was for patch set ${requested.at(-1)}, not the current one (${REVIEW_REQUESTED_KEY} = ${requested.join(',')}).`)
  else out.push(`No review requested (${REVIEW_REQUESTED_KEY} is not set).`)

  const everyoneVoted = v.reviewers.length > 0 && v.pending.length === 0
  if (!everyoneVoted) {
    if (v.pending.length > 0) out.push(`Waiting on votes from ${v.pending.map(accountLabel).join(', ')}, so the outcome is not decided yet.`)
    out.push(`State: ${STATE_LABEL[v.state]}.`)
  } else if (v.reviewers.some((r) => r.vote < 0)) {
    out.push(`Every primary reviewer voted and at least one voted negative. State: ${STATE_LABEL[v.state]}.`)
  } else {
    out.push('Every primary reviewer voted and none voted negative, so the change is approved.')
  }

  const tagged = hasTag(c, READY_TO_MERGE_TAG)
  if (tagged) {
    if (v.readyPatchSet === v.patchSet) out.push(`The ${READY_TO_MERGE_TAG} tag is for this patch set (${READY_TO_MERGE_KEY} = ${v.readyPatchSet}).`)
    else if (v.readyPatchSet === null) out.push(`The ${READY_TO_MERGE_TAG} tag has no recorded patch set (${READY_TO_MERGE_KEY} is missing; an older version wrote it), so it does not count.`)
    else out.push(`The ${READY_TO_MERGE_TAG} tag was set on patch set ${v.readyPatchSet} (${READY_TO_MERGE_KEY}), not the current ${v.patchSet}, so it does not count.`)
  } else {
    out.push(`No ${READY_TO_MERGE_TAG} tag.`)
  }
  if (everyoneVoted && !v.reviewers.some((r) => r.vote < 0)) out.push(`State: ${STATE_LABEL[v.state]}.`)
  if (v.staleReadyToMerge) {
    out.push(`The tag is on the change but the state is not Ready to Merge, so it does not count: the badge does not name a merger and nothing waits on one. The owner sees the change under "Tagged but no longer approved" on the Merged tab; asking for the merge again re-tags the current patch set.`)
  }
  if (v.requestedMerger !== null) out.push(`Merge asked of ${v.requestedMerger}${v.mergeRequestedFromMe ? ' (you)' : ''}.`)
  else out.push(`No "${MERGER_TAG_PREFIX}" hashtag names a merger.`)
  out.push(v.canMerge ? 'You can vote +2 on this change.' : 'You cannot vote +2 on this change.')
  return out
}

const SAFE_QUERY_TOKEN = /^[\p{L}\p{N}._%+@/-]+$/u
const SAFE_TAG_TOKEN = /^[\p{L}\p{N}._%+@:/-]+$/u

function queryTermValue(value: string, allowColon = false): string {
  const safe = allowColon ? SAFE_TAG_TOKEN : SAFE_QUERY_TOKEN
  if (value.length > 0 && !value.startsWith('-') && safe.test(value)) return value
  return `"${value.replace(/[\x00-\x1f\x7f]/g, '').replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

function projectScope(projects: string[]): string {
  const terms = projects
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => (p.endsWith('*') ? `projects:${queryTermValue(p.slice(0, -1))}` : `project:${queryTermValue(p)}`))
  return terms.length === 0 ? '' : ` (${terms.join(' OR ')})`
}

/**
 * Searches that together cover everything the board shows.
 *
 * Gerrit's reviewer:/reviewerin: operators exclude WIP changes (observed on
 * 3.11.2; not in the Gerrit docs), and review can happen on WIP patch sets, so
 * the second query scans open WIP changes owned by others; the caller keeps
 * only those where the user is a reviewer. A `reviewer:` tag naming the user
 * (`selfKeys`) is searched for as well, so a primary reviewer who was taken
 * off the change in Gerrit still sees it. The team query fetches the open
 * changes of everyone on any team (`members`, from `teamMembers`) for the
 * team tab; it is empty without a watched team, and
 * the caller then skips it.
 *
 * A private change of another author is never shown, even when the user is
 * a reviewer or CC on it and Gerrit would return it, so every query leaves
 * those out; `isVisibleOnBoard` applies the same rule to the results.
 *
 * `selfRef` is what the queries call the user: `self` for the signed-in
 * account, or an account id when the board is shown as someone else sees it
 * (the Debug page in Settings).
 */
export function dashboardQueries(projects: string[] = [], selfKeys: string[] = [], members: string[] = [], selfRef = 'self'): { direct: string; wipScan: string; merged: string; team: string } {
  const safeSelf = selfRef === 'self' || /^\d+$/.test(selfRef) ? selfRef : 'self'
  const mine = [`owner:${safeSelf}`, `reviewer:${safeSelf}`, `hashtag:${READY_TO_MERGE_TAG}`, ...selfKeys.map((k) => `hashtag:${queryTermValue(reviewerTag(k), true)}`)]
  const owners = normalizeTeam(members).map((k) => `owner:${queryTermValue(k)}`)
  const notOthersPrivate = `(owner:${safeSelf} OR -is:private)`
  return {
    direct: `is:open (${mine.join(' OR ')}) ${notOthersPrivate}`,
    wipScan: `is:open is:wip -owner:${safeSelf} -is:private${projectScope(projects)}`,
    merged: `is:merged (owner:${safeSelf} OR reviewer:${safeSelf}) -age:14d ${notOthersPrivate}`,
    team: owners.length === 0 ? '' : `is:open -owner:${safeSelf} -is:private (${owners.join(' OR ')})${projectScope(projects)}`,
  }
}

/**
 * Whether the board may show a change: everything except a private change
 * owned by someone else. Being a reviewer or CC does not make an exception.
 */
export function isVisibleOnBoard(change: ChangeInfo, selfId: number): boolean {
  return change.is_private !== true || change.owner._account_id === selfId
}

/**
 * The board with one change replaced by a fresh copy, after an action on
 * it: the same rules as `dashboardQueries` decide which list it goes in, or
 * that it leaves the board (abandoned, made private by someone else, the
 * user taken off it). The rest of the board is left as it was, so this
 * is what the UI does after an action instead of fetching everything again.
 */
export function withChange(data: DashboardData, fresh: ChangeInfo, members: string[] = [], projects: string[] = [], now = Date.now()): DashboardData {
  const selfId = data.self._account_id
  const keys = accountKeys(data.self)
  const mine = fresh.owner._account_id === selfId
  const inScope = projects.length === 0 || projects.some(p => projectMatches(p, fresh.project))
  const teamOwned = inScope && normalizeTeam(members).some((k) => accountKeys(fresh.owner).includes(k))
  let list: 'open' | 'merged' | null = null
  if (isVisibleOnBoard(fresh, selfId)) {
    if (fresh.status === 'NEW' && (mine || isReviewer(fresh, selfId) || isTaggedReviewer(fresh, keys) || hasTag(fresh, READY_TO_MERGE_TAG) || teamOwned)) list = 'open'
    else if (fresh.status === 'MERGED' && (mine || isReviewer(fresh, selfId)) &&
      Date.parse(fresh.updated.replace(' ', 'T') + (fresh.updated.endsWith('Z') ? '' : 'Z')) > now - 14 * 24 * 60 * 60 * 1000) list = 'merged'
  }
  const place = (name: 'open' | 'merged', items: ChangeInfo[]): ChangeInfo[] => {
    const at = items.findIndex((c) => c._number === fresh._number)
    if (list !== name) return at === -1 ? items : items.filter((c) => c._number !== fresh._number)
    if (at === -1) return [...items, fresh]
    return items.map((c, i) => (i === at ? fresh : c))
  }
  return { ...data, open: place('open', data.open), merged: place('merged', data.merged) }
}

/** Tagged as a primary reviewer, matched by username or email. */
export function isTaggedReviewer(change: ChangeInfo, keys: string[]): boolean {
  return primaryReviewerKeys(change).some((k) => keys.includes(k))
}

export function isReviewer(change: ChangeInfo, accountId: number): boolean {
  return (change.reviewers?.REVIEWER ?? []).some((r) => r._account_id === accountId)
}

/**
 * Changes that share one Change-Id. Gerrit makes a separate change for each
 * branch (or project) a commit is cherry-picked to, and all of them keep the
 * Change-Id of the original commit.
 */
export interface ChangeFamily {
  /** The shared Change-Id, or the change's own id when Gerrit did not send one. */
  key: string
  /** In the order the caller gave; the first member leads the family. */
  members: ChangeView[]
}

export function familyKey(change: ChangeInfo): string {
  return change.change_id || change.id
}

/**
 * Bucket views by Change-Id without changing their order: a family sits where
 * its first member sits, and members keep their relative order. A change with
 * no cherry-picks is a family of one. Merged members stay in the family, so a
 * card can say that the change is already in on another branch.
 */
export function groupByChangeId(views: ChangeView[]): ChangeFamily[] {
  const families = new Map<string, ChangeFamily>()
  for (const v of views) {
    const key = familyKey(v.change)
    const f = families.get(key)
    if (f) f.members.push(v)
    else families.set(key, { key, members: [v] })
  }
  return [...families.values()]
}

/** Copy sorted by project, then branch, then change number: the row order inside a family card. */
export function sortByBranch(views: ChangeView[]): ChangeView[] {
  return views
    .slice()
    .sort(
      (a, b) =>
        a.change.project.localeCompare(b.change.project) ||
        a.change.branch.localeCompare(b.change.branch) ||
        a.change._number - b.change._number,
    )
}

/**
 * Urgency of a state, most urgent first. The same for the owner and for a
 * reviewer: a negative outcome needs a fix, an open request needs a look, a
 * change being iterated may need attention soon, an approved change only
 * waits for the owner to mark it, and a ready change waits on the merger.
 * Used to decide which branch of a family leads the card.
 */
export const URGENCY: readonly ReviewState[] = [
  'needs-changes',
  // An in-person request is a meeting to arrange, so it leads a family over a request read alone.
  'in-person-review',
  'needs-review',
  'iterating',
  'in-progress',
  'approved',
  'ready-to-merge',
  'merged',
  'abandoned',
]

export function urgency(state: ReviewState): number {
  return URGENCY.indexOf(state)
}

/** The states before a review is asked for: the owner is still working on the change. */
const DRAFT_STATES: readonly ReviewState[] = ['in-progress', 'iterating']

/** Whether the change has reached Needs Review or gone past it, so its commit message is expected to be in order. */
export function pastDraft(state: ReviewState): boolean {
  return !DRAFT_STATES.includes(state)
}

/**
 * How many members of a family are in each state, most urgent state first.
 * Shown on the card header, since the section only says where the lead is.
 */
export function stateTally(members: ChangeView[]): { state: ReviewState; count: number }[] {
  const n = new Map<ReviewState, number>()
  for (const v of members) n.set(v.state, (n.get(v.state) ?? 0) + 1)
  return URGENCY.filter((st) => n.has(st)).map((state) => ({ state, count: n.get(state)! }))
}

/** Sequence headers describe the members, including whose review is still pending. */
export function sequenceTally(members: ChangeView[]): { key: string; state: ReviewState; count: number; label: string }[] {
  return stateTally(members).flatMap(({ state, count }) => {
    if (state !== 'needs-review' || members.every((v) => v.isMine)) {
      return [{ key: state as string, state, count, label: STATE_LABEL[state] }]
    }
    const pending = members.filter((v) => v.state === state && v.needsMyReview).length
    return [
      { key: 'my-review', state, count: pending, label: pending === 1 ? 'needs your review' : 'need your review' },
      { key: 'other-review', state, count: count - pending, label: 'waiting on others' },
    ].filter((t) => t.count > 0)
  })
}

/** Short form of a Change-Id for labels: "I3f2a91c…". */
export function shortChangeId(key: string): string {
  return key.length > 9 ? key.slice(0, 8) + '\u2026' : key
}

/** Row order inside each group. Applies to every tab. */
export type SortId = 'updated' | 'age' | 'patchset' | 'size' | 'new'

export const SORT_OPTIONS: { id: SortId; label: string; title: string }[] = [
  { id: 'updated', label: 'Most recent update', title: 'Changes with the newest activity first' },
  { id: 'age', label: 'Overall age, oldest first', title: 'Oldest changes first, by the date the change was created' },
  { id: 'patchset', label: 'Last patch set, oldest first', title: 'Changes whose current patch set has waited longest first, by the date it was pushed' },
  { id: 'size', label: 'Total size, smallest first', title: 'Smallest changes first, by the lines added and removed against base' },
  { id: 'new', label: 'Patch size, smallest first', title: 'Smallest patch for you to read first: the lines since the patch set you last reviewed, the whole change if you never reviewed it, nothing once you reviewed the current patch set' },
]

export const DEFAULT_SORT: SortId = 'updated'

/** Return a sorted copy. Gerrit timestamps are zero-padded UTC strings, so string order is time order. */
export function sortViews(views: ChangeView[], sort: SortId): ChangeView[] {
  const byNumber = (a: ChangeView, b: ChangeView) => a.change._number - b.change._number
  return views.slice().sort((a, b) => {
    if (sort === 'age') {
      return a.change.created.localeCompare(b.change.created) || byNumber(a, b)
    }
    if (sort === 'patchset') {
      return a.patchSetCreated.localeCompare(b.patchSetCreated) || byNumber(a, b)
    }
    if (sort === 'size') {
      return totalLines(a) - totalLines(b) || byNumber(a, b)
    }
    if (sort === 'new') {
      return unseenLines(a) - unseenLines(b) || totalLines(a) - totalLines(b) || byNumber(a, b)
    }
    return b.change.updated.localeCompare(a.change.updated) || byNumber(b, a)
  })
}

/** Lines the whole change adds and removes against base. */
export function totalLines(v: ChangeView): number {
  return (v.change.insertions ?? 0) + (v.change.deletions ?? 0)
}

/**
 * Lines the user has not looked at: the whole change if they never reviewed
 * it, the lines since their last review when the fetch found them, nothing
 * once they reviewed the current patch set. Without a delta for a partly
 * reviewed change the whole change counts, the safe overestimate.
 */
export function unseenLines(v: ChangeView): number {
  if (v.lastReviewedPatchSet !== null && v.lastReviewedPatchSet >= v.patchSet) return 0
  if (v.sinceReview) return v.sinceReview.insertions + v.sinceReview.deletions
  return totalLines(v)
}

/**
 * Owner groups a filter can name without picking accounts: the user's own
 * changes. Inside or outside the team is not a scope, because the Team
 * tab and External Reviews already split on it (see groupsFor).
 */
export type AuthorScope = 'me'

export const AUTHOR_SCOPES: { id: AuthorScope; label: string; title: string }[] = [{ id: 'me', label: 'Me', title: 'Changes you own' }]

/**
 * What the View menu narrows the rows to. Authors and scopes are one
 * condition: a change passes if its owner is a picked account or falls in a
 * picked scope. Search matches the subject, an exact Gerrit number (with an
 * optional #), a Change-Id prefix, or an exact Gerrit compound ID.
 * Rows are filtered inside each section, so the sections and their order stay.
 */
export interface ViewFilter {
  search: string
  authors: AccountInfo[]
  scopes: AuthorScope[]
  priorityOnly?: boolean
}

export const EMPTY_FILTER: ViewFilter = { search: '', authors: [], scopes: [] }

export function isFilterActive(f: ViewFilter): boolean {
  return f.priorityOnly === true || f.search.trim().length > 0 || f.authors.length > 0 || f.scopes.length > 0
}

function inScope(v: ChangeView, scope: AuthorScope): boolean {
  switch (scope) {
    case 'me':
      return v.isMine
  }
}

export function matchesFilter(v: ChangeView, f: ViewFilter): boolean {
  if (f.priorityOnly && !isPriority(v.change)) return false
  const q = f.search.trim().toLowerCase()
  if (q && !v.change.subject.toLowerCase().includes(q)
    && String(v.change._number) !== q.replace(/^#/, '')
    && !v.change.change_id?.toLowerCase().startsWith(q)
    && v.change.id.toLowerCase() !== q) return false
  if (f.authors.length === 0 && f.scopes.length === 0) return true
  const owner = v.change.owner._account_id
  return f.authors.some((a) => a._account_id === owner) || f.scopes.some((s) => inScope(v, s))
}

export function filterViews(views: ChangeView[], f: ViewFilter): ChangeView[] {
  return isFilterActive(f) ? views.filter((v) => matchesFilter(v, f)) : views
}

export interface OwnerCount {
  account: AccountInfo
  count: number
}

/** The owners of these changes, most changes first, then by name: the first suggestions in the author picker. */
export function ownersOf(views: ChangeView[]): OwnerCount[] {
  const m = new Map<number, OwnerCount>()
  for (const v of views) {
    const o = v.change.owner
    const cur = m.get(o._account_id)
    if (cur) cur.count++
    else m.set(o._account_id, { account: o, count: 1 })
  }
  return [...m.values()].sort((a, b) => b.count - a.count || displayName(a.account).localeCompare(displayName(b.account)))
}

/** Case-insensitive prefix match on any word of the name, or on the username or email. */
export function accountMatches(a: AccountInfo, q: string): boolean {
  const t = q.trim().toLowerCase()
  if (!t) return true
  const words = displayName(a).toLowerCase().split(/\s+/)
  return words.some((w) => w.startsWith(t)) || (a.username?.toLowerCase().startsWith(t) ?? false) || (a.email?.toLowerCase().startsWith(t) ?? false)
}

/*
 * Sequences: changes built on each other on one branch, which reviewers
 * should read in order. Gerrit makes a change of each commit pushed, and the
 * board links a change to the one it is built on through the parent SHA of
 * its current commit, matched against the patch sets of the other changes
 * on the board. The owner turns a set of related changes into a sequence
 * with the `sequence` hashtag on each; the tag only says "show these as one
 * card, in order".
 */

/** The change one is built on, and which of its patch sets: `stale` when that patch set is no longer the parent's current one. */
export interface ParentLink {
  view: ChangeView
  patchSet: number
  stale: boolean
}

/**
 * Changes on one project and branch that are built on each other, in
 * reading order: a base first, then each change after the one it is built
 * on. A fork (two changes built on the same one) lists the lower number
 * first, with its own children after it.
 */
export interface RelatedSet {
  /** The base change's id. */
  key: string
  members: ChangeView[]
  /** By change number: what each member is built on, for the members built on another member. */
  parents: Map<number, ParentLink>
}

/** A sequence: the tagged members of an owner's related set, in reading order. */
export interface Chain extends RelatedSet {
  /** Each step retains its complete Change-Id family when rendered on the board. */
  families?: ChangeFamily[]
  /** A shared family renders once, in the sequence with the oldest base change. */
  references?: ({ key: string; title: string; branch: string; number: number; project: string } | null)[]
  /** Sequences whose steps all reference families already shown in other cards. */
  linkedSequences?: { chain: RelatedSet; related: RelatedSet | null }[]
}

export function chainViews(chain: Chain): ChangeView[] {
  return chain.families ? [...new Set(chain.families.flatMap((f, i) => chain.references?.[i] ? [] : f.members))] : chain.members
}

/** Display sequences with the complete cherry-pick family of each step. */
export function sequenceCards(views: ChangeView[]): Chain[] {
  const families = new Map(groupByChangeId(views.filter(v => !v.isPrivate)).map((f) => [f.key, { ...f, members: sortByBranch(f.members) }]))
  const chains = sequenceChains(views).sort((a, b) => a.members[0]!.change._number - b.members[0]!.change._number || a.key.localeCompare(b.key))
  const owner = new Map<string, Chain>()
  for (const chain of chains) for (const v of chain.members) {
    const key = familyKey(v.change)
    if (!owner.has(key)) owner.set(key, chain)
  }
  const cards: Chain[] = chains.map((chain) => ({
    ...chain,
    families: chain.members.map((v) => families.get(familyKey(v.change))!),
    references: chain.members.map((v) => {
      const other = owner.get(familyKey(v.change))!
      const original = other.members.find((member) => familyKey(member.change) === familyKey(v.change))!
      return other === chain ? null : { key: other.key, title: chainTitle(other), branch: other.members[0]!.change.branch, number: original.change._number, project: original.change.project }
    }),
  }))
  for (const card of cards) {
    if (chainViews(card).length > 0) continue
    const host = cards.find((c) => c.key === card.references!.find((r) => r !== null)!.key)!
    host.linkedSequences ??= []
    host.linkedSequences.push({ chain: card, related: relatedSetOf(views, card.members[0]!.change, true) })
  }
  return cards.filter((card) => chainViews(card).length > 0)
}

export function isSequenced(change: ChangeInfo): boolean {
  return !change.is_private && hasTag(change, SEQUENCE_TAG)
}

/** The parent SHA of the current commit, when Gerrit sent the commit. */
function parentSha(change: ChangeInfo): string | null {
  const rev = change.current_revision ? change.revisions?.[change.current_revision] : undefined
  return rev?.commit?.parents?.[0]?.commit ?? null
}

/**
 * What each change is built on, among `views`: by change number, the change
 * whose patch set is the parent commit. Only changes on the same project
 * and branch are linked: a change on another branch with the same parent
 * is a cherry-pick, not a step. A parent with no change on the board is
 * not listed.
 */
export function parentLinks(views: ChangeView[]): Map<number, ParentLink> {
  const bySha = new Map<string, { view: ChangeView; patchSet: number }>()
  // The same commit may exist on another branch or in another project.
  // Index within the dependency's scope so unrelated results cannot replace it.
  const key = (v: ChangeView, sha: string) => JSON.stringify([v.change.project, v.change.branch, sha])
  for (const v of views) {
    for (const [sha, r] of Object.entries(v.change.revisions ?? {})) bySha.set(key(v, sha), { view: v, patchSet: r._number })
  }
  const out = new Map<number, ParentLink>()
  for (const v of views) {
    const sha = parentSha(v.change)
    const p = sha ? bySha.get(key(v, sha)) : undefined
    if (!p || p.view === v) continue
    if (p.view.change.project !== v.change.project || p.view.change.branch !== v.change.branch) continue
    out.set(v.change._number, { view: p.view, patchSet: p.patchSet, stale: p.patchSet < p.view.patchSet })
  }
  return out
}

/**
 * The connected sets of `views` under `parents`, each in reading order,
 * base first. A change with no parent or child among the views is left
 * out: it is an ordinary card. `parents` is normally `parentLinks(views)`;
 * a caller can pass a subset of the links to cut the sets differently.
 */
export function relatedSets(views: ChangeView[], parents: Map<number, ParentLink> = parentLinks(views)): RelatedSet[] {
  const children = new Map<number, ChangeView[]>()
  const has = new Set(views.map((v) => v.change._number))
  for (const v of views) {
    const p = parents.get(v.change._number)
    if (!p || !has.has(p.view.change._number)) continue
    const list = children.get(p.view.change._number) ?? []
    list.push(v)
    children.set(p.view.change._number, list)
  }
  const byNumber = (a: ChangeView, b: ChangeView) => a.change._number - b.change._number
  const seen = new Set<number>()
  const out: RelatedSet[] = []
  // A base: a change with no parent among the views. Its set is everything reachable through children.
  for (const base of [...views].sort(byNumber)) {
    const n = base.change._number
    if (seen.has(n) || (parents.has(n) && has.has(parents.get(n)!.view.change._number))) continue
    const members: ChangeView[] = []
    const walk = (v: ChangeView) => {
      if (seen.has(v.change._number)) return
      seen.add(v.change._number)
      members.push(v)
      for (const c of (children.get(v.change._number) ?? []).sort(byNumber)) walk(c)
    }
    walk(base)
    if (members.length < 2) continue
    const own = new Map<number, ParentLink>()
    for (const m of members) {
      const p = parents.get(m.change._number)
      if (p) own.set(m.change._number, p)
    }
    out.push({ key: base.change.id, members, parents: own })
  }
  return out
}

/**
 * The sequences on the board: tagged members of each owner's unmerged
 * related set, in reading order. Untagged changes keep the set connected
 * but are omitted from the sequence. Owner boundaries and private changes
 * separate sets; fewer than two tagged members stay ordinary cards.
 * Closed public steps can remain as context while a tagged member is open.
 */
export function sequenceChains(views: ChangeView[]): Chain[] {
  views = views.filter(v => !v.isPrivate)
  const links = parentLinks(views)
  const own = new Map<number, ParentLink>()
  for (const v of views) {
    const p = links.get(v.change._number)
    if (p && p.view.change.owner._account_id === v.change.owner._account_id) own.set(v.change._number, p)
  }
  return relatedSets(views, own).flatMap((set) => {
    const members = set.members.filter((v) => isSequenced(v.change))
    // Keep closed steps as context until the last tagged member closes.
    if (members.length < 2 || !members.some((v) => v.change.status === 'NEW')) return []
    // Keep actual commit dependencies for rebase notes, including omitted parents.
    const parents = new Map<number, ParentLink>()
    for (const v of members) {
      const p = set.parents.get(v.change._number)
      if (p) parents.set(v.change._number, p)
    }
    return [{ key: members[0]!.change.id, members, parents }]
  })
}

/**
 * The sets the owner could make a sequence of: their open changes built on
 * each other, with no member in a sequence yet. A set with tags left on it
 * that make no sequence (a lone tagged change) is still offered, since its
 * sequence card, and the Edit button on it, do not exist.
 */
export function sequenceCandidates(views: ChangeView[], selfId: number): RelatedSet[] {
  const mine = views.filter((v) => !v.isPrivate && v.change.status === 'NEW' && v.change.owner._account_id === selfId)
  const chained = new Set(sequenceChains(views).flatMap((c) => c.members))
  return relatedSets(mine).filter((s) => !s.members.some((v) => chained.has(v)))
}

/** The owner's related set for the picker. Existing sequences can include closed steps as context. */
export function relatedSetOf(views: ChangeView[], change: ChangeInfo, includeClosed = false): RelatedSet | null {
  const same = views.filter((v) => !v.isPrivate && (includeClosed || v.change.status === 'NEW') && v.change.project === change.project && v.change.branch === change.branch && v.change.owner._account_id === change.owner._account_id)
  return relatedSets(same).find((s) => s.members.some((v) => v.change._number === change._number)) ?? null
}

/** The card's title: the topic when the members share one, else the first and last change numbers. */
export function chainTitle(chain: RelatedSet): string {
  const topics = new Set(chain.members.map((v) => v.change.topic ?? ''))
  const [topic] = topics
  if (topics.size === 1 && topic) return topic
  return `#${chain.members[0]!.change._number} to #${chain.members.at(-1)!.change._number}`
}

/** Next pending pass-around member in reading order, then an in-person request. */
export function nextInChain(chain: Chain): ChangeView | null {
  let inPerson: ChangeView | null = null
  for (const [i, member] of chain.members.entries()) {
    if (chain.references?.[i]) continue
    const family = chain.families?.[i]?.members ?? [member]
    const candidates = [member, ...family.filter((v) => v !== member)]
    const next = candidates.find((v) => v.needsMyReview && v.state === 'needs-review')
    if (next) return next
    inPerson ??= candidates.find((v) => v.needsMyReview) ?? null
  }
  return inPerson
}

/** A step is complete only when every branch in its family is approved or merged. */
export function chainStepStatus(chain: Chain, index: number, next = nextInChain(chain)): { done: boolean; next: boolean } {
  const members = chain.families?.[index]?.members ?? [chain.members[index]!]
  return {
    done: members.every((v) => v.state === 'approved' || v.state === 'ready-to-merge' || v.state === 'merged'),
    next: !chain.references?.[index] && members.some((v) => v === next),
  }
}

/** The key a change is counted under: its sequence when it is in one, else its Change-Id family. */
export function cardKeys(views: ChangeView[]): Map<ChangeView, string> {
  const out = new Map<ChangeView, string>()
  for (const v of views) out.set(v, familyKey(v.change))
  const chains = sequenceCards(views)
  for (const c of chains) for (const v of chainViews(c)) out.set(v, 'seq:' + c.key)
  return out
}

/**
 * The member anchoring each sequence card. Dedicated sections and Needs
 * Review use section order and the first eligible member in sequence order.
 * Other tabs retain state urgency, with ties going to the earlier section.
 */
export function chainLeads(groups: Group[], chains: Chain[]): Map<string, ChangeView> {
  const keyOf = new Map<ChangeView, string>()
  for (const c of chains) for (const v of chainViews(c)) keyOf.set(v, c.key)
  const lead = new Map<string, ChangeView>()
  const sectionLed = new Set<string>()
  for (const g of groups) {
    if (g.sequencePlacement === 'section') {
      const eligible = new Set(g.items)
      for (const c of chains) {
        if (sectionLed.has(c.key)) continue
        const first = chainViews(c).find((v) => eligible.has(v))
        if (first) {
          lead.set(c.key, first)
          sectionLed.add(c.key)
        }
      }
      continue
    }
    for (const v of g.items) {
      const key = keyOf.get(v)
      if (key === undefined) continue
      if (sectionLed.has(key)) continue
      const cur = lead.get(key)
      if (!cur || urgency(v.state) < urgency(cur.state)) lead.set(key, v)
    }
  }
  return lead
}
