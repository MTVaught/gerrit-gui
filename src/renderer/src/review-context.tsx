import { createContext, useContext, useEffect, useRef, useState } from 'react'
import type { ChangeLink } from '../../shared/types.ts'
import { LocalReview, type LocalReviewHandle } from './components/LocalReview.tsx'
import { api } from './api.ts'
const ReviewContext = createContext<(link: ChangeLink, subject: string) => void>(() => undefined)
export function useLocalReview() { return useContext(ReviewContext) }
const CONNECTION_CHANGED_MESSAGE = 'Connection changed. Close and reopen this review. Unsaved text is kept here.'
// Keep the window mounted when a vote moves its card to a different board group.
export function LocalReviewProvider({ children, connectionKey = 0, boardConnection, onMutate, onNativeNavigate, onError }: {
  children: React.ReactNode
  connectionKey?: number
  boardConnection?: number
  onMutate(id: number, write: () => Promise<void>): Promise<void>
  onNativeNavigate(): void
  onError(message: string | null): void
}) {
  const [review, setReview] = useState<{ link: ChangeLink; subject: string; session: number; connection: number } | null>(null)
  const [connectionEpoch, setConnectionEpoch] = useState(0)
  const [navigationError, setNavigationError] = useState<string | null>(null)
  const viewer = useRef<LocalReviewHandle>(null)
  const session = useRef(0)
  const handled = useRef(0)
  const currentConnection = connectionKey + connectionEpoch
  const currentConnectionRef = useRef(currentConnection)
  currentConnectionRef.current = currentConnection
  const boardConnectionRef = useRef(boardConnection)
  boardConnectionRef.current = boardConnection
  const callbacks = useRef({ onNativeNavigate, onError })
  callbacks.current = { onNativeNavigate, onError }
  function open(link: ChangeLink, subject: string) {
    const connection = boardConnectionRef.current
    const epoch = currentConnectionRef.current
    if (api.openReviewWindow) {
      void api.openReviewWindow(link, subject, connection).then(opened => {
        if (!opened && currentConnectionRef.current === epoch) openEmbedded(link, subject, connection)
      }).catch(error => callbacks.current.onError(error.message))
      return
    }
    openEmbedded(link, subject, connection)
  }
  function openEmbedded(link: ChangeLink, subject: string, connection?: number) {
    if (viewer.current?.canClose() === false) return
    api.setEmbeddedReview?.(link, connection)
    setReview({ link, subject, session: ++session.current, connection: currentConnectionRef.current })
  }
  function closeEmbedded() {
    api.setEmbeddedReview?.(null)
    setReview(null)
  }
  useEffect(() => {
    const offConnection = api.onConnectionChanged(() => setConnectionEpoch(epoch => epoch + 1))
    return () => {
      offConnection()
      api.setEmbeddedReview?.(null)
    }
  }, [])
  useEffect(() => {
    const off = api.onNativeReviewRequested(request => {
      if (request.requestId <= handled.current) {
        api.acknowledgeNativeReview(request.requestId)
        return
      }
      handled.current = request.requestId
      try {
        callbacks.current.onNativeNavigate()
        if (request.error !== undefined) {
          setNavigationError(request.error)
          callbacks.current.onError(request.error)
        }
        else {
          openEmbedded(request.link, request.subject, request.connection)
          setNavigationError(null)
          callbacks.current.onError(null)
        }
      } catch (error) {
        const message = `Could not open review: ${error instanceof Error ? error.message : String(error)}`
        setNavigationError(message)
        callbacks.current.onError(message)
      } finally {
        api.acknowledgeNativeReview(request.requestId)
      }
    })
    api.setNativeReviewReady(true)
    return () => { api.setNativeReviewReady(false); off() }
  }, [])
  const blocked = Boolean(review && review.connection !== currentConnection)
  return <ReviewContext.Provider value={open}>
    {children}
    {review && <LocalReview ref={viewer} key={review.session} link={review.link} subject={review.subject} blocked={blocked} navigationError={blocked ? CONNECTION_CHANGED_MESSAGE : navigationError} onClose={closeEmbedded} onMutate={write => onMutate(review.link.id, write)} />}
  </ReviewContext.Provider>
}
