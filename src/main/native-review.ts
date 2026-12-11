import type { ChangeInfo, ChangeLink, NativeReviewRequest } from '../shared/types.ts'

interface NativeReviewHandlers {
  getConnectionGeneration?(): number
  getSettings(): Promise<{ localReview: boolean; separateReviewWindows?: boolean }>
  openSeparate?(link: ChangeLink, connection?: number): Promise<void>
  fetchChange(id: number, connection?: number): Promise<ChangeInfo>
  openWeb(link: ChangeLink, connection?: number): Promise<void>
  show(): void
  send(request: NativeReviewRequest): void
}

/** One pending native selection survives renderer startup or reload until acknowledged. */
export class NativeReviewNavigation {
  private sequence = 0
  private ready = false
  private pending: NativeReviewRequest | null = null
  private delivered = 0
  private readonly handlers: NativeReviewHandlers

  constructor(handlers: NativeReviewHandlers) { this.handlers = handlers }

  setReady(ready: boolean): void {
    if (this.ready === ready) return
    this.ready = ready
    if (!ready) this.delivered = 0
    this.deliver()
  }

  acknowledge(requestId: number): void {
    if (this.pending?.requestId === requestId) this.pending = null
  }

  cancel(): void {
    this.sequence++
    this.pending = null
  }

  async select(link: ChangeLink): Promise<void> {
    const requestId = ++this.sequence
    const connection = this.handlers.getConnectionGeneration?.()
    const stale = () => requestId !== this.sequence || (connection !== undefined && this.handlers.getConnectionGeneration?.() !== connection)
    this.pending = null
    try {
      const prefs = await this.handlers.getSettings()
      if (stale()) return
      if (prefs.localReview && prefs.separateReviewWindows && this.handlers.openSeparate) {
        await this.handlers.openSeparate(link, connection)
        return
      }
      if (!prefs.localReview) {
        await this.handlers.openWeb(link, connection)
        return
      }
      this.handlers.show()
      const change = await this.handlers.fetchChange(link.id, connection)
      if (stale()) return
      const patchSet = link.patchSet ?? change.revisions?.[change.current_revision ?? '']?._number
      if (!change.subject || !Number.isSafeInteger(patchSet) || patchSet! < 1) {
        throw new Error('The change has no reviewable patch set or subject')
      }
      this.pending = { requestId, link: { ...link, patchSet }, subject: change.subject, ...(connection !== undefined ? { connection } : {}) }
    } catch (error) {
      if (stale()) return
      this.handlers.show()
      this.pending = { requestId, error: `Could not open review #${link.id}: ${error instanceof Error ? error.message : String(error)}` }
    }
    this.deliver()
  }

  private deliver(): void {
    if (!this.ready || !this.pending || this.delivered === this.pending.requestId) return
    this.delivered = this.pending.requestId
    this.handlers.send(this.pending)
  }
}
