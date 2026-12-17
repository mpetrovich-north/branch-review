import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { shortAgentLabel } from './agentLabels'
import {
  APPLY_LOADING_PHRASES,
  buildApplyButtonState,
  getApplyingLabel,
  type ApplyButtonAction,
} from './applyButtonState'
import { CheckIcon, SlidersIcon } from './icons'
import type { ApplyDriver } from './types'

const MENU_GAP_PX = 4
const INITIAL_PHRASE_DELAY_MS = 2500
const PHRASE_ROTATE_INTERVAL_MS = 3000

const APPLY_DRIVERS = ['cursor', 'claude'] as const

const AUTO_APPLY_TOOLTIP =
  'When this is on, a new comment is sent to the agent by itself after a short delay. The agent then changes your code to fix it. When this is off, a comment is sent only when you send it or click "Apply comments".'

const APPLY_COMMENTS_TITLE =
  'Apply open comments by adding new commits on top of the review branch without rewriting history or applying commit message edits.'

const CLEANUP_COMMITS_TITLE =
  'Auto-squash fixup and "fix(review):" commits into their target commits, apply edited commit messages, and rewrite the review branch.'

export function ApplyControls({
  autoApply,
  openCommentCount,
  hasCleanupChanges,
  applying,
  applyingAction,
  disabled,
  scopeKey,
  driver,
  driverDisabled,
  model,
  onApply,
  onToggleAutoApply,
  onChangeDriver,
  onChangeModel,
}: {
  autoApply: boolean
  openCommentCount: number
  hasCleanupChanges: boolean
  applying: boolean
  applyingAction: 'apply-comments' | 'cleanup-commits' | null
  disabled: boolean
  scopeKey: string
  driver: ApplyDriver
  driverDisabled: boolean
  model: string
  onApply: (action: Exclude<ApplyButtonAction, null>) => void
  onToggleAutoApply: (checked: boolean) => void
  onChangeDriver: (driver: ApplyDriver) => void
  onChangeModel: (model: string) => void
}) {
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null)
  const [modelDraft, setModelDraft] = useState(model)
  const [loadingTick, setLoadingTick] = useState(0)
  const [allApplied, setAllApplied] = useState(false)
  const [prevScopeKey, setPrevScopeKey] = useState(scopeKey)
  const [prevApplying, setPrevApplying] = useState(applying)
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const agentLabelId = useId()
  const modelInputId = useId()
  const open = position !== null
  const hasChanges = openCommentCount > 0 || hasCleanupChanges

  if (prevScopeKey !== scopeKey) {
    setPrevScopeKey(scopeKey)
    setPrevApplying(applying)
    setAllApplied(false)
    setLoadingTick(0)
  } else if (prevApplying !== applying) {
    setPrevApplying(applying)
    if (prevApplying && !applying && !hasChanges) {
      setAllApplied(true)
    } else if (applying) {
      setAllApplied(false)
    }
    if (!applying) {
      setLoadingTick(0)
    }
  } else if (allApplied && hasChanges) {
    setAllApplied(false)
  }

  const state = buildApplyButtonState({
    openCommentCount,
    hasCleanupChanges,
    applying,
    applyingAction,
    allApplied,
  })
  const buttonLabel =
    state.tone === 'busy'
      ? getApplyingLabel(loadingTick, APPLY_LOADING_PHRASES, state.label)
      : state.label
  const buttonTitle =
    state.action === 'cleanup-commits' || applyingAction === 'cleanup-commits'
      ? CLEANUP_COMMITS_TITLE
      : APPLY_COMMENTS_TITLE

  useEffect(() => {
    if (!applying) {
      return
    }
    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
    if (reducedMotion) {
      return
    }
    let intervalId: number | null = null
    const timeoutId = window.setTimeout(() => {
      setLoadingTick(1)
      intervalId = window.setInterval(() => {
        setLoadingTick((prev) => prev + 1)
      }, PHRASE_ROTATE_INTERVAL_MS)
    }, INITIAL_PHRASE_DELAY_MS)
    return () => {
      window.clearTimeout(timeoutId)
      if (intervalId !== null) {
        window.clearInterval(intervalId)
      }
    }
  }, [applying])

  useEffect(() => {
    if (!open) return
    const first = menuRef.current?.querySelector<HTMLElement>('[role^="menuitem"]:not(:disabled)')
    first?.focus()
  }, [open])

  useEffect(() => {
    if (!open) return
    function onPointerDown(e: PointerEvent) {
      const target = e.target as Node
      if (menuRef.current?.contains(target) || buttonRef.current?.contains(target)) return
      setPosition(null)
    }
    function onScroll(e: Event) {
      if (menuRef.current?.contains(e.target as Node)) return
      setPosition(null)
    }
    function onResize() {
      setPosition(null)
    }
    document.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onResize)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onResize)
    }
  }, [open])

  function toggleMenu() {
    if (open) {
      setPosition(null)
      return
    }
    const rect = buttonRef.current?.getBoundingClientRect()
    if (!rect) return
    setModelDraft(model)
    setPosition({ top: rect.bottom + MENU_GAP_PX, left: rect.left })
  }

  function closeAndFocusButton() {
    setPosition(null)
    buttonRef.current?.focus()
  }

  function selectDriver(next: ApplyDriver) {
    onChangeDriver(next)
    closeAndFocusButton()
  }

  function commitModel() {
    const trimmed = modelDraft.trim()
    if (trimmed !== model) {
      onChangeModel(trimmed)
    }
  }

  function onMenuKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      closeAndFocusButton()
      return
    }
    if (e.target instanceof HTMLInputElement) {
      return
    }
    if (e.key === 'Tab') {
      setPosition(null)
      return
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)') ?? [],
    )
    if (items.length === 0) return
    const current = items.indexOf(document.activeElement as HTMLElement)
    const step = e.key === 'ArrowDown' ? 1 : -1
    const next = items[(current + step + items.length) % items.length]
    next.focus()
  }

  function onButtonKeyDown(e: KeyboardEvent<HTMLButtonElement>) {
    if (e.key === 'ArrowDown' && !open) {
      e.preventDefault()
      toggleMenu()
    }
  }

  return (
    <div className="apply-controls">
      <button
        ref={buttonRef}
        type="button"
        className="icon-button"
        title="Apply options"
        aria-label="Apply options"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={toggleMenu}
        onKeyDown={onButtonKeyDown}
      >
        <SlidersIcon />
      </button>
      <button
        type="button"
        className="apply-button"
        data-tone={state.tone}
        title={buttonTitle}
        aria-busy={state.tone === 'busy' || undefined}
        disabled={disabled || state.disabled}
        onClick={() => {
          if (state.action) {
            onApply(state.action)
          }
        }}
      >
        {state.tone === 'done' ? <CheckIcon className="apply-button-check" /> : null}
        {buttonLabel}
        {state.tone === 'busy' ? <ApplySparkles /> : null}
      </button>
      {position
        ? createPortal(
            <div
              ref={menuRef}
              className="diff-options-menu"
              role="menu"
              aria-label="Apply options"
              style={{ top: position.top, left: position.left }}
              onKeyDown={onMenuKeyDown}
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={autoApply}
                className="diff-options-item"
                title={AUTO_APPLY_TOOLTIP}
                tabIndex={-1}
                disabled={disabled}
                onClick={() => onToggleAutoApply(!autoApply)}
              >
                <span className="diff-options-check">{autoApply ? <CheckIcon /> : null}</span>
                Auto apply comments
              </button>
              <div className="diff-options-separator" role="separator" />
              <div role="group" aria-labelledby={agentLabelId}>
                <div id={agentLabelId} className="diff-options-section-label">
                  Agent
                </div>
                {APPLY_DRIVERS.map((option) => (
                  <button
                    key={option}
                    type="button"
                    role="menuitemradio"
                    aria-checked={driver === option}
                    className="diff-options-item"
                    tabIndex={-1}
                    disabled={disabled || driverDisabled}
                    onClick={() => selectDriver(option)}
                  >
                    <span className="diff-options-check">
                      {driver === option ? <CheckIcon /> : null}
                    </span>
                    {shortAgentLabel(option)}
                  </button>
                ))}
              </div>
              <div className="diff-options-separator" role="separator" />
              <div className="diff-options-field">
                <label htmlFor={modelInputId} className="diff-options-section-label">
                  Model
                </label>
                <input
                  id={modelInputId}
                  type="text"
                  className="diff-options-input"
                  value={modelDraft}
                  placeholder="Default model"
                  disabled={disabled || driverDisabled}
                  onChange={(e) => setModelDraft(e.target.value)}
                  onBlur={commitModel}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      commitModel()
                      closeAndFocusButton()
                    }
                  }}
                />
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  )
}

function ApplySparkles() {
  return (
    <span className="apply-sparkles" aria-hidden="true">
      <i>✦</i>
      <i>✧</i>
      <i>✦</i>
      <i>✧</i>
      <i>✦</i>
      <i>✧</i>
    </span>
  )
}
