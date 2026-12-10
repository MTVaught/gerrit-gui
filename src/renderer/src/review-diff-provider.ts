import { Range, type editor, type IDisposable } from 'monaco-editor/editor/editor.api'
import { DetailedLineRangeMapping, RangeMapping } from 'monaco-editor/editor/common/diff/rangeMapping'
import { LineRange } from 'monaco-editor/editor/common/core/ranges/lineRange'
import type { ReviewServerDiff } from './review-diff.ts'

const EMPTY_DIFF: ReviewServerDiff = { identical: true, changes: [] }

function toDocumentDiff(diff: ReviewServerDiff) {
  return {
    identical: diff.identical,
    quitEarly: false,
    moves: [],
    changes: diff.changes.map((change) => new DetailedLineRangeMapping(
      new LineRange(...change.original),
      new LineRange(...change.modified),
      change.innerChanges.map((inner) => new RangeMapping(Range.lift(inner.original), Range.lift(inner.modified))),
    )),
  }
}

/** Supply Gerrit's server-computed diff directly to Monaco while retaining the full models. */
export function reviewDiffProvider() {
  let current: ReviewServerDiff = EMPTY_DIFF
  const listeners = new Set<() => void>()
  return {
    onDidChange(listener: () => void): IDisposable {
      listeners.add(listener)
      return { dispose: () => { listeners.delete(listener) } }
    },
    computeDiff() {
      return Promise.resolve(toDocumentDiff(current))
    },
    configure(diff: ReviewServerDiff, notify = true) {
      if (current === diff) return
      current = diff
      if (!notify) return
      // Monaco may resubscribe during notification. Iterate a snapshot.
      for (const listener of [...listeners]) listener()
    },
    dispose() {
      listeners.clear()
    },
  }
}

// Model identity isolates providers across files and comparisons. Monaco's public
// diffAlgorithm option only supports built-ins, so use its provider factory.
const diffs = new WeakMap<editor.ITextModel, ReviewServerDiff>()
const providers = new WeakMap<editor.ITextModel, ReturnType<typeof reviewDiffProvider>>()
export function configureReviewDiff(model: editor.ITextModel, diff: ReviewServerDiff) {
  diffs.set(model, diff)
  providers.get(model)?.configure(diff)
}
export const reviewDiffFactory = {
  createDiffProvider() {
    const provider = reviewDiffProvider()
    const compute = provider.computeDiff
    let registered = false
    return {
      ...provider,
      computeDiff(original: editor.ITextModel) {
        if (!registered) {
          registered = true
          providers.set(original, provider)
          provider.configure(diffs.get(original) ?? EMPTY_DIFF, false)
          original.onWillDispose(() => { provider.dispose(); providers.delete(original) })
        }
        return compute()
      },
    }
  },
}
