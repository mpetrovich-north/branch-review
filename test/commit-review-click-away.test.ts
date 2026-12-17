import { dom, windowState } from './dom-env.ts' // must load before react-dom
import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'

type Request = { method: string; path: string; body: Record<string, unknown> | null }

const COMMIT_SHA = 'abc1234'

describe('EditableComment click away', () => {
  it('when a commit comment guides a fixup then it has no send action or cleanup note', async () => {
    const comment = buildComment({ body: 'Split by owner' })

    const view = await renderReview({ comments: [comment], subject: 'fixup! Sum' })

    const dispatch = view.container.querySelector('[aria-label="Send to agent"]')
    assert.equal(dispatch, null)
    assert.doesNotMatch(view.container.textContent ?? '', /cleaning up commits/i)
  })

  it('when the edited text changed and focus leaves then saves the comment once', async () => {
    const view = await renderReview({ comments: [buildComment({ body: 'original' })] })
    await beginCommentEdit(view)

    const textarea = getCommentTextarea(view)
    await typeInto(textarea, 'changed')
    await leaveFocus(textarea)

    const saves = view.requests.filter((request) => request.method === 'PATCH')
    assert.equal(saves.length, 1)
    assert.equal(saves[0].path, '/api/comments/c1')
    assert.deepEqual(saves[0].body, { body: 'changed' })
    assert.ok(!view.container.querySelector('textarea.comment-body-edit'))
  })

  it('when focus leaves twice in a row then saves the comment once', async () => {
    const view = await renderReview({ comments: [buildComment({ body: 'original' })] })
    await beginCommentEdit(view)

    const textarea = getCommentTextarea(view)
    await typeInto(textarea, 'changed')
    await act(async () => {
      dispatchFocusOut(textarea, null)
      dispatchFocusOut(textarea, null)
    })

    assert.equal(view.requests.length, 1)
  })

  it('when the edited text is unchanged and focus leaves then makes no request and exits edit mode', async () => {
    const view = await renderReview({ comments: [buildComment({ body: 'original' })] })
    await beginCommentEdit(view)

    await leaveFocus(getCommentTextarea(view))

    assert.deepEqual(view.requests, [])
    assert.ok(!view.container.querySelector('textarea.comment-body-edit'))
  })

  it('when the edited text is blank and focus leaves then reverts without any request', async () => {
    const view = await renderReview({ comments: [buildComment({ body: 'original' })] })
    await beginCommentEdit(view)

    const textarea = getCommentTextarea(view)
    await typeInto(textarea, '   ')
    await leaveFocus(textarea)

    const commentText = view.container.querySelector('.comment-body-text')
    assert.deepEqual(view.requests, [])
    assert.equal(commentText?.textContent, 'original')
  })

  it('when focus moves to a button in the same comment then does not save', async () => {
    const view = await renderReview({ comments: [buildComment({ body: 'original' })] })
    await beginCommentEdit(view)

    const textarea = getCommentTextarea(view)
    const saveButton = getButton(view, 'Save')
    await typeInto(textarea, 'changed')
    await act(async () => saveButton.focus())

    assert.deepEqual(view.requests, [])
    assert.ok(getCommentTextarea(view))
  })

  it('when the window loses focus while the textarea stays active then does not save', async () => {
    const view = await renderReview({ comments: [buildComment({ body: 'original' })] })
    await beginCommentEdit(view)

    const textarea = getCommentTextarea(view)
    await typeInto(textarea, 'changed')
    windowState.focused = false
    await leaveFocus(textarea)

    assert.deepEqual(view.requests, [])
    assert.ok(getCommentTextarea(view))
  })

  it('when Cancel is pressed after changing the text then discards the change without saving', async () => {
    const view = await renderReview({ comments: [buildComment({ body: 'original' })] })
    await beginCommentEdit(view)

    await typeInto(getCommentTextarea(view), 'changed')
    await pressButton(getButton(view, 'Cancel'))

    const commentText = view.container.querySelector('.comment-body-text')
    assert.deepEqual(view.requests, [])
    assert.equal(commentText?.textContent, 'original')
  })

  it('when Delete is pressed after changing the text then deletes without saving first', async () => {
    const view = await renderReview({ comments: [buildComment({ body: 'original' })] })
    await beginCommentEdit(view)

    await typeInto(getCommentTextarea(view), 'changed')
    await pressButton(getButton(view, 'Delete comment'))

    const methods = view.requests.map((request) => request.method)
    assert.deepEqual(methods, ['DELETE'])
  })

  it('when Save is pressed after changing the text then saves the comment once', async () => {
    const view = await renderReview({ comments: [buildComment({ body: 'original' })] })
    await beginCommentEdit(view)

    await typeInto(getCommentTextarea(view), 'changed')
    await pressButton(getButton(view, 'Save'))

    assert.equal(view.requests.length, 1)
    assert.deepEqual(view.requests[0].body, { body: 'changed' })
  })

  it('when the compose form for a new commit comment loses focus then does not create a comment', async () => {
    const view = await renderReview({ comments: [] })

    await act(async () => {
      getButton(view, 'Comment on this commit').click()
    })
    const textarea = view.container.querySelector<HTMLTextAreaElement>('.comment-compose textarea')
    assert.ok(textarea)
    await typeInto(textarea, 'new comment')
    await leaveFocus(textarea)

    assert.deepEqual(view.requests, [])
    assert.ok(view.container.querySelector('.comment-compose textarea'))
  })
})

describe('EditableComment reply click away', () => {
  it('when the reply text changed and focus leaves then saves the reply once', async () => {
    const view = await renderReview({ comments: [buildCommentWithReply('first reply')] })
    await beginReplyEdit(view)

    const textarea = getReplyTextarea(view)
    await typeInto(textarea, 'second reply')
    await leaveFocus(textarea)

    assert.equal(view.requests.length, 1)
    assert.equal(view.requests[0].method, 'PATCH')
    assert.equal(view.requests[0].path, '/api/comments/c1/replies/r1')
    assert.deepEqual(view.requests[0].body, { body: 'second reply' })
    assert.ok(!view.container.querySelector('div.comment-reply-edit'))
  })

  it('when the reply text is unchanged and focus leaves then makes no request and exits edit mode', async () => {
    const view = await renderReview({ comments: [buildCommentWithReply('first reply')] })
    await beginReplyEdit(view)

    await leaveFocus(getReplyTextarea(view))

    assert.deepEqual(view.requests, [])
    assert.ok(!view.container.querySelector('div.comment-reply-edit'))
  })

  it('when the reply text is blank and focus leaves then reverts without any request', async () => {
    const view = await renderReview({ comments: [buildCommentWithReply('first reply')] })
    await beginReplyEdit(view)

    const textarea = getReplyTextarea(view)
    await typeInto(textarea, '  ')
    await leaveFocus(textarea)

    const replyBody = view.container.querySelector('.comment-reply-body')
    assert.deepEqual(view.requests, [])
    assert.equal(replyBody?.textContent, 'first reply')
  })

  it('when Cancel is pressed after changing the reply text then discards the change without saving', async () => {
    const view = await renderReview({ comments: [buildCommentWithReply('first reply')] })
    await beginReplyEdit(view)

    await typeInto(getReplyTextarea(view), 'second reply')
    const cancelButton = getReplyEditButton(view, 'Cancel')
    await pressButton(cancelButton)

    const replyBody = view.container.querySelector('.comment-reply-body')
    assert.deepEqual(view.requests, [])
    assert.equal(replyBody?.textContent, 'first reply')
  })

  it('when Save is pressed after changing the reply text then saves the reply once', async () => {
    const view = await renderReview({ comments: [buildCommentWithReply('first reply')] })
    await beginReplyEdit(view)

    await typeInto(getReplyTextarea(view), 'second reply')
    const saveButton = getReplyEditButton(view, 'Save')
    await pressButton(saveButton)

    assert.equal(view.requests.length, 1)
  })
})

describe('EditableCommitText click away for the subject', () => {
  it('when the subject changed and focus leaves then saves the subject once', async () => {
    const view = await renderReview({ comments: [] })
    await beginCommitTextEdit(view, 'subject')

    const editor = getCommitTextEditor(view, 'subject')
    await setEditorText(editor, 'new subject')
    await leaveFocus(editor)

    assert.equal(view.requests.length, 1)
    assert.equal(view.requests[0].method, 'PUT')
    assert.equal(view.requests[0].path, `/api/message-edits/${COMMIT_SHA}`)
    assert.deepEqual(view.requests[0].body, { subject: 'new subject' })
  })

  it('when focus leaves twice in a row then saves the subject once', async () => {
    const view = await renderReview({ comments: [] })
    await beginCommitTextEdit(view, 'subject')

    const editor = getCommitTextEditor(view, 'subject')
    await setEditorText(editor, 'new subject')
    await act(async () => {
      dispatchFocusOut(editor, null)
      dispatchFocusOut(editor, null)
    })

    assert.equal(view.requests.length, 1)
  })

  it('when the subject is unchanged and focus leaves then makes no request and exits edit mode', async () => {
    const view = await renderReview({ comments: [] })
    await beginCommitTextEdit(view, 'subject')

    await leaveFocus(getCommitTextEditor(view, 'subject'))

    assert.deepEqual(view.requests, [])
    assert.ok(!view.container.querySelector('.commit-display-subject.is-editing'))
  })

  it('when the subject is blank and focus leaves then reverts to the displayed subject without any request', async () => {
    const view = await renderReview({ comments: [] })
    await beginCommitTextEdit(view, 'subject')

    const editor = getCommitTextEditor(view, 'subject')
    await setEditorText(editor, '   ')
    await leaveFocus(editor)

    const subject = view.container.querySelector('.commit-display-subject h2')
    assert.deepEqual(view.requests, [])
    assert.equal(subject?.textContent, 'original subject')
  })

  it('when Cancel is pressed after changing the subject then discards the change without saving', async () => {
    const view = await renderReview({ comments: [] })
    await beginCommitTextEdit(view, 'subject')

    await setEditorText(getCommitTextEditor(view, 'subject'), 'new subject')
    await pressButton(getCommitTextButton(view, 'subject', 'Cancel'))

    const subject = view.container.querySelector('.commit-display-subject h2')
    assert.deepEqual(view.requests, [])
    assert.equal(subject?.textContent, 'original subject')
  })

  it('when Reset is pressed on an edited subject then resets without saving first', async () => {
    const view = await renderReview({
      comments: [],
      messageEdit: { subject: 'edited subject' },
    })
    await beginCommitTextEdit(view, 'subject')

    await setEditorText(getCommitTextEditor(view, 'subject'), 'another subject')
    await pressButton(getCommitTextButton(view, 'subject', 'Reset'))

    assert.equal(view.requests.length, 1)
    assert.deepEqual(view.requests[0].body, { subject: null })
  })

  it('when Save is pressed after changing the subject then saves the subject once', async () => {
    const view = await renderReview({ comments: [] })
    await beginCommitTextEdit(view, 'subject')

    await setEditorText(getCommitTextEditor(view, 'subject'), 'new subject')
    await pressButton(getCommitTextButton(view, 'subject', 'Save'))

    assert.equal(view.requests.length, 1)
    assert.deepEqual(view.requests[0].body, { subject: 'new subject' })
  })
})

describe('EditableCommitText click away for the description', () => {
  it('when the description changed and focus leaves then saves the description once', async () => {
    const view = await renderReview({ comments: [] })
    await beginCommitTextEdit(view, 'body')

    const editor = getCommitTextEditor(view, 'body')
    await setEditorText(editor, 'new body')
    await leaveFocus(editor)

    assert.equal(view.requests.length, 1)
    assert.deepEqual(view.requests[0].body, { body: 'new body' })
  })

  it('when the description is unchanged and focus leaves then makes no request', async () => {
    const view = await renderReview({ comments: [] })
    await beginCommitTextEdit(view, 'body')

    await leaveFocus(getCommitTextEditor(view, 'body'))

    assert.deepEqual(view.requests, [])
    assert.ok(!view.container.querySelector('.commit-display-body.is-editing'))
  })

  it('when the description is cleared and focus leaves then saves the empty description like Save does', async () => {
    const view = await renderReview({ comments: [] })
    await beginCommitTextEdit(view, 'body')

    const editor = getCommitTextEditor(view, 'body')
    await setEditorText(editor, '')
    await leaveFocus(editor)

    assert.equal(view.requests.length, 1)
    assert.deepEqual(view.requests[0].body, { body: '' })
  })

  it('when Cancel is pressed after changing the description then discards the change without saving', async () => {
    const view = await renderReview({ comments: [] })
    await beginCommitTextEdit(view, 'body')

    await setEditorText(getCommitTextEditor(view, 'body'), 'new body')
    await pressButton(getCommitTextButton(view, 'body', 'Cancel'))

    assert.deepEqual(view.requests, [])
    assert.ok(!view.container.querySelector('.commit-display-body.is-editing'))
  })

  it('when Reset is pressed on an edited description then resets without saving first', async () => {
    const view = await renderReview({
      comments: [],
      messageEdit: { body: 'edited body' },
    })
    await beginCommitTextEdit(view, 'body')

    await setEditorText(getCommitTextEditor(view, 'body'), 'another body')
    await pressButton(getCommitTextButton(view, 'body', 'Reset'))

    assert.equal(view.requests.length, 1)
    assert.deepEqual(view.requests[0].body, { body: null })
  })
})

describe('EditableComment', () => {
  it('when collapsed then shows only the header and keeps the reply draft for expansion', async () => {
    const comment = { ...buildCommentWithReply('Existing reply'), applyError: 'Apply failed' }
    const view = await renderReview({ comments: [comment] })
    const textarea = view.container.querySelector<HTMLTextAreaElement>(
      '.comment-reply-compose textarea',
    )
    assert.ok(textarea)
    await typeInto(textarea, 'Unsent reply')
    const collapse = getButton(view, 'Collapse thread')

    await pressButton(collapse)

    const header = view.container.querySelector('.comment-view > .comment-header:only-child')
    assert.ok(header)
    const expand = getButton(view, 'Expand thread')
    assert.equal(expand.getAttribute('aria-expanded'), 'false')

    await pressButton(expand)

    const draft = view.container.querySelector<HTMLTextAreaElement>(
      '.comment-reply-compose textarea',
    )
    assert.equal(draft?.value, 'Unsent reply')
    assert.ok(view.container.querySelector('.comment-apply-error'))
    assert.ok(view.container.querySelector('.comment-replies'))
    assert.ok(view.container.querySelector('.comment-footer'))
  })

  it('when a resolved comment is expanded then hides the Reopen button and allows replying', async () => {
    const resolvedComment = { ...buildComment({ body: 'original' }), resolved: true }
    const view = await renderReview({ comments: [resolvedComment] })
    const expand = getButton(view, 'Expand thread')
    assert.ok(view.container.querySelector('.comment-view > .comment-header:only-child'))

    await pressButton(expand)

    const resolveButtons = view.container.querySelectorAll('.comment-resolve-btn')
    assert.equal(resolveButtons.length, 0)
    const replyTextarea = view.container.querySelector<HTMLTextAreaElement>('.comment-reply-compose textarea')
    assert.ok(replyTextarea)
    await typeInto(replyTextarea, 'Follow-up question')
    await pressButton(getButton(view, 'Reply'))

    assert.equal(view.requests.length, 1)
    assert.equal(view.requests[0].method, 'POST')
    assert.equal(view.requests[0].path, '/api/comments/c1/replies')
    assert.deepEqual(view.requests[0].body, { body: 'Follow-up question' })
  })

  it('when an unresolved comment is rendered then shows Resolve and renders Delete as an icon button', async () => {
    const view = await renderReview({ comments: [buildComment({ body: 'original' })] })

    const resolveButton = view.container.querySelector<HTMLButtonElement>('.comment-resolve-btn')
    const deleteButton = view.container.querySelector<HTMLButtonElement>('.comment-delete-btn')

    assert.ok(resolveButton)
    assert.equal(resolveButton.textContent?.trim(), 'Resolve')
    assert.ok(deleteButton)
    assert.equal(deleteButton.getAttribute('aria-label'), 'Delete comment')
    assert.equal(deleteButton.getAttribute('title'), 'Delete comment')
    assert.equal(deleteButton.textContent?.trim(), '')
    assert.equal(deleteButton.classList.contains('btn'), false)
    assert.equal(deleteButton.classList.contains('comment-icon-btn'), true)

    await pressButton(resolveButton)

    assert.equal(view.requests.length, 1)
    assert.equal(view.requests[0].method, 'PATCH')
    assert.equal(view.requests[0].path, '/api/comments/c1')
    assert.deepEqual(view.requests[0].body, { resolved: true })
  })

  it('when an unread comment thread is clicked then marks it read with lastReadAt', async () => {
    const unreadComment = {
      ...buildComment({ body: 'Why is this here?' }),
      replies: [
        {
          id: 'r1',
          role: 'agent',
          body: 'It handles retries.',
          createdAt: '2026-01-02T00:00:00.000Z',
        },
      ],
    }
    const view = await renderReview({ comments: [unreadComment] })
    const thread = view.container.querySelector<HTMLElement>('.comment-thread')
    assert.ok(thread)

    await act(async () => thread.click())

    const readRequests = view.requests.filter(
      (request) => request.method === 'PATCH' && request.path === '/api/comments/c1',
    )
    assert.equal(readRequests.length, 1)
    assert.equal(typeof readRequests[0].body?.lastReadAt, 'string')
  })
})

const mounted: Root[] = []

afterEach(async () => {
  windowState.focused = true
  for (const root of mounted.splice(0)) {
    await act(async () => root.unmount())
  }
  dom.window.document.body.innerHTML = '<div id="root"></div>'
})

type ReviewView = { container: HTMLElement; requests: Request[] }

async function renderReview(options: {
  comments: unknown[]
  subject?: string
  messageEdit?: { subject?: string; body?: string }
}): Promise<ReviewView> {
  const requests: Request[] = []
  installFetch(requests)

  const modulePath = '../src/CommitReview.tsx'
  const { CommitReview } = await import(modulePath)
  const container = dom.window.document.createElement('div')
  dom.window.document.body.appendChild(container)
  const root = createRoot(container)
  mounted.push(root)

  const commit = {
    sha: COMMIT_SHA,
    shortSha: 'abc1234',
    subject: options.subject ?? 'original subject',
    body: 'original body',
    authorName: 'Author',
    authorEmail: 'author@example.com',
    authoredAt: '2026-01-01T00:00:00Z',
    isMerge: false,
    stats: { added: 0, removed: 0 },
    fileCount: 0,
  }
  const props = {
    commit,
    files: [],
    comments: options.comments,
    autoApplyEnabled: false,
    messageEdit: options.messageEdit,
    reviewed: false,
    commentCount: options.comments.length,
    onReviewFileChange() {},
    nav: { index: 0, total: 1, onPrev() {}, onNext() {} },
  }
  await act(async () => root.render(createElement(CommitReview, props)))

  const view = { container, requests }
  return view
}

function installFetch(requests: Request[]) {
  const globals: Record<string, unknown> = globalThis
  globals.fetch = async (url: string, init?: { method?: string; body?: string }) => {
    const body = init?.body ? JSON.parse(init.body) : null
    requests.push({ method: init?.method ?? 'GET', path: url.split('?')[0], body })
    const file = { version: 1, branch: 'b', baseBranch: 'main', comments: [], messageEdits: {}, reviewedShas: [] }
    return new Response(JSON.stringify(file), { status: 200 })
  }
}

function buildComment(overrides: { body: string }) {
  const comment = {
    id: 'c1',
    kind: 'commit',
    commitSha: COMMIT_SHA,
    body: overrides.body,
    createdAt: '2026-01-01T00:00:00Z',
  }
  return comment
}

function buildCommentWithReply(replyBody: string) {
  const reply = { id: 'r1', role: 'reviewer', body: replyBody, createdAt: '2026-01-02T00:00:00Z' }
  const comment = { ...buildComment({ body: 'original' }), replies: [reply] }
  return comment
}

async function beginCommentEdit(view: ReviewView) {
  const editButton = view.container.querySelector<HTMLButtonElement>('.comment-body-hit .comment-edit-btn')
  assert.ok(editButton)
  await act(async () => editButton.click())
}

async function beginReplyEdit(view: ReviewView) {
  const editButton = view.container.querySelector<HTMLButtonElement>('.comment-reply-edit-btn, button.comment-reply-edit')
  assert.ok(editButton)
  await act(async () => editButton.click())
}

async function beginCommitTextEdit(view: ReviewView, kind: 'subject' | 'body') {
  const label = kind === 'subject' ? 'Edit commit subject' : 'Edit commit description'
  const pencil = view.container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
  assert.ok(pencil)
  await act(async () => pencil.click())
}

function getCommentTextarea(view: ReviewView): HTMLTextAreaElement {
  const textarea = view.container.querySelector<HTMLTextAreaElement>('textarea.comment-body-edit')
  assert.ok(textarea)
  return textarea
}

function getReplyTextarea(view: ReviewView): HTMLTextAreaElement {
  const textarea = view.container.querySelector<HTMLTextAreaElement>('.comment-reply-edit textarea')
  assert.ok(textarea)
  return textarea
}

function getReplyEditButton(view: ReviewView, name: string): HTMLButtonElement {
  const buttons = view.container.querySelectorAll<HTMLButtonElement>('.comment-reply-edit button')
  const button = [...buttons].find((candidate) => candidate.textContent?.trim() === name)
  assert.ok(button)
  return button
}

function getCommitTextEditor(view: ReviewView, kind: 'subject' | 'body'): HTMLElement {
  const selector = kind === 'subject' ? '.commit-display-subject h2' : '.commit-display-body pre.commit-body'
  const editor = view.container.querySelector<HTMLElement>(selector)
  assert.ok(editor)
  return editor
}

function getCommitTextButton(view: ReviewView, kind: 'subject' | 'body', name: string): HTMLButtonElement {
  const buttons = view.container.querySelectorAll<HTMLButtonElement>(`.commit-display-${kind} .commit-edit-toolbar button`)
  const button = [...buttons].find((candidate) => candidate.textContent?.trim() === name)
  assert.ok(button)
  return button
}

function getButton(view: ReviewView, name: string): HTMLButtonElement {
  const buttons = view.container.querySelectorAll<HTMLButtonElement>('button')
  const matches = [...buttons].filter(
    (candidate) => candidate.textContent?.trim() === name || candidate.getAttribute('aria-label') === name,
  )
  assert.ok(matches.length > 0)
  return matches[0]
}

async function typeInto(textarea: HTMLTextAreaElement, value: string) {
  const setValue = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')?.set
  assert.ok(setValue)
  await act(async () => {
    textarea.focus()
    setValue.call(textarea, value)
    textarea.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
  })
}

async function setEditorText(editor: HTMLElement, value: string) {
  await act(async () => {
    editor.focus()
    editor.textContent = value
    editor.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
  })
}

function dispatchFocusOut(element: HTMLElement, relatedTarget: HTMLElement | null) {
  const event = new dom.window.FocusEvent('focusout', { bubbles: true, relatedTarget })
  element.dispatchEvent(event)
}

async function leaveFocus(element: HTMLElement) {
  await act(async () => element.blur())
}

async function pressButton(button: HTMLButtonElement) {
  await act(async () => {
    const mouseDown = new dom.window.MouseEvent('mousedown', { bubbles: true, cancelable: true })
    button.dispatchEvent(mouseDown)
    if (!mouseDown.defaultPrevented) {
      const active = dom.window.document.activeElement as HTMLElement | null
      active?.blur()
    }
    button.click()
  })
}
