import { IN_PERSON_REVIEW_KEY, READY_TO_MERGE_KEY, READY_TO_MERGE_TAG, REVIEW_REQUESTED_KEY, SEQUENCE_TAG } from './constants.ts'
import { accountKey, accountKeys, mergerTag, preferredKey, requestedPatchSetsValue, reviewerTag } from './model.ts'
import type { AccountInfo, ChangeAction, ChangeInfo } from './types.ts'

export interface OptimisticContext {
  selfId: number
  resolveAccount?: (key: string) => AccountInfo | null
  knownChanges?: ReadonlyMap<number, ChangeInfo>
}

export function affectedChangeIds(action: ChangeAction): number[] {
  return action.type === 'setSequence' ? [action.id, ...action.add, ...action.remove] : [action.id]
}

function updateHashtags(existing: string[] | undefined, add?: string[], remove?: string[]): string[] {
  const drop = new Set(remove ?? [])
  const out = (existing ?? []).filter(tag => !drop.has(tag))
  for (const tag of add ?? []) {
    if (!out.includes(tag)) out.push(tag)
  }
  return out
}

function updateCustomKeyedValues(
  existing: Record<string, string> | undefined,
  add: Record<string, string> = {},
  remove: string[] = [],
): Record<string, string> {
  const next: Record<string, string> = { ...(existing ?? {}) }
  for (const key of remove) delete next[key]
  for (const [key, value] of Object.entries(add)) next[key] = value
  return next
}

function findReviewerOnChange(change: ChangeInfo, ref: string): AccountInfo | null {
  const trimmed = ref.trim()
  const key = accountKey(trimmed)
  for (const account of change.reviewers?.REVIEWER ?? []) {
    if (String(account._account_id) === trimmed || accountKeys(account).includes(key)) return account
  }
  return null
}

function addReviewerAccount(change: ChangeInfo, account: AccountInfo | null): ChangeInfo {
  if (!account || account._account_id === change.owner._account_id) return change
  const current = change.reviewers?.REVIEWER ?? []
  if (current.some(r => r._account_id === account._account_id)) return change
  return {
    ...change,
    reviewers: {
      ...change.reviewers,
      REVIEWER: [...current, account],
    },
  }
}

function removeReviewerAccount(change: ChangeInfo, accountId: number): ChangeInfo {
  const current = change.reviewers?.REVIEWER ?? []
  if (!current.some(r => r._account_id === accountId)) return change
  return {
    ...change,
    reviewers: {
      ...change.reviewers,
      REVIEWER: current.filter(r => r._account_id !== accountId),
    },
  }
}

function applyAddPrimary(change: ChangeInfo, reviewer: string, resolveAccount?: (key: string) => AccountInfo | null): ChangeInfo {
  const account = resolveAccount?.(reviewer) ?? findReviewerOnChange(change, reviewer)
  const trimmed = reviewer.trim()
  const key = (account ? preferredKey(account) : null) ?? (/^\d+$/.test(trimmed) ? null : accountKey(trimmed))
  let next = addReviewerAccount(change, account)
  if (key) {
    next = { ...next, hashtags: updateHashtags(next.hashtags, [reviewerTag(key)]) }
  }
  return next
}

/**
 * Compute the expected local ChangeInfo immediately after a dashboard action,
 * before the Gerrit server responds. Reconciled with NoteDb detail once the
 * write settles, and rolled back automatically if the write fails.
 */
export function applyOptimisticAction(change: ChangeInfo, action: ChangeAction, ctx: OptimisticContext): ChangeInfo {
  switch (action.type) {
    case 'requestReview': {
      if (change._number !== action.id) return change
      const hashtags = action.clearTags?.length ? updateHashtags(change.hashtags, undefined, action.clearTags) : change.hashtags
      const custom_keyed_values = updateCustomKeyedValues(
        change.custom_keyed_values,
        {
          [REVIEW_REQUESTED_KEY]: requestedPatchSetsValue(action.history, action.patchSet),
          ...(action.inPerson ? { [IN_PERSON_REVIEW_KEY]: String(action.patchSet) } : {}),
        },
        [
          ...(action.inPerson ? [] : [IN_PERSON_REVIEW_KEY]),
          ...(action.clearTags?.length ? [READY_TO_MERGE_KEY] : []),
        ],
      )
      return { ...change, hashtags, custom_keyed_values }
    }
    case 'setReviewKind': {
      if (change._number !== action.id) return change
      const custom_keyed_values = updateCustomKeyedValues(
        change.custom_keyed_values,
        action.inPerson ? { [IN_PERSON_REVIEW_KEY]: String(action.patchSet) } : {},
        action.inPerson ? [] : [IN_PERSON_REVIEW_KEY],
      )
      return { ...change, custom_keyed_values }
    }
    case 'requestMerge': {
      if (change._number !== action.id) return change
      const account = ctx.resolveAccount?.(action.merger) ?? null
      const key = (account ? preferredKey(account) : null) ?? accountKey(action.merger)
      const tag = mergerTag(key)
      const remove = (action.replace ?? []).filter(t => t !== tag)
      const hashtags = updateHashtags(change.hashtags, [READY_TO_MERGE_TAG, tag], remove)
      const custom_keyed_values = updateCustomKeyedValues(change.custom_keyed_values, { [READY_TO_MERGE_KEY]: String(action.patchSet) })
      return { ...change, hashtags, custom_keyed_values }
    }
    case 'withdrawReview': {
      if (change._number !== action.id) return change
      const keep = action.history.slice(0, -1)
      const custom_keyed_values = updateCustomKeyedValues(
        change.custom_keyed_values,
        keep.length > 0 ? { [REVIEW_REQUESTED_KEY]: keep.join(',') } : {},
        [...(keep.length > 0 ? [] : [REVIEW_REQUESTED_KEY]), IN_PERSON_REVIEW_KEY],
      )
      return { ...change, custom_keyed_values }
    }
    case 'setWip':
      return change._number === action.id ? { ...change, work_in_progress: action.wip } : change
    case 'setPrivate': {
      if (change._number !== action.id) return change
      const hashtags = action.private ? updateHashtags(change.hashtags, undefined, [SEQUENCE_TAG]) : change.hashtags
      return { ...change, is_private: action.private, hashtags }
    }
    case 'abandon':
      return change._number === action.id ? { ...change, status: 'ABANDONED' } : change
    case 'hashtag': {
      if (change._number !== action.id) return change
      if (action.add?.includes(SEQUENCE_TAG) && change.is_private) return change
      return { ...change, hashtags: updateHashtags(change.hashtags, action.add, action.remove) }
    }
    case 'setSequence': {
      if (action.add.includes(change._number)) {
        return { ...change, hashtags: updateHashtags(change.hashtags, [SEQUENCE_TAG]) }
      }
      if (action.remove.includes(change._number)) {
        return { ...change, hashtags: updateHashtags(change.hashtags, undefined, [SEQUENCE_TAG]) }
      }
      return change
    }
    case 'addReviewer':
      return change._number === action.id ? addReviewerAccount(change, ctx.resolveAccount?.(action.reviewer) ?? null) : change
    case 'addReviewers': {
      if (change._number !== action.id) return change
      return action.reviewers.reduce((acc, reviewer) => addReviewerAccount(acc, ctx.resolveAccount?.(reviewer) ?? null), change)
    }
    case 'removeReviewer':
      return change._number === action.id ? removeReviewerAccount(change, action.accountId) : change
    case 'addPrimaryReviewer':
      return change._number === action.id ? applyAddPrimary(change, action.reviewer, ctx.resolveAccount) : change
    case 'addPrimaryReviewers': {
      if (change._number !== action.id) return change
      return action.reviewers.reduce((acc, reviewer) => applyAddPrimary(acc, reviewer, ctx.resolveAccount), change)
    }
    case 'removePrimaryReviewer': {
      if (change._number !== action.id) return change
      let next: ChangeInfo = { ...change, hashtags: updateHashtags(change.hashtags, undefined, [reviewerTag(action.key)]) }
      if (action.accountId !== undefined && change.owner._account_id === ctx.selfId) {
        next = removeReviewerAccount(next, action.accountId)
      }
      return next
    }
  }
}

/**
 * Returns an optimistic patcher for `DashboardCache.mutate`, or undefined when
 * a known server precondition would reject the action (such as adding a private
 * change to a sequence).
 */
export function optimisticPatch(action: ChangeAction, ctx: OptimisticContext): ((change: ChangeInfo) => ChangeInfo) | undefined {
  if (action.type === 'setSequence' && ctx.knownChanges) {
    if (action.add.some(id => ctx.knownChanges!.get(id)?.is_private)) return undefined
  }
  return change => applyOptimisticAction(change, action, ctx)
}
