// Temporary: lets the user try the apply animations and pick one. Delete this file, its
// use in ApplyControls and the "Temporary apply animations" block in App.css once one is chosen.
import { useEffect, useId, useRef, useState } from 'react'
import { CheckIcon } from './icons'

export type ApplyAnimation = 'rainbow' | 'sparkles' | 'glow'

const STORAGE_KEY = 'branch-review.applyAnimationDraft'
const PREVIEW_MS = 3000

// Temporary: while true, the apply button only plays the animation and sends no apply request.
export const FAKE_APPLY_FOR_ANIMATION_DRAFT = true

const ANIMATION_OPTIONS: { value: ApplyAnimation; label: string }[] = [
  { value: 'rainbow', label: 'Rainbow sweep' },
  { value: 'sparkles', label: 'Sparkles' },
  { value: 'glow', label: 'Shimmer border and glow' },
]

export function useApplyAnimationDraft() {
  const [animation, setAnimation] = useState<ApplyAnimation>(readStoredAnimation)
  const [previewing, setPreviewing] = useState(false)
  const previewTimer = useRef<number | undefined>(undefined)

  useEffect(() => () => window.clearTimeout(previewTimer.current), [])

  function selectAnimation(next: ApplyAnimation) {
    setAnimation(next)
    writeStoredAnimation(next)
  }

  function startPreview() {
    window.clearTimeout(previewTimer.current)
    setPreviewing(true)
    previewTimer.current = window.setTimeout(() => setPreviewing(false), PREVIEW_MS)
  }

  return { animation, previewing, selectAnimation, startPreview }
}

export function ApplyAnimationPicker({
  animation,
  onSelect,
  onPreview,
}: {
  animation: ApplyAnimation
  onSelect: (animation: ApplyAnimation) => void
  onPreview: () => void
}) {
  const labelId = useId()

  return (
    <>
      <div className="diff-options-separator" role="separator" />
      <div role="group" aria-labelledby={labelId}>
        <div id={labelId} className="diff-options-section-label">
          Animation (temporary)
        </div>
        {ANIMATION_OPTIONS.map((option) => (
          <button
            key={option.value}
            type="button"
            role="menuitemradio"
            aria-checked={animation === option.value}
            className="diff-options-item"
            tabIndex={-1}
            onClick={() => onSelect(option.value)}
          >
            <span className="diff-options-check">
              {animation === option.value ? <CheckIcon /> : null}
            </span>
            {option.label}
          </button>
        ))}
        <button
          type="button"
          role="menuitem"
          className="diff-options-item"
          tabIndex={-1}
          onClick={onPreview}
        >
          <span className="diff-options-check" />
          Preview
        </button>
      </div>
    </>
  )
}

export function ApplySparkles({ animation }: { animation: ApplyAnimation }) {
  if (animation !== 'sparkles') return null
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

function readStoredAnimation(): ApplyAnimation {
  try {
    const stored = localStorage.getItem(STORAGE_KEY)
    const match = ANIMATION_OPTIONS.find((option) => option.value === stored)
    return match?.value ?? 'rainbow'
  } catch {
    return 'rainbow'
  }
}

function writeStoredAnimation(animation: ApplyAnimation): void {
  try {
    localStorage.setItem(STORAGE_KEY, animation)
  } catch {
    /* ignore */
  }
}
