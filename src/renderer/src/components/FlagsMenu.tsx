import { TooltipButton } from './Tooltip.tsx'
import { useRef, useState } from 'react'
import { actionClass, type ActionSpec, type ConfirmSpec, type MenuItem } from './actions.ts'
import { ConfirmActionDialog } from './ConfirmActionDialog.tsx'
import { OwnerReviewOptions } from './OwnerReviewOptions.tsx'
import { SplitMenu } from './SplitMenu.tsx'

/**
 * A button with a caret that opens a small menu: the owner's subtle "Mark
 * active" or "Mark WIP" button with the WIP, private, and abandon actions.
 * Same open/close behaviour as the reviewer's split button.
 */
export function FlagsMenu(props: { spec: ActionSpec; small?: boolean }) {
  const { spec } = props
  const items = spec.menu ?? []
  const danger = spec.dangerOptions ?? []
  const [open, setOpen] = useState(false)
  const [confirming, setConfirming] = useState<ConfirmSpec | null>(null)
  const wrap = useRef<HTMLDivElement>(null)
  const close = () => setOpen(false)
  const toggle = () => setOpen((o) => !o)

  const choose = (m: MenuItem) => {
    close()
    if (m.confirm) setConfirming(m.confirm)
    else m.run()
  }

  const size = props.small ? 'sm' : ''
  // The same two-part shape as every other button with a menu; both parts
  // open the menu, as there is no default action.
  return (
    <div className="split flags-menu" ref={wrap}>
      <button className={actionClass(spec, `split-main ${size}`)} title={spec.title} aria-haspopup="menu" aria-expanded={open} onClick={toggle}>
        {spec.label}
      </button>
      <TooltipButton className={actionClass(spec, `split-caret ${size}`)} title={spec.title} aria-label={spec.title} aria-haspopup="menu" aria-expanded={open} onClick={toggle}>
        ▾
      </TooltipButton>
      {open && (
        <SplitMenu anchor={wrap} className={spec.reviewOptions?.length ? 'flags owner-review-menu' : 'flags'} onClose={close}>
          {items.map((m) => (
            <button
              key={m.key}
              className="menu-item"
              role="menuitem"
              title={m.title}
              disabled={m.disabled}
              onClick={() => choose(m)}
            >
              <span>{m.label}</span>
              {m.detail && <span className="muted">{m.detail}</span>}
            </button>
          ))}
          <OwnerReviewOptions items={spec.reviewOptions} close={close} />
          {danger.length > 0 && (
            <>
              <hr />
              {danger.map((m) => (
                <button
                  key={m.key}
                  className={`menu-item${m.danger ? ' danger' : ''}`}
                  role="menuitem"
                  title={m.title}
                  disabled={m.disabled}
                  onClick={() => choose(m)}
                >
                  <span>{m.label}</span>
                  {m.detail && <span className="muted">{m.detail}</span>}
                </button>
              ))}
            </>
          )}
        </SplitMenu>
      )}
      {confirming && <ConfirmActionDialog spec={confirming} onClose={() => setConfirming(null)} />}
    </div>
  )
}
