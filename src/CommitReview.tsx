import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type CSSProperties,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import type {
  Comment,
  CommentReply,
  CommentsFile,
  CommitSummary,
  DiffFile,
  DiffStrategy,
  FileComment,
  LineComment,
  LineType,
  MessageEdit,
} from './types'
import { DEFAULT_DIFF_STRATEGY } from './types'
import {
  createComment,
  fetchDiff,
  getActiveRepoPath,
  removeComment,
  setCommentAutoApplyPaused,
  setCommentDispatched,
  setCommentResolved,
  setCommentsDispatched,
  setReviewed,
  addCommentReply,
  deleteCommentReply,
  updateCommentReply,
  updateComment,
  upsertMessageEdit,
} from './api'
import {
  applyingMessageReplyId,
  commentApplyUiState,
  commentWaitingForAgent,
  msUntilAutoDispatch,
} from './commentApply'
import { commentThreadReplies } from './commentThread'
import { sendableOnCommit } from './comments'
import { buildViewUrl, parseViewUrl } from './viewUrl'
import {
  buildFileTree,
  collectDirPaths,
  type FileListView,
  type FileTreeNode,
} from './fileTree'
import { groupFilesByLayer } from './fileLayers'
import { orderFilesForView } from './fileOrder'
import {
  computeScrollTop,
  findScrollAnchor,
  type ScrollAnchor,
  type SectionTop,
} from './scrollAnchor'
import { classifyFile, groupFilesByType } from './fileTypes'
import { useLayerConfig } from './useLayerConfig'
import {
  AgentIcon,
  ClockIcon,
  CaretLeftIcon,
  CaretRightIcon,
  CheckIcon,
  CheckboxIcon,
  CollapseAllIcon,
  CommentBubbleIcon,
  EditIcon,
  ExpandAllIcon,
  FileIcon,
  FolderIcon,
  PauseIcon,
  PlusIcon,
  SidebarIcon,
  SpinnerIcon,
  StatusIcon,
  TrashIcon,
  UndoIcon,
} from './icons'
import { findIntraLineChanges, type ChangeRange } from './intraLineDiff'
import { loadSource, useHighlightedDiff, type LineTokens } from './highlight'
import {
  expandGaps,
  sourceToLines,
  type GapExpansion,
  type GapExpansions,
} from './expandGaps'
import { countFileDiffStats, DiffStat, sumDiffStats } from './DiffStat'
import { CommentCount } from './CommentCount'
import { SegmentedControl, type SegmentedOption } from './SegmentedControl'
import { CommitShaCopy } from './CommitShaCopy'
import { DiffOptionsMenu } from './DiffOptionsMenu'
import {
  hideWhitespaceOnlyChanges,
  readStoredShowWhitespace,
  writeStoredShowWhitespace,
} from './whitespaceDiff'
import type { ThemedToken } from 'shiki'

function isSaveShortcut(e: { key: string; metaKey: boolean; ctrlKey: boolean }): boolean {
  return e.key === 'Enter' && (e.metaKey || e.ctrlKey)
}

function DraftActions({
  busy = false,
  saveDisabled = false,
  onSave,
  onCancel,
  onReset,
  onDelete,
}: {
  busy?: boolean
  saveDisabled?: boolean
  onSave: () => void
  onCancel: () => void
  onReset?: () => void
  onDelete?: () => void
}) {
  return (
    <div className="draft-actions">
      <button
        type="button"
        className="btn"
        disabled={busy || saveDisabled}
        onClick={onSave}
      >
        Save
      </button>
      <button type="button" className="btn ghost" disabled={busy} onClick={onCancel}>
        Cancel
      </button>
      {onReset ? (
        <button type="button" className="draft-reset" disabled={busy} onClick={onReset}>
          Reset
        </button>
      ) : null}
      {onDelete ? (
        <button
          type="button"
          className="comment-icon-btn comment-delete-btn"
          title="Delete comment"
          aria-label="Delete comment"
          disabled={busy}
          onClick={onDelete}
        >
          <TrashIcon />
        </button>
      ) : null}
    </div>
  )
}

type Props = {
  commit: CommitSummary
  files: DiffFile[]
  comments: Comment[]
  autoApplyEnabled: boolean
  messageEdit: MessageEdit | undefined
  reviewed: boolean
  onReviewFileChange: (file: CommentsFile) => void
  initialFilePath?: string | null
  onFilePathChange?: (path: string | null) => void
  nav: {
    index: number
    total: number
    onPrev: () => void
    onNext: () => void
    canPrev?: boolean
    canNext?: boolean
  }
}

function measureFileSections(paths: string[]): SectionTop[] {
  const sections: SectionTop[] = []
  for (const path of paths) {
    const el = document.getElementById(fileAnchorId(path))
    if (el) sections.push({ path, top: el.getBoundingClientRect().top })
  }
  return sections
}

function fileAnchorId(path: string): string {
  return `file-diff-${encodeURIComponent(path)}`
}

function commentDomId(id: string): string {
  return `review-comment-${id}`
}

function scrollToCommentElement(id: string) {
  window.requestAnimationFrame(() => {
    window.requestAnimationFrame(() => {
      document
        .getElementById(commentDomId(id))
        ?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    })
  })
}

/** Open file then line comments for one path, in visual order. */
function orderedOpenCommentIdsForFile(
  file: DiffFile,
  fileComments: FileComment[],
  lineComments: LineComment[],
  showWhitespace: boolean,
): string[] {
  const lines = showWhitespace ? file.lines : hideWhitespaceOnlyChanges(file.lines)
  const openFileIds = fileComments.map((c) => c.id)
  const openLine = lineComments
  const orderedLineIds: string[] = []
  const seen = new Set<string>()
  for (let i = 0; i < lines.length; i++) {
    for (const c of openLine) {
      if (seen.has(c.id)) continue
      if (!isCommentAnchorRow(c, file.path, lines, i)) continue
      orderedLineIds.push(c.id)
      seen.add(c.id)
    }
  }
  for (const c of openLine) {
    if (!seen.has(c.id)) orderedLineIds.push(c.id)
  }
  return [...openFileIds, ...orderedLineIds]
}

function CommitBodyDisplay({ body }: { body: string }) {
  const clipRef = useRef<HTMLDivElement>(null)
  const preRef = useRef<HTMLPreElement>(null)
  const [expanded, setExpanded] = useState(false)
  const [needsToggle, setNeedsToggle] = useState(false)

  useLayoutEffect(() => {
    setExpanded(false)
    setNeedsToggle(false)
  }, [body])

  useLayoutEffect(() => {
    if (expanded) return
    const clip = clipRef.current
    const pre = preRef.current
    if (!clip || !pre) return
    setNeedsToggle(pre.scrollHeight > clip.clientHeight + 1)
  }, [body, expanded])

  return (
    <div className="commit-body-wrap">
      <div
        ref={clipRef}
        className={`commit-body-clip${expanded ? '' : ' is-clamped'}${
          !expanded && needsToggle ? ' is-faded' : ''
        }`}
      >
        <pre ref={preRef} className="commit-body">
          {body}
        </pre>
      </div>
      {needsToggle || expanded ? (
        <button
          type="button"
          className="btn link commit-body-toggle"
          onClick={(e) => {
            e.stopPropagation()
            setExpanded((v) => !v)
          }}
        >
          {expanded ? 'Show less' : 'Show more'}
        </button>
      ) : null}
    </div>
  )
}

function EditableCommitText({
  kind,
  original,
  edited,
  busy,
  onSave,
  onReset,
}: {
  kind: 'subject' | 'body'
  original: string
  edited: string | undefined
  busy: boolean
  onSave: (value: string) => Promise<void>
  onReset: () => Promise<void>
}) {
  const display = edited ?? original
  const isEdited = edited !== undefined
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(display)
  const editorRef = useRef<HTMLElement>(null)

  useEffect(() => {
    if (!editing) setDraft(display)
  }, [display, editing])

  useEffect(() => {
    setEditing(false)
  }, [original, edited])

  useLayoutEffect(() => {
    if (!editing) return
    const el = editorRef.current
    if (!el) return
    el.textContent = display
    el.focus()
    const selection = window.getSelection()
    if (!selection) return
    const range = document.createRange()
    range.selectNodeContents(el)
    range.collapse(false)
    selection.removeAllRanges()
    selection.addRange(range)
    // Seed once when editing starts; `display` is from that render.
  }, [editing])

  function readEditorValue(): string {
    const el = editorRef.current
    if (!el) return draft
    return (el.innerText ?? el.textContent ?? '').replace(/\u00a0/g, ' ')
  }

  async function save() {
    const raw = readEditorValue()
    const next = kind === 'subject' ? raw.trim() : raw.replace(/\n+$/, '')
    if (kind === 'subject' && !next) return
    if (next === original) {
      if (isEdited) await onReset()
      setEditing(false)
      return
    }
    if (next === display) {
      setEditing(false)
      return
    }
    await onSave(next)
    setEditing(false)
  }

  function cancel() {
    setEditing(false)
    setDraft(display)
  }

  function beginEdit() {
    if (busy) return
    setDraft(display)
    setEditing(true)
  }

  function onEditorInput() {
    setDraft(readEditorValue())
  }

  function onEditorKeyDown(e: KeyboardEvent<HTMLElement>) {
    if (e.key === 'Escape') {
      e.preventDefault()
      cancel()
      return
    }
    if (kind === 'subject' && e.key === 'Enter') {
      e.preventDefault()
      if (!busy) void save()
      return
    }
    if (kind === 'body' && e.key === 'Enter') {
      e.preventDefault()
      document.execCommand('insertText', false, '\n')
      setDraft(readEditorValue())
      return
    }
    if (!isSaveShortcut(e)) return
    e.preventDefault()
    if (!busy) void save()
  }

  function onEditorPaste(e: ClipboardEvent<HTMLElement>) {
    e.preventDefault()
    let text = e.clipboardData.getData('text/plain')
    if (kind === 'subject') text = text.replace(/\s+/g, ' ')
    document.execCommand('insertText', false, text)
    setDraft(readEditorValue())
  }

  const contentClass = [
    'commit-display-content',
    isEdited ? 'is-edited' : '',
    editing ? 'is-editing' : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div
      className={`commit-display commit-display-${kind}${editing ? ' is-editing' : ''}`}
    >
      <div
        className="commit-display-main"
        role={editing ? undefined : 'button'}
        tabIndex={editing ? undefined : 0}
        onClick={
          editing
            ? undefined
            : (e) => {
                if ((e.target as HTMLElement).closest('button')) return
                beginEdit()
              }
        }
        onKeyDown={
          editing
            ? undefined
            : (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  beginEdit()
                }
              }
        }
      >
        <div className={contentClass}>
          {!editing ? (
            <span
              className={`commit-edit-chip${isEdited ? ' is-edited' : ''}`}
              title={isEdited ? `Original: ${original || '(empty)'}` : undefined}
              aria-hidden={isEdited ? undefined : true}
            />
          ) : null}
          {kind === 'subject' ? (
            <h2
              ref={editorRef as RefObject<HTMLHeadingElement | null>}
              contentEditable={editing}
              suppressContentEditableWarning
              spellCheck={editing}
              aria-label="Commit subject"
              aria-multiline={false}
              role={editing ? 'textbox' : undefined}
              onInput={editing ? onEditorInput : undefined}
              onKeyDown={editing ? onEditorKeyDown : undefined}
              onPaste={editing ? onEditorPaste : undefined}
            >
              {editing ? null : display}
            </h2>
          ) : editing ? (
            <pre
              ref={editorRef as RefObject<HTMLPreElement | null>}
              className="commit-body"
              contentEditable
              suppressContentEditableWarning
              spellCheck
              aria-label="Commit description"
              aria-multiline
              role="textbox"
              onInput={onEditorInput}
              onKeyDown={onEditorKeyDown}
              onPaste={onEditorPaste}
            />
          ) : display ? (
            <CommitBodyDisplay body={display} />
          ) : (
            <p className="muted commit-body-empty">No message body</p>
          )}
        </div>
      </div>
      {editing ? (
        <div className="commit-edit-toolbar">
          <DraftActions
            busy={busy}
            saveDisabled={kind === 'subject' && !draft.trim()}
            onSave={() => void save()}
            onCancel={cancel}
            onReset={
              isEdited
                ? () => {
                    void onReset().then(() => {
                      setEditing(false)
                      setDraft(original)
                    })
                  }
                : undefined
            }
          />
        </div>
      ) : null}
    </div>
  )
}

type DraftLine = {
  path: string
  /** First line of the selection (inclusive). */
  startLine: number
  /** Line type of `startLine`. */
  startLineType: LineType
  /** Last line of the selection (inclusive). */
  line: number
  /** Display index of the last selected row (compose box anchors here). */
  anchorIdx: number
  lineType: LineType
  snippet: string
}

function lineNumberFor(line: DiffFile['lines'][number]): number | null {
  if (line.type === 'removed') return line.oldLine
  if (line.type === 'added' || line.type === 'unchanged') return line.newLine
  return null
}

function commentStartLine(comment: LineComment): number {
  if (comment.startLine !== undefined) return comment.startLine
  // Recover multi-line extent when startLine was omitted but snippet has N lines.
  if (comment.snippet) {
    const extraLines = comment.snippet.split('\n').length - 1
    if (extraLines > 0) return Math.max(1, comment.line - extraLines)
  }
  return comment.line
}

function isCommentableLine(
  line: DiffFile['lines'][number],
): line is DiffFile['lines'][number] & { type: LineType } {
  return line.type === 'added' || line.type === 'removed' || line.type === 'unchanged'
}

function matchesLineEndpoint(
  line: DiffFile['lines'][number] | undefined,
  targetType: LineType,
  targetLineNo: number,
): boolean {
  if (!line || !isCommentableLine(line) || line.type !== targetType) return false
  const lineNo = lineNumberFor(line)
  return lineNo === targetLineNo
}

function isHiddenHunkHeader(line: DiffFile['lines'][number]): boolean {
  return line.type === 'meta' && line.content.startsWith('@@')
}

/**
 * Farthest display index from `anchorIdx` toward `targetIdx` that stays a
 * contiguous run of commentable lines (may span unchanged, removed, and added).
 */
function contiguousRangeEnd(
  lines: DiffFile['lines'],
  anchorIdx: number,
  targetIdx: number,
): number {
  if (targetIdx === anchorIdx) return anchorIdx
  const step = targetIdx > anchorIdx ? 1 : -1
  let end = anchorIdx
  for (let i = anchorIdx + step; step > 0 ? i <= targetIdx : i >= targetIdx; i += step) {
    const line = lines[i]
    if (!line) break
    if (isHiddenHunkHeader(line)) continue
    if (!isCommentableLine(line)) break
    if (lineNumberFor(line) === null) break
    end = i
  }
  return end
}

function formatDraftRangeLabel(draft: DraftLine): string {
  const isSingleLine =
    draft.startLine === draft.line && draft.startLineType === draft.lineType
  if (isSingleLine) return 'Comment on this line'
  const startSide = draft.startLineType === 'removed' ? 'L' : 'R'
  const endSide = draft.lineType === 'removed' ? 'L' : 'R'
  if (startSide !== endSide) {
    const crossLabel = `Comment on lines ${startSide}${draft.startLine}–${endSide}${draft.line}`
    return crossLabel
  }
  const sameSideLabel = `Comment on lines ${draft.startLine}–${draft.line}`
  return sameSideLabel
}

function rangeSnippet(lines: DiffFile['lines'], startIdx: number, endIdx: number): string {
  const lo = Math.min(startIdx, endIdx)
  const hi = Math.max(startIdx, endIdx)
  const parts: string[] = []
  for (let i = lo; i <= hi; i++) {
    const line = lines[i]
    if (!line || !isCommentableLine(line)) continue
    parts.push(line.content)
  }
  return parts.join('\n')
}

const NO_GAP_EXPANSIONS: GapExpansions = {}

/** Reveal state for one file's hidden lines. Reset when the file's diff is replaced. */
type GapReveal = {
  file: DiffFile
  gaps: GapExpansions
  /** New side of the file; loaded on the first click. */
  source: string[] | null
}

/** React key for a diff row that stays the same when rows above it are revealed. */
function rowKey(line: DiffFile['lines'][number], idx: number): string {
  if (line.kind === 'dots' && line.expand) return `dots:${line.expand.gapFrom}:${line.expand.edge}`
  if (line.type === 'meta') return `meta:${idx}`
  return `${line.type}:${line.oldLine ?? ''}:${line.newLine ?? ''}`
}

function LineCode({
  content,
  tokens,
  changes,
}: {
  content: string
  tokens: ThemedToken[] | null | undefined
  changes: ChangeRange[] | undefined
}) {
  if (!tokens) {
    if (!changes) return <pre className="line-code">{content || ' '}</pre>
    return <pre className="line-code">{renderSegments(splitAtChanges([{ content }], changes))}</pre>
  }
  if (tokens.length === 0) {
    return <pre className="line-code">{' '}</pre>
  }
  return <pre className="line-code">{renderSegments(splitAtChanges(tokens, changes ?? []))}</pre>
}

type CodeSegment = { content: string; htmlStyle?: ThemedToken['htmlStyle']; changed: boolean }

function renderSegments(segments: CodeSegment[]) {
  const nodes: ReactNode[] = []
  let changedRun: ReactNode[] = []
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i]
    const span = (
      <span key={i} style={segment.htmlStyle as CSSProperties | undefined}>
        {segment.content}
      </span>
    )
    if (segment.changed) {
      changedRun.push(span)
      if (segments[i + 1]?.changed) continue
      nodes.push(
        <mark key={`change-${i}`} className="word-change">
          {changedRun}
        </mark>,
      )
      changedRun = []
    } else {
      nodes.push(span)
    }
  }
  return nodes
}

function splitAtChanges(
  tokens: Array<{ content: string; htmlStyle?: ThemedToken['htmlStyle'] }>,
  changes: ChangeRange[],
): CodeSegment[] {
  const segments: CodeSegment[] = []
  let offset = 0
  for (const token of tokens) {
    const tokenEnd = offset + token.content.length
    let cursor = offset
    const addSegment = (from: number, to: number, changed: boolean) => {
      const content = token.content.slice(from - offset, to - offset)
      segments.push({ content, htmlStyle: token.htmlStyle, changed })
    }
    for (const change of changes) {
      if (change.end <= cursor || change.start >= tokenEnd) continue
      const start = Math.max(change.start, cursor)
      const end = Math.min(change.end, tokenEnd)
      if (start > cursor) addSegment(cursor, start, false)
      addSegment(start, end, true)
      cursor = end
    }
    if (cursor < tokenEnd) addSegment(cursor, tokenEnd, false)
    offset = tokenEnd
  }
  return segments
}

function isLineInCommentRange(
  comment: LineComment,
  filePath: string,
  line: DiffFile['lines'][number],
): boolean {
  if (comment.path !== filePath) return false
  if (comment.lineType !== line.type) return false
  const n = lineNumberFor(line)
  if (n === null) return false
  return n >= commentStartLine(comment) && n <= comment.line
}

/**
 * True for the last display row that belongs to this comment's line range.
 * Prefer this over line-number equality so the thread sits under the bottom
 * of the highlighted block even if line numbers are unusual.
 */
function isCommentAnchorRow(
  comment: LineComment,
  filePath: string,
  lines: DiffFile['lines'],
  idx: number,
): boolean {
  if (comment.path !== filePath) return false
  const line = lines[idx]
  if (!line) return false
  if (comment.startLineType !== undefined && comment.startLineType !== comment.lineType) {
    return matchesLineEndpoint(line, comment.lineType, comment.line)
  }
  if (!isLineInCommentRange(comment, filePath, line)) return false
  for (let j = idx + 1; j < lines.length; j++) {
    const later = lines[j]
    if (!later || later.type === 'meta') continue
    if (isLineInCommentRange(comment, filePath, later)) return false
    // Contiguous same-type ranges never resume after a gap of other lines.
    if (isCommentableLine(later)) break
  }
  return true
}

function findDisplayRangeByEndpoints(
  lines: DiffFile['lines'],
  startType: LineType,
  startNo: number,
  endType: LineType,
  endNo: number,
): { lo: number; hi: number } | null {
  let hi = -1
  for (let i = 0; i < lines.length; i++) {
    if (matchesLineEndpoint(lines[i], endType, endNo)) {
      hi = i
      break
    }
  }
  if (hi < 0) return null
  if (startType === endType && startNo === endNo) {
    return { lo: hi, hi }
  }
  for (let i = hi - 1; i >= 0; i--) {
    const row = lines[i]
    if (!row) break
    if (isHiddenHunkHeader(row)) continue
    if (!isCommentableLine(row)) break
    if (matchesLineEndpoint(row, startType, startNo)) {
      return { lo: i, hi }
    }
  }
  return { lo: hi, hi }
}

/**
 * Inclusive display-index span for a line comment: contiguous rows from the
 * first in-range line through the anchor row.
 */
function commentDisplayRange(
  comment: LineComment,
  filePath: string,
  lines: DiffFile['lines'],
): { lo: number; hi: number } | null {
  if (comment.path !== filePath) return null
  const startType = comment.startLineType ?? comment.lineType
  const startNo = commentStartLine(comment)
  if (startType !== comment.lineType) {
    const crossRange = findDisplayRangeByEndpoints(
      lines,
      startType,
      startNo,
      comment.lineType,
      comment.line,
    )
    return crossRange
  }

  let hi = -1
  for (let i = 0; i < lines.length; i++) {
    if (isCommentAnchorRow(comment, filePath, lines, i)) {
      hi = i
      break
    }
  }
  if (hi < 0) return null

  const endNo = comment.line
  let lo = hi
  for (let i = hi - 1; i >= 0; i--) {
    const row = lines[i]
    if (!row || !isCommentableLine(row) || row.type !== comment.lineType) break
    const n = lineNumberFor(row)
    if (n === null || n < startNo || n > endNo) break
    lo = i
  }
  return { lo, hi }
}

function formatCommitTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
    timeZoneName: 'short',
  })
}

function isCommentResolved(comment: Comment): boolean {
  return comment.resolved === true
}

function isCommentDispatched(comment: Comment): boolean {
  return comment.dispatched === true
}

function commentPreview(body: string): string {
  const firstLine = body.split(/\r?\n/, 1)[0] ?? ''
  return firstLine.length > 120 ? `${firstLine.slice(0, 117)}…` : firstLine
}

function renderReplyBody(comment: Comment, reply: CommentReply) {
  if (reply.role === 'agent' && comment.applyCommitSha) {
    const shortSha = comment.applyCommitSha.slice(0, 7)
    const shaIndex = reply.body.indexOf(shortSha)
    if (shaIndex !== -1) {
      const before = reply.body.slice(0, shaIndex)
      const after = reply.body.slice(shaIndex + shortSha.length)
      const href = applyCommitViewHref(comment, comment.applyCommitSha)
      return (
        <>
          {before}
          {href ? (
            <a
              className="comment-apply-commit-link"
              href={href}
              title={comment.applyCommitSha}
              onClick={(e) => {
                e.preventDefault()
                window.history.pushState(null, '', href)
                window.dispatchEvent(new PopStateEvent('popstate'))
              }}
            >
              <code>{shortSha}</code>
            </a>
          ) : (
            <code>{shortSha}</code>
          )}
          {after}
        </>
      )
    }
  }
  return reply.body
}

function applyCommitViewHref(comment: Comment, applyCommitSha: string): string | null {
  const view = parseViewUrl()
  if (!view.repoName || !view.reviewBranch || !view.baseBranch) {
    return null
  }
  const filePath =
    comment.kind === 'line' || comment.kind === 'file' ? comment.path : null
  return buildViewUrl({
    repoName: view.repoName,
    repoPath: getActiveRepoPath() ?? view.repoPath,
    reviewBranch: view.reviewBranch,
    baseBranch: view.baseBranch,
    commitSha: applyCommitSha,
    filePath,
  })
}

function EditableComment({
  comment,
  autoApplyEnabled,
  busy,
  onSave,
  onReply,
  onEditReply,
  onDeleteReply,
  onResolve,
  onDispatch,
  onAutoApplyPause,
  onDelete,
  onHoverChange,
  dispatchingCommentIds,
  className,
}: {
  comment: Comment
  autoApplyEnabled: boolean
  busy: boolean
  dispatchingCommentIds: ReadonlySet<string>
  onSave: (id: string, body: string) => Promise<void>
  onReply: (id: string, body: string) => Promise<void>
  onEditReply: (commentId: string, replyId: string, body: string) => Promise<void>
  onDeleteReply: (commentId: string, replyId: string) => Promise<void>
  onResolve: (id: string, resolved: boolean) => Promise<void>
  onDispatch: (id: string, dispatched: boolean) => Promise<void>
  onAutoApplyPause: (id: string, paused: boolean) => Promise<void>
  onDelete: (id: string) => Promise<void>
  onHoverChange?: (id: string | null) => void
  className?: string
}) {
  const resolved = isCommentResolved(comment)
  const dispatched = isCommentDispatched(comment)
  const applyState = commentApplyUiState(comment, autoApplyEnabled)
  const applyingActive = applyState === 'working' && Boolean(comment.applyingAt)
  const applyingReplyId = applyingActive ? applyingMessageReplyId(comment) : null
  const dispatchInFlight = dispatchingCommentIds.has(comment.id)
  const waitingForAgent = commentWaitingForAgent(comment)
  const showDispatchSpinner = dispatchInFlight || waitingForAgent
  const pendingSeconds =
    applyState === 'pending' ? Math.ceil(msUntilAutoDispatch(comment) / 1000) : 0
  const [editing, setEditing] = useState(false)
  const [expanded, setExpanded] = useState(!resolved)
  const [draft, setDraft] = useState(comment.body)
  const [replyDraft, setReplyDraft] = useState('')
  const [editingReplyId, setEditingReplyId] = useState<string | null>(null)
  const [replyEditDraft, setReplyEditDraft] = useState('')
  const threadReplies = commentThreadReplies(comment)

  useEffect(() => {
    if (!editing) setDraft(comment.body)
  }, [comment.body, editing])

  useEffect(() => {
    if (resolved) {
      setExpanded(false)
      setEditing(false)
    } else {
      setExpanded(true)
    }
  }, [resolved, comment.id])

  async function save() {
    if (!draft.trim() || draft.trim() === comment.body) {
      setEditing(false)
      setDraft(comment.body)
      return
    }
    await onSave(comment.id, draft.trim())
    setEditing(false)
  }

  async function submitReply() {
    const body = replyDraft.trim()
    if (!body) return
    await onReply(comment.id, body)
    setReplyDraft('')
    setExpanded(true)
  }

  function beginReplyEdit(replyId: string, body: string) {
    if (busy) return
    setEditingReplyId(replyId)
    setReplyEditDraft(body)
    setExpanded(true)
  }

  async function saveReplyEdit(replyId: string, originalBody: string) {
    const body = replyEditDraft.trim()
    if (!body || body === originalBody) {
      setEditingReplyId(null)
      setReplyEditDraft('')
      return
    }
    await onEditReply(comment.id, replyId, body)
    setEditingReplyId(null)
    setReplyEditDraft('')
    setExpanded(true)
  }

  function toggleExpanded() {
    if (busy || editing) return
    setExpanded((prev) => !prev)
  }

  function beginEdit() {
    if (busy || resolved) return
    setDraft(comment.body)
    setEditing(true)
    setExpanded(true)
  }

  const threadClass = [
    'comment-thread',
    editing ? 'is-editing' : '',
    resolved ? 'is-resolved' : '',
    !expanded ? 'is-collapsed' : '',
    dispatched && !resolved ? 'is-dispatched' : '',
    applyState === 'pending' ? 'is-auto-pending' : '',
    applyState === 'paused' ? 'is-auto-paused' : '',
    applyState === 'working' ? 'is-auto-working' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div
      id={commentDomId(comment.id)}
      className={threadClass}
      onMouseEnter={() => onHoverChange?.(comment.id)}
      onMouseLeave={() => onHoverChange?.(null)}
    >
      <div className="comment-view" aria-hidden={editing || undefined}>
        <div className="comment-header">
          <div className="comment-header-start" onClick={toggleExpanded}>
            <button
              type="button"
              className="comment-icon-btn comment-expand-btn"
              title={expanded ? 'Collapse thread' : 'Expand thread'}
              aria-label={expanded ? 'Collapse thread' : 'Expand thread'}
              aria-expanded={expanded}
              disabled={busy || editing}
            >
              <span
                className={`comment-chevron-wrap${expanded ? ' is-open' : ''}`}
                aria-hidden="true"
              >
                <span className="comment-chevron" />
              </span>
            </button>
            {resolved ? (
              <span className="comment-header-label comment-resolved-heading">Resolved</span>
            ) : (
              <span className="comment-header-label">You</span>
            )}
          </div>
          <div className="comment-view-actions">
            {resolved ? null : (
              <button
                type="button"
                className="comment-icon-btn comment-edit-btn"
                title="Edit comment"
                aria-label="Edit comment"
                disabled={busy || editing}
                onClick={beginEdit}
              >
                <EditIcon />
              </button>
            )}
            {resolved ? null : applyingActive && applyingReplyId === null ? (
              <span
                className="comment-icon-btn comment-apply-spinner"
                title="Agent is processing this message"
                aria-label="Agent is processing this message"
              >
                <SpinnerIcon />
              </span>
            ) : applyingActive ? (
              <span className="comment-icon-slot" aria-hidden="true" />
            ) : applyState === 'pending' ? (
              <button
                type="button"
                className="comment-icon-btn comment-apply-pending"
                title={`Auto-apply in ${pendingSeconds}s. Click to pause.`}
                aria-label={`Auto-apply in ${pendingSeconds} seconds. Click to pause.`}
                disabled={busy || editing}
                onClick={() => void onAutoApplyPause(comment.id, true)}
              >
                <ClockIcon className="comment-apply-clock" />
                <PauseIcon className="comment-apply-pause-hover" />
              </button>
            ) : applyState === 'paused' ? (
              <button
                type="button"
                className="comment-icon-btn comment-apply-paused"
                title="Paused. Click to resume countdown."
                aria-label="Paused. Click to resume countdown."
                disabled={busy || editing}
                onClick={() => void onAutoApplyPause(comment.id, false)}
              >
                <PauseIcon />
              </button>
            ) : (
              <button
                type="button"
                className={`comment-icon-btn comment-dispatch-btn${dispatched ? ' is-dispatched' : ''}${showDispatchSpinner ? ' is-waiting' : ''}`}
                title={dispatched ? 'Waiting for the agent. Click to take it back.' : 'Send to agent'}
                aria-label={dispatched ? 'Take back from agent' : 'Send to agent'}
                aria-pressed={dispatched}
                disabled={busy || editing}
                onClick={() => void onDispatch(comment.id, !dispatched)}
              >
                {showDispatchSpinner ? <SpinnerIcon /> : <AgentIcon />}
              </button>
            )}
            <button
              type="button"
              className={`comment-icon-btn comment-resolve-btn${resolved ? ' is-resolved' : ''}`}
              title={resolved ? 'Reopen comment' : 'Resolve comment'}
              aria-label={resolved ? 'Reopen comment' : 'Resolve comment'}
              disabled={busy || editing}
              onClick={() => void onResolve(comment.id, !resolved)}
            >
              {resolved ? <UndoIcon /> : <CheckIcon />}
            </button>
            {resolved ? null : (
              <button
                type="button"
                className="comment-icon-btn comment-delete-btn"
                title="Delete comment"
                aria-label="Delete comment"
                disabled={busy || editing}
                onClick={() => {
                  if (!window.confirm('Delete this comment?')) return
                  void onDelete(comment.id)
                }}
              >
                <TrashIcon />
              </button>
            )}
          </div>
        </div>
        {!expanded ? (
          <button
            type="button"
            className="comment-body-hit comment-resolved-summary"
            disabled={busy}
            onClick={() => setExpanded(true)}
          >
            <span className="comment-resolved-preview">{commentPreview(comment.body)}</span>
          </button>
        ) : (
          <button
            type="button"
            className="comment-body-hit"
            disabled={busy || editing || resolved}
            onClick={resolved ? undefined : beginEdit}
          >
            {comment.body}
          </button>
        )}
        {expanded ? (
          <>
            {comment.applyError ? (
              <p className="comment-apply-error" role="alert">
                {comment.applyError}
              </p>
            ) : null}
            {threadReplies.length > 0 ? (
              <ul className="comment-replies" aria-label="Replies">
                {threadReplies.map((reply) => (
                  <li
                    key={reply.id}
                    className={`comment-reply comment-reply-${reply.role}`}
                  >
                    <div
                      className={`comment-reply-header${applyingReplyId === reply.id && applyingActive ? ' is-applying' : ''}`}
                    >
                      {applyingReplyId === reply.id && applyingActive ? (
                        <span
                          className="comment-message-spinner comment-reply-spinner"
                          title="Agent is processing this message"
                          aria-label="Agent is processing this message"
                        >
                          <SpinnerIcon />
                        </span>
                      ) : null}
                      <span className="comment-reply-role">
                        {reply.role === 'agent' ? 'Agent' : 'You'}
                      </span>
                      <div className="comment-reply-actions">
                        {reply.role === 'reviewer' && reply.id !== 'legacy-agent' ? (
                          <button
                            type="button"
                            className="comment-icon-btn comment-edit-btn comment-reply-edit"
                            title="Edit reply"
                            aria-label="Edit reply"
                            disabled={busy || editingReplyId === reply.id}
                            onClick={() => beginReplyEdit(reply.id, reply.body)}
                          >
                            <EditIcon />
                          </button>
                        ) : null}
                        {reply.id !== 'legacy-apply-commit' ? (
                          <button
                            type="button"
                            className="comment-icon-btn comment-delete-btn comment-reply-delete"
                            title="Delete reply"
                            aria-label="Delete reply"
                            disabled={busy || editingReplyId === reply.id}
                            onClick={() => {
                              if (!window.confirm('Delete this reply?')) return
                              void onDeleteReply(comment.id, reply.id)
                            }}
                          >
                            <TrashIcon />
                          </button>
                        ) : null}
                      </div>
                    </div>
                    {editingReplyId === reply.id ? (
                      <div className="comment-reply-edit">
                        <textarea
                          value={replyEditDraft}
                          onChange={(e) => setReplyEditDraft(e.target.value)}
                          rows={2}
                          autoFocus
                          disabled={busy}
                          onKeyDown={(e) => {
                            if (!isSaveShortcut(e)) return
                            e.preventDefault()
                            if (!busy) void saveReplyEdit(reply.id, reply.body)
                          }}
                        />
                        <div className="draft-actions">
                          <button
                            type="button"
                            className="ghost"
                            disabled={busy}
                            onClick={() => {
                              setEditingReplyId(null)
                              setReplyEditDraft('')
                            }}
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            className="primary"
                            disabled={busy || !replyEditDraft.trim() || replyEditDraft.trim() === reply.body}
                            onClick={() => void saveReplyEdit(reply.id, reply.body)}
                          >
                            Save
                          </button>
                        </div>
                      </div>
                    ) : (
                      <p className="comment-reply-body">{renderReplyBody(comment, reply)}</p>
                    )}
                  </li>
                ))}
              </ul>
            ) : null}
            {!editing ? (
              <div className="comment-reply-compose">
                <textarea
                  value={replyDraft}
                  onChange={(e) => setReplyDraft(e.target.value)}
                  placeholder="Reply…"
                  rows={2}
                  disabled={busy}
                  onKeyDown={(e) => {
                    if (!isSaveShortcut(e)) return
                    e.preventDefault()
                    if (!busy && replyDraft.trim()) void submitReply()
                  }}
                />
                <div className="draft-actions">
                  <button
                    type="button"
                    className="primary"
                    disabled={busy || !replyDraft.trim()}
                    onClick={() => void submitReply()}
                  >
                    Reply
                  </button>
                </div>
              </div>
            ) : null}
          </>
        ) : null}
      </div>
      {editing ? (
        <div className="compose-panel comment-edit-overlay">
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            rows={3}
            autoFocus
            onKeyDown={(e) => {
              if (!isSaveShortcut(e)) return
              e.preventDefault()
              if (!busy) void save()
            }}
          />
          <DraftActions
            busy={busy}
            onSave={() => void save()}
            onCancel={() => {
              setEditing(false)
              setDraft(comment.body)
            }}
            onDelete={() => {
              if (!window.confirm('Delete this comment?')) return
              void onDelete(comment.id)
            }}
          />
        </div>
      ) : null}
    </div>
  )
}


type NameHover = {
  text: string
  path: string
  kind: 'file' | 'dir'
  rowTop: number
  rowLeft: number
  rowHeight: number
  rowWidth: number
  textLeft: number
  textTop: number
  textHeight: number
  rails: { left: number }[]
}

function FileTree({
  nodes,
  depth,
  activePath,
  expanded,
  commentCounts,
  overflowHoverPath,
  onToggleDir,
  onSelectFile,
  onNameHover,
  onNameLeave,
}: {
  nodes: FileTreeNode[]
  depth: number
  activePath: string | undefined
  expanded: Set<string>
  commentCounts: Map<string, number>
  overflowHoverPath: string | null
  onToggleDir: (path: string) => void
  onSelectFile: (path: string) => void
  onNameHover: (
    event: MouseEvent<HTMLElement> | FocusEvent<HTMLElement>,
    path: string,
    text: string,
    kind: 'file' | 'dir',
  ) => void
  onNameLeave: () => void
}) {
  return (
    <ul className={depth === 0 ? 'file-tree' : 'file-tree-nested'} role={depth === 0 ? 'tree' : 'group'}>
      {nodes.map((node) => {
        // Indent content; hover/active fill starts after the horizontal branch tip.
        const padLeft = `${0.45 + depth * 0.7}rem`
        const branchLeftRem = depth > 0 ? 0.45 + (depth - 1) * 0.7 + 0.28 : 0
        const branchWidthRem = 0.95
        const hoverInset =
          depth > 0 ? `${branchLeftRem + branchWidthRem}rem` : '0px'
        const rowStyle = {
          paddingLeft: padLeft,
          ['--tree-hover-inset' as string]: hoverInset,
        }

        if (node.kind === 'dir') {
          const isOpen = expanded.has(node.path)
          const railLeft = `${0.45 + depth * 0.7 + 0.28}rem`
          const label = `${node.name}/`
          const isOverflowHover = overflowHoverPath === node.path
          return (
            <li key={`dir:${node.path}`} role="treeitem" aria-expanded={isOpen}>
              <button
                type="button"
                className={`file-tree-dir${isOverflowHover ? ' is-overflow-hover' : ''}`}
                style={rowStyle}
                aria-expanded={isOpen}
                onClick={() => onToggleDir(node.path)}
                onMouseEnter={(e) => onNameHover(e, node.path, label, 'dir')}
                onMouseLeave={onNameLeave}
                onFocus={(e) => onNameHover(e, node.path, label, 'dir')}
                onBlur={onNameLeave}
              >
                <span className="file-tree-chevron" aria-hidden="true">
                  {isOpen ? '▾' : '▸'}
                </span>
                <FolderIcon className="file-tree-icon" />
                <span className="file-tree-name">{label}</span>
              </button>
              {isOpen ? (
                <div className="file-tree-children">
                  <span className="file-tree-rail" style={{ left: railLeft }} aria-hidden="true" />
                  <FileTree
                    nodes={node.children}
                    depth={depth + 1}
                    activePath={activePath}
                    expanded={expanded}
                    commentCounts={commentCounts}
                    overflowHoverPath={overflowHoverPath}
                    onToggleDir={onToggleDir}
                    onSelectFile={onSelectFile}
                    onNameHover={onNameHover}
                    onNameLeave={onNameLeave}
                  />
                </div>
              ) : null}
            </li>
          )
        }

        const count = commentCounts.get(node.path) ?? 0
        const isActive = node.path === activePath
        const isOverflowHover = overflowHoverPath === node.path
        return (
          <li key={`file:${node.path}`} role="treeitem">
            <button
              type="button"
              className={`file-tree-file${isActive ? ' active' : ''}${isOverflowHover ? ' is-overflow-hover' : ''}`}
              style={rowStyle}
              onClick={() => onSelectFile(node.path)}
              onMouseEnter={(e) => onNameHover(e, node.path, node.name, 'file')}
              onMouseLeave={onNameLeave}
              onFocus={(e) => onNameHover(e, node.path, node.name, 'file')}
              onBlur={onNameLeave}
            >
              {depth > 0 ? (
                <span
                  className="file-tree-branch"
                  style={{ left: `${0.45 + (depth - 1) * 0.7 + 0.28}rem` }}
                  aria-hidden="true"
                />
              ) : null}
              <span className="file-tree-chevron file-tree-chevron-spacer" aria-hidden="true" />
              <span className={`status status-${node.file.status}`}>
                <StatusIcon status={node.file.status} />
              </span>
              <FileIcon className="file-tree-icon" />
              <span className="file-tree-name">{node.name}</span>
              <CommentCount count={count} />
            </button>
          </li>
        )
      })}
    </ul>
  )
}

function FileTypeList({
  groups,
  tagTests = false,
  activePath,
  commentCounts,
  overflowHoverPath,
  onSelectFile,
  onNameHover,
  onNameLeave,
}: {
  groups: { label: string; files: DiffFile[] }[]
  tagTests?: boolean
  activePath: string | undefined
  commentCounts: Map<string, number>
  overflowHoverPath: string | null
  onSelectFile: (path: string) => void
  onNameHover: (
    event: MouseEvent<HTMLElement> | FocusEvent<HTMLElement>,
    path: string,
    text: string,
    kind: 'file' | 'dir',
  ) => void
  onNameLeave: () => void
}) {
  return (
    <div className="file-type-list">
      {groups.map((group) => (
        <section key={group.label} aria-label={group.label}>
          <h4 className="file-type-heading">
            {group.label}
            <span className="file-type-count">{group.files.length}</span>
          </h4>
          <ul className="file-tree">
            {group.files.map((file) => {
              const name = file.path.slice(file.path.lastIndexOf('/') + 1)
              const count = commentCounts.get(file.path) ?? 0
              const isActive = file.path === activePath
              const isOverflowHover = overflowHoverPath === file.path
              return (
                <li key={file.path}>
                  <button
                    type="button"
                    className={`file-tree-file${isActive ? ' active' : ''}${isOverflowHover ? ' is-overflow-hover' : ''}`}
                    title={file.path}
                    onClick={() => onSelectFile(file.path)}
                    onMouseEnter={(e) => onNameHover(e, file.path, name, 'file')}
                    onMouseLeave={onNameLeave}
                    onFocus={(e) => onNameHover(e, file.path, name, 'file')}
                    onBlur={onNameLeave}
                  >
                    <span className={`status status-${file.status}`}>
                      <StatusIcon status={file.status} />
                    </span>
                    <FileIcon className="file-tree-icon" />
                    <span className="file-tree-name">{name}</span>
                    {tagTests && classifyFile(file.path) === 'tests' ? (
                      <span className="file-test-tag">Tests</span>
                    ) : null}
                    <CommentCount count={count} />
                  </button>
                </li>
              )
            })}
          </ul>
        </section>
      ))}
    </div>
  )
}

const FILE_LIST_VIEW_OPTIONS: SegmentedOption<FileListView>[] = [
  { value: 'directory', label: 'Dir', title: 'Show files as a directory tree' },
  { value: 'type', label: 'Type', title: 'Group files by type' },
  { value: 'layer', label: 'Layer', title: 'Group files by layer' },
]

function FileListViewSwitcher({
  view,
  onChange,
}: {
  view: FileListView
  onChange: (view: FileListView) => void
}) {
  return (
    <SegmentedControl
      value={view}
      options={FILE_LIST_VIEW_OPTIONS}
      label="File list view"
      onChange={onChange}
    />
  )
}

function FileDiffSection({
  file,
  commitSha,
  lineComments,
  fileComments,
  draftLine,
  draftFilePath,
  body,
  busy,
  setBody,
  onStartLineComment,
  onStartFileComment,
  onSubmitLine,
  onSubmitFile,
  onClearDrafts,
  onEdit,
  onReply,
  onEditReply,
  onDeleteReply,
  onResolve,
  onDispatch,
  onAutoApplyPause,
  onDelete,
  autoApplyEnabled,
  showWhitespace,
  onToggleShowWhitespace,
  diffStrategy,
  diffStrategyLoading,
  onChangeDiffStrategy,
  fileCommentIds,
  focusCommentId,
  canPrevComment,
  canNextComment,
  onPrevComment,
  onNextComment,
  onFirstComment,
  dispatchingCommentIds,
  expanded,
  onExpandedChange,
}: {
  file: DiffFile
  /** Commit the diff belongs to; used to load whole files for highlighting. */
  commitSha: string
  expanded: boolean
  onExpandedChange: (expanded: boolean) => void
  autoApplyEnabled: boolean
  dispatchingCommentIds: ReadonlySet<string>
  lineComments: LineComment[]
  fileComments: FileComment[]
  draftLine: DraftLine | null
  draftFilePath: string | null
  body: string
  busy: boolean
  setBody: (value: string) => void
  onStartLineComment: (args: DraftLine) => void
  onStartFileComment: (path: string) => void
  onSubmitLine: () => void
  onSubmitFile: () => void
  onClearDrafts: () => void
  onEdit: (id: string, body: string) => Promise<void>
  onReply: (id: string, body: string) => Promise<void>
  onEditReply: (commentId: string, replyId: string, body: string) => Promise<void>
  onDeleteReply: (commentId: string, replyId: string) => Promise<void>
  onResolve: (id: string, resolved: boolean) => Promise<void>
  onDispatch: (id: string, dispatched: boolean) => Promise<void>
  onAutoApplyPause: (id: string, paused: boolean) => Promise<void>
  onDelete: (id: string) => Promise<void>
  showWhitespace: boolean
  onToggleShowWhitespace: () => void
  diffStrategy: DiffStrategy
  diffStrategyLoading: boolean
  onChangeDiffStrategy: (strategy: DiffStrategy) => void
  fileCommentIds: string[]
  focusCommentId: string | null
  canPrevComment: boolean
  canNextComment: boolean
  onPrevComment: () => void
  onNextComment: () => void
  onFirstComment: () => void
}) {
  const [reveal, setReveal] = useState<GapReveal | null>(null)
  const gapExpansions = reveal?.file === file ? reveal.gaps : NO_GAP_EXPANSIONS
  const gapSource = reveal?.file === file ? reveal.source : null

  const displayFile = useMemo(() => {
    const lines = showWhitespace ? file.lines : hideWhitespaceOnlyChanges(file.lines)
    return { ...file, lines: expandGaps(lines, gapExpansions, gapSource) }
  }, [file, showWhitespace, gapExpansions, gapSource])

  async function expandGap(gapFrom: number, edge: keyof GapExpansion, amount: number) {
    let source = gapSource
    if (source === null) {
      const text = await loadSource(commitSha, file.path, 'new')
      if (text === null) return
      source = sourceToLines(text)
    }
    const loadedSource = source
    setReveal((prev) => {
      const current = prev?.file === file ? prev.gaps : NO_GAP_EXPANSIONS
      const gap = current[gapFrom] ?? { top: 0, bottom: 0 }
      const nextGap = { ...gap, [edge]: gap[edge] + amount }
      return { file, source: loadedSource, gaps: { ...current, [gapFrom]: nextGap } }
    })
  }
  const highlighted: LineTokens[] | null = useHighlightedDiff(displayFile, commitSha)
  const intraLineChanges = useMemo(() => findIntraLineChanges(displayFile.lines), [displayFile])
  const [hoveredCommentId, setHoveredCommentId] = useState<string | null>(null)
  const fileSectionRef = useRef<HTMLElement | null>(null)
  const pinScrollOnCollapseRef = useRef(false)
  const onExpandedChangeRef = useRef(onExpandedChange)
  onExpandedChangeRef.current = onExpandedChange

  useEffect(() => {
    if (!focusCommentId || !fileCommentIds.includes(focusCommentId)) return
    onExpandedChangeRef.current(true)
    scrollToCommentElement(focusCommentId)
  }, [focusCommentId, fileCommentIds])

  // Sticky file headers leave scroll mid-page after collapse (section top is
  // above the viewport). Pin back to this file's header before paint.
  useLayoutEffect(() => {
    if (expanded || !pinScrollOnCollapseRef.current) return
    pinScrollOnCollapseRef.current = false
    fileSectionRef.current?.scrollIntoView({ block: 'start' })
  }, [expanded])

  function toggleFileExpanded() {
    if (expanded) pinScrollOnCollapseRef.current = true
    onExpandedChange(!expanded)
  }

  const [lineSelect, setLineSelect] = useState<{
    path: string
    anchorIdx: number
    endIdx: number
  } | null>(null)
  const lineSelectRef = useRef<typeof lineSelect>(null)
  const displayLinesRef = useRef(displayFile.lines)
  displayLinesRef.current = displayFile.lines
  const onStartLineCommentRef = useRef(onStartLineComment)
  onStartLineCommentRef.current = onStartLineComment

  function commitLineSelect() {
    const current = lineSelectRef.current
    if (!current) return
    const lines = displayLinesRef.current
    const lo = Math.min(current.anchorIdx, current.endIdx)
    const hi = Math.max(current.anchorIdx, current.endIdx)
    const startLineRow = lines[lo]
    const endLineRow = lines[hi]
    if (
      !startLineRow ||
      !endLineRow ||
      !isCommentableLine(startLineRow) ||
      !isCommentableLine(endLineRow)
    ) {
      lineSelectRef.current = null
      setLineSelect(null)
      return
    }
    const startNo = lineNumberFor(startLineRow)
    const endNo = lineNumberFor(endLineRow)
    if (startNo === null || endNo === null) {
      lineSelectRef.current = null
      setLineSelect(null)
      return
    }
    onStartLineCommentRef.current({
      path: current.path,
      startLine: startNo,
      startLineType: startLineRow.type,
      line: endNo,
      lineType: endLineRow.type,
      anchorIdx: hi,
      snippet: rangeSnippet(lines, lo, hi),
    })
    lineSelectRef.current = null
    setLineSelect(null)
  }

  function extendLineSelect(targetIdx: number) {
    const prev = lineSelectRef.current
    if (!prev || prev.path !== file.path) return
    const endIdx = contiguousRangeEnd(
      displayLinesRef.current,
      prev.anchorIdx,
      targetIdx,
    )
    if (endIdx === prev.endIdx) return
    const next = { ...prev, endIdx }
    lineSelectRef.current = next
    setLineSelect(next)
  }

  function beginLineSelect(
    idx: number,
    pointerId: number,
    target: HTMLElement,
  ) {
    const initial = {
      path: file.path,
      anchorIdx: idx,
      endIdx: idx,
    }
    lineSelectRef.current = initial
    setLineSelect(initial)
    onClearDrafts()

    function onPointerMove(e: PointerEvent) {
      const el = document.elementFromPoint(e.clientX, e.clientY)
      const lineEl = el?.closest?.('[data-line-idx]') as HTMLElement | null
      if (!lineEl) return
      const block = lineEl.closest('.diff-file') as HTMLElement | null
      if (!block || block.getAttribute('data-file-path') !== file.path) return
      const nextIdx = Number(lineEl.dataset.lineIdx)
      if (!Number.isFinite(nextIdx)) return
      extendLineSelect(nextIdx)
    }

    function cleanup() {
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerCancel)
      window.removeEventListener('keydown', onKeyDown)
      try {
        target.releasePointerCapture(pointerId)
      } catch {
        // already released
      }
    }

    function onPointerUp() {
      cleanup()
      commitLineSelect()
    }

    function onPointerCancel() {
      cleanup()
      lineSelectRef.current = null
      setLineSelect(null)
    }

    function onKeyDown(e: globalThis.KeyboardEvent) {
      if (e.key !== 'Escape') return
      cleanup()
      lineSelectRef.current = null
      setLineSelect(null)
    }

    try {
      target.setPointerCapture(pointerId)
    } catch {
      // capture optional; window listeners still work
    }
    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerCancel)
    window.addEventListener('keydown', onKeyDown)
  }

  const selectLo =
    lineSelect && lineSelect.path === file.path
      ? Math.min(lineSelect.anchorIdx, lineSelect.endIdx)
      : null
  const selectHi =
    lineSelect && lineSelect.path === file.path
      ? Math.max(lineSelect.anchorIdx, lineSelect.endIdx)
      : null
  const draftDisplayRange =
    draftLine !== null && draftLine.path === file.path
      ? findDisplayRangeByEndpoints(
          displayFile.lines,
          draftLine.startLineType,
          draftLine.startLine,
          draftLine.lineType,
          draftLine.line,
        )
      : null
  const hoveredComment =
    hoveredCommentId === null
      ? null
      : (lineComments.find((c) => c.id === hoveredCommentId) ?? null)
  const hoveredDisplayRange = hoveredComment
    ? commentDisplayRange(hoveredComment, file.path, displayFile.lines)
    : null

  return (
    <section
      ref={fileSectionRef}
      id={fileAnchorId(file.path)}
      className={`diff-file${expanded ? '' : ' is-collapsed'}`}
      data-file-path={file.path}
    >
      <div className="diff-file-header">
        <div className="diff-file-title">
          <button
            type="button"
            className="diff-file-toggle"
            aria-expanded={expanded}
            aria-label={expanded ? 'Collapse file' : 'Expand file'}
            title={expanded ? 'Collapse file' : 'Expand file'}
            onClick={toggleFileExpanded}
          >
            <svg
              className={`diff-file-toggle-icon${expanded ? '' : ' is-collapsed'}`}
              viewBox="0 0 16 16"
              aria-hidden="true"
            >
              <path
                d="M6.5 3.25 11 8l-4.5 4.75"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
          <span className={`status status-${file.status}`}>
            <StatusIcon status={file.status} />
          </span>
          <FileIcon className="diff-file-icon" />
          <strong className="diff-file-path" title={file.path}>
            {/* LRM keeps LTR punctuation (e.g. .tsx) attached under rtl ellipsis. */}
            {file.path}
            {'\u200E'}
          </strong>
        </div>
        <div className="diff-file-actions">
          <DiffStat {...countFileDiffStats(displayFile)} />
          <button
            type="button"
            className="comment-bubble"
            title="Comment on this file"
            aria-label="Comment on this file"
            onClick={() => onStartFileComment(file.path)}
          >
            <CommentBubbleIcon />
            Comment
          </button>
          <div className="file-comment-nav">
            <button
              type="button"
              className="file-comment-nav-caret"
              title="Previous comment"
              aria-label="Previous comment"
              disabled={!canPrevComment}
              onClick={onPrevComment}
            >
              <CaretLeftIcon />
            </button>
            <button
              type="button"
              className="file-comment-nav-count"
              title={
                fileCommentIds.length > 0
                  ? `Go to first of ${fileCommentIds.length} comment${
                      fileCommentIds.length === 1 ? '' : 's'
                    }`
                  : 'No comments in this file'
              }
              aria-label={
                fileCommentIds.length > 0
                  ? `Go to first of ${fileCommentIds.length} comment${
                      fileCommentIds.length === 1 ? '' : 's'
                    }`
                  : 'No comments in this file'
              }
              onClick={onFirstComment}
            >
              <CommentBubbleIcon />
              <span>{fileCommentIds.length}</span>
            </button>
            <button
              type="button"
              className="file-comment-nav-caret"
              title="Next comment"
              aria-label="Next comment"
              disabled={!canNextComment}
              onClick={onNextComment}
            >
              <CaretRightIcon />
            </button>
          </div>
          <DiffOptionsMenu
            diffStrategy={diffStrategy}
            diffStrategyLoading={diffStrategyLoading}
            onChangeDiffStrategy={onChangeDiffStrategy}
            showWhitespace={showWhitespace}
            onToggleShowWhitespace={onToggleShowWhitespace}
          />
        </div>
      </div>
      {expanded ? (
        <>
          {fileComments.map((c) => (
            <EditableComment
              key={c.id}
              comment={c}
              autoApplyEnabled={autoApplyEnabled}
              busy={busy}
              onSave={onEdit}
              onReply={onReply}
              onEditReply={onEditReply}
              onDeleteReply={onDeleteReply}
              onResolve={onResolve}
              onDispatch={onDispatch}
              onAutoApplyPause={onAutoApplyPause}
              onDelete={onDelete}
              dispatchingCommentIds={dispatchingCommentIds}
              className="file-level"
            />
          ))}
          {draftFilePath === file.path ? (
            <div className="comment-compose file-level">
              <div className="compose-panel">
                <textarea
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  placeholder="Comment on this file"
                  rows={3}
                  autoFocus
                  onKeyDown={(e) => {
                    if (!isSaveShortcut(e)) return
                    e.preventDefault()
                    if (!busy) onSubmitFile()
                  }}
                />
                <DraftActions
                  busy={busy}
                  saveDisabled={!body.trim()}
                  onSave={onSubmitFile}
                  onCancel={onClearDrafts}
                />
              </div>
            </div>
          ) : null}
          <div className={`unified-diff${lineSelect ? ' is-selecting-lines' : ''}`}>
            <div className="unified-diff-content">
              {displayFile.lines.map((line, idx) => {
                if (line.kind === 'dots' && line.expand) {
                  const { gapFrom, edge, amount, remaining } = line.expand
                  const stepLabel = `Show ${amount} more ${amount === 1 ? 'line' : 'lines'}`
                  const label =
                    remaining > amount
                      ? `${stepLabel} (⌥-click for all ${remaining})`
                      : stepLabel
                  return (
                    <div
                      key={rowKey(line, idx)}
                      className="diff-line gap-expander"
                      role="button"
                      tabIndex={0}
                      aria-label={label}
                      title={label}
                      onMouseDown={(e) => {
                        if (e.altKey) e.preventDefault()
                      }}
                      onClick={(e) => {
                        const reveal = e.altKey ? remaining : amount
                        void expandGap(gapFrom, edge, reveal)
                      }}
                      onKeyDown={(e) => {
                        if (e.key !== 'Enter' && e.key !== ' ') return
                        e.preventDefault()
                        const reveal = e.altKey ? remaining : amount
                        void expandGap(gapFrom, edge, reveal)
                      }}
                    >
                      <span className="gutter gutter-old">···</span>
                      <span className="gutter gutter-new">···</span>
                    </div>
                  )
                }
                if (line.kind === 'scope') {
                  return (
                    <div key={rowKey(line, idx)} className="diff-line scope-row">
                      <span className="gutter gutter-old">{line.oldLine ?? ''}</span>
                      <span className="gutter gutter-new">{line.newLine ?? ''}</span>
                      <pre className="line-code">{line.content || ' '}</pre>
                    </div>
                  )
                }
                if (line.type === 'meta') {
                  // Hunk headers are only line numbers, so they are not shown.
                  if (line.content.startsWith('@@')) return null
                  return (
                    <div key={rowKey(line, idx)} className="diff-line meta">
                      <span className="gutter gutter-old" />
                      <span className="gutter gutter-new" />
                      <pre className="line-code">{line.content}</pre>
                    </div>
                  )
                }

                const lineNo = lineNumberFor(line)
                const related = lineComments.filter((c) =>
                  isCommentAnchorRow(c, file.path, displayFile.lines, idx),
                )
                const canComment = lineNo !== null && isCommentableLine(line)
                const inDragSelect =
                  selectLo !== null && selectHi !== null && idx >= selectLo && idx <= selectHi
                const isRangeStart = selectLo !== null && idx === selectLo
                const isRangeEnd = selectHi !== null && idx === selectHi
                const isRangeMid =
                  selectLo !== null && selectHi !== null && idx > selectLo && idx < selectHi
                const inDraftRange =
                  draftDisplayRange !== null &&
                  idx >= draftDisplayRange.lo &&
                  idx <= draftDisplayRange.hi
                const inHoverRange =
                  hoveredDisplayRange !== null &&
                  idx >= hoveredDisplayRange.lo &&
                  idx <= hoveredDisplayRange.hi
                const rangeHighlight = inDragSelect || inDraftRange
                const showDraftCompose =
                  draftLine !== null &&
                  draftDisplayRange !== null &&
                  idx === draftDisplayRange.hi

                const lineClassName = [
                  'diff-line',
                  line.type,
                  rangeHighlight ? 'is-line-range' : '',
                  inDragSelect || inDraftRange ? 'is-line-selecting' : '',
                  inDraftRange ? 'is-draft-range' : '',
                  isRangeStart ? 'is-range-start' : '',
                  isRangeMid ? 'is-range-mid' : '',
                  isRangeEnd ? 'is-range-end' : '',
                  inHoverRange ? 'is-line-hover' : '',
                ]
                  .filter(Boolean)
                  .join(' ')

                return (
                  <div key={rowKey(line, idx)} className="diff-line-block">
                    <div className={lineClassName} data-line-idx={idx}>
                      <span className="gutter gutter-old">{line.oldLine ?? ''}</span>
                      <span className="gutter gutter-new">
                        {line.newLine ?? ''}
                        {canComment ? (
                          <button
                            type="button"
                            className="line-add-btn"
                            aria-label={`Add comment on line ${lineNo}`}
                            title="Add comment (drag to select range)"
                            onPointerDown={(e) => {
                              if (e.button !== 0) return
                              e.preventDefault()
                              e.stopPropagation()
                              beginLineSelect(idx, e.pointerId, e.currentTarget)
                            }}
                            onClick={(e) => {
                              // Pointer clicks are committed on pointerup; handle keyboard activation here.
                              if (e.detail !== 0) return
                              onStartLineComment({
                                path: file.path,
                                startLine: lineNo,
                                startLineType: line.type,
                                line: lineNo,
                                lineType: line.type,
                                anchorIdx: idx,
                                snippet: line.content,
                              })
                            }}
                          >
                            <PlusIcon className="line-add-icon" />
                          </button>
                        ) : null}
                      </span>
                      <div className="line-body">
                        <LineCode
                          content={line.content}
                          tokens={highlighted?.[idx]}
                          changes={intraLineChanges.get(idx)}
                        />
                      </div>
                    </div>
                    {related.map((c) => (
                      <EditableComment
                        key={c.id}
                        comment={c}
                        autoApplyEnabled={autoApplyEnabled}
                        busy={busy}
                        onSave={onEdit}
                        onReply={onReply}
                        onEditReply={onEditReply}
                        onDeleteReply={onDeleteReply}
                        onResolve={onResolve}
                        onDispatch={onDispatch}
                        onAutoApplyPause={onAutoApplyPause}
                        onDelete={onDelete}
                        onHoverChange={setHoveredCommentId}
                        dispatchingCommentIds={dispatchingCommentIds}
                        className="inline"
                      />
                    ))}
                    {showDraftCompose ? (
                      <div className="comment-compose inline">
                        <div className="compose-panel">
                          <textarea
                            value={body}
                            onChange={(e) => setBody(e.target.value)}
                            placeholder={formatDraftRangeLabel(draftLine)}
                            rows={3}
                            autoFocus
                            onKeyDown={(e) => {
                              if (!isSaveShortcut(e)) return
                              e.preventDefault()
                              if (!busy) onSubmitLine()
                            }}
                          />
                          <DraftActions
                            busy={busy}
                            saveDisabled={!body.trim()}
                            onSave={onSubmitLine}
                            onCancel={onClearDrafts}
                          />
                        </div>
                      </div>
                    ) : null}
                  </div>
                )
              })}
            </div>
          </div>
        </>
      ) : null}
    </section>
  )
}

const SCROLL_SPY_SLOP = 2
const FILE_LIST_COLLAPSED_KEY = 'branch-review.fileListCollapsed'
const FILE_LIST_WIDTH_KEY = 'branch-review.fileListWidth'
const FILE_LIST_VIEW_KEY = 'branch-review.fileListView'
const FILE_LIST_WIDTH_DEFAULT = 260
const FILE_LIST_WIDTH_MIN = 180
const FILE_LIST_WIDTH_MAX = 480
const FILE_LIST_RESIZE_STEP = 16
const NO_COLLAPSED_PATHS: ReadonlySet<string> = new Set()

type CollapsedFiles = { sha: string; paths: ReadonlySet<string> }

function clampFileListWidth(width: number): number {
  const clamped = Math.min(
    FILE_LIST_WIDTH_MAX,
    Math.max(FILE_LIST_WIDTH_MIN, Math.round(width)),
  )
  return clamped
}

function readStoredFileListCollapsed(): boolean {
  try {
    const collapsed = localStorage.getItem(FILE_LIST_COLLAPSED_KEY) === '1'
    return collapsed
  } catch {
    return false
  }
}

function writeStoredFileListCollapsed(collapsed: boolean): void {
  try {
    localStorage.setItem(FILE_LIST_COLLAPSED_KEY, collapsed ? '1' : '0')
  } catch {
    /* ignore */
  }
}

function readStoredFileListWidth(): number {
  try {
    const raw = localStorage.getItem(FILE_LIST_WIDTH_KEY)
    if (!raw) return FILE_LIST_WIDTH_DEFAULT
    const parsed = Number.parseInt(raw, 10)
    if (!Number.isFinite(parsed)) return FILE_LIST_WIDTH_DEFAULT
    const clamped = clampFileListWidth(parsed)
    return clamped
  } catch {
    return FILE_LIST_WIDTH_DEFAULT
  }
}

function writeStoredFileListWidth(width: number): void {
  try {
    localStorage.setItem(FILE_LIST_WIDTH_KEY, String(clampFileListWidth(width)))
  } catch {
    /* ignore */
  }
}

function readStoredFileListView(): FileListView {
  try {
    const raw = localStorage.getItem(FILE_LIST_VIEW_KEY)
    return raw === 'layer' || raw === 'type' ? raw : 'directory'
  } catch {
    return 'directory'
  }
}

function writeStoredFileListView(view: FileListView): void {
  try {
    localStorage.setItem(FILE_LIST_VIEW_KEY, view)
  } catch {
    /* ignore */
  }
}

export function CommitReview({
  commit,
  files,
  comments,
  autoApplyEnabled,
  messageEdit,
  reviewed,
  onReviewFileChange,
  initialFilePath,
  onFilePathChange,
  nav,
}: Props) {
  const [activePath, setActivePath] = useState(() => {
    if (initialFilePath && files.some((f) => f.path === initialFilePath)) {
      return initialFilePath
    }
    return files[0]?.path ?? ''
  })
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(() => new Set())
  // Keyed by commit so switching commits expands every file again.
  const [collapsedFiles, setCollapsedFiles] = useState<CollapsedFiles>({
    sha: commit.sha,
    paths: NO_COLLAPSED_PATHS,
  })
  const collapsedPaths =
    collapsedFiles.sha === commit.sha ? collapsedFiles.paths : NO_COLLAPSED_PATHS
  const allFilesCollapsed = files.length > 0 && files.every((f) => collapsedPaths.has(f.path))
  const [draftLine, setDraftLine] = useState<DraftLine | null>(null)
  const [draftCommit, setDraftCommit] = useState(false)
  const [draftFilePath, setDraftFilePath] = useState<string | null>(null)
  const [body, setBody] = useState('')
  const [busy, setBusy] = useState(false)
  const [dispatchingCommentIds, setDispatchingCommentIds] = useState<Set<string>>(() => new Set())
  const [error, setError] = useState<string | null>(null)
  const scrollingToRef = useRef<string | null>(null)
  const commitReviewRef = useRef<HTMLDivElement>(null)
  const commitPanelRef = useRef<HTMLElement>(null)
  const commitStuckSentinelRef = useRef<HTMLDivElement>(null)
  const [commitStuck, setCommitStuck] = useState(false)
  const [nameHover, setNameHover] = useState<NameHover | null>(null)
  const [fileListWidth, setFileListWidth] = useState(readStoredFileListWidth)
  const [resizingFileList, setResizingFileList] = useState(false)
  const [fileListView, setFileListViewState] = useState(readStoredFileListView)
  const resizeCleanupRef = useRef<(() => void) | null>(null)
  const [fileListCollapsed, setFileListCollapsedState] = useState(readStoredFileListCollapsed)
  const [showWhitespace, setShowWhitespace] = useState(readStoredShowWhitespace)
  const [, setApplyClock] = useState(0)

  useEffect(() => {
    if (!autoApplyEnabled) {
      return
    }
    const handle = window.setInterval(() => {
      setApplyClock((tick) => tick + 1)
    }, 500)
    return () => window.clearInterval(handle)
  }, [autoApplyEnabled])

  // Per-file diff strategy. Keys are `${sha}\0${path}` so a commit change needs no reset.
  const [diffStrategies, setDiffStrategies] = useState<Record<string, DiffStrategy>>({})
  const [strategyFiles, setStrategyFiles] = useState<Record<string, DiffFile>>({})
  const [strategyLoadingKeys, setStrategyLoadingKeys] = useState<Set<string>>(() => new Set())

  function diffStrategyKey(path: string): string {
    return `${commit.sha}\0${path}`
  }

  async function changeDiffStrategy(file: DiffFile, strategy: DiffStrategy) {
    const key = diffStrategyKey(file.path)
    setDiffStrategies((prev) => ({ ...prev, [key]: strategy }))
    if (strategy === DEFAULT_DIFF_STRATEGY) return
    setStrategyLoadingKeys((prev) => new Set(prev).add(key))
    try {
      const res = await fetchDiff(commit.sha, {
        strategy,
        path: file.path,
        oldPath: file.oldPath,
      })
      const next = res.files.find((f) => f.path === file.path)
      if (next) setStrategyFiles((prev) => ({ ...prev, [`${key}\0${strategy}`]: next }))
    } catch (e) {
      setDiffStrategies((prev) => ({ ...prev, [key]: DEFAULT_DIFF_STRATEGY }))
      setError(e instanceof Error ? e.message : 'Failed to load diff')
    } finally {
      setStrategyLoadingKeys((prev) => {
        const out = new Set(prev)
        out.delete(key)
        return out
      })
    }
  }

  const layerConfig = useLayerConfig(fileListView === 'layer')
  const orderedFiles = useMemo(
    () => orderFilesForView(files, fileListView, layerConfig),
    [files, fileListView, layerConfig],
  )

  // Files as displayed, in sidebar order: the chosen strategy's diff once loaded, else the default diff.
  const viewFiles = useMemo(
    () =>
      orderedFiles.map((file) => {
        const key = diffStrategyKey(file.path)
        const strategy = diffStrategies[key] ?? DEFAULT_DIFF_STRATEGY
        if (strategy === DEFAULT_DIFF_STRATEGY) return file
        return strategyFiles[`${key}\0${strategy}`] ?? file
      }),
    [orderedFiles, diffStrategies, strategyFiles, commit.sha],
  )

  const viewPaths = useMemo(() => viewFiles.map((file) => file.path), [viewFiles])
  const viewOrderKey = `${commit.sha}\0${viewPaths.join('\0')}`
  const renderedViewRef = useRef({ sha: commit.sha, paths: viewPaths })
  const reorderRef = useRef<{ orderKey: string; anchor: ScrollAnchor | null }>({
    orderKey: viewOrderKey,
    anchor: null,
  })
  // The DOM still holds the previous order during this render, so measure the file at the top of the viewport now.
  if (reorderRef.current.orderKey !== viewOrderKey) {
    const rendered = renderedViewRef.current
    const headerBottom = commitPanelRef.current?.getBoundingClientRect().bottom ?? 0
    const sections = rendered.sha === commit.sha ? measureFileSections(rendered.paths) : []
    const anchor = findScrollAnchor(sections, headerBottom, SCROLL_SPY_SLOP)
    reorderRef.current = { orderKey: viewOrderKey, anchor }
  }

  // Runs before paint: put the anchor file back at its offset under the sticky header after the diffs reorder.
  useLayoutEffect(() => {
    const anchor = reorderRef.current.anchor
    reorderRef.current.anchor = null
    renderedViewRef.current = { sha: commit.sha, paths: viewPaths }
    if (!anchor) return
    const anchorEl = document.getElementById(fileAnchorId(anchor.path))
    if (!anchorEl) return

    const diffFiles = commitReviewRef.current?.querySelector<HTMLElement>('.diff-files')
    diffFiles?.style.setProperty('overflow-anchor', 'none')
    scrollingToRef.current = anchor.path
    const headerBottom = commitPanelRef.current?.getBoundingClientRect().bottom ?? 0
    const scrollTop = window.scrollY
    const nextScrollTop = computeScrollTop(
      scrollTop,
      anchor.offset,
      anchorEl.getBoundingClientRect().top,
      headerBottom,
    )
    if (Math.abs(nextScrollTop - scrollTop) >= 0.5) {
      window.scrollTo({ top: nextScrollTop, behavior: 'instant' })
    }

    const topSection = findScrollAnchor(measureFileSections(viewPaths), headerBottom, SCROLL_SPY_SLOP)
    if (topSection) setActivePath(topSection.path)
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (scrollingToRef.current === anchor.path) scrollingToRef.current = null
        diffFiles?.style.removeProperty('overflow-anchor')
      })
    })
  }, [viewPaths, commit.sha])

  function toggleShowWhitespace() {
    setShowWhitespace((prev) => {
      const next = !prev
      writeStoredShowWhitespace(next)
      return next
    })
  }

  function setFileListCollapsed(collapsed: boolean) {
    setFileListCollapsedState(collapsed)
    writeStoredFileListCollapsed(collapsed)
    if (collapsed) {
      setNameHover(null)
    }
  }

  useEffect(() => {
    return () => {
      resizeCleanupRef.current?.()
    }
  }, [])

  function setFileListView(view: FileListView) {
    setFileListViewState(view)
    writeStoredFileListView(view)
    setNameHover(null)
  }

  function handleFileListResizeStart(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return
    event.preventDefault()
    resizeCleanupRef.current?.()
    setNameHover(null)
    setResizingFileList(true)

    const startX = event.clientX
    const startWidth = fileListWidth
    let latestWidth = startWidth
    const prevUserSelect = document.body.style.userSelect
    const prevCursor = document.body.style.cursor
    document.body.style.userSelect = 'none'
    document.body.style.cursor = 'ew-resize'

    const onMove = (moveEvent: PointerEvent) => {
      latestWidth = clampFileListWidth(startWidth + (moveEvent.clientX - startX))
      setFileListWidth(latestWidth)
    }

    const finish = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
      document.body.style.userSelect = prevUserSelect
      document.body.style.cursor = prevCursor
      resizeCleanupRef.current = null
      setResizingFileList(false)
      writeStoredFileListWidth(latestWidth)
    }

    resizeCleanupRef.current = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
      document.body.style.userSelect = prevUserSelect
      document.body.style.cursor = prevCursor
      resizeCleanupRef.current = null
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
  }

  function handleFileListResizeKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    let next: number | null = null
    if (event.key === 'ArrowLeft') {
      next = clampFileListWidth(fileListWidth - FILE_LIST_RESIZE_STEP)
    } else if (event.key === 'ArrowRight') {
      next = clampFileListWidth(fileListWidth + FILE_LIST_RESIZE_STEP)
    } else if (event.key === 'Home') {
      next = FILE_LIST_WIDTH_MIN
    } else if (event.key === 'End') {
      next = FILE_LIST_WIDTH_MAX
    }
    if (next === null) return
    event.preventDefault()
    setFileListWidth(next)
    writeStoredFileListWidth(next)
  }

  const fileTree = useMemo(() => buildFileTree(files), [files])
  const fileTypeGroups = useMemo(() => groupFilesByType(files), [files])
  const fileLayerSections = useMemo(() => {
    const groups = groupFilesByLayer(files, layerConfig)
    const sections = groups.map((group) => ({ label: group.name, files: group.files }))
    return sections
  }, [files, layerConfig])

  function handleNameHover(
    event: MouseEvent<HTMLElement> | FocusEvent<HTMLElement>,
    path: string,
    text: string,
    kind: 'file' | 'dir',
  ) {
    const row = event.currentTarget
    const nameEl = row.querySelector('.file-tree-name') as HTMLElement | null
    if (!nameEl) {
      setNameHover(null)
      return
    }
    if (nameEl.scrollWidth <= nameEl.clientWidth + 1) {
      setNameHover(null)
      return
    }
    const rowRect = row.getBoundingClientRect()
    const nameRect = nameEl.getBoundingClientRect()
    const rightPad = 8
    const tree = row.closest('.file-tree')
    const rails: { left: number }[] = []
    if (tree) {
      for (const rail of tree.querySelectorAll('.file-tree-rail')) {
        const railRect = (rail as HTMLElement).getBoundingClientRect()
        if (railRect.bottom <= rowRect.top || railRect.top >= rowRect.bottom) continue
        rails.push({ left: railRect.left - rowRect.left })
      }
    }
    setNameHover({
      text,
      path,
      kind,
      rowTop: rowRect.top,
      rowLeft: rowRect.left,
      rowHeight: rowRect.height,
      rowWidth: nameRect.left - rowRect.left + nameEl.scrollWidth + rightPad,
      textLeft: nameRect.left - rowRect.left,
      textTop: nameRect.top - rowRect.top,
      textHeight: nameRect.height,
      rails,
    })
  }

  function handleNameLeave() {
    setNameHover(null)
  }

  const commentCounts = useMemo(() => {
    const map = new Map<string, number>()
    for (const c of comments) {
      if (c.commitSha !== commit.sha) continue
      if (isCommentResolved(c)) continue
      if (c.kind === 'line' || c.kind === 'file') {
        map.set(c.path, (map.get(c.path) ?? 0) + 1)
      }
    }
    return map
  }, [comments, commit.sha])

  const commentsByFile = useMemo(() => {
    const map = new Map<string, string[]>()
    for (const file of viewFiles) {
      const fileCs = comments.filter(
        (c): c is FileComment =>
          c.kind === 'file' && c.commitSha === commit.sha && c.path === file.path,
      )
      const lineCs = comments.filter(
        (c): c is LineComment =>
          c.kind === 'line' && c.commitSha === commit.sha && c.path === file.path,
      )
      map.set(
        file.path,
        orderedOpenCommentIdsForFile(file, fileCs, lineCs, showWhitespace),
      )
    }
    return map
  }, [viewFiles, comments, commit.sha, showWhitespace])

  const orderedReviewComments = useMemo(() => {
    const list: { id: string; path: string }[] = []
    for (const file of orderedFiles) {
      for (const id of commentsByFile.get(file.path) ?? []) {
        list.push({ id, path: file.path })
      }
    }
    return list
  }, [orderedFiles, commentsByFile])

  const [activeCommentId, setActiveCommentId] = useState<string | null>(null)

  useEffect(() => {
    if (
      activeCommentId &&
      !orderedReviewComments.some((c) => c.id === activeCommentId)
    ) {
      setActiveCommentId(null)
    }
  }, [activeCommentId, orderedReviewComments])

  useLayoutEffect(() => {
    const panel = commitPanelRef.current
    const root = commitReviewRef.current
    if (!panel || !root) return

    const sync = () => {
      // offsetHeight rounds up, which leaves a gap that shows the diff behind it.
      root.style.setProperty(
        '--commit-header-sticky-height',
        `${Math.floor(panel.getBoundingClientRect().height)}px`,
      )
    }
    sync()
    const ro = new ResizeObserver(sync)
    ro.observe(panel)
    return () => ro.disconnect()
  }, [commit.sha])

  // Re-measure after stuck styles (meta hide) apply, same frame as paint.
  useLayoutEffect(() => {
    const panel = commitPanelRef.current
    const root = commitReviewRef.current
    if (!panel || !root) return
    root.style.setProperty(
      '--commit-header-sticky-height',
      `${Math.floor(panel.getBoundingClientRect().height)}px`,
    )
  }, [commitStuck])

  useEffect(() => {
    const sentinel = commitStuckSentinelRef.current
    if (!sentinel) return
    const io = new IntersectionObserver(
      ([entry]) => {
        setCommitStuck(!(entry?.isIntersecting ?? true))
      },
      { threshold: 0 },
    )
    io.observe(sentinel)
    return () => io.disconnect()
  }, [commit.sha])

  function focusComment(id: string) {
    setActiveCommentId(id)
  }

  function commentNavState(filePath: string) {
    const fileIds = commentsByFile.get(filePath) ?? []
    const total = orderedReviewComments
    const activeIndex = activeCommentId
      ? total.findIndex((c) => c.id === activeCommentId)
      : -1

    // Prev/next walk every open comment in the commit, from any file header.
    const canPrev = total.length > 0 && (activeIndex === -1 || activeIndex > 0)
    const canNext =
      total.length > 0 && (activeIndex === -1 || activeIndex < total.length - 1)

    function goPrev() {
      if (total.length === 0) return
      if (activeIndex === -1) {
        focusComment(total[total.length - 1]!.id)
        return
      }
      if (activeIndex > 0) focusComment(total[activeIndex - 1]!.id)
    }

    function goNext() {
      if (total.length === 0) return
      if (activeIndex === -1) {
        focusComment(total[0]!.id)
        return
      }
      if (activeIndex < total.length - 1) {
        focusComment(total[activeIndex + 1]!.id)
      }
    }

    function goFirst() {
      if (fileIds[0]) focusComment(fileIds[0])
    }

    return { canPrev, canNext, goPrev, goNext, goFirst }
  }

  function clearDrafts() {
    setDraftLine(null)
    setDraftCommit(false)
    setDraftFilePath(null)
    setBody('')
  }

  function selectFile(path: string) {
    clearDrafts()
    scrollingToRef.current = path
    setActivePath(path)
    const el = document.getElementById(fileAnchorId(path))
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    window.setTimeout(() => {
      if (scrollingToRef.current === path) scrollingToRef.current = null
    }, 700)
  }

  function toggleAllFilesCollapsed() {
    const paths = allFilesCollapsed ? NO_COLLAPSED_PATHS : new Set(files.map((f) => f.path))
    setCollapsedFiles({ sha: commit.sha, paths })
  }

  function setFileExpanded(path: string, expanded: boolean) {
    setCollapsedFiles((prev) => {
      const next = new Set(prev.sha === commit.sha ? prev.paths : NO_COLLAPSED_PATHS)
      if (expanded) next.delete(path)
      else next.add(path)
      return { sha: commit.sha, paths: next }
    })
  }

  function toggleDir(path: string) {
    setExpandedDirs((prev) => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  useEffect(() => {
    const preferred =
      initialFilePath && files.some((f) => f.path === initialFilePath)
        ? initialFilePath
        : (files[0]?.path ?? '')
    setActivePath(preferred)
    clearDrafts()
    setExpandedDirs(new Set(collectDirPaths(fileTree)))
    setNameHover(null)
  }, [commit.sha, files, fileTree, initialFilePath])

  useEffect(() => {
    onFilePathChange?.(activePath || null)
  }, [activePath, onFilePathChange])

  useEffect(() => {
    if (!nameHover) return
    const clear = () => setNameHover(null)
    window.addEventListener('scroll', clear, true)
    window.addEventListener('resize', clear)
    return () => {
      window.removeEventListener('scroll', clear, true)
      window.removeEventListener('resize', clear)
    }
  }, [nameHover])

  useEffect(() => {
    if (orderedFiles.length === 0) return

    const updateActiveFromScroll = () => {
      if (scrollingToRef.current) return
      const stickyBottom =
        commitPanelRef.current?.getBoundingClientRect().bottom ?? 0
      let current = orderedFiles[0]!.path
      for (const file of orderedFiles) {
        const el = document.getElementById(fileAnchorId(file.path))
        if (!el) continue
        if (el.getBoundingClientRect().top <= stickyBottom + SCROLL_SPY_SLOP) {
          current = file.path
        }
      }
      setActivePath((prev) => (prev === current ? prev : current))
    }

    updateActiveFromScroll()
    window.addEventListener('scroll', updateActiveFromScroll, { passive: true })
    window.addEventListener('resize', updateActiveFromScroll)
    return () => {
      window.removeEventListener('scroll', updateActiveFromScroll)
      window.removeEventListener('resize', updateActiveFromScroll)
    }
  }, [orderedFiles, commit.sha])

  const sendableHere = sendableOnCommit(comments, commit.sha)
  const commitComments = comments.filter(
    (c) => c.kind === 'commit' && c.commitSha === commit.sha,
  )
  const lineComments = comments.filter(
    (c): c is LineComment => c.kind === 'line' && c.commitSha === commit.sha,
  )

  async function submitLine() {
    if (!draftLine || !body.trim()) return
    setBusy(true)
    setError(null)
    try {
      const payload: Record<string, unknown> = {
        kind: 'line',
        commitSha: commit.sha,
        path: draftLine.path,
        line: draftLine.line,
        lineType: draftLine.lineType,
        body: body.trim(),
      }
      const isCrossType = draftLine.startLineType !== draftLine.lineType
      if (draftLine.startLine !== draftLine.line || isCrossType) {
        payload.startLine = draftLine.startLine
        if (isCrossType) {
          payload.startLineType = draftLine.startLineType
        }
      } else if (draftLine.snippet.includes('\n')) {
        // Multi-line snippet must always carry an explicit range start.
        const extra = draftLine.snippet.split('\n').length - 1
        payload.startLine = Math.max(1, draftLine.line - extra)
      }
      if (draftLine.snippet.trim() !== '') {
        payload.snippet = draftLine.snippet
      }
      const file = await createComment(payload)
      onReviewFileChange(file)
      clearDrafts()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to save comment')
    } finally {
      setBusy(false)
    }
  }

  async function submitCommit() {
    if (!body.trim()) return
    setBusy(true)
    setError(null)
    try {
      const file = await createComment({
        kind: 'commit',
        commitSha: commit.sha,
        body: body.trim(),
      })
      onReviewFileChange(file)
      clearDrafts()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to save comment')
    } finally {
      setBusy(false)
    }
  }

  async function submitFile() {
    if (!draftFilePath || !body.trim()) return
    setBusy(true)
    setError(null)
    try {
      const file = await createComment({
        kind: 'file',
        commitSha: commit.sha,
        path: draftFilePath,
        body: body.trim(),
      })
      onReviewFileChange(file)
      clearDrafts()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to save comment')
    } finally {
      setBusy(false)
    }
  }

  async function onEdit(id: string, nextBody: string) {
    setBusy(true)
    setError(null)
    try {
      const file = await updateComment(id, { body: nextBody })
      onReviewFileChange(file)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to update comment')
    } finally {
      setBusy(false)
    }
  }

  async function onReply(id: string, body: string) {
    setBusy(true)
    setError(null)
    try {
      const file = await addCommentReply(id, body)
      onReviewFileChange(file)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to save reply')
    } finally {
      setBusy(false)
    }
  }

  async function onEditReply(commentId: string, replyId: string, body: string) {
    setBusy(true)
    setError(null)
    try {
      const file = await updateCommentReply(commentId, replyId, body)
      onReviewFileChange(file)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to update reply')
    } finally {
      setBusy(false)
    }
  }

  async function onDeleteReply(commentId: string, replyId: string) {
    setBusy(true)
    setError(null)
    try {
      const file = await deleteCommentReply(commentId, replyId)
      onReviewFileChange(file)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to delete reply')
    } finally {
      setBusy(false)
    }
  }

  async function onResolve(id: string, resolved: boolean) {
    setBusy(true)
    setError(null)
    try {
      const file = await setCommentResolved(id, resolved)
      onReviewFileChange(file)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to update comment')
    } finally {
      setBusy(false)
    }
  }

  async function onDispatch(id: string, dispatched: boolean) {
    setDispatchingCommentIds((prev) => new Set(prev).add(id))
    setBusy(true)
    setError(null)
    try {
      const file = await setCommentDispatched(id, dispatched)
      onReviewFileChange(file)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to update comment')
    } finally {
      setDispatchingCommentIds((prev) => {
        const next = new Set(prev)
        next.delete(id)
        return next
      })
      setBusy(false)
    }
  }

  async function onDispatchMany(ids: string[]) {
    if (ids.length === 0) return
    setDispatchingCommentIds((prev) => {
      const next = new Set(prev)
      for (const id of ids) {
        next.add(id)
      }
      return next
    })
    setBusy(true)
    setError(null)
    try {
      const file = await setCommentsDispatched(ids, true)
      onReviewFileChange(file)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to send comments to the agent')
    } finally {
      setDispatchingCommentIds((prev) => {
        const next = new Set(prev)
        for (const id of ids) {
          next.delete(id)
        }
        return next
      })
      setBusy(false)
    }
  }

  async function onAutoApplyPause(id: string, paused: boolean) {
    setBusy(true)
    setError(null)
    try {
      const file = await setCommentAutoApplyPaused(id, paused)
      onReviewFileChange(file)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to update auto-apply pause')
    } finally {
      setBusy(false)
    }
  }

  async function onDelete(id: string) {
    setBusy(true)
    setError(null)
    try {
      const file = await removeComment(id)
      onReviewFileChange(file)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to delete comment')
    } finally {
      setBusy(false)
    }
  }

  async function saveMessageField(field: 'subject' | 'body', value: string) {
    setBusy(true)
    setError(null)
    try {
      const file = await upsertMessageEdit(commit.sha, { [field]: value })
      onReviewFileChange(file)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to save message edit')
    } finally {
      setBusy(false)
    }
  }

  async function resetMessageField(field: 'subject' | 'body') {
    setBusy(true)
    setError(null)
    try {
      const file = await upsertMessageEdit(commit.sha, { [field]: null })
      onReviewFileChange(file)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to reset message edit')
    } finally {
      setBusy(false)
    }
  }

  async function toggleReviewed() {
    setBusy(true)
    setError(null)
    try {
      const file = await setReviewed(commit.sha, !reviewed)
      onReviewFileChange(file)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to update reviewed state')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="commit-review" ref={commitReviewRef}>
      <div
        ref={commitStuckSentinelRef}
        className="commit-sticky-sentinel"
        aria-hidden="true"
      />
      <section
        className={`commit-message-panel${commitStuck ? ' is-stuck' : ''}`}
        ref={commitPanelRef}
      >
        <div className="commit-message-header">
          <div className="commit-title-block">
            <EditableCommitText
              kind="subject"
              original={commit.subject}
              edited={messageEdit?.subject}
              busy={busy}
              onSave={(value) => saveMessageField('subject', value)}
              onReset={() => resetMessageField('subject')}
            />
            <p className="meta commit-title-meta">
              <CommitShaCopy sha={commit.sha} shortSha={commit.shortSha} />
              <span className="sep">·</span>
              {commit.authorName}
              <span className="sep">·</span>
              {formatCommitTime(commit.authoredAt)}
            </p>
          </div>
          <div className="commit-toolbar">
            <div className="commit-nav-group">
              <DiffStat {...sumDiffStats(files)} />
              <button
                type="button"
                className="comment-bubble"
                title="Comment on this commit"
                aria-label="Comment on this commit"
                onClick={() => {
                  setDraftCommit(true)
                  setDraftLine(null)
                  setDraftFilePath(null)
                  setBody('')
                }}
              >
                <CommentBubbleIcon />
                Comment
              </button>
              <button
                type="button"
                className={`reviewed-toggle${reviewed ? ' is-reviewed' : ''}`}
                title={reviewed ? 'Mark as not reviewed' : 'Mark as reviewed'}
                aria-label={reviewed ? 'Mark as not reviewed' : 'Mark as reviewed'}
                aria-pressed={reviewed}
                disabled={busy}
                onClick={() => void toggleReviewed()}
              >
                <CheckboxIcon checked={reviewed} />
                Reviewed
              </button>
              {sendableHere.length > 0 && !autoApplyEnabled ? (
                <button
                  type="button"
                  className="reviewed-toggle dispatch-bulk"
                  title={`Send ${sendableHere.length} comment${sendableHere.length === 1 ? '' : 's'} on this commit to the agent`}
                  aria-label={`Send ${sendableHere.length} comment${sendableHere.length === 1 ? '' : 's'} on this commit to the agent`}
                  disabled={busy}
                  onClick={() => void onDispatchMany(sendableHere.map((c) => c.id))}
                >
                  <AgentIcon />
                  Send {sendableHere.length}
                </button>
              ) : null}
              <div className="commit-nav">
                <button
                  type="button"
                  className="btn ghost"
                  disabled={!(nav.canPrev ?? nav.index > 0)}
                  onClick={nav.onPrev}
                >
                  Previous
                </button>
                <span className="commit-nav-index">
                  {nav.index + 1} / {nav.total}
                </span>
                <button
                  type="button"
                  className="btn ghost"
                  disabled={!(nav.canNext ?? (nav.index >= 0 && nav.index < nav.total - 1))}
                  onClick={nav.onNext}
                >
                  Next
                </button>
              </div>
            </div>
          </div>
        </div>

        <div className="commit-message-content">
          <div className="commit-message-prose">
            <EditableCommitText
              kind="body"
              original={commit.body}
              edited={messageEdit?.body}
              busy={busy}
              onSave={(value) => saveMessageField('body', value)}
              onReset={() => resetMessageField('body')}
            />
          </div>
          {commitComments.length > 0 || draftCommit ? (
            <div className="commit-message-comments">
              {commitComments.map((c) => (
                <EditableComment
                  key={c.id}
                  comment={c}
                  autoApplyEnabled={autoApplyEnabled}
                  busy={busy}
                  onSave={onEdit}
                  onReply={onReply}
                  onEditReply={onEditReply}
                  onDeleteReply={onDeleteReply}
                  onResolve={onResolve}
                  onDispatch={onDispatch}
                  onAutoApplyPause={onAutoApplyPause}
                  onDelete={onDelete}
                  dispatchingCommentIds={dispatchingCommentIds}
                />
              ))}
              {draftCommit ? (
                <div className="comment-compose commit-level">
                  <div className="compose-panel">
                    <textarea
                      value={body}
                      onChange={(e) => setBody(e.target.value)}
                      placeholder="Comment on this commit"
                      rows={3}
                      autoFocus
                      onKeyDown={(e) => {
                        if (!isSaveShortcut(e)) return
                        e.preventDefault()
                        if (!busy) void submitCommit()
                      }}
                    />
                    <DraftActions
                      busy={busy}
                      saveDisabled={!body.trim()}
                      onSave={() => void submitCommit()}
                      onCancel={clearDrafts}
                    />
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="commit-view-toolbar">
          <button
            type="button"
            className="commit-view-button"
            aria-expanded={!fileListCollapsed}
            aria-controls="file-list-body"
            aria-label={fileListCollapsed ? 'Show files' : 'Hide files'}
            title={fileListCollapsed ? 'Show files' : 'Hide files'}
            onClick={() => setFileListCollapsed(!fileListCollapsed)}
          >
            <SidebarIcon />
          </button>
          <button
            type="button"
            className="commit-view-button"
            aria-label={allFilesCollapsed ? 'Expand all files' : 'Collapse all files'}
            title={allFilesCollapsed ? 'Expand all files' : 'Collapse all files'}
            disabled={files.length === 0}
            onClick={toggleAllFilesCollapsed}
          >
            {allFilesCollapsed ? <ExpandAllIcon /> : <CollapseAllIcon />}
          </button>
        </div>
      </section>

      <div
        className={`diff-layout${fileListCollapsed ? ' files-collapsed' : ''}${resizingFileList ? ' is-resizing-files' : ''}`}
        style={{ '--file-list-width': `${fileListWidth}px` } as CSSProperties}
      >
        <aside className={`file-list${fileListCollapsed ? ' is-collapsed' : ''}`}>
          <div className="file-list-heading">
            <FileListViewSwitcher view={fileListView} onChange={setFileListView} />
            <h3>
              {files.length} {files.length === 1 ? 'file' : 'files'}
            </h3>
          </div>
          {!fileListCollapsed ? (
            <>
              <div
                id="file-list-body"
                className="file-list-body"
                onScroll={() => setNameHover(null)}
              >
                {files.length === 0 ? (
                  <p className="empty">No files in this commit.</p>
                ) : fileListView === 'layer' ? (
                  <FileTypeList
                    groups={fileLayerSections}
                    tagTests
                    activePath={activePath || undefined}
                    commentCounts={commentCounts}
                    overflowHoverPath={nameHover?.path ?? null}
                    onSelectFile={selectFile}
                    onNameHover={handleNameHover}
                    onNameLeave={handleNameLeave}
                  />
                ) : fileListView === 'type' ? (
                  <FileTypeList
                    groups={fileTypeGroups}
                    activePath={activePath || undefined}
                    commentCounts={commentCounts}
                    overflowHoverPath={nameHover?.path ?? null}
                    onSelectFile={selectFile}
                    onNameHover={handleNameHover}
                    onNameLeave={handleNameLeave}
                  />
                ) : (
                  <FileTree
                    nodes={fileTree}
                    depth={0}
                    activePath={activePath || undefined}
                    expanded={expandedDirs}
                    commentCounts={commentCounts}
                    overflowHoverPath={nameHover?.path ?? null}
                    onToggleDir={toggleDir}
                    onSelectFile={selectFile}
                    onNameHover={handleNameHover}
                    onNameLeave={handleNameLeave}
                  />
                )}
              </div>
              <div
                className="file-list-resize"
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize file list"
                aria-valuemin={FILE_LIST_WIDTH_MIN}
                aria-valuemax={FILE_LIST_WIDTH_MAX}
                aria-valuenow={fileListWidth}
                tabIndex={0}
                onPointerDown={handleFileListResizeStart}
                onKeyDown={handleFileListResizeKeyDown}
              />
            </>
          ) : null}
        </aside>
        <div className="diff-files">
          {files.length === 0 ? (
            <p className="empty">No files in this commit.</p>
          ) : (
            viewFiles.map((file) => {
              const fileIds = commentsByFile.get(file.path) ?? []
              const nav = commentNavState(file.path)
              return (
              <FileDiffSection
                key={`${commit.sha}:${file.path}`}
                file={file}
                commitSha={commit.sha}
                expanded={!collapsedPaths.has(file.path)}
                onExpandedChange={(expanded) => setFileExpanded(file.path, expanded)}
                lineComments={lineComments.filter((c) => c.path === file.path)}
                fileComments={comments.filter(
                  (c): c is FileComment =>
                    c.kind === 'file' && c.commitSha === commit.sha && c.path === file.path,
                )}
                draftLine={draftLine}
                draftFilePath={draftFilePath}
                body={body}
                busy={busy}
                setBody={setBody}
                onStartLineComment={(args) => {
                  setDraftCommit(false)
                  setDraftFilePath(null)
                  setDraftLine(args)
                  setBody('')
                }}
                onStartFileComment={(path) => {
                  setDraftFilePath(path)
                  setDraftCommit(false)
                  setDraftLine(null)
                  setBody('')
                }}
                onSubmitLine={() => void submitLine()}
                onSubmitFile={() => void submitFile()}
                onClearDrafts={clearDrafts}
                onEdit={onEdit}
                onReply={onReply}
                onEditReply={onEditReply}
                onDeleteReply={onDeleteReply}
                onResolve={onResolve}
                onDispatch={onDispatch}
                onAutoApplyPause={onAutoApplyPause}
                onDelete={onDelete}
                autoApplyEnabled={autoApplyEnabled}
                showWhitespace={showWhitespace}
                onToggleShowWhitespace={toggleShowWhitespace}
                diffStrategy={diffStrategies[diffStrategyKey(file.path)] ?? DEFAULT_DIFF_STRATEGY}
                diffStrategyLoading={strategyLoadingKeys.has(diffStrategyKey(file.path))}
                onChangeDiffStrategy={(strategy) => void changeDiffStrategy(file, strategy)}
                fileCommentIds={fileIds}
                focusCommentId={activeCommentId}
                canPrevComment={nav.canPrev}
                canNextComment={nav.canNext}
                onPrevComment={nav.goPrev}
                onNextComment={nav.goNext}
                onFirstComment={nav.goFirst}
                dispatchingCommentIds={dispatchingCommentIds}
              />
              )
            })
          )}
        </div>
      </div>
      {nameHover ? (
        <div
          className={`file-tree-name-float${nameHover.kind === 'dir' ? ' is-dir' : ''}`}
          style={{
            top: nameHover.rowTop,
            left: nameHover.rowLeft,
            height: nameHover.rowHeight,
            width: nameHover.rowWidth,
          }}
          aria-hidden="true"
        >
          <span
            className="file-tree-name-float-bg"
            style={{ left: nameHover.textLeft }}
          />
          {nameHover.rails.map((rail, i) => (
            <span
              key={i}
              className="file-tree-name-float-rail"
              style={{ left: rail.left }}
            />
          ))}
          <span
            className="file-tree-name-float-label"
            style={{
              left: nameHover.textLeft,
              top: nameHover.textTop,
              height: nameHover.textHeight,
            }}
          >
            {nameHover.text}
          </span>
        </div>
      ) : null}
      {error ? <p className="error">{error}</p> : null}
    </div>
  )
}
