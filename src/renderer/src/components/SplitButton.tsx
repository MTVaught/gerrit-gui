import { TooltipButton } from './Tooltip.tsx'
import { useRef, useState } from 'react'
import { actionClass, type ActionSpec } from './actions.ts'
import { OwnerReviewOptions } from './OwnerReviewOptions.tsx'
import { SplitMenu } from './SplitMenu.tsx'

/**
 * An owner's button with two parts: the main part runs the spec's default
 * action, the caret opens a menu of the other choices (`spec.split`). Used
 * for "Request review", whose default is a pass-around review and whose menu
 * offers the in-person kind, and for "Withdraw request", whose menu switches
 * the kind of the open request. Same open/close behaviour as the reviewer's
 * split button.
 */
export function SplitButton(props: { spec: ActionSpec; small?: boolean }) {
  const { spec } = props
  const items = spec.split ?? []
  const [open, setOpen] = useState(false)
  const wrap = useRef<HTMLDivElement>(null)
  const close = () => setOpen(false)

  const size = props.small ? 'sm' : ''
  return (
    <div className="split" ref={wrap}>
      <button className={actionClass(spec, `split-main ${size}`)} disabled={spec.disabled} title={spec.title} onClick={spec.run}>
        {props.small ? spec.short : spec.label}
      </button>
      <TooltipButton
        className={actionClass(spec, `split-caret ${size}`)}
        disabled={spec.disabled && !spec.reviewOptions?.length}
        title="Other choices"
        aria-label="Other choices"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        ▾
      </TooltipButton>
      {open && (
        <SplitMenu anchor={wrap} className={spec.reviewOptions?.length ? 'owner-review-menu' : ''} onClose={close}>
          {items.map((m) => (
            <button
              key={m.key}
              role="menuitem"
              className="menu-item"
              title={m.title}
              disabled={spec.disabled}
              onClick={() => {
                close()
                m.run()
              }}
            >
              <span>{m.label}</span>
              {m.detail && <span className="muted">{m.detail}</span>}
            </button>
          ))}
          <OwnerReviewOptions items={spec.reviewOptions} close={close} />
        </SplitMenu>
      )}
    </div>
  )
}
