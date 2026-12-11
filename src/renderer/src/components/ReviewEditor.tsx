import { useEffect, useLayoutEffect, useMemo, useImperativeHandle, useRef, useState, type Ref } from 'react'
import * as monaco from 'monaco-editor/editor/editor.api'
import EditorWorker from 'monaco-editor/editor/editor.worker?worker'
import 'monaco-editor/editor/browser/coreCommands'
import 'monaco-editor/editor/contrib/find/browser/findController'
import 'monaco-editor/editor/contrib/wordHighlighter/browser/wordHighlighter'
import 'monaco-editor/editor/contrib/hover/browser/hoverContribution'
import 'monaco-editor/editor/contrib/bracketMatching/browser/bracketMatching'
import 'monaco-editor/editor/contrib/contextmenu/browser/contextmenu'
import 'monaco-editor/editor/standalone/browser/quickAccess/standaloneGotoLineQuickAccess'
import 'monaco-editor/editor/standalone/browser/quickAccess/standaloneCommandsQuickAccess'
import 'monaco-editor/languages/definitions/typescript/register'
import 'monaco-editor/languages/definitions/javascript/register'
import 'monaco-editor/languages/definitions/cpp/register'
import 'monaco-editor/languages/definitions/csharp/register'
import 'monaco-editor/languages/definitions/java/register'
import 'monaco-editor/languages/definitions/python/register'
import 'monaco-editor/languages/definitions/rust/register'
import 'monaco-editor/languages/definitions/go/register'
import { jsonDefaults } from 'monaco-editor/languages/features/json/register'
import 'monaco-editor/languages/definitions/xml/register'
import 'monaco-editor/languages/definitions/html/register'
import 'monaco-editor/languages/definitions/css/register'
import 'monaco-editor/languages/definitions/scss/register'
import 'monaco-editor/languages/definitions/yaml/register'
import 'monaco-editor/languages/definitions/shell/register'
import 'monaco-editor/languages/definitions/sql/register'
import 'monaco-editor/languages/definitions/markdown/register'
import 'monaco-editor/languages/definitions/ini/register'
import 'monaco-editor/languages/definitions/dockerfile/register'
import type { InlineCommentHost } from './InlineReviewComment.tsx'
import { api } from '../api.ts'
import { reviewOutline } from '../review-details.ts'
import { commentSelection } from '../review-comments.ts'
import type { ChangeLink, ReviewBlame, CommentRange } from '../../../shared/types.ts'
import type { ReviewShortcut } from '../review-shortcuts.ts'
import { hideOriginalPane } from '../review-pane-layout.ts'
import { reviewLanguage, visibleRebaseRanges, type ReviewContents, type ReviewFileDiff } from '../review.ts'
import type { ReviewPreferences } from '../review-preferences.ts'
import { reviewDiffFactory, configureReviewDiff } from '../review-diff-provider.ts'
import { StandaloneServices } from 'monaco-editor/editor/standalone/browser/standaloneServices'

// Bundle the worker with the app. No CDN, server-side completion or source uploads.
self.MonacoEnvironment = { getWorker: () => new EditorWorker() }
jsonDefaults.setModeConfiguration({ tokens: true })
StandaloneServices.initialize({ diffProviderFactoryService: reviewDiffFactory })

const inlineZoneAria = new WeakMap<HTMLElement, string | null>()
function exposeInlineZone(node: HTMLElement) {
  const parent = node.parentElement
  if (!parent) return () => undefined
  if (!inlineZoneAria.has(parent)) inlineZoneAria.set(parent, parent.getAttribute('aria-hidden'))
  parent.removeAttribute('aria-hidden')
  return () => {
    if (parent.querySelector('.review-inline-zone')) return
    const previous = inlineZoneAria.get(parent)
    if (previous == null) parent.removeAttribute('aria-hidden'); else parent.setAttribute('aria-hidden', previous)
    inlineZoneAria.delete(parent)
  }
}

export interface LoadedReviewFile extends Omit<ReviewContents, 'diff'> {
  comparison: string
  path: string
  loadMs: number
  prepareMs: number
  nameA: string
  nameB: string
  blame?: ReviewBlame[]
  viewState?: monaco.editor.IDiffEditorViewState | null
}

export interface ReviewEditorHandle { outline(): void; blame(): void; highlightComment(location: EditorCommentLocation | null): void; createInlineHost(pane: 'original' | 'modified', line: number): InlineCommentHost | null; navigate(shortcut: ReviewShortcut): void; addComment(): void; find(): void; goToLine(): void; revealComment(pane: 'original' | 'modified', line: number, preserveScroll?: boolean): void }
export interface EditorCommentLocation { pane: 'original' | 'modified'; line: number; range?: CommentRange; existing?: boolean }
export interface ReviewEditorSession { editor: monaco.editor.IStandaloneDiffEditor | null; originalHidden?: boolean }

export default function ReviewEditor({ file, serverDiff, link, preferences, theme, commentsVisible, onReady, onComment, markers, ref, session, blocked = false }: { blocked?: boolean; theme: 'light' | 'dark'; link: ChangeLink; commentsVisible: boolean; markers: { range?: CommentRange; pane: 'original' | 'modified'; line: number; draft: boolean; unresolved: boolean }[]; onComment: (location: EditorCommentLocation) => void; file: LoadedReviewFile; serverDiff: ReviewFileDiff; preferences: ReviewPreferences; onReady: () => void; ref?: Ref<ReviewEditorHandle>; session: ReviewEditorSession }) {
  useLayoutEffect(() => { monaco.editor.setTheme(theme === 'dark' ? 'vs-dark' : 'vs') }, [theme])
  const serverDiffRef = useRef(serverDiff)
  serverDiffRef.current = serverDiff
  const [tool, setTool] = useState<'outline' | 'blame' | null>(null)
  const [showBlame, setShowBlame] = useState(false)
  const [blames, setBlames] = useState<ReviewBlame[] | null>(null)
  const [toolError, setToolError] = useState('')
  const toolDialog = useRef<HTMLDialogElement>(null)
  const highlights = useRef<monaco.editor.IEditorDecorationsCollection[]>([])
  useEffect(() => { toolDialog.current?.showModal() }, [tool])
  async function toggleBlame() {
    if (showBlame) { setTool(null); setShowBlame(false); return }
    if (blocked && !file.blame) return
    setShowBlame(true); setTool('blame'); setToolError(''); setBlames(null)
    try { const data = file.blame ?? await api.reviewBlame(link, file.path); file.blame = data; setBlames(data) } catch (e) { setToolError((e as Error).message) }
  }
  const outlineItems = useMemo(() => tool === 'outline' ? reviewOutline(file.modified) : [], [tool, file])
  const commentCallback = useRef(onComment)
  commentCallback.current = onComment
  const container = useRef<HTMLDivElement>(null)
  const editor = useRef<monaco.editor.IStandaloneDiffEditor | null>(null)
  const inlineLayouts = useRef(new Set<() => void>())
  const sideBySide = useRef(true)
  const [unified, setUnified] = useState(false)
  const [originalHidden, setOriginalHidden] = useState(session.originalHidden ?? false)
  function showOriginal() {
    session.originalHidden = false
    setOriginalHidden(false)
    if (editor.current) hideOriginalPane(editor.current, false)
  }
  const lastFocus = useRef<'original' | 'modified'>('modified')
  const commentScroll = useRef<{ code: monaco.editor.IStandaloneCodeEditor; position: monaco.IPosition; offset: number; frames: number } | null>(null)
  const commentScrollFrame = useRef(0)
  function restoreCommentScroll() {
    const anchor = commentScroll.current
    if (!anchor) return
    anchor.frames = 3
    const restore = () => anchor.code.setScrollTop(anchor.code.getTopForPosition(anchor.position.lineNumber, anchor.position.column) - anchor.offset)
    restore()
    if (commentScrollFrame.current) return
    function settle() {
      commentScrollFrame.current = 0
      const current = commentScroll.current
      if (!current) return
      current.code.setScrollTop(current.code.getTopForPosition(current.position.lineNumber, current.position.column) - current.offset)
      if (--current.frames > 0) commentScrollFrame.current = requestAnimationFrame(settle)
      else commentScroll.current = null
    }
    commentScrollFrame.current = requestAnimationFrame(settle)
  }
  useLayoutEffect(() => {
    const diff = editor.current
    if (!diff) return
    const code = lastFocus.current === 'original' && sideBySide.current ? diff.getOriginalEditor() : diff.getModifiedEditor()
    let position: monaco.IPosition | null = code.getPosition()
    if (!position) return
    let offset = code.getTopForPosition(position.lineNumber, position.column) - code.getScrollTop()
    // If the cursor was already offscreen, preserve the visible code instead.
    if (offset < 0 || offset >= code.getLayoutInfo().height) {
      const range = code.getVisibleRanges()[0]
      if (!range) return
      position = { lineNumber: range.startLineNumber, column: range.startColumn }
      offset = code.getTopForPosition(position.lineNumber, position.column) - code.getScrollTop()
    }
    commentScroll.current = { code, position, offset, frames: 3 }
    restoreCommentScroll()
  }, [commentsVisible])
  const [diffMs, setDiffMs] = useState<number | null>(null)
  useEffect(() => {
    const start = performance.now()
    const language = reviewLanguage(file.path)
    const original = monaco.editor.createModel(file.original, language)
    const modified = monaco.editor.createModel(file.modified, language)
    configureReviewDiff(original, serverDiffRef.current)
    // Keep Monaco's divider ratio across file mounts, including loading gaps.
    const host = session.editor?.getContainerDomNode() ?? document.createElement('div')
    host.style.height = '100%'
    container.current!.append(host)
    const diff = session.editor ?? monaco.editor.createDiffEditor(host, {
      automaticLayout: true,
      readOnly: true,
      originalEditable: false,
      renderSideBySide: true,
      useInlineViewWhenSpaceIsLimited: false,
      hideUnchangedRegions: { enabled: false },
      folding: false,
      glyphMargin: true,
      minimap: { enabled: false },
      stickyScroll: { enabled: false },
      scrollBeyondLastLine: false,
      smoothScrolling: false,
      mouseWheelScrollSensitivity: 1,
      scrollbar: { vertical: 'visible', horizontal: 'visible', useShadows: false },
      ignoreTrimWhitespace: false,
      diffAlgorithm: 'advanced',
      experimental: { showEmptyDecorations: false },
      maxFileSize: 0,
      maxComputationTime: 10000,
      fontSize: 13,
      lineHeight: 22,
      wordWrap: 'off',
      renderWhitespace: 'selection',
      renderMarginRevertIcon: false,
      contextmenu: true,
      selectionHighlight: true,
      occurrencesHighlight: 'singleFile',
      ariaLabel: 'Full file review comparison',
    })
    session.editor = diff
    diff.updateOptions({ renderSideBySide: true })
    diff.layout({ width: container.current!.clientWidth, height: container.current!.clientHeight })
    editor.current = diff
    const originalFocus = diff.getOriginalEditor().onDidFocusEditorText(() => { lastFocus.current = 'original' })
    const modifiedFocus = diff.getModifiedEditor().onDidFocusEditorText(() => { lastFocus.current = 'modified' })
    const commentZoneChanges = [diff.getOriginalEditor(), diff.getModifiedEditor()].map(code => code.onDidChangeViewZones(restoreCommentScroll))
    const commentActions = [diff.getOriginalEditor(), diff.getModifiedEditor()].flatMap((code, index) => [
      code.addAction({ id: 'review.addComment', label: 'Add review comment', contextMenuGroupId: 'navigation', contextMenuOrder: 0, run: () => {
        lastFocus.current = index === 0 ? 'original' : 'modified'
        const selection = code.getSelection()
        const model = code.getModel()
        if (selection && model) commentCallback.current({ pane: lastFocus.current, ...commentSelection(selection, line => model.getLineLength(line)) })
      } }),
      code.onMouseDown(event => {
        if (![monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN, monaco.editor.MouseTargetType.GUTTER_LINE_NUMBERS].includes(event.target.type) || !event.target.position) return
        lastFocus.current = index === 0 ? 'original' : 'modified'
        code.setPosition(event.target.position)
        commentCallback.current({ pane: lastFocus.current, line: event.target.position.lineNumber, existing: true })
      }),
    ])
    const rebaseDecorations = [diff.getOriginalEditor(), diff.getModifiedEditor()].map(code => code.createDecorationsCollection())
    const updateRebase = () => {
      const ranges = visibleRebaseRanges(serverDiffRef.current.rebaseChanges ?? [], diff.getLineChanges() ?? [])
      for (const [index, pane] of (['original', 'modified'] as const).entries()) {
        const kind = pane === 'original' ? 'removed' : 'added'
        rebaseDecorations[index]!.set(ranges.filter(range => range.pane === pane).map(range => ({
          range: new monaco.Range(range.start, 1, range.end, Number.MAX_SAFE_INTEGER),
          options: { description: 'review-rebase', isWholeLine: true, className: `review-rebase-${kind}`, inlineClassName: `review-rebase-${kind}-text`, zIndex: 20,
            linesDecorationsClassName: `review-rebase-${kind}-gutter`, linesDecorationsTooltip: 'Change due to rebase',
            hoverMessage: { value: 'Change due to rebase, identified by Gerrit.' },
            overviewRuler: { color: kind === 'added' ? '#8ab4f8' : '#e9bb46', position: monaco.editor.OverviewRulerLane.Full } },
        })))
      }
    }
    const updated = diff.onDidUpdateDiff(() => { setDiffMs(performance.now() - start); updateRebase() })
    const viewModel = diff.createViewModel({ original, modified })
    diff.setModel(viewModel)
    hideOriginalPane(diff, session.originalHidden ?? false)
    if (file.viewState) diff.restoreViewState(file.viewState)
    diff.getModifiedEditor().focus()
    const frame = requestAnimationFrame(onReady)
    return () => {
      commentActions.forEach(action => action.dispose())
      file.viewState = diff.saveViewState()
      cancelAnimationFrame(frame)
      updated.dispose()
      rebaseDecorations.forEach(collection => collection.clear())
      highlights.current.forEach(collection => collection.clear()); highlights.current = []
      originalFocus.dispose()
      modifiedFocus.dispose()
      commentZoneChanges.forEach(subscription => subscription.dispose())
      cancelAnimationFrame(commentScrollFrame.current)
      commentScrollFrame.current = 0
      commentScroll.current = null
      editor.current = null
      diff.setModel(null)
      viewModel.dispose()
      host.remove()
      original.dispose()
      modified.dispose()
    }
  }, [file])

  useEffect(() => {
    const model = editor.current?.getOriginalEditor().getModel()
    if (model) configureReviewDiff(model, serverDiff)
  }, [serverDiff])

  useEffect(() => {
    const diff = editor.current
    if (!diff) return
    diff.updateOptions({
      fontSize: preferences.fontSize, lineHeight: Math.round(preferences.fontSize * 1.65),
      wordWrap: preferences.fitToScreen ? 'on' : 'wordWrapColumn', wordWrapColumn: preferences.diffWidth,
      diffWordWrap: 'inherit',
      renderWhitespace: preferences.showTrailingWhitespace ? 'trailing' : 'none',
      hideUnchangedRegions: { enabled: preferences.context !== -1, contextLineCount: Math.max(0, preferences.context), minimumLineCount: 1, revealLineCount: 20 },
    })
    for (const code of [diff.getOriginalEditor(), diff.getModifiedEditor()]) {
      const model = code.getModel()!
      model.updateOptions({ tabSize: preferences.tabWidth })
      monaco.editor.setModelLanguage(model, preferences.syntaxHighlighting ? reviewLanguage(file.path) : 'plaintext')
    }
    hideOriginalPane(diff, session.originalHidden ?? false)
    // Decorate visible tabs only. No DOM or decoration allocation per full-file line.
    const disposables = [diff.getOriginalEditor(), diff.getModifiedEditor()].flatMap((code) => {
      const decorations = code.createDecorationsCollection()
      let lastTabs = ''
      function updateTabs() {
        const tabs: monaco.editor.IModelDeltaDecoration[] = []
        if (preferences.showTabs) {
          for (const range of code.getVisibleRanges()) {
            for (let line = range.startLineNumber; line <= range.endLineNumber; line++) {
              const text = code.getModel()!.getLineContent(line)
              for (let index = text.indexOf('\t'); index !== -1; index = text.indexOf('\t', index + 1)) {
                tabs.push({ range: new monaco.Range(line, index + 1, line, index + 2), options: { inlineClassName: 'review-visible-tab' } })
              }
            }
          }
        }
        const signature = tabs.map((tab) => `${tab.range.startLineNumber}:${tab.range.startColumn}`).join(',')
        if (signature !== lastTabs) { lastTabs = signature; decorations.set(tabs) }
      }
      updateTabs()
      return [code.onDidScrollChange(event => { updateTabs(); if (preferences.fitToScreen && event.scrollLeft !== 0) code.setScrollLeft(0) }), code.onDidLayoutChange(updateTabs), { dispose: () => decorations.clear() }]
    })
    return () => disposables.forEach((d) => d.dispose())
  }, [preferences, file])
  useEffect(() => {
    const diff = editor.current
    if (!diff) return
    const collections = [diff.getOriginalEditor(), diff.getModifiedEditor()].map((code, index) => code.createDecorationsCollection(markers.filter(m => m.pane === (index === 0 ? 'original' : 'modified')).map(m => ({
      range: new monaco.Range(m.line, 1, m.line, 1), options: { glyphMarginClassName: m.draft ? 'review-glyph-draft' : 'review-glyph-comment', glyphMarginHoverMessage: { value: m.draft ? 'Draft comment' : m.unresolved ? 'Unresolved comment' : 'Comment' } },
    }))))
    return () => collections.forEach(collection => collection.clear())
  }, [file, markers])
  useEffect(() => {
    const code = editor.current?.getModifiedEditor()
    if (!code || !showBlame || !blames) return
    const decorations = code.createDecorationsCollection(blames.flatMap(blame => {
      const attribution = `${blame.author} · ${blame.id.slice(0, 8)}`
      // Monaco parses hoverMessage as Markdown. Encode punctuation and indentation as text.
      const value = `${attribution}\n\n${blame.commit_msg}`
        .replace(/[\t -/:-@[-`{-~]/g, character => `&#${character.charCodeAt(0)};`)
        .replace(/\r\n?|\n/g, '  \n')
      return blame.ranges.map(range => ({
        range: new monaco.Range(range.start, 1, range.end, Number.MAX_SAFE_INTEGER),
        options: {
          linesDecorationsClassName: 'review-blame-gutter',
          linesDecorationsTooltip: `${attribution}\n${blame.commit_msg}`,
          hoverMessage: { value },
        },
      }))
    }))
    return () => decorations.clear()
  }, [file, showBlame, blames])
  function focusedEditor() {
    const diff = editor.current
    return lastFocus.current === 'original' ? diff?.getOriginalEditor() : diff?.getModifiedEditor()
  }
  function navigateChunk(direction: 'next' | 'previous') {
    const code = focusedEditor()
    if (!code) return
    const position = code.getPosition()?.lineNumber ?? 1
    const lines = (editor.current?.getLineChanges() ?? []).map((change) => lastFocus.current === 'original'
      ? change.originalStartLineNumber : change.modifiedStartLineNumber)
    const line = direction === 'next' ? lines.find((line) => line > position) ?? lines[0]
      : [...lines].reverse().find((line) => line < position) ?? lines.at(-1)
    if (line === undefined) return
    code.setPosition({ lineNumber: Math.max(1, line), column: 1 })
    code.revealPositionInCenterIfOutsideViewport(code.getPosition()!)
    code.focus()
  }
  function addComment() {
    const code = focusedEditor()
    const selection = code?.getSelection()
    const model = code?.getModel()
    if (!selection || !model) return
    onComment({ pane: lastFocus.current, ...commentSelection(selection, line => model.getLineLength(line)) })
  }
  useImperativeHandle(ref, () => ({ outline() { setTool(current => current === 'outline' ? null : 'outline') }, blame() { void toggleBlame() }, highlightComment(location) {
    highlights.current.forEach(collection => collection.clear()); highlights.current = []
    if (!location) return
    const code = location.pane === 'original' ? editor.current?.getOriginalEditor() : editor.current?.getModifiedEditor()
    const range = location.range
    if (code) highlights.current = [code.createDecorationsCollection([{ range: range ? new monaco.Range(range.start_line, range.start_character + 1, range.end_line, range.end_character + 1) : new monaco.Range(location.line, 1, location.line, Number.MAX_SAFE_INTEGER), options: { className: 'review-comment-range', isWholeLine: !range, zIndex: 30 } }])]
  }, createInlineHost(pane, line) {
    const diff = editor.current
    if (!diff) return null
    const node = document.createElement('div')
    node.className = 'review-inline-zone'
    node.setAttribute('role', 'region')
    node.setAttribute('aria-label', `${pane === 'original' ? 'Original' : 'Modified'} ${line === 0 ? 'file comments' : `comments after line ${line}`}`)
    const content = document.createElement('div')
    content.className = 'review-inline-content'
    node.append(content)
    node.addEventListener('mousedown', event => event.stopPropagation())
    // React handles comment shortcuts inside the portal first. Keep remaining
    // keys away from Monaco without cancelling native textarea input.
    for (const type of ['keydown', 'keypress', 'keyup']) node.addEventListener(type, event => event.stopPropagation())
    // Monaco cancels context menus on view zones. Keep the native spelling
    // and editing menu available without cancelling the browser's default.
    node.addEventListener('contextmenu', event => event.stopPropagation())
    let code: monaco.editor.IStandaloneCodeEditor | null = null
    let zoneId = ''
    let layoutSubscription: monaco.IDisposable | null = null
    let restoreAria = () => undefined as void
    let height = 1
    let disposed = false
    const zone: monaco.editor.IViewZone = { afterLineNumber: line, heightInPx: height, domNode: node, showInHiddenAreas: true }
    function layout() {
      if (disposed || editor.current !== diff) return
      const target = pane === 'original' && sideBySide.current ? diff!.getOriginalEditor() : diff!.getModifiedEditor()
      content.style.width = `${target.getLayoutInfo().contentWidth}px`
      let afterLine = line
      if (pane === 'original' && !sideBySide.current && line > 0) {
        let offset = 0
        for (const change of diff!.getLineChanges() ?? []) {
          if (line < change.originalStartLineNumber) break
          if (change.originalEndLineNumber && line <= change.originalEndLineNumber) { afterLine = change.modifiedEndLineNumber || change.modifiedStartLineNumber; offset = 0; break }
          offset = (change.modifiedEndLineNumber || change.modifiedStartLineNumber) - (change.originalEndLineNumber || change.originalStartLineNumber)
        }
        afterLine += offset
      }
      zone.afterLineNumber = Math.max(0, Math.min(target.getModel()!.getLineCount(), afterLine))
      if (code !== target) {
        if (code && zoneId) code.changeViewZones(accessor => accessor.removeZone(zoneId))
        restoreAria()
        layoutSubscription?.dispose()
        code = target
        layoutSubscription = code.onDidLayoutChange(layout)
        code.changeViewZones(accessor => { zoneId = accessor.addZone(zone) })
        restoreAria = exposeInlineZone(node)
      } else code.changeViewZones(accessor => accessor.layoutZone(zoneId))
    }
    inlineLayouts.current.add(layout)
    layout()
    function reveal(preserveScroll = true) {
      if (!code || editor.current !== diff) return
      // The line bottom can include the comment's own view zone. Anchor to the
      // last text position instead, keeping even wrapped-line editors in view.
      const position = { lineNumber: Math.max(1, zone.afterLineNumber), column: code.getModel()!.getLineMaxColumn(Math.max(1, zone.afterLineNumber)) }
      const lineTop = zone.afterLineNumber === 0 ? 0 : code.getTopForPosition(position.lineNumber, position.column)
      const anchorTop = zone.afterLineNumber === 0 ? 0 : lineTop + code.getLineHeightForPosition(position)
      // Opening or resizing a comment at a visible selection must not move it.
      const scrollTop = code.getScrollTop()
      if (preserveScroll && anchorTop >= scrollTop && lineTop < scrollTop + code.getLayoutInfo().height) return
      const active = content.contains(document.activeElement) ? document.activeElement as HTMLElement : null
      // A visible draft can belong to a tall thread whose code anchor is above
      // the viewport. Focusing that draft must not scroll back to the anchor.
      const visible = (active ?? content).getBoundingClientRect()
      const viewport = code.getDomNode()!.getBoundingClientRect()
      if (preserveScroll && visible.height > 0 && visible.top < viewport.bottom && visible.bottom > viewport.top) return
      const offset = active ? Math.max(0, active.getBoundingClientRect().top - content.getBoundingClientRect().top) : 0
      code.setScrollTop(Math.max(0, anchorTop + offset - 50))
    }
    let frame = 0
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const measured = Math.ceil(content.getBoundingClientRect().height)
        if (measured > 0 && measured !== height) { height = measured; zone.heightInPx = height; layout(); if (content.contains(document.activeElement)) reveal() }
      })
    })
    observer.observe(content)
    return { element: content, reveal, dispose() {
      disposed = true; observer.disconnect(); cancelAnimationFrame(frame); layoutSubscription?.dispose(); inlineLayouts.current.delete(layout)
      if (editor.current === diff && code && zoneId) code.changeViewZones(accessor => accessor.removeZone(zoneId))
      restoreAria()
    } }
  }, addComment, find: () => action('actions.find'), goToLine: () => action('editor.action.gotoLine'), revealComment(pane, line, preserveScroll = false) {
    if (pane === 'original') showOriginal()
    const code = pane === 'original' ? editor.current?.getOriginalEditor() : editor.current?.getModifiedEditor()
    code?.setPosition({ lineNumber: line, column: 1 })
    if (!preserveScroll) code?.revealLineInCenter(line)
    code?.focus()
  }, navigate(shortcut) {
    const diff = editor.current
    const code = focusedEditor()
    if (!diff || !code) return
    switch (shortcut) {
      case 'toggleOriginal': {
        if (!sideBySide.current) break
        const hidden = !session.originalHidden
        if (hidden && lastFocus.current === 'original') diff.getModifiedEditor().focus()
        session.originalHidden = hidden
        setOriginalHidden(hidden)
        hideOriginalPane(diff, hidden)
        inlineLayouts.current.forEach(layout => layout())
        break
      }
      case 'nextLine': case 'previousLine':
        code.focus()
        code.trigger('gerrit-review', shortcut === 'nextLine' ? 'cursorDown' : 'cursorUp', {})
        break
      case 'nextChunk': case 'previousChunk':
        code.focus()
        navigateChunk(shortcut === 'nextChunk' ? 'next' : 'previous')
        break
      case 'visibleLine': {
        const lineNumber = code.getVisibleRanges()[0]?.startLineNumber
        if (lineNumber !== undefined) {
          code.setPosition({ lineNumber, column: 1 })
          code.focus()
        }
        break
      }
      case 'leftPane': case 'rightPane': {
        if (shortcut === 'leftPane') showOriginal()
        // Map the cursor through the diff, rather than assuming line numbers align.
        const position = code.getPosition()
        const target = shortcut === 'leftPane' ? diff.getOriginalEditor() : diff.getModifiedEditor()
        if (target === code) { target.focus(); break }
        if (!sideBySide.current) { sideBySide.current = true; setUnified(false); diff.updateOptions({ renderSideBySide: true }); inlineLayouts.current.forEach(layout => layout()) }
        if (position) {
          const fromOriginal = lastFocus.current === 'original'
          let line = position.lineNumber
          let offset = 0
          for (const change of diff.getLineChanges() ?? []) {
            const start = fromOriginal ? change.originalStartLineNumber : change.modifiedStartLineNumber
            const end = fromOriginal ? change.originalEndLineNumber : change.modifiedEndLineNumber
            const otherStart = fromOriginal ? change.modifiedStartLineNumber : change.originalStartLineNumber
            const otherEnd = fromOriginal ? change.modifiedEndLineNumber : change.originalEndLineNumber
            if (line < start || end === 0 && line === start) break
            if (end !== 0 && line <= end) {
              line = otherEnd === 0 ? Math.max(1, otherStart) : Math.min(otherEnd, otherStart + line - start)
              offset = 0
              break
            }
            offset = (otherEnd || otherStart) - (end || start)
          }
          target.setPosition({ lineNumber: Math.max(1, line + offset), column: position.column })
          target.revealPositionInCenterIfOutsideViewport(target.getPosition()!)
        }
        target.focus()
        break
      }
      case 'toggleMode':
        showOriginal()
        sideBySide.current = !sideBySide.current
        setUnified(!sideBySide.current)
        diff.updateOptions({ renderSideBySide: sideBySide.current })
        inlineLayouts.current.forEach(layout => layout())
        if (!sideBySide.current) diff.getModifiedEditor().focus()
        break
    }
  } }))
  function action(id: string) {
    const code = focusedEditor()
    code?.focus()
    void code?.getAction(id)?.run()
  }
  return <>
    {tool && <dialog ref={toolDialog} className="review-send-dialog" onKeyDown={e => e.stopPropagation()} onCancel={e => { e.preventDefault(); e.stopPropagation(); setTool(null) }}>
      <h2>{tool === 'outline' ? 'File outline' : 'Blame'} · {file.path.split('/').at(-1)}</h2>
      {tool === 'outline' ? <><p className="muted">Declarations in the complete file.</p><ul className="review-outline">{outlineItems.map(item => <li key={item.line}><button className="btn" onClick={() => { setTool(null); const code = editor.current?.getModifiedEditor(); code?.setPosition({ lineNumber: item.line, column: 1 }); code?.revealLineInCenter(item.line); code?.focus() }}>{item.line}: {item.name}</button></li>)}</ul>{outlineItems.length === 0 && <p>No declarations found for this file.</p>}</> : <><p className="muted">Select a commit to go to its lines. Point to a line in the updated file to see who last changed it and read the commit message.</p>{toolError && <p className="error" role="alert">{toolError}</p>}{!blames && !toolError && <p role="status">Loading blame…</p>}<ul className="review-outline">{blames?.flatMap(blame => blame.ranges.map(range => <li key={`${blame.id}:${range.start}`}><button className="btn" title={blame.commit_msg} onClick={() => { setTool(null); const code = editor.current?.getModifiedEditor(); code?.setPosition({ lineNumber: range.start, column: 1 }); code?.revealLineInCenter(range.start); code?.focus() }}>{range.start}–{range.end} · {blame.author} · {blame.id.slice(0, 8)} · {blame.commit_msg.split('\n')[0]}</button></li>))}</ul></>}
      <button className="btn" onClick={() => setTool(null)}>Close</button>
    </dialog>}
    <div className={'review-side-head' + (unified || originalHidden ? ' unified' : '')}>{!unified && !originalHidden && <button className="review-file-comment-header" aria-label="File comments on original" disabled={file.nameA === 'File added'} title="File-level comments" onClick={() => commentCallback.current({ pane: 'original', line: 0, existing: true })}>{file.nameA}</button>}<button className="review-file-comment-header" aria-label="File comments on modified" disabled={file.nameB === 'File deleted'} title="File-level comments" onClick={() => commentCallback.current({ pane: 'modified', line: 0, existing: true })}>{file.nameB}</button></div>
    <div ref={container} className="review-editor" data-blame={showBlame} data-review-ready={diffMs !== null} />
  </>
}
