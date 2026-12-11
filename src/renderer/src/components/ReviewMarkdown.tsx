import { useState } from 'react'
import Markdown from 'react-markdown'
import { safeExternalUrl } from '../../../shared/url.ts'
import { api } from '../api.ts'
export function ReviewMarkdown({ message, compact = false }: { message: string; compact?: boolean }) {
  const [error, setError] = useState('')
  return <div className="review-markdown"><Markdown components={{
    br: () => compact ? ' ' : <br />,
    a: ({ href, children }) => {
      const safe = safeExternalUrl(href)
      return safe
        ? <a href={safe} target="_blank" rel="noopener noreferrer" onClick={event => { event.preventDefault(); setError(''); void api.openUrl(safe).catch(e => setError(e.message)) }}>{children}</a>
        : <span>{children}</span>
    },
    img: ({ src, alt }) => <span>{`![${alt ?? ''}](${src ?? ''})`}</span>,
  }}>{message}</Markdown>{error && <small className="error" role="alert">{error}</small>}</div>
}
