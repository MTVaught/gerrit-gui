import { useEffect, useRef, useState, useImperativeHandle, type Ref, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import type { ChangeLink, CommentAnchor, DraftCommentInput, FixSuggestion, ReviewComment, ReviewDiscussion, ReviewCommentPosition, SubmitReviewInput, ReviewDiff, AccountInfo, SuggestedReviewerInfo } from '../../../shared/types.ts'
import { safeExternalUrl } from '../../../shared/url.ts'
import { useSettings } from '../settings-context.ts'
import { ReviewMarkdown } from './ReviewMarkdown.tsx'
import { commentSuggestions, commentDate, relativeCommentDate } from '../review-details.ts'
import { draftVersion } from '../../../shared/draft-version.ts'
import { api } from '../api.ts'
import { LinkIcon, DeleteIcon } from './Icons.tsx'
import { InlineReviewComment, type CreateInlineCommentHost } from './InlineReviewComment.tsx'
import { commentThreads, displayCommentAnchor, originalCommentAnchor as anchor, commentReply } from '../review-comments.ts'

export interface ReviewCommentsHandle { compose(anchor: CommentAnchor): void; canClose(): boolean; openAt(anchor: CommentAnchor): void; review(): void; navigateThread(direction: number): void }
interface Composer { version?: string; anchor: CommentAnchor; id?: string; inReplyTo?: string; message: string; unresolved: boolean; suggestions?: FixSuggestion[] }
function signature(c: Composer) { return JSON.stringify([c.message, c.unresolved, c.suggestions]) }
function commentFieldScrolling(form: HTMLFormElement | null) {
  if (!form) return
  function updateOverflow() {
    form!.querySelectorAll('textarea').forEach(field => {
      field.style.overscrollBehaviorY = field.scrollHeight > field.clientHeight ? 'contain' : ''
    })
  }
  function wheel(event: WheelEvent) {
    const field = event.target
    if (!(field instanceof HTMLTextAreaElement)) return
    const overflowing = field.scrollHeight > field.clientHeight
    field.style.overscrollBehaviorY = overflowing ? 'contain' : ''
    if (!overflowing || !event.deltaY || event.ctrlKey || event.metaKey || event.shiftKey) return
    // Handle the native event before Monaco's ancestor listener cancels it.
    // Keep the browser default so it scrolls the textarea with native deltas.
    event.stopPropagation()
  }
  // Update before the next gesture: Chromium can choose a scroll target before
  // it dispatches a passive wheel event, especially after a native resize.
  const observer = new ResizeObserver(updateOverflow)
  observer.observe(form)
  updateOverflow()
  form.addEventListener('input', updateOverflow)
  form.addEventListener('wheel', wheel, { passive: true })
  return () => { observer.disconnect(); form.removeEventListener('input', updateOverflow); form.removeEventListener('wheel', wheel) }
}
function location(c: CommentAnchor) { return `PS ${c.patchSet} · ${c.side === 'PARENT' ? 'Base · ' : ''}${c.path === '/PATCHSET_LEVEL' ? 'Overall review' : c.path}${c.range ? `:${c.range.start_line}–${c.range.end_line}` : c.line ? `:${c.line}` : c.path === '/PATCHSET_LEVEL' ? '' : ' · File comment'}` }
export function ReviewComments({ link, path, originalPath, visible, onOpen, onHide, onReveal, onHighlight, onRefresh, onDiscussion, onMutate, createInlineHost, hasEditor, controls, positions, ref, blocked = false }: { blocked?: boolean;
  link: ChangeLink; path: string; originalPath?: string; visible: boolean; onOpen(): void; onHide(): void; onReveal(comment: ReviewComment, original?: boolean, preserveScroll?: boolean): void; onHighlight(comment: ReviewComment | null): void; onRefresh(): void; onDiscussion(discussion: ReviewDiscussion): void; onMutate(write: () => Promise<void>): Promise<void>; createInlineHost: CreateInlineCommentHost; hasEditor: boolean; controls: HTMLElement | null; positions: ReviewCommentPosition[]; ref?: Ref<ReviewCommentsHandle>
}) {
  const [discussion, setDiscussion] = useState<ReviewDiscussion | null>(null)
  const commentsMenu = useRef<HTMLElement>(null)
  const overview = useRef<HTMLDialogElement>(null)
  function closeOverview() { overview.current?.close(); setAllFiles(false) }
  const [error, setError] = useState('')
  const pending = useRef(false)
  const [busy, setBusy] = useState(false)
  const [composer, setComposer] = useState<Composer | null>(null)
  const [conflict, setConflict] = useState<ReviewComment | null | undefined>(undefined)
  const composerRef = useRef(composer)
  composerRef.current = composer
  const [expandedComments, setExpandedComments] = useState(new Map<string, boolean>())
  const editingStart = useRef<Composer | null>(null)
  const [activeId, setActiveId] = useState('')
  const [allFiles, setAllFiles] = useState(false)
  const [sendOpen, setSendOpen] = useState(false)
  const [redact, setRedact] = useState<{ comment: ReviewComment; reason: string } | null>(null)
  const [commentFilter, setCommentFilter] = useState('all')
  const [authorFilter, setAuthorFilter] = useState('all')
  const [patchSetFilter, setPatchSetFilter] = useState('all')
  const [preview, setPreview] = useState<{ comment: ReviewComment; suggestion: FixSuggestion; diffs?: Record<string, ReviewDiff> } | null>(null)
  const [markdownPreview, setMarkdownPreview] = useState(false)
  const [newReviewer, setNewReviewer] = useState('')
  const [reviewerSuggestions, setReviewerSuggestions] = useState<SuggestedReviewerInfo[]>([])
  const [lookupError, setLookupError] = useState('')
  useEffect(() => {
    let active = true
    setReviewerSuggestions([]); setLookupError('')
    if (blocked || newReviewer.trim().length < 2) return
    const timer = setTimeout(() => { void api.suggestReviewers(link.id, newReviewer.trim()).then(items => { if (active) setReviewerSuggestions(items) }).catch(e => { if (active) setLookupError(e.message) }) }, 250)
    return () => { active = false; clearTimeout(timer) }
  }, [newReviewer, link.id, blocked])
  const [reviewerState, setReviewerState] = useState<'REVIEWER' | 'CC'>('REVIEWER')
  const [addedReviewers, setAddedReviewers] = useState<NonNullable<SubmitReviewInput['reviewers']>>([])
  const [attention, setAttention] = useState<Record<string, boolean>>({})
  const [updates, setUpdates] = useState('')
  const fingerprint = useRef('')
  const [votes, setVotes] = useState<Record<string, number>>({})
  const [publish, setPublish] = useState<SubmitReviewInput['drafts']>('PUBLISH_ALL_REVISIONS')
  const [notify, setNotify] = useState<SubmitReviewInput['notify']>('ALL')
  const [sent, setSent] = useState('')
  const saved = useRef('')
  const [saveState, setSaveState] = useState('')
  const refreshVersion = useRef(0)
  const mounted = useRef(true)
  async function refresh(notifyUpdate = false) {
    if (blocked) return
    const version = ++refreshVersion.current
    try { const data = await api.reviewDiscussion(link.id); if (mounted.current && version === refreshVersion.current) { const next = JSON.stringify([data.latestPatchSet, data.updated, data.comments.map(c => [c.id, c.updated])]); if (notifyUpdate && fingerprint.current && next !== fingerprint.current) { setUpdates('This change has new comments or a patch set.'); onRefresh() }; fingerprint.current = next;
      const editing = composerRef.current
      if (editing?.id && editing.version && !pending.current) {
        const remote = data.drafts.find(comment => comment.id === editing.id)
        if (!remote || draftVersion(remote) !== editing.version) setConflict(remote ?? null)
      }
      setDiscussion(data); onDiscussion(data); setError('') } }
    catch (e) { if (mounted.current && version === refreshVersion.current) setError((e as Error).message) }
  }
  useEffect(() => {
    if (blocked) return
    mounted.current = true
    void refresh()
    const timer = setInterval(() => { if (!document.hidden) void refresh(true) }, 30000)
    let eventTimer: ReturnType<typeof setTimeout> | undefined
    const off = api.onReviewChanged?.(event => {
      if (event.id !== link.id) return
      refreshVersion.current++
      clearTimeout(eventTimer)
      eventTimer = setTimeout(() => void refresh(true), 25)
    })
    return () => { mounted.current = false; refreshVersion.current++; clearInterval(timer); clearTimeout(eventTimer); off?.() }
  }, [link.id, blocked])
  function canClose() { return !pending.current && (!composer || saved.current === signature(composer) || !composer.message.trim() && !composer.id || window.confirm('Discard unsaved edits? Saved Gerrit drafts will be kept.')) }
  function compose(anchor: CommentAnchor, comment?: ReviewComment, message = '', reply = false) {
    if (!canClose()) return false
    onOpen()
    if (blocked || !discussion || discussion.readOnly) return false
    closeOverview()
    setConflict(undefined)
    setError(''); setSent(''); setSaveState(comment && !reply ? 'Saved to Gerrit' : '')
    saved.current = comment && !reply ? JSON.stringify([comment.message ?? '', comment.unresolved ?? false, comment.fix_suggestions]) : ''
    const next: Composer = { version: comment && !reply ? draftVersion(comment) : undefined, ...(reply ? commentReply(comment!) : { anchor, id: comment?.id, inReplyTo: comment?.in_reply_to }), message: message || (!reply ? comment?.message ?? '' : ''), unresolved: comment ? comment.unresolved ?? false : anchor.path !== '/PATCHSET_LEVEL', suggestions: !reply ? comment?.fix_suggestions : undefined }
    editingStart.current = comment && !reply ? structuredClone(next) : null
    setComposer(next)
    onOpen()
    return true
  }
  function review() { if (!blocked && discussion && !discussion.readOnly && canClose()) { const overall = discussion.drafts.find(c => c.path === '/PATCHSET_LEVEL' && c.patch_set === link.patchSet); compose({ patchSet: link.patchSet!, path: '/PATCHSET_LEVEL', side: 'REVISION' }, overall); setAttention({}); onOpen(); setSendOpen(true) } }
  useImperativeHandle(ref, () => ({ compose, canClose, review, openAt(position) {
    const comment = [...(discussion?.comments ?? []), ...(discussion?.drafts ?? [])].find(c => { const mapped = display(c); return mapped && mapped.patchSet === position.patchSet && mapped.path === position.path && mapped.side === position.side && (mapped.line ?? mapped.range?.end_line ?? 0) === (position.line ?? 0) })
    if (!comment) { compose(position); return }
    const thread = threads.find(thread => thread.some(c => c.id === comment.id))
    setExpandedComments(current => { const updated = new Map(current); thread?.forEach(c => updated.set(c.id, true)); return updated })
    setActiveId(comment.id); onOpen()
  }, navigateThread(direction) {
    const index = inlineThreads.findIndex(thread => thread.some(c => c.id === activeId))
    const next = inlineThreads[index < 0 ? direction > 0 ? 0 : inlineThreads.length - 1 : index + direction]?.[0]
    if (next) { setExpandedComments(current => { const updated = new Map(current); updated.set(next.id, true); return updated }); setActiveId(next.id); onOpen(); onReveal(next) }
  } }))
  useEffect(() => {
    if (!visible || !activeId) return
    const comment = [...(discussion?.comments ?? []), ...(discussion?.drafts ?? [])].find(c => c.id === activeId)
    if (comment) onReveal(comment)
  }, [visible, activeId])
  async function write(operation: () => Promise<unknown>) {
    if (blocked || pending.current) return
    pending.current = true
    setBusy(true); setError(''); setSent('')
    try { await operation(); await refresh() } catch (e) { setError((e as Error).message) }
    finally { pending.current = false; setBusy(false) }
  }
  async function save(close = true) {
    if (blocked || conflict !== undefined || !composer?.message.trim() || pending.current) return
    pending.current = true
    const editing = composer
    setBusy(true); setError(''); setSaveState('Saving…')
    try {
      const { anchor, id, inReplyTo, message, unresolved, suggestions } = editing
      const { patchSet, ...position } = anchor
      const input: DraftCommentInput = { ...position, id, in_reply_to: inReplyTo, message, unresolved, fix_suggestions: suggestions }
      const result = await api.saveReviewDraft(link.id, patchSet, input, editing.version)
      saved.current = signature(editing)
      setSaveState('Saved to Gerrit')
      const finished = close && composerRef.current && signature(composerRef.current) === signature(editing)
      setComposer(current => close && current && signature(current) === signature(editing) ? null : current ? { ...current, id: result.id, version: draftVersion(result) } : null)
      if (finished) onReveal(result, false, Boolean(display(result)))
      await refresh()
    } catch (e) {
      setError((e as Error).message); setSaveState('Could not save draft. Retry before leaving.')
      if ((e as Error).message.includes('Draft conflict:')) {
        setConflict(discussion?.drafts.find(comment => comment.id === editing.id) ?? null)
        void api.reviewDiscussion(link.id).then(data => { if (mounted.current) setConflict(data.drafts.find(comment => comment.id === editing.id) ?? null) }).catch(() => {})
      }
    }
    finally { pending.current = false; setBusy(false) }
  }
  useEffect(() => {
    if (blocked || conflict !== undefined) return
    if (composer?.anchor.path === '/PATCHSET_LEVEL' && composer.id && !composer.message.trim() && !busy && !error) {
      const current = composer
      const timer = setTimeout(() => { void write(async () => { await api.deleteReviewDraft(link.id, current.anchor.patchSet, current.id!, current.version); saved.current = signature(current); setComposer(value => value && value.id === current.id ? { ...value, id: undefined } : value) }) }, 600)
      return () => clearTimeout(timer)
    }
    if (!composer?.message.trim() || busy || error || saved.current === signature(composer)) return
    const timer = setTimeout(() => { void save(false) }, 600)
    return () => clearTimeout(timer)
  }, [composer, busy, error, conflict, blocked])
  const draftIds = new Set(discussion?.drafts.map(c => c.id))
  const allComments = [...(discussion?.comments ?? []), ...(discussion?.drafts ?? [])]
  const threads = commentThreads(allComments)
  const commentPatchSets = [...new Set(allComments.map(comment => comment.patch_set))].sort((a, b) => b - a)
  const overviewThreads = threads.filter(thread =>
    (commentFilter === 'all' || commentFilter === 'unresolved' && thread.at(-1)?.unresolved || commentFilter === 'resolved' && !thread.at(-1)?.unresolved || commentFilter === 'drafts' && thread.some(c => draftIds.has(c.id))) &&
    (authorFilter === 'all' || thread.some(c => String(c.author?._account_id ?? discussion?.self._account_id) === authorFilter)) &&
    (patchSetFilter === 'all' || thread.some(c => String(c.patch_set) === patchSetFilter)))
  const display = (c: ReviewComment) => hasEditor ? displayCommentAnchor(link, path, originalPath ?? path, c, positions, allComments) : null
  const shown = threads.filter(t => allFiles || t.some(c => c.path === path || c.path === originalPath || display(c) || c.path === '/PATCHSET_LEVEL'))
  const publishing = (discussion?.drafts ?? []).filter(c => publish === 'PUBLISH_ALL_REVISIONS' || publish === 'PUBLISH' && c.patch_set === link.patchSet)
  const composerPosition = composer ? display({ ...composer.anchor, patch_set: composer.anchor.patchSet, id: composer.id ?? '', in_reply_to: composer.inReplyTo, updated: '' }) : null
  async function cancelEdit() {
    if (!composer || pending.current) return
    if (conflict !== undefined || blocked) { if (canClose()) { setComposer(null); setConflict(undefined) }; return }
    const current = composer
    const initial = editingStart.current
    await write(async () => {
      if (initial?.id) {
        const { patchSet, ...position } = initial.anchor
        await api.saveReviewDraft(link.id, patchSet, { ...position, id: initial.id, in_reply_to: initial.inReplyTo, message: initial.message, unresolved: initial.unresolved, fix_suggestions: initial.suggestions }, current.version)
      } else if (current.id) await api.deleteReviewDraft(link.id, current.anchor.patchSet, current.id, current.version)
      setComposer(null)
    })
  }
  const conflictFeedback = conflict !== undefined && <div className="review-draft-conflict" role="alert">
    <p>This draft changed in another window or was deleted or published. Your text is kept. Autosave is paused.</p>
    <button type="button" className="btn" disabled={busy} onClick={() => {
      if (conflict && composer) {
        const next = { ...composer, id: conflict.id, version: draftVersion(conflict), message: conflict.message ?? '', unresolved: conflict.unresolved ?? false, suggestions: conflict.fix_suggestions }
        saved.current = signature(next); editingStart.current = structuredClone(next); setComposer(next)
      } else setComposer(null)
      setConflict(undefined); setError('')
    }}>Load saved version</button>
    <button type="button" className="btn" disabled={blocked || busy} onClick={() => {
      setComposer(current => current ? { ...current, id: undefined, version: undefined } : null)
      saved.current = ''; editingStart.current = null; setConflict(undefined); setError('')
    }}>Keep as new draft</button>
  </div>
  const composerForm = composer ? <form ref={commentFieldScrolling} className="review-comment-compose" data-unresolved={composer.unresolved} onKeyDown={e => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); void cancelEdit(); return }
        if (e.nativeEvent.isComposing || e.keyCode === 229) return
        if ((e.ctrlKey || e.metaKey) && (e.key === 'Enter' || e.key.toLowerCase() === 's')) { e.preventDefault(); e.stopPropagation(); void save() }
      }} onSubmit={e => { e.preventDefault(); void save() }}>
        {!(editingStart.current && composerPosition) && <strong title="Only visible to you. Publish using Reply at the top of the review.">{composer.inReplyTo ? 'Draft reply' : 'Draft'}</strong>}
        <textarea rows={3} aria-label="Draft comment" value={composer.message} onChange={e => { setError(''); setComposer({ ...composer, message: e.target.value }) }} placeholder="Write a comment…" />
        <button type="button" className="btn" onClick={() => setMarkdownPreview(value => !value)}>{markdownPreview ? 'Edit comment' : 'Preview formatting'}</button>{markdownPreview && <ReviewMarkdown message={composer.message} />}
        <label><input type="checkbox" checked={!composer.unresolved} disabled={blocked || busy} onChange={e => { setError(''); setComposer({ ...composer, unresolved: !e.target.checked }) }} />Resolved</label>
        <div><button className="btn primary" disabled={blocked || conflict !== undefined || busy || !composer.message.trim()}>Save</button><button type="button" className="btn" disabled={blocked || busy} onClick={() => void cancelEdit()}>Cancel</button></div>
        {conflictFeedback}
        <small role="status">{saveState || 'Drafts save automatically to Gerrit.'}</small>
      </form> : null
  async function previewSuggestion(comment: ReviewComment, suggestion: FixSuggestion) {
    if (blocked) return
    setPreview({ comment, suggestion }); setError('')
    try { const diffs = await api.previewReviewFix(link.id, comment.patch_set, suggestion); setPreview(current => current?.suggestion === suggestion ? { comment, suggestion, diffs } : current) } catch (e) { setError((e as Error).message) }
  }
  function openDraft(comment: ReviewComment) { if (!canClose()) return; setSendOpen(false); if (compose(anchor(comment), comment)) onReveal(comment) }
  function copyCommentLink(comment: ReviewComment) {
    if (blocked) return
    void api.changeUrl({ id: link.id, project: link.project })
      .then(url => navigator.clipboard.writeText(`${url}/comment/${comment.id}`))
      .then(() => setSent('Comment link copied.'))
      .catch(e => setError(e.message))
  }
  function renderThread(thread: ReviewComment[], inline = false) {
    const root = thread[0]!, last = thread[thread.length - 1]!
    if (!inline && thread.length === 1 && !composer?.inReplyTo && composer?.id === root.id) return null
    const replyingHere = inline && Boolean(composer?.inReplyTo && thread.some(c => c.id === composer.inReplyTo || c.id === composer.id))
    const editingHere = inline && Boolean(editingStart.current && composer?.id && thread.some(c => c.id === composer.id))
    function reply(message = '') {
      if (compose(anchor(last), last, message, true) && !inline) onReveal(last)
    }
    function quickReply(message: string) {
      const { anchor: { patchSet, ...position }, inReplyTo } = commentReply(last)
      void write(() => api.saveReviewDraft(link.id, patchSet, { ...position, in_reply_to: inReplyTo, message, unresolved: false }))
    }
    return <section onMouseEnter={() => onHighlight(thread.find(comment => comment.range) ?? last)} onMouseLeave={() => onHighlight(null)} onFocusCapture={() => onHighlight(thread.find(comment => comment.range) ?? last)} onBlurCapture={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) onHighlight(null) }} className="review-comment-thread" data-unresolved={replyingHere || editingHere ? composer!.unresolved : Boolean(last.unresolved)} data-review-thread-id={root.id} data-active={thread.some(c => c.id === activeId)} key={root.id}>
      {!inline && <button className="review-comment-location" onClick={() => { closeOverview(); onReveal(root) }}>{location(anchor(root))}</button>}
      {thread.filter(c => editingHere || c.id !== composer?.id).map(c => {
        const draft = draftIds.has(c.id)
        const editing = editingHere && c.id === composer?.id
        const expanded = editing || (expandedComments.get(c.id) ?? (draft || Boolean(last.unresolved)))
        const mapped = display(c)
        return <article data-review-comment-id={c.id} key={c.id} className={draft ? 'comment-draft' : ''}>
          <div className="review-comment-heading" onClick={event => { if (!(event.target as HTMLElement).closest('button, a')) setExpandedComments(current => new Map(current).set(c.id, !expanded)) }}>
            {draft ? <strong title="Only visible to you until published.">Draft</strong> : <ReviewAccount account={c.author} />}
            {mapped && mapped.patchSet !== c.patch_set && <button className="review-comment-location review-comment-origin" onClick={() => { closeOverview(); onReveal(c, true) }}>From PS {c.patch_set}</button>}
            {!expanded && <div className="review-comment-preview"><ReviewMarkdown message={c.message ?? ''} compact /></div>}
            {!draft && expanded && discussion?.canDeletePublished && <button className="review-comment-icon" aria-label="Delete published comment" title="Delete comment" disabled={blocked || busy} onClick={() => setRedact({ comment: c, reason: '' })}><DeleteIcon /></button>}
            {expanded && <time title={commentDate(c.updated).toLocaleString()} dateTime={Number.isFinite(commentDate(c.updated).getTime()) ? commentDate(c.updated).toISOString() : undefined}>{relativeCommentDate(c.updated)}</time>}
            {!editing && <button className="review-comment-toggle" aria-label={expanded ? 'Collapse comment' : 'Expand comment'} aria-expanded={expanded} onClick={() => setExpandedComments(current => new Map(current).set(c.id, !expanded))}>{expanded ? '▴' : '▾'}</button>}
          </div>
          {expanded && <div className="review-comment-body">
            {editing ? composerForm : <><ReviewMarkdown message={c.message ?? ''} />
            {commentSuggestions(c).map((suggestion, index) => <details key={suggestion.fix_id ?? index}><summary>{suggestion.description}</summary>{suggestion.replacements.map((replacement, i) => <div key={i}><small>{replacement.path}:{replacement.range.start_line}–{replacement.range.end_line}</small><pre>{replacement.replacement}</pre></div>)}
              {!draft && <button className="btn" disabled={blocked || busy} onClick={() => void previewSuggestion(c, suggestion)}>Preview suggested fix</button>}
            </details>)}
            {!discussion?.readOnly && draft && <div className="review-comment-actions">
              <label><input type="checkbox" checked={!c.unresolved} disabled={blocked || busy} onChange={e => { const { patchSet, ...position } = anchor(c); void write(() => api.saveReviewDraft(link.id, patchSet, { ...position, id: c.id, in_reply_to: c.in_reply_to, message: c.message ?? '', unresolved: !e.target.checked, fix_suggestions: c.fix_suggestions }, draftVersion(c))) }} />Resolved</label>
              <button className="btn" disabled={blocked || busy} onClick={() => compose(anchor(c), c)}>Edit</button>
              <button className="btn" disabled={blocked || busy} onClick={() => void write(() => api.deleteReviewDraft(link.id, c.patch_set, c.id, draftVersion(c)))}>Discard draft</button>
              {c.in_reply_to && <button className="review-comment-icon" aria-label="Copy link to this comment" title="Copy link to this comment" disabled={blocked} onClick={() => copyCommentLink(root)}><LinkIcon /></button>}
            </div>}</>}
          </div>}
        </article>
      })}
      {!draftIds.has(last.id) && !replyingHere && !editingHere && <div className="review-comment-actions review-thread-footer">
        <span className={last.unresolved ? 'comment-unresolved' : 'muted'}>{last.unresolved ? 'Unresolved' : 'Resolved'}</span>
        {!discussion?.readOnly && <><button className="btn" disabled={blocked || busy} onClick={() => reply()}>Reply</button><button className="btn" disabled={blocked || busy} onClick={() => reply(`${(last.message ?? '').split('\n').map(line => '> ' + line).join('\n')}\n\n`)}>Quote</button>
          {last.unresolved && <><button className="btn" disabled={blocked || busy} onClick={() => quickReply('Acknowledged')}>Ack</button><button className="btn" disabled={blocked || busy} onClick={() => quickReply('Done')}>Done</button></>}
        </>}
        <button className="review-comment-icon" aria-label="Copy link to this comment" title="Copy link to this comment" disabled={blocked} onClick={() => copyCommentLink(root)}><LinkIcon /></button>
      </div>}
      {replyingHere && !editingHere && composerForm}
    </section>
  }
  const inlineThreads = shown.filter(thread => thread.some(c => display(c)) && !(thread.length === 1 && !editingStart.current && !composer?.inReplyTo && composer?.id === thread[0]!.id))
  const embeddedComposer = Boolean((editingStart.current || composer?.inReplyTo) && inlineThreads.some(thread => thread.some(c => c.id === composer?.inReplyTo || c.id === composer?.id)))
  return <>
    {controls && createPortal(<div className="review-comments" aria-label="Review comments">
      <button className="btn primary" disabled={blocked || !discussion || discussion.readOnly || busy} onClick={review} title="Reply and vote (a)">Reply{discussion?.drafts.length ? ` (${discussion.drafts.length})` : ''}</button>
      <details className="review-menu" onClick={event => { if ((event.target as HTMLElement).closest('button')) event.currentTarget.open = false }}>
        <summary ref={commentsMenu} className="btn">Comments</summary>
        <div className="review-menu-items">
          <button className="btn" onClick={() => setAllFiles(true)}>All comments ({threads.length})</button>
          <button className="btn" onClick={visible ? onHide : onOpen}>{visible ? 'Hide comments' : 'Show comments'}</button>
          <button className="btn" disabled={blocked || !path || !discussion || discussion.readOnly || busy} onClick={() => compose({ patchSet: link.patchSet!, path, side: 'REVISION' })}>File comment</button>
          <button className="btn" disabled={blocked || busy} onClick={() => { onRefresh(); void refresh() }}>Refresh comments</button>
        </div>
      </details>
    </div>, controls)}
    {(updates || error || sent || !discussion) && <div className="review-comment-notice">
      {updates && discussion?.latestPatchSet === link.patchSet && <span role="status">{updates} <button className="btn" onClick={() => setUpdates('')}>Dismiss</button></span>}
      {error && <span className="error" role="alert">{error} <button className="btn" disabled={blocked || busy} onClick={() => void refresh()}>Retry refresh</button></span>}
      {sent && <span role="status">{sent}</span>}
      {!discussion && !error && <span role="status">Loading comments…</span>}
    </div>}
    {visible && inlineThreads.map(thread => {
      const position = display(thread.find(c => display(c))!)!
      return <InlineReviewComment key={thread[0]!.id} focus={Boolean(embeddedComposer && thread.some(c => c.id === composer?.inReplyTo || c.id === composer?.id))} preserveScroll={Boolean(editingStart.current)} anchor={position} createHost={createInlineHost}>{renderThread(thread, true)}</InlineReviewComment>
    })}
    {composer && composerPosition && !embeddedComposer && <InlineReviewComment focus preserveScroll={editingStart.current === null && !composer.inReplyTo} anchor={composerPosition!} createHost={createInlineHost}>{composerForm}</InlineReviewComment>}
    {composer && !composerPosition && !sendOpen && <SendReview onClose={() => { if (canClose()) setComposer(null) }}><h2>{location(composer.anchor)}</h2>{composerForm}</SendReview>}
    {allFiles && <CommentOverview dialog={overview} onClose={closeOverview} returnFocus={commentsMenu} filters={<div className="review-comment-filters">
      <label>Show<select aria-label="Filter comments" value={commentFilter} onChange={e => setCommentFilter(e.target.value)}><option value="all">All comments</option><option value="unresolved">Unresolved</option><option value="resolved">Resolved</option><option value="drafts">My drafts</option></select></label>
      <label>Author<select aria-label="Filter comment author" value={authorFilter} onChange={e => setAuthorFilter(e.target.value)}><option value="all">Everyone</option>{[...new Map(allComments.map(c => [c.author?._account_id ?? discussion?.self._account_id, c.author ?? discussion?.self])).values()].map(account => account && <option key={account._account_id} value={account._account_id}>{account.name ?? account.username}</option>)}</select></label>
      <label>Patch set<select aria-label="Filter comment patch set" value={patchSetFilter} onChange={e => setPatchSetFilter(e.target.value)}><option value="all">All patch sets</option>{commentPatchSets.map(patchSet => <option key={patchSet} value={patchSet}>PS {patchSet}</option>)}</select></label>
    </div>}>
      {overviewThreads.length ? overviewThreads.map(thread => <div key={thread[0]!.id}>{thread[0]!.context_lines?.length ? <pre className="review-comment-context">{thread[0]!.context_lines.map(line => `${line.line_number}: ${line.context_line}`).join('\n')}</pre> : null}{renderThread(thread)}</div>) : <p className="muted" role="status">No comments match these filters.</p>}
    </CommentOverview>}
    {redact && <SendReview onClose={() => { if (!busy) setRedact(null) }}><form className="review-comment-compose" onSubmit={e => { e.preventDefault(); void write(async () => { await onMutate(async () => { await api.deleteReviewComment(link.id, redact.comment.patch_set, redact.comment.id, redact.reason) }); setRedact(null) }) }}>
        <strong>Delete published comment</strong><p>This removes its text for all reviewers. Gerrit records the deletion reason.</p>
        <input aria-label="Deletion reason" placeholder="Reason" required value={redact.reason} disabled={blocked || busy} onChange={e => setRedact({ ...redact, reason: e.target.value })} />
        <button className="btn" disabled={blocked || busy || !redact.reason.trim()}>Delete comment</button><button type="button" className="btn" disabled={blocked || busy} onClick={() => setRedact(null)}>Cancel</button>
      </form></SendReview>}
    {preview && <SendReview onClose={() => { if (!busy) setPreview(null) }}><h2>Preview suggested fix</h2>
      {!preview.diffs && !error && <p role="status">Loading preview…</p>}
      {preview.diffs && Object.entries(preview.diffs).map(([file, diff]) => <section key={file}><h3>{file}</h3><pre className="review-fix-preview">{diff.content.map((part, index) => <span key={index}>{part.skip ? <span>{`… ${part.skip} unchanged lines\n`}</span> : null}{part.ab?.map((line, i) => <span key={`ab${i}`}>{`  ${line}\n`}</span>)}{part.a?.map((line, i) => <span className="review-fix-removed" key={`a${i}`}>{`− ${line}\n`}</span>)}{part.b?.map((line, i) => <span className="review-fix-added" key={`b${i}`}>{`+ ${line}\n`}</span>)}</span>)}</pre></section>)}
      {error && <p className="error" role="alert">{error}</p>}
      <button className="btn primary" disabled={blocked || busy || !preview.diffs || discussion?.readOnly} onClick={() => void write(async () => { if (preview.suggestion.fix_id) await api.applyReviewFix(link.id, preview.comment.patch_set, preview.suggestion.fix_id); else await api.applyProvidedReviewFix(link.id, preview.comment.patch_set, preview.suggestion); setPreview(null); setSent('Suggested fix applied to your Gerrit change edit. Open Gerrit to review and publish the edit.') })}>Apply to Gerrit change edit</button><button className="btn" disabled={blocked || busy} onClick={() => setPreview(null)}>Cancel</button>
    </SendReview>}
    {sendOpen && discussion && <SendReview onClose={() => { if (canClose()) { setSendOpen(false); setComposer(null) } }}>
      <h2>Publish review · PS {link.patchSet}</h2>
      <p className="muted">Votes apply to the selected patch set. Comments save as Gerrit drafts.</p>
      {conflictFeedback}
      {composer?.anchor.path === '/PATCHSET_LEVEL' && <label>Summary<textarea rows={3} aria-label="Review summary" value={composer.message} onChange={e => { setError(''); setComposer({ ...composer, message: e.target.value }) }} placeholder="Write a review summary…" /><small role="status">{saveState || 'Drafts save automatically to Gerrit.'}</small></label>}
      {Object.entries(discussion.permittedLabels).map(([label, values]) => <fieldset className="review-votes" key={label}><legend>{label}</legend><div role="radiogroup" aria-label={label}>
        <button className="btn" role="radio" aria-checked={votes[label] === undefined} disabled={blocked || busy || link.patchSet !== discussion.latestPatchSet} onClick={() => setVotes(current => { const next = { ...current }; delete next[label]; return next })}>Keep ({discussion.labels[label]?.all?.find(account => account._account_id === discussion.self._account_id)?.value ?? 0})</button>
        {values.map(value => <button key={value} className="btn" role="radio" aria-label={`${label} ${value}`} aria-checked={votes[label] === Number(value)} title={discussion.labels[label]?.values?.[value]} disabled={blocked || busy || link.patchSet !== discussion.latestPatchSet} onClick={() => setVotes(current => ({ ...current, [label]: Number(value) }))}>{value}</button>)}
      </div></fieldset>)}
      {link.patchSet !== discussion.latestPatchSet && <p>Switch to the latest patch set to vote.</p>}
      <label>Drafts<select aria-label="Publish drafts" value={publish} disabled={blocked || busy} onChange={e => setPublish(e.target.value as SubmitReviewInput['drafts'])}><option value="PUBLISH_ALL_REVISIONS">Publish all my drafts on this change</option><option value="PUBLISH">Publish drafts on selected patch set</option><option value="KEEP">Keep drafts private</option></select></label>
      <p>{publishing.length} drafts will be published.</p><ul className="review-publish-list">{publishing.filter(c => c.path !== '/PATCHSET_LEVEL').map(c => <li key={c.id}><button className="review-comment-location" disabled={blocked || busy} onClick={() => openDraft(c)}>{location(anchor(c))}: {c.message?.slice(0, 100)}</button></li>)}</ul>
      <details className="review-participants"><summary>Reviewers, CC and attention set</summary>
        <label>Account or email<input aria-label="Add reviewer account" value={newReviewer} onChange={e => setNewReviewer(e.target.value)} /></label>
        {lookupError && <p className="error" role="alert">{lookupError}</p>}
        {reviewerSuggestions.length > 0 && <ul className="review-outline">{reviewerSuggestions.map((item, index) => <li key={item.account?._account_id ?? item.group?.id ?? index}><button className="btn" onClick={() => { const value = item.account?._account_id?.toString() ?? item.group?.id; if (value) { setAddedReviewers(current => [...current.filter(entry => entry.reviewer !== value), { reviewer: value, state: reviewerState }]); setNewReviewer('') } }}>{item.account?.name ?? item.account?.email ?? item.group?.name}</button></li>)}</ul>}
        <label>Role<select aria-label="Reviewer role" value={reviewerState} onChange={e => setReviewerState(e.target.value as 'REVIEWER' | 'CC')}><option value="REVIEWER">Reviewer</option><option value="CC">CC</option></select></label>
        <button className="btn" disabled={blocked || busy || !newReviewer.trim()} onClick={() => { setAddedReviewers(current => [...current.filter(item => item.reviewer !== newReviewer.trim()), { reviewer: newReviewer.trim(), state: reviewerState }]); setNewReviewer('') }}>Add</button>
        {addedReviewers.map(item => <div key={item.reviewer}>{item.reviewer} · {item.state}<button className="btn" onClick={() => setAddedReviewers(current => current.filter(value => value !== item))}>Remove</button></div>)}
        {(['REVIEWER', 'CC'] as const).map(role => (discussion.reviewers?.[role] ?? []).map(account => <div className="review-existing-participant" key={account._account_id}>{account.name ?? account.username} · {role === 'CC' ? 'CC' : 'Reviewer'}<button className="btn" disabled={blocked || busy} onClick={() => setAddedReviewers(current => [...current.filter(item => item.reviewer !== String(account._account_id)), { reviewer: String(account._account_id), state: role === 'CC' ? 'REVIEWER' : 'CC' }])}>Move to {role === 'CC' ? 'Reviewer' : 'CC'}</button><button className="btn" disabled={blocked || busy} onClick={() => void write(() => onMutate(() => api.act({ type: 'removeReviewer', id: link.id, accountId: account._account_id })))}>Remove</button></div>))}
        <fieldset><legend>Attention set</legend>{[...new Map([discussion.owner, ...(discussion.reviewers?.REVIEWER ?? []), ...(discussion.reviewers?.CC ?? []), ...Object.values(discussion.attention ?? {}).map(value => value.account), discussion.self].filter((account): account is AccountInfo => Boolean(account)).map(account => [account._account_id, account])).values()].map(account => <label key={account._account_id}><input type="checkbox" checked={attention[String(account._account_id)] ?? Boolean(discussion.attention?.[String(account._account_id)])} disabled={blocked || busy} onChange={e => setAttention(current => ({ ...current, [String(account._account_id)]: e.target.checked }))} />{account.name ?? account.username}</label>)}</fieldset>
      </details>
      <label>Notify<select value={notify} disabled={blocked || busy} onChange={e => setNotify(e.target.value as SubmitReviewInput['notify'])}>{Object.entries({ ALL: 'Everyone', OWNER_REVIEWERS: 'Owner and reviewers', OWNER: 'Owner only', NONE: 'No email' }).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      {error && <p className="error" role="alert">{error}</p>}
      <button className="btn primary" disabled={blocked || conflict !== undefined || busy || Boolean(composer && (composer.message.trim() || composer.id) && saved.current !== signature(composer))} onClick={() => void write(async () => {
        await onMutate(() => api.submitReview(link, { labels: link.patchSet === discussion.latestPatchSet ? votes : {}, drafts: publish, draft_ids_to_publish: publishing.map(c => c.id), notify, reviewers: addedReviewers, add_to_attention_set: Object.entries(attention).filter(([, checked]) => checked).map(([user]) => ({ user, reason: 'Review reply' })), remove_from_attention_set: Object.entries(attention).filter(([, checked]) => !checked).map(([user]) => ({ user, reason: 'Review reply' })) }))
        setVotes({}); setAddedReviewers([]); setComposer(null); setSendOpen(false); setSent('Review published to Gerrit.')
      })}>{busy ? 'Sending…' : 'Send review'}</button><button className="btn" disabled={blocked || busy} onClick={() => { if (canClose()) { setSendOpen(false); setComposer(null) } }}>Cancel</button>
    </SendReview>}
  </>
}
function CommentOverview({ children, filters, onClose, returnFocus, dialog }: { children: ReactNode; filters: ReactNode; onClose(): void; returnFocus: RefObject<HTMLElement | null>; dialog: RefObject<HTMLDialogElement | null> }) {
  const back = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef(false)
  const backgroundPointer = useRef<number | null>(null)
  useEffect(() => {
    const element = dialog.current!
    element.showModal()
    back.current?.focus({ preventScroll: true })
    return () => {
      element.close()
      if (restoreFocus.current) returnFocus.current?.focus({ preventScroll: true })
    }
  }, [returnFocus, dialog])
  function close() { restoreFocus.current = true; onClose() }
  function outside(event: { target: EventTarget; clientX: number; clientY: number }) {
    const element = dialog.current!
    const rect = element.getBoundingClientRect()
    return event.target === element && (event.clientX < rect.left || event.clientX >= rect.right || event.clientY < rect.top || event.clientY >= rect.bottom)
  }
  return <dialog ref={dialog} className="review-comment-overview" aria-labelledby="review-comment-overview-title"
    onKeyDown={event => event.stopPropagation()}
    onCancel={event => { event.preventDefault(); event.stopPropagation(); close() }}
    onPointerDown={event => { backgroundPointer.current = event.isPrimary && event.button === 0 && outside(event) ? event.pointerId : null }}
    onPointerUp={event => { if (event.pointerId !== backgroundPointer.current || !outside(event)) backgroundPointer.current = null }}
    onPointerCancel={() => { backgroundPointer.current = null }}
    onClick={event => {
      const dismiss = backgroundPointer.current !== null && outside(event)
      backgroundPointer.current = null
      if (outside(event)) { event.preventDefault(); event.stopPropagation() }
      if (dismiss) close()
    }}>
    <header>
      <div><h2 id="review-comment-overview-title">All comments</h2><p className="muted">Threads on this comparison appear inline. Open other locations to view their code.</p></div>
      <button ref={back} className="btn review-comment-return" onClick={close}>Back to review <kbd>Esc</kbd></button>
    </header>
    {filters}
    <div className="review-comment-overview-list">{children}</div>
  </dialog>
}

function SendReview({ children, onClose }: { children: React.ReactNode; onClose(): void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => { const focus = document.activeElement as HTMLElement; dialog.current?.showModal(); dialog.current?.querySelector<HTMLTextAreaElement>('textarea')?.focus(); return () => { dialog.current?.close(); focus?.focus() } }, [])
  return <dialog ref={dialog} className="review-send-dialog" onKeyDown={e => e.stopPropagation()} onCancel={e => { e.preventDefault(); e.stopPropagation(); onClose() }}>{children}</dialog>
}

function trustedAvatarUrl(raw: string | undefined, serverUrl: string | undefined): string | null {
  const safe = safeExternalUrl(raw)
  if (!safe || !serverUrl) return null
  try {
    const avatar = new URL(safe)
    const server = new URL(serverUrl)
    return avatar.protocol === 'https:' && avatar.origin === server.origin ? avatar.href : null
  } catch {
    return null
  }
}

function ReviewAccount({ account }: { account?: AccountInfo }) {
  const { settings } = useSettings()
  const name = account?.name ?? account?.username ?? 'Reviewer'
  const avatar = trustedAvatarUrl(account?.avatars?.[0]?.url, settings?.serverUrl)
  return <span className="review-account" tabIndex={0}>
    {avatar ? <img className="review-avatar" src={avatar} alt="" referrerPolicy="no-referrer" /> : <span className="review-avatar" aria-hidden="true">{name.slice(0, 1)}</span>}
    <strong>{name}</strong><span className="review-account-card" role="tooltip"><strong>{name}</strong>{account?.username && <span>@{account.username}</span>}{account?.email && <span>{account.email}</span>}</span>
  </span>
}
