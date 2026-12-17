import { useEffect, useRef, useState } from 'react'
import { BranchIcon, CheckIcon, CommitIcon, CopyIcon } from './icons'

const COPIED_RESET_MS = 1500

export function CommitShaCopy({ sha, shortSha }: { sha: string; shortSha: string }) {
  const [copied, setCopied] = useState(false)
  const resetTimer = useRef<number | undefined>(undefined)

  useEffect(() => () => window.clearTimeout(resetTimer.current), [])

  async function copySha() {
    const ok = await copyText(sha)
    if (!ok) return
    setCopied(true)
    window.clearTimeout(resetTimer.current)
    resetTimer.current = window.setTimeout(() => setCopied(false), COPIED_RESET_MS)
  }

  return (
    <button
      type="button"
      className={`commit-sha-copy${copied ? ' is-copied' : ''}`}
      title={copied ? 'Copied' : 'Copy commit SHA'}
      aria-label="Copy commit SHA"
      onClick={(e) => {
        e.stopPropagation()
        void copySha()
      }}
    >
      <span className="commit-sha-copy-icons" aria-hidden="true">
        <CommitIcon className="commit-sha-copy-commit" />
        <CopyIcon className="commit-sha-copy-copy" />
        <CheckIcon className="commit-sha-copy-check" />
      </span>
      <code className="sha">{shortSha}</code>
    </button>
  )
}

export function BranchNameCopy({ branch }: { branch: string }) {
  const [copied, setCopied] = useState(false)
  const resetTimer = useRef<number | undefined>(undefined)

  useEffect(() => () => window.clearTimeout(resetTimer.current), [])

  async function copyBranch() {
    const ok = await copyText(branch)
    if (!ok) return
    setCopied(true)
    window.clearTimeout(resetTimer.current)
    resetTimer.current = window.setTimeout(() => setCopied(false), COPIED_RESET_MS)
  }

  return (
    <button
      type="button"
      className={`commit-sha-copy commit-list-branch-heading${copied ? ' is-copied' : ''}`}
      title={copied ? 'Copied' : 'Copy branch name'}
      aria-label="Copy branch name"
      onClick={(e) => {
        e.stopPropagation()
        void copyBranch()
      }}
    >
      <span className="commit-sha-copy-icons" aria-hidden="true">
        <BranchIcon className="commit-sha-copy-commit" />
        <CopyIcon className="commit-sha-copy-copy" />
        <CheckIcon className="commit-sha-copy-check" />
      </span>
      <span className="commit-list-branch-name">{branch}</span>
    </button>
  )
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return copyTextWithSelection(text)
  }
}

function copyTextWithSelection(text: string): boolean {
  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.setAttribute('readonly', '')
  textarea.style.position = 'fixed'
  textarea.style.opacity = '0'
  document.body.appendChild(textarea)
  textarea.select()
  try {
    return document.execCommand('copy')
  } catch {
    return false
  } finally {
    textarea.remove()
  }
}
