// Temporary: lets the user preview the apply sparkles and pick their color. Delete the color
// choice, the preview and the FAKE flag once the user is done with the draft.
import { useEffect, useId, useRef, useState } from 'react'
import { CheckIcon } from './icons'

export type ApplySparkleColor = 'white' | 'yellow'

const STORAGE_KEY = 'branch-review.applySparkleColorDraft'
const PREVIEW_MS = 3000

// Temporary: while true, the apply button only plays the animation and sends no apply request.
export const FAKE_APPLY_FOR_ANIMATION_DRAFT = true

const SPARKLE_COLOR_OPTIONS: { value: ApplySparkleColor; label: string }[] = [
  { value: 'white', label: 'White' },
  { value: 'yellow', label: 'Yellow' },
]

export function useApplyAnimationDraft() {
  const [sparkleColor, setSparkleColor] = useState<ApplySparkleColor>(readStoredSparkleColor)
  const [previewing, setPreviewing] = useState(false)
  const previewTimer = useRef<number | undefined>(undefined)

  useEffect(() => () => window.clearTimeout(previewTimer.current), [])

  function selectSparkleColor(next: ApplySparkleColor) {
    setSparkleColor(next)
    writeStoredSparkleColor(next)
  }

  function startPreview() {
    window.clearTimeout(previewTimer.current)
    setPreviewing(true)
    previewTimer.current = window.setTimeout(() => setPreviewing(false), PREVIEW_MS)
  }

  return { sparkleColor, previewing, selectSparkleColor, startPreview }
}

export function ApplyAnimationPicker({
  sparkleColor,
  onSelectSparkleColor,
  onPreview,
}: {
  sparkleColor: ApplySparkleColor
  onSelectSparkleColor: (color: ApplySparkleColor) => void
  onPreview: () => void
}) {
  const labelId = useId()
  const colorLabelId = useId()

  return (
    <>
      <div className="diff-options-separator" role="separator" />
      <div role="group" aria-labelledby={labelId}>
        <div id={labelId} className="diff-options-section-label">
          Animation (temporary)
        </div>
        <div role="group" aria-labelledby={colorLabelId}>
          <div id={colorLabelId} className="diff-options-section-label">
            Sparkle color
          </div>
          {SPARKLE_COLOR_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              role="menuitemradio"
              aria-checked={sparkleColor === option.value}
              className="diff-options-item"
              tabIndex={-1}
              onClick={() => onSelectSparkleColor(option.value)}
            >
              <span className="diff-options-check">
                {sparkleColor === option.value ? <CheckIcon /> : null}
              </span>
              {option.label}
            </button>
          ))}
        </div>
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

export function ApplySparkles() {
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

function readStoredSparkleColor(): ApplySparkleColor {
  try {
    const stored = localStorage.getItem(STORAGE_KEY)
    const match = SPARKLE_COLOR_OPTIONS.find((option) => option.value === stored)
    return match?.value ?? 'yellow'
  } catch {
    return 'yellow'
  }
}

function writeStoredSparkleColor(color: ApplySparkleColor): void {
  try {
    localStorage.setItem(STORAGE_KEY, color)
  } catch {
    /* ignore */
  }
}
