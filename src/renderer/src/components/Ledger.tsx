import { Tooltip, TooltipButton } from './Tooltip.tsx'
import { Fragment, useEffect, useState, type ReactNode } from 'react'
import type { AccountInfo, ChangeAction, ChangeView, ReviewerStatus } from '../../../shared/types.ts'
import { STATE_LABEL, chainTitle, chainStepStatus, displayName, nextInChain, reviewLink, type Chain, type ChangeFamily, type RelatedSet, type SortId } from '../../../shared/model.ts'
import { ageCell } from '../age.ts'
import { SequenceFamilyReference, PatchSetIndicators, FlagBadge, MyLastReview, Reviewers, SinceReview, mergerLabel } from './ChangeRow.tsx'
import { MergerPicker } from './MergerPicker.tsx'
import { useNames } from '../names.ts'
import { Highlight } from './Highlight.tsx'
import { ChainIcon, CheckIcon, FlagIcon, ForkIcon } from './Icons.tsx'
import { SequencePicker } from './SequencePicker.tsx'
import { SequenceRows } from './SequenceRows.tsx'
import { ReviewButton, previousVote } from './ReviewButton.tsx'
import { useOwnerReviewOptions } from './OwnerReviewOptions.tsx'
import { SplitButton } from './SplitButton.tsx'
import { SlackLink } from './SlackLink.tsx'
import { actionClass, changeActions, type ConfirmSpec } from './actions.ts'
import { ConfirmActionDialog } from './ConfirmActionDialog.tsx'
import type { Section } from './Board.tsx'
import { api } from '../api.ts'
import { TagsButton } from './TagsButton.tsx'
import { commitMessage } from '../../../shared/trailers.ts'
import { PriorityFlag } from './PriorityFlag.tsx'
import { priorityCardId, PriorityReference, PrioritySequenceLink } from './PriorityLinks.tsx'

/**
 * Compact layout: a ledger with one line per change. Columns are fixed so
 * the subject column absorbs the width; the reviewers column carries the
 * votes as badges on avatars; the last column holds the one primary action.
 * Opening a row shows the state badges, the reviewer chips and the rest.
 * A Change-Id family is a box: a header line with the subject, then one
 * line per branch, titled by its branch, each with its own reviewers and
 * action.
 */
export function Ledger(props: {
  sections: Section[]
  collapseSequenceContext: boolean
  promoted: ReadonlySet<number>
  onShowSequence: (id: number) => void
  sort: SortId
  /** Search text from the View menu, marked in the subject. */
  search: string
  self: AccountInfo
  onAct: (a: ChangeAction) => Promise<void>
}) {
  // Below 400px the CI column goes; WIP still shows in the detail row.
  const narrow = useMediaQuery('(max-width: 399px)')
  const columns = narrow ? 3 : 4
  return (
    <table className="ledger">
      <colgroup>
        <col />
        {!narrow && <col className="ci" />}
        <col className="rv" />
        <col className="ac" />
      </colgroup>
      <thead>
        <tr>
          <th>Change</th>
          {!narrow && <th>CI</th>}
          <th>Reviewers</th>
          <th aria-label="Action" />
        </tr>
      </thead>
      {props.sections.map((g) => (
        <tbody key={g.title}>
          <tr className={g.priority ? 'g priority-group' : 'g'}>
            <td colSpan={columns}>
              {g.priority && <FlagIcon />}
              {g.title}
              {g.closeContext && <button className="link hide-sequence-context" onClick={g.closeContext}>Hide sequence</button>}
              {g.hint && <span className="hint">{g.hint}</span>}
            </td>
          </tr>
          {g.rows.map((r) => {
            const line = { self: props.self, onAct: props.onAct, sort: props.sort, search: props.search, showCi: !narrow, columns }
            return (
              <Fragment key={r.chain?.key ?? r.family?.key ?? r.view.change.id}>
                {r.stub && <StubLine set={r.stub} lead={r.view} onAct={props.onAct} columns={columns} />}
                {r.stubOnly ? null : r.chain ? (
                  <ChainBox chain={r.chain} lead={r.view} all={r.related} collapseContext={props.collapseSequenceContext} promoted={props.promoted} {...line} />
                ) : r.family ? (
                  <FamilyBox family={r.family} lead={r.view} promoted={props.promoted} {...line} />
                ) : (
                  <LedgerRow view={r.view} priorityCard={r.priority} {...line}
                    sequenceLink={r.sequence && <PrioritySequenceLink view={r.view} location={r.sequence} onShow={props.onShowSequence} />} />
                )}
              </Fragment>
            )
          })}
        </tbody>
      ))}
    </table>
  )
}

/**
 * One Change-Id on several branches: an island in the section, as the cards
 * are on the full window. A spacer, a header line with the subject and the
 * branch count, one line per branch, and a spacer. Every member is listed,
 * merged ones included and greyed, so the box says where the change is
 * still open and where it is already in.
 */
function FamilyBox(props: { family: ChangeFamily; lead: ChangeView; promoted: ReadonlySet<number> } & LineProps) {
  const { family: f, lead, promoted, ...line } = props
  return (
    <>
      <tr className="fsp">
        <td colSpan={line.columns} />
      </tr>
      <tr className="fh">
        <td colSpan={line.columns}>
          <span className="t">
            <Tooltip text={`${f.members.length} related branches. Change-Id ${f.key}`} focusable><span className="status-icon"><ForkIcon /></span></Tooltip>
            <span className="txt">
              <Highlight text={lead.change.subject} term={line.search} />
            </span>
          </span>
          <span className="n muted">
            {f.members.length} branches
          </span>
        </td>
      </tr>
      {f.members.map((v, i) => promoted.has(v.change._number) ? (
        <PriorityMember key={v.change.id} view={v} columns={line.columns} last={i === f.members.length - 1} branch />
      ) : <LedgerRow key={v.change.id} view={v} {...line} member={{ last: i === f.members.length - 1 }} />)}
      <tr className="fsp">
        <td colSpan={line.columns} />
      </tr>
    </>
  )
}

/**
 * A sequence: the same box as a family, the header naming the sequence and
 * the branch, the members titled by their subject with a step in front,
 * base first. The owner's Edit button is on the header.
 */
function ChainBox(props: { chain: Chain; lead: ChangeView; all: RelatedSet | null; collapseContext: boolean; promoted: ReadonlySet<number> } & LineProps) {
  const { chain, all, collapseContext, promoted, ...line } = props
  const next = nextInChain(chain)
  const anchor = chain.members[0]!
  return (
    <>
      <tr className="fsp">
        <td colSpan={line.columns} />
      </tr>
      <tr id={`sequence:${chain.key}`} className="fh">
        <td colSpan={line.columns}>
          <span className="t">
            <Tooltip text={`${chain.members.length} changes built on each other on ${anchor.change.branch}; review them from the top down`} focusable><span className="status-icon"><ChainIcon /></span></Tooltip>
            <span className="txt">
              <Highlight text={chainTitle(chain)} term={line.search} />
            </span>
          </span>
          <span className="n muted sequence-summary">
            {chain.members.length} in sequence · <code>{anchor.change.branch}</code>
            {next && !anchor.isMine && (
              <>
                {' · '}
                <span className="next-hint needs-review">#{next.change._number} next</span>
              </>
            )}
          </span>
          {anchor.isMine && all && <SequencePicker set={all} from={anchor} label="Edit…" title="Change which of the related changes are in the sequence" onAct={line.onAct} small />}
          {chain.linkedSequences?.map(({ chain: linked, related }) => (
            <span key={linked.key} className="linked-sequence">
              <span className="n muted" title={chainTitle(linked)}>also {linked.members[0]!.change.branch} sequence</span>
              {linked.members[0]!.isMine && related && <SequencePicker set={related} from={linked.members[0]!} label={`Edit ${linked.members[0]!.change.branch}…`} title="Edit the sequence sharing these families" onAct={line.onAct} small />}
            </span>
          ))}
        </td>
      </tr>
      <SequenceRows chain={chain} collapseContext={collapseContext} columns={line.columns} renderStep={(i) => {
        const v = chain.members[i]!
        const family = chain.families?.[i]
        const reference = chain.references?.[i]
        const status = chainStepStatus(chain, i, next)
        const step = <Tooltip text={`Step ${i + 1}: ${status.done ? STATE_LABEL[v.state] : status.next ? 'review this one next' : STATE_LABEL[v.state]}`} focusable>
          <span className={'step' + (status.next ? ' next' : status.done ? ' done' : '')}>
            {status.done ? <CheckIcon /> : i + 1}
          </span>
        </Tooltip>
        const title = <Highlight text={v.change.subject} term={line.search} />
        if (family && family.members.length > 1) return (
          <>
            <tr className="fh sequence-family-head"><td colSpan={line.columns}>
              <span className="t">{step}{title}</span>
              <Tooltip text={`${family.members.length} related branches. Change-Id ${family.key}`} focusable><span className="n muted"><ForkIcon /> {family.members.length} branches
              </span></Tooltip>
            </td></tr>
            {reference ? <tr className="mem"><td colSpan={line.columns}><SequenceFamilyReference reference={reference} /></td></tr> : family.members.map((member, j) => {
              const last = i === chain.members.length - 1 && j === family.members.length - 1
              return promoted.has(member.change._number)
                ? <PriorityMember key={member.change.id} view={member} columns={line.columns} last={last} branch />
                : <LedgerRow key={member.change.id} view={member} {...line} member={{ last }} />
            })}
          </>
        )
        if (promoted.has(v.change._number)) {
          return <PriorityMember view={v} columns={line.columns} last={i === chain.members.length - 1} step={step} />
        }
        return <LedgerRow view={v} {...line} member={{ last: i === chain.members.length - 1, title, step }} />
      }} />
      <tr className="fsp">
        <td colSpan={line.columns} />
      </tr>
    </>
  )
}

function PriorityMember(props: { view: ChangeView; columns: number; last: boolean; step?: ReactNode; branch?: boolean }) {
  return (
    <tr className={props.last ? 'mem end' : 'mem'}>
      <td colSpan={props.columns}>
        <PriorityReference view={props.view} step={props.step} branch={props.branch} />
      </td>
    </tr>
  )
}

/** The offer to make a sequence of the owner's related changes, as one dashed header line above them. */
function StubLine(props: { set: RelatedSet; lead: ChangeView; onAct: (a: ChangeAction) => Promise<void>; columns: number }) {
  return (
    <tr className="fh stub">
      <td colSpan={props.columns}>
        <span className="t">
          <ChainIcon />
          <span className="txt">{props.set.members.map((v) => `#${v.change._number}`).join(', ')} are built on each other</span>
        </span>
        <SequencePicker set={props.set} from={props.lead} label="Set up a sequence…" title="Show these changes to reviewers as one card, in order" onAct={props.onAct} small />
      </td>
    </tr>
  )
}

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches)
  useEffect(() => {
    const mq = window.matchMedia(query)
    const onChange = () => setMatches(mq.matches)
    onChange()
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [query])
  return matches
}

/** What every line of the ledger gets from the table. */
interface LineProps {
  self: AccountInfo
  onAct: (a: ChangeAction) => Promise<void>
  sort: SortId
  search: string
  showCi: boolean
  columns: number
}

function LedgerRow(
  props: LineProps & {
    view: ChangeView
    priorityCard?: boolean
    sequenceLink?: ReactNode
    /** A line inside a box: titled by its branch (a family) or by `title` (a sequence: step and subject). */
    member?: { last: boolean; title?: ReactNode; step?: ReactNode }
  },
) {
  const { view: v, self } = props
  const c = v.change
  const id = c._number
  const open = c.status === 'NEW'
  const [expanded, setExpanded] = useState(false)
  const [confirming, setConfirming] = useState<ConfirmSpec | null>(null)
  const actions = useOwnerReviewOptions(v, changeActions(v, props.onAct))
  const primary = actions.find((a) => a.primary)
  const rest = actions.filter((a) => a !== primary)
  const reviewer = open && v.iAmReviewer && !v.isMine
  const toggle = () => setExpanded((e) => !e)
  const merger = mergerLabel(v, useNames(v.requestedMerger ? [v.requestedMerger] : []))

  // The line is clipped at the right, so the age, which carries the sort order, comes early and the diff last.
  const age = ageCell(v, props.sort, true)
  const sub: ReactNode[] = [`#${id}`]
  if (commitMessage(c) !== undefined) sub.push(<TagsButton message={commitMessage(c)} state={v.state} small />)
  sub.push(<span title={age.title}>{age.text}</span>)
  if (!v.isMine) sub.push(displayName(c.owner))
  sub.push(
    <>
      PS {v.patchSet}
      {open && <PatchSetIndicators view={v} />}
    </>,
  )
  if (!v.isMine && open && v.lastReviewedPatchSet !== null && v.lastReviewedPatchSet < v.patchSet) sub.push(<MyLastReview view={v} />)
  if ((c.unresolved_comment_count ?? 0) > 0) sub.push(<Tooltip text={`${c.unresolved_comment_count} unresolved comment ${c.unresolved_comment_count === 1 ? 'thread' : 'threads'}`} focusable><span className="unresolved-count">{c.unresolved_comment_count} unresolved</span></Tooltip>)
  if (c.insertions !== undefined) {
    sub.push(
      <>
        <span className="ins">+{c.insertions}</span> <span className="del">−{c.deletions}</span>
        <SinceReview view={v} />
      </>,
    )
  }

  // In a box, the bottom edge of the box follows the last member's line, or its detail row while open.
  const mem = props.member ? ` mem${props.member.title ? ' seq' : ''}${!open ? ' closed' : ''}${props.member.last && !expanded ? ' end' : ''}` : ''
  return (
    <>
      <tr id={props.priorityCard ? priorityCardId(id) : undefined} tabIndex={props.priorityCard ? -1 : undefined}
        data-change-number={c._number} className={`lrow state-${v.state}${expanded ? ' open' : ''}${mem}`}>
        <td className="c" onClick={toggle}>
          {/* The conversation's tab hangs from the top edge of the line, over the right end of the subject. */}
          <SlackLink view={v} onAct={props.onAct} variant="tab" />
          <div className="ledger-subject">
            {props.member?.step}
            {props.member ? (
              // A member line is titled by its branch; the title opens that branch's change, the rest of the cell toggles the details.
              <button
                className="link t"
                title={`Open #${id} in Gerrit`}
                onClick={(e) => {
                  e.stopPropagation()
                  void api.openChange({ id, project: c.project })
                }}
              >
                {props.member.title ?? <code>{c.branch}</code>}
              </button>
            ) : (
              <button
                className="link t"
                aria-expanded={expanded}
                onClick={(e) => {
                  e.stopPropagation()
                  toggle()
                }}
              >
                <Highlight text={c.subject} term={props.search} />
              </button>
            )}
            <PriorityFlag change={c} onAct={props.onAct} compact />
          </div>
          <Tooltip text={`${c.project} · ${c.branch}`}><div className="s">
            {sub.map((part, i) => (
              <Fragment key={i}>
                {i > 0 && <span className="sep">·</span>}
                {part}
              </Fragment>
            ))}
          </div></Tooltip>
          {props.sequenceLink}
        </td>
        {props.showCi && (
          <td className="ci" onClick={toggle}>
            {open && <FlagBadge view={v} />}
          </td>
        )}
        <td className="r" onClick={toggle}>
          <Avatars reviewers={v.reviewers} view={v} self={self} />
        </td>
        <td className="a">
          {primary?.picker ? (
            <MergerPicker view={v} spec={primary} onAct={props.onAct} small />
          ) : primary?.split ? (
            <SplitButton spec={primary} small />
          ) : primary ? (
            <button className={actionClass(primary, 'sm')} disabled={primary.disabled} title={primary.title ?? primary.label} onClick={primary.run}>
              {primary.short}
            </button>
          ) : reviewer ? (
            <ReviewShort view={v} />
          ) : (
            <TooltipButton className="btn sm more" aria-label={expanded ? 'Hide details' : 'Show details'} aria-expanded={expanded} onClick={toggle}>
              ···
            </TooltipButton>
          )}
        </td>
      </tr>
      {expanded && (
        <tr className={`ldetail${props.member ? ` mem${props.member.last ? ' end' : ''}` : ''}`}>
          <td colSpan={props.columns}>
            <div className="ldet-badges">
              <span className={`badge ${v.state}`}>
                {STATE_LABEL[v.state]}
                {merger && ` · ${merger}`}
              </span>
              {open && !props.showCi && <FlagBadge view={v} />}
              <SlackLink view={v} onAct={props.onAct} variant="pill" />
              <span className="muted">
                {c.project} · {c.branch}
                {open && v.reviewRequested && ` · review requested for PS ${v.patchSet}`}
                {open && v.requestedPatchSet !== null && !v.reviewRequested && ` · last requested on PS ${v.requestedPatchSet}`}
              </span>
            </div>
            <Reviewers view={v} self={self} onAct={props.onAct} />
            <div className="ldet-actions">
              {rest.flatMap((a) =>
                a.picker ? (
                  <MergerPicker key={a.key} view={v} spec={a} onAct={props.onAct} small />
                ) : a.split ? (
                  <SplitButton key={a.key} spec={a} small />
                ) : a.menu ? (
                  // The detail row has room, so the menu's items are plain buttons here.
                  [...a.menu, ...(a.dangerOptions ?? [])].map((m) => (
                    <button
                      key={m.key}
                      className={actionClass(a, m.danger ? 'sm danger-text' : 'sm')}
                      title={m.title}
                      onClick={() => (m.confirm ? setConfirming(m.confirm) : m.run())}
                    >
                      {m.label}
                    </button>
                  ))
                ) : (
                  <button key={a.key} className={actionClass(a, 'sm')} disabled={a.disabled} title={a.title} onClick={a.run}>
                    {a.label}
                  </button>
                ),
              )}
              {reviewer && <ReviewButton view={v} />}
              <button className="btn sm" onClick={() => void api.openChange({ id, project: c.project })}>
                Open in Gerrit ↗
              </button>
            </div>
          </td>
        </tr>
      )}
      {confirming && <ConfirmActionDialog spec={confirming} onClose={() => setConfirming(null)} />}
    </>
  )
}

/** The column-sized form of the reviewer's button: opens the diff since their last review. The split button with the other views is in the detail row. */
function ReviewShort(props: { view: ChangeView }) {
  const { view: v } = props
  const link = reviewLink(v)
  const upToDate = v.lastReviewedPatchSet !== null && v.lastReviewedPatchSet >= v.patchSet
  const title = upToDate
    ? `You already reviewed patch set ${v.patchSet}. Opens it in Gerrit.`
    : link.basePatchSet !== undefined
      ? `Opens the diff from patch set ${link.basePatchSet}, the last one you reviewed, to patch set ${v.patchSet}. ${previousVote(v.lastReviewedVote, link.basePatchSet)}`
      : `Opens patch set ${v.patchSet} against base in Gerrit`
  return (
    <button className={'btn sm' + (v.needsMyReview ? ' primary' : '')} title={title} onClick={() => void api.openChange(link)}>
      {upToDate ? 'Open' : v.needsMyReview ? 'Review' : 'Diff'} ↗
    </button>
  )
}

/** The column fits three circles, so four or more reviewers become two plus a "+n". */
const MAX_AVATARS = 3

function Avatars(props: { reviewers: ReviewerStatus[]; view: ChangeView; self: AccountInfo }) {
  const { view: v } = props
  const open = v.change.status === 'NEW'
  // No primary reviewer: the cell stays empty; the disabled Request button says why.
  if (props.reviewers.length === 0) return null
  // Pending reviewers first, so what still blocks the change is visible even when the stack is cut.
  const sorted = [...props.reviewers].sort((a, b) => Number(b.vote === 0) - Number(a.vote === 0))
  const shown = sorted.slice(0, sorted.length > MAX_AVATARS ? MAX_AVATARS - 1 : MAX_AVATARS)
  const extra = sorted.length - shown.length
  return (
    <span className="stack">
      {shown.map((r) => {
        const me = r.account._account_id === props.self._account_id
        const name = me ? `you (${displayName(r.account)})` : displayName(r.account)
        const status =
          r.vote !== 0
            ? `voted ${fmtVote(r.vote)} on PS ${v.patchSet}`
            : open && v.reviewRequested
              ? 'asked to review, has not voted yet'
              : 'reviewer, review not requested'
        return (
          <Tooltip key={r.account._account_id} text={`${name}: ${status}`} focusable><span className={`av h${r.account._account_id % 6}${me ? ' you' : ''}`}>
            {initials(displayName(r.account))}
            {r.vote !== 0 && <i className={'v ' + (r.vote > 0 ? 'pos' : 'neg')}>{fmtVote(r.vote)}</i>}
            {r.vote === 0 && open && v.reviewRequested && <i className="v pend" />}
          </span></Tooltip>
        )
      })}
      {extra > 0 && (
        <Tooltip text={sorted.slice(shown.length).map((r) => displayName(r.account)).join(', ')} focusable><span className="av extra">
          +{extra}
        </span></Tooltip>
      )}
    </span>
  )
}

function fmtVote(v: number): string {
  return v > 0 ? `+${v}` : String(v)
}

/** "Bob" -> "B", "Matthew Vaught" -> "MV", "Erin (other team)" -> "E": a second letter only from a capitalised last word. */
function initials(name: string): string {
  const words = name.replace(/[^\p{L}\p{N} ]/gu, ' ').trim().split(/\s+/).filter(Boolean)
  const first = words[0]?.[0] ?? '?'
  const last = words.length >= 2 ? words[words.length - 1]![0]! : ''
  return (first + (/\p{Lu}/u.test(last) ? last : '')).toUpperCase()
}
