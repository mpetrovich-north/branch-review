import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { CheckIcon, SlidersIcon } from './icons'
import type { DiffStrategy } from './types'
import { DEFAULT_DIFF_STRATEGY, DIFF_STRATEGY_OPTIONS } from './types'

const MENU_GAP_PX = 4

export function DiffOptionsMenu({
  diffStrategy,
  diffStrategyLoading,
  onChangeDiffStrategy,
  showWhitespace,
  onToggleShowWhitespace,
}: {
  diffStrategy: DiffStrategy
  diffStrategyLoading: boolean
  onChangeDiffStrategy: (strategy: DiffStrategy) => void
  showWhitespace: boolean
  onToggleShowWhitespace: () => void
}) {
  const [position, setPosition] = useState<{ top: number; right: number } | null>(null)
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const styleLabelId = useId()
  const whitespaceLabelId = useId()
  const open = position !== null
  const isCustomized = diffStrategy !== DEFAULT_DIFF_STRATEGY || !showWhitespace

  useEffect(() => {
    if (!open) return
    const menu = menuRef.current
    const selected = menu?.querySelector<HTMLElement>('[aria-checked="true"]:not(:disabled)')
    const first = menu?.querySelector<HTMLElement>('[role^="menuitem"]:not(:disabled)')
    ;(selected ?? first)?.focus()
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

  function selectDiffStrategy(strategy: DiffStrategy) {
    if (strategy !== diffStrategy) onChangeDiffStrategy(strategy)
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
    <>
      <button
        ref={buttonRef}
        type="button"
        className={`diff-options-button${isCustomized ? ' is-active' : ''}${open ? ' is-open' : ''}`}
        title="Diff options"
        aria-label="Diff options"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-busy={diffStrategyLoading || undefined}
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
              aria-label="Diff options"
              style={{ top: position.top, right: position.right }}
              onKeyDown={onMenuKeyDown}
              onClick={(e) => e.stopPropagation()}
            >
              <div role="group" aria-labelledby={styleLabelId}>
                <div id={styleLabelId} className="diff-options-section-label">
                  Diff style
                </div>
                {DIFF_STRATEGY_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    role="menuitemradio"
                    aria-checked={diffStrategy === option.value}
                    className="diff-options-item"
                    title={option.hint}
                    tabIndex={-1}
                    disabled={diffStrategyLoading}
                    onClick={() => selectDiffStrategy(option.value)}
                  >
                    <span className="diff-options-check">
                      {diffStrategy === option.value ? <CheckIcon /> : null}
                    </span>
                    {option.label}
                  </button>
                ))}
              </div>
              <div className="diff-options-separator" role="separator" />
              <div role="group" aria-labelledby={whitespaceLabelId}>
                <div id={whitespaceLabelId} className="diff-options-section-label">
                  Whitespace
                </div>
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={showWhitespace}
                  className="diff-options-item"
                  tabIndex={-1}
                  onClick={onToggleShowWhitespace}
                >
                  <span className="diff-options-check">
                    {showWhitespace ? <CheckIcon /> : null}
                  </span>
                  Show whitespace changes
                </button>
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  )
}
