import type { DiffFile } from './types'

export function formatDiffCount(count: number): string {
  const formatted = count.toLocaleString('en-US')
  return formatted
}

export function formatAddedLinesTitle(count: number): string {
  const unit = count === 1 ? 'line' : 'lines'
  const label = `${formatDiffCount(count)} ${unit} added`
  return label
}

export function formatRemovedLinesTitle(count: number): string {
  const unit = count === 1 ? 'line' : 'lines'
  const label = `${formatDiffCount(count)} ${unit} removed`
  return label
}

export function formatFileCountTitle(count: number): string {
  const unit = count === 1 ? 'file' : 'files'
  const label = `${formatDiffCount(count)} ${unit}`
  return label
}

export function formatFileStatusTitle(status: DiffFile['status']): string {
  switch (status) {
    case 'added':
      return 'Added'
    case 'deleted':
      return 'Deleted'
    case 'renamed':
      return 'Renamed'
    default:
      return 'Modified'
  }
}
