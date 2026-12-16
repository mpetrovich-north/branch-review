import { FileIcon } from './icons'

export function FileCount({ count }: { count: number }) {
  if (count === 0) return null

  const label = `${count} file${count === 1 ? '' : 's'} changed`

  return (
    <span className="file-count" role="img" aria-label={label} title={label}>
      <span className="file-count-number">{count.toLocaleString('en-US')}</span>
      <FileIcon />
    </span>
  )
}
