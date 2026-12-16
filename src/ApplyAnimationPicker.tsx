// Temporary: lets the user preview the apply sparkles. Delete the preview once the user is done
// with the draft.
import { useEffect, useId, useRef, useState } from 'react'

const PREVIEW_MS = 3000

export function useApplyAnimationDraft() {
  const [previewing, setPreviewing] = useState(false)
  const previewTimer = useRef<number | undefined>(undefined)

  useEffect(() => () => window.clearTimeout(previewTimer.current), [])

  function startPreview() {
    window.clearTimeout(previewTimer.current)
    setPreviewing(true)
    previewTimer.current = window.setTimeout(() => setPreviewing(false), PREVIEW_MS)
  }

  return { previewing, startPreview }
}

export function ApplyAnimationPicker({ onPreview }: { onPreview: () => void }) {
  const labelId = useId()

  return (
    <>
      <div className="diff-options-separator" role="separator" />
      <div role="group" aria-labelledby={labelId}>
        <div id={labelId} className="diff-options-section-label">
          Animation (temporary)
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
