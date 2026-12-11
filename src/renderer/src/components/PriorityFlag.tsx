import { PRIORITY_TAG } from '../../../shared/constants.ts'
import { isPriority } from '../../../shared/model.ts'
import type { ChangeAction, ChangeInfo } from '../../../shared/types.ts'
import { FlagIcon } from './Icons.tsx'
import { TooltipButton } from './Tooltip.tsx'

export function PriorityFlag({ change, onAct, compact = false }: {
  change: ChangeInfo
  onAct: (action: ChangeAction) => Promise<void>
  compact?: boolean
}) {
  if (change.status === 'MERGED') return null
  const priority = isPriority(change)
  const label = priority ? `Clear priority on #${change._number}` : `Mark #${change._number} as priority`
  return (
    <TooltipButton
      className="priority-flag"
      title={label}
      aria-label={label}
      aria-pressed={priority}
      onClick={(event) => {
        event.stopPropagation()
        const tags = priority ? { remove: [PRIORITY_TAG] } : { add: [PRIORITY_TAG] }
        void onAct({ type: 'hashtag', id: change._number, ...tags })
      }}
    >
      <FlagIcon />
      {priority && !compact && <span>Priority</span>}
    </TooltipButton>
  )
}
