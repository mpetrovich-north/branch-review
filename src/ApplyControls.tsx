import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { shortAgentLabel } from './agentLabels'
import {
  ApplyAnimationPicker,
  ApplySparkles,
  FAKE_APPLY_FOR_ANIMATION_DRAFT,
  useApplyAnimationDraft,
} from './ApplyAnimationPicker'
import { buildApplyButtonState } from './applyButtonState'
import { CheckIcon, SlidersIcon } from './icons'
import type { ApplyDriver } from './types'

const MENU_GAP_PX = 4

const APPLY_DRIVERS = ['cursor', 'claude'] as const

const AUTO_APPLY_TOOLTIP =
  'When this is on, a new comment is sent to the agent by itself after a short delay. The agent then changes your code to fix it. When this is off, a comment is sent only when you send it or click "Apply comments".'

const APPLY_BUTTON_TITLE =
  'Give every open comment to the apply agent (it may split, combine or reorder commits), fold each "fix(review):" commit into its target commit, apply edited commit subjects and bodies, and rewrite the review branch.'

export function ApplyControls({
  autoApply,
  unresolvedCount,
  applying,
  disabled,
  driver,
  driverDisabled,
  onApply,
  onToggleAutoApply,
  onChangeDriver,
}: {
  autoApply: boolean
  unresolvedCount: number
  applying: boolean
  disabled: boolean
  driver: ApplyDriver
  driverDisabled: boolean
  onApply: () => void
  onToggleAutoApply: (checked: boolean) => void
  onChangeDriver: (driver: ApplyDriver) => void
}) {
  const [position, setPosition] = useState<{ top: number; right: number } | null>(null)
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const agentLabelId = useId()
  const open = position !== null
  const animationDraft = useApplyAnimationDraft()
  const state = buildApplyButtonState({
    autoApply,
    unresolvedCount,
    applying: applying || animationDraft.previewing,
  })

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
    setPosition({ top: rect.bottom + MENU_GAP_PX, right: window.innerWidth - rect.right })
  }

  function closeAndFocusButton() {
    setPosition(null)
    buttonRef.current?.focus()
  }

  function selectDriver(next: ApplyDriver) {
    onChangeDriver(next)
    closeAndFocusButton()
  }

  function onMenuKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      closeAndFocusButton()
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
        type="button"
        className="apply-button"
        data-tone={state.tone}
        data-animation={state.tone === 'busy' ? animationDraft.animation : undefined}
        title={APPLY_BUTTON_TITLE}
        aria-busy={state.tone === 'busy' || undefined}
        disabled={disabled || state.disabled}
        onClick={FAKE_APPLY_FOR_ANIMATION_DRAFT ? animationDraft.startPreview : onApply}
      >
        {state.label}
        {state.tone === 'busy' ? <ApplySparkles animation={animationDraft.animation} /> : null}
      </button>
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
      {position
        ? createPortal(
            <div
              ref={menuRef}
              className="diff-options-menu"
              role="menu"
              aria-label="Apply options"
              style={{ top: position.top, right: position.right }}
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
              <ApplyAnimationPicker
                animation={animationDraft.animation}
                onSelect={animationDraft.selectAnimation}
                onPreview={animationDraft.startPreview}
              />
            </div>,
            document.body,
          )
        : null}
    </div>
  )
}
