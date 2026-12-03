import { Fragment, useState, type ReactNode } from 'react'
import type { Chain } from '../../../shared/model.ts'

export function SequenceRows({ chain, collapseContext, columns, renderStep }: {
  chain: Chain
  collapseContext: boolean
  columns?: number
  renderStep: (index: number) => ReactNode
}) {
  const renderMember = (index: number) => (
    <Fragment key={chain.members[index]!.change.id}>{renderStep(index)}</Fragment>
  )
  if (!collapseContext) return chain.members.map((_, index) => renderMember(index))

  const needsReview = chain.members.map((member, index) =>
    !chain.references?.[index] &&
    (chain.families?.[index]?.members ?? [member]).some((view) => view.needsMyReview),
  )
  const rows: ReactNode[] = []
  for (let start = 0; start < chain.members.length;) {
    if (needsReview[start]) {
      rows.push(renderMember(start))
      start++
      continue
    }
    let end = start + 1
    while (end < chain.members.length && !needsReview[end]) end++
    const key = JSON.stringify([chain.members[start]!.change.id, chain.members[end - 1]!.change.id])
    rows.push(
      <SequenceGap key={key} start={start} end={end} columns={columns} renderMember={renderMember} />,
    )
    start = end
  }
  return rows
}

function SequenceGap({ start, end, columns, renderMember }: {
  start: number
  end: number
  columns?: number
  renderMember: (index: number) => ReactNode
}) {
  const [expanded, setExpanded] = useState(false)
  const count = end - start
  const label = count === 1 ? `1 context change · step ${end}` : `${count} context changes · steps ${start + 1}–${end}`
  const toggle = (
    <button type="button" className="btn subtle sequence-gap-toggle" aria-expanded={expanded} onClick={() => setExpanded((value) => !value)}>
      <span className="sequence-gap-arrow" aria-hidden="true">{expanded ? '▾' : '▸'}</span>
      {expanded ? 'Hide' : 'Show'} {label}
    </button>
  )
  return (
    <>
      {columns ? (
        <tr className="sequence-gap"><td colSpan={columns}>{toggle}</td></tr>
      ) : (
        <div className="sequence-gap">{toggle}</div>
      )}
      {expanded && Array.from({ length: count }, (_, offset) => renderMember(start + offset))}
    </>
  )
}
