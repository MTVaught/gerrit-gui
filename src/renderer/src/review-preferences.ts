import { defaultReviewPreferences, parseReviewPreferences, type ReviewPreferences } from '../../shared/review-preferences.ts'
export * from '../../shared/review-preferences.ts'
const key = 'local-review-diff-preferences'
export function loadReviewPreferences(): ReviewPreferences {
  try { return parseReviewPreferences(JSON.parse(localStorage.getItem(key) ?? 'null')) }
  catch { return { ...defaultReviewPreferences } }
}
export function saveReviewPreferences(preferences: ReviewPreferences): void {
  localStorage.setItem(key, JSON.stringify(preferences))
}

export type ReviewPreferenceErrors = Partial<Record<keyof ReviewPreferences | 'diffTheme', string>>
export type ChangeReviewPreference = <K extends keyof ReviewPreferences>(name: K, value: ReviewPreferences[K]) => boolean

/** Publish only validated, persisted changes. The caller retains its current state on failure. */
export function updateReviewPreference<K extends keyof ReviewPreferences>(
  current: ReviewPreferences, name: K, value: ReviewPreferences[K],
  persist: (preferences: ReviewPreferences) => void = saveReviewPreferences,
): ReviewPreferences {
  const next = parseReviewPreferences({ ...current, [name]: value })
  if (next[name] !== value) throw new Error('Invalid review preference')
  persist(next)
  return next
}
