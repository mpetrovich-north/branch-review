import {
  formatAddedLinesTitle,
  formatDiffCount,
  formatRemovedLinesTitle,
} from './diffStatLabels'
import type { DiffFile, DiffStatCounts } from './types'

export type { DiffStatCounts }

export function countFileDiffStats(file: DiffFile): DiffStatCounts {
  let added = 0
  let removed = 0
  for (const line of file.lines) {
    if (line.type === 'added') added += 1
    else if (line.type === 'removed') removed += 1
  }
  return { added, removed }
}

export function sumDiffStats(files: DiffFile[]): DiffStatCounts {
  let added = 0
  let removed = 0
  for (const file of files) {
    const stats = countFileDiffStats(file)
    added += stats.added
    removed += stats.removed
  }
  return { added, removed }
}

export function DiffStat({
  added,
  removed,
  className,
}: DiffStatCounts & { className?: string }) {
  const addedTitle = formatAddedLinesTitle(added)
  const removedTitle = formatRemovedLinesTitle(removed)
  const wrapperClass = className ? `diff-stat ${className}` : 'diff-stat'

  return (
    <span className={wrapperClass} aria-label={`${addedTitle}, ${removedTitle}`}>
      {added > 0 ? (
        <span className="diff-stat-added" title={addedTitle}>
          +{formatDiffCount(added)}
        </span>
      ) : null}
      {removed > 0 ? (
        <span className="diff-stat-removed" title={removedTitle}>
          −{formatDiffCount(removed)}
        </span>
      ) : null}
    </span>
  )
}
