import type { IRange } from 'monaco-editor/editor/editor.api'
import type { DiffIntralineSpan, ReviewDiff } from '../../shared/types.ts'

export interface ReviewDiffInnerChange {
  original: IRange
  modified: IRange
}

export interface ReviewDiffChange {
  /** One-based [startLine, endLineExclusive] in original. */
  original: [number, number]
  /** One-based [startLine, endLineExclusive] in modified. */
  modified: [number, number]
  innerChanges: ReviewDiffInnerChange[]
}

export interface ReviewServerDiff {
  identical: boolean
  changes: ReviewDiffChange[]
}

/**
 * Decode Gerrit DiffIntralineInfo ([skip, mark] pairs counting an implied '\n'
 * after each line) into per-line 1-based Monaco ranges strictly inside the chunk.
 */
export function decodeIntralineSpans(lines: string[], startLine: number, edits?: DiffIntralineSpan[]): IRange[] {
  if (!edits?.length || !lines.length) return []
  const ranges: IRange[] = []
  let lineIdx = 0
  let col = 0

  for (const [rawSkip, rawMark] of edits) {
    let skip = Math.max(0, rawSkip)
    while (skip > 0 && lineIdx < lines.length) {
      const available = lines[lineIdx]!.length + 1 - col
      if (skip < available) {
        col += skip
        skip = 0
      } else {
        skip -= available
        lineIdx++
        col = 0
      }
    }

    let mark = Math.max(0, rawMark)
    while (mark > 0 && lineIdx < lines.length) {
      const lineLength = lines[lineIdx]!.length
      const available = lineLength + 1 - col
      const take = Math.min(mark, available)
      const startCol = col
      const endCol = Math.min(col + take, lineLength)
      if (endCol > startCol) {
        ranges.push({
          startLineNumber: startLine + lineIdx,
          startColumn: startCol + 1,
          endLineNumber: startLine + lineIdx,
          endColumn: endCol + 1,
        })
      }
      mark -= take
      if (take === available) {
        lineIdx++
        col = 0
      } else {
        col += take
      }
    }
  }
  return ranges
}

function emptyRange(lineNumber: number, column = 1): IRange {
  return { startLineNumber: lineNumber, startColumn: column, endLineNumber: lineNumber, endColumn: column }
}

/**
 * Pair Gerrit's independent edit_a and edit_b highlights into Monaco RangeMappings
 * while keeping line alignment top-aligned within a replace chunk.
 */
function pairIntralineRanges(
  origStart: number,
  aLines: string[],
  aRanges: IRange[],
  modStart: number,
  bLines: string[],
  bRanges: IRange[],
): ReviewDiffInnerChange[] {
  if (!aRanges.length && !bRanges.length) return []
  const aByLine = new Map<number, IRange[]>()
  const bByLine = new Map<number, IRange[]>()
  for (const range of aRanges) {
    const rel = range.startLineNumber - origStart
    const list = aByLine.get(rel)
    if (list) list.push(range); else aByLine.set(rel, [range])
  }
  for (const range of bRanges) {
    const rel = range.startLineNumber - modStart
    const list = bByLine.get(rel)
    if (list) list.push(range); else bByLine.set(rel, [range])
  }

  const paired: ReviewDiffInnerChange[] = []
  let lastOrigRel = 0
  let lastModRel = 0
  const sharedLines = Math.min(aLines.length, bLines.length)
  const maxLines = Math.max(aLines.length, bLines.length)
  for (let rel = 0; rel < maxLines; rel++) {
    const aList = aByLine.get(rel) ?? []
    const bList = bByLine.get(rel) ?? []
    if (!aList.length && !bList.length) continue
    // Anchor asymmetric late edits on a shared non-empty line so Monaco's first
    // inner-hunk alignment pass cannot insert diagonal padding above line 0.
    if (!paired.length && rel >= sharedLines) {
      let anchorRel = 0
      for (let r = 0; r < sharedLines; r++) {
        if (aLines[r]!.length > 0) { anchorRel = r; break }
      }
      paired.push({ original: emptyRange(origStart + anchorRel, 1), modified: emptyRange(modStart + anchorRel, 1) })
      lastOrigRel = anchorRel
      lastModRel = anchorRel
    }
    let lastOrigCol = 1
    let lastModCol = 1
    const count = Math.max(aList.length, bList.length)
    for (let i = 0; i < count; i++) {
      const original = aList[i] ?? (rel < aLines.length
        ? emptyRange(origStart + rel, lastOrigCol)
        : emptyRange(origStart + lastOrigRel, aLines[lastOrigRel]!.length + 1))
      const modified = bList[i] ?? (rel < bLines.length
        ? emptyRange(modStart + rel, lastModCol)
        : emptyRange(modStart + lastModRel, bLines[lastModRel]!.length + 1))
      lastOrigRel = original.endLineNumber - origStart
      lastModRel = modified.endLineNumber - modStart
      lastOrigCol = original.endColumn
      lastModCol = modified.endColumn
      paired.push({ original, modified })
    }
  }
  return paired
}

/** Convert Gerrit's server-computed DiffInfo directly into Monaco diff changes. */
export function gerritDiff(diff: ReviewDiff): ReviewServerDiff {
  const changes: ReviewDiffChange[] = []
  let origLine = 1
  let modLine = 1
  let identical = true

  function append(change: ReviewDiffChange) {
    const previous = changes.at(-1)
    // Monaco requires an unchanged line between hunks. Joining adjacent server
    // chunks keeps their alignment, intraline highlights, and rebase metadata intact.
    if (previous && previous.original[1] === change.original[0] && previous.modified[1] === change.modified[0]) {
      previous.original[1] = change.original[1]
      previous.modified[1] = change.modified[1]
      for (const inner of change.innerChanges) previous.innerChanges.push(inner)
    } else changes.push(change)
  }

  const useIntraline = diff.intraline_status !== 'TIMEOUT' && diff.intraline_status !== 'FAILURE'
  for (const chunk of diff.content) {
    if (chunk.skip) throw new Error('The diff is missing file content')
    if (chunk.ab) {
      origLine += chunk.ab.length
      modLine += chunk.ab.length
      continue
    }
    const a = chunk.a ?? []
    const b = chunk.b ?? []
    if (chunk.common && a.length === b.length) {
      if (a.some((line, index) => line !== b[index])) identical = false
      origLine += a.length
      modLine += b.length
      continue
    }
    if (!a.length && !b.length) continue
    identical = false
    const origStart = origLine
    const modStart = modLine
    origLine += a.length
    modLine += b.length
    const innerChanges = useIntraline && a.length && b.length
      ? pairIntralineRanges(
          origStart, a, decodeIntralineSpans(a, origStart, chunk.edit_a),
          modStart, b, decodeIntralineSpans(b, modStart, chunk.edit_b),
        )
      : []
    append({
      original: [origStart, origLine],
      modified: [modStart, modLine],
      innerChanges,
    })
  }
  return { identical, changes }
}
