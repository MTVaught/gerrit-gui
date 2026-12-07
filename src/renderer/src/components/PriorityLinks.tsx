import type { ReactNode } from 'react'
import { chainTitle, type Chain } from '../../../shared/model.ts'
import type { ChangeView } from '../../../shared/types.ts'

export interface SequenceLocation {
  chain: Chain
  index: number
}

export const priorityCardId = (id: number) => `priority-card:${id}`
export const priorityStepId = (id: number) => `priority-step:${id}`
export const showSequenceId = (id: number) => `priority-show-sequence:${id}`

export function focusBoardItem(id: string) {
  const item = document.getElementById(id)
  item?.focus({ preventScroll: true })
  item?.scrollIntoView({ block: 'center' })
}

export function PrioritySequenceLink({ view, location, onShow }: {
  view: ChangeView
  location: SequenceLocation
  onShow: (id: number) => void
}) {
  const id = view.change._number
  const { chain, index } = location
  const parent = chain.parents.get(id)
  return (
    <div className="priority-sequence-link muted">
      <span>
        Step {index + 1} of {chain.members.length} · {chainTitle(chain)}
        {parent && ` · Built on #${parent.view.change._number}`}
      </span>{' '}
      <button id={showSequenceId(id)} className="link" aria-label={`Show sequence for #${id}`} onClick={(event) => {
        event.stopPropagation()
        onShow(id)
      }}>Show sequence</button>
    </div>
  )
}

export function PriorityReference({ view, step, branch }: { view: ChangeView; step?: ReactNode; branch?: boolean }) {
  const { _number: id, subject, branch: name } = view.change
  return (
    <span className="priority-reference">
      {step}
      <button id={priorityStepId(id)} className="link" onClick={() => focusBoardItem(priorityCardId(id))}>
        {branch ? name : subject} · #{id}
      </button>
      <span className="muted">In Priority</span>
    </span>
  )
}
