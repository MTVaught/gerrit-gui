import { useEffect, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react'

export function SplitMenu({ anchor, className = '', onClose, children }: {
  anchor: RefObject<HTMLDivElement | null>
  className?: string
  onClose: () => void
  children: ReactNode
}) {
  const menu = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const panel = menu.current
    const button = anchor.current
    if (!panel || !button) return

    const gap = 4
    const inset = 8
    const { clientHeight, clientWidth } = document.documentElement
    const trigger = button.getBoundingClientRect()
    const { width, height } = panel.getBoundingClientRect()
    const below = trigger.bottom + gap
    const bottomLimit = clientHeight - height - inset
    const top = below <= bottomLimit ? below : trigger.top - gap - height
    panel.style.top = `${Math.max(inset, Math.min(top, bottomLimit))}px`
    panel.style.left = `${Math.max(inset, Math.min(trigger.right - width, clientWidth - width - inset))}px`
  }, [anchor, children])

  useEffect(() => {
    const outside = (event: Event) => {
      if (event.target instanceof Node && anchor.current?.contains(event.target)) return
      onClose()
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('mousedown', outside)
    document.addEventListener('keydown', escape)
    window.addEventListener('scroll', outside, true)
    window.addEventListener('resize', onClose)
    return () => {
      document.removeEventListener('mousedown', outside)
      document.removeEventListener('keydown', escape)
      window.removeEventListener('scroll', outside, true)
      window.removeEventListener('resize', onClose)
    }
  }, [anchor, onClose])

  return <div className={`menu split-menu ${className}`} ref={menu} role="menu">{children}</div>
}
