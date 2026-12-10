import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ConfirmSpec } from './actions.ts'

/** Modal confirmation for destructive actions such as abandoning a change. */
export function ConfirmActionDialog({ spec, onClose }: { spec: ConfirmSpec; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const previousFocus = useRef<HTMLElement | null>(null)
  const [message, setMessage] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const titleId = useId()
  const descId = useId()

  function close() {
    if (submitting) return
    dialog.current?.close()
    previousFocus.current?.focus()
    onClose()
  }

  useEffect(() => {
    const el = dialog.current!
    previousFocus.current = document.activeElement as HTMLElement | null
    el.showModal()
    return () => {
      if (el.open) el.close()
    }
  }, [])

  async function confirm() {
    if (submitting) return
    setSubmitting(true)
    try {
      const trimmed = message.trim()
      await spec.run(trimmed || undefined)
    } finally {
      setSubmitting(false)
      dialog.current?.close()
      onClose()
    }
  }

  return createPortal(
    <dialog
      ref={dialog}
      className="confirm-dialog"
      aria-labelledby={titleId}
      aria-describedby={descId}
      onCancel={(e) => {
        e.preventDefault()
        e.stopPropagation()
        close()
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <h2 id={titleId}>{spec.title}</h2>
      <div className="confirm-dialog-body">
        <p className="confirm-subject">{spec.subject}</p>
        <p id={descId} className="muted small">
          {spec.description}
        </p>
        {spec.messagePlaceholder !== undefined && (
          <label className="confirm-message">
            <span>Message (optional)</span>
            <textarea
              rows={3}
              value={message}
              disabled={submitting}
              placeholder={spec.messagePlaceholder}
              onChange={(e) => setMessage(e.target.value)}
            />
          </label>
        )}
      </div>
      <footer>
        <button type="button" className="btn" disabled={submitting} onClick={close}>
          Cancel
        </button>
        <button type="button" className="btn danger" disabled={submitting} onClick={() => void confirm()}>
          {submitting ? spec.pendingLabel : spec.actionLabel}
        </button>
      </footer>
    </dialog>,
    document.body,
  )
}
