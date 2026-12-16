import { FileIcon } from './icons'

export function FileCount({
  count,
  className,
}: {
  count: number
  className?: string
}) {
  const isEmpty = count === 0
  const classes = ['file-count', isEmpty ? 'is-empty' : '', className ?? '']
    .filter(Boolean)
    .join(' ')
  const label = `${count} file${count === 1 ? '' : 's'} changed`

  return (
    <span
      className={classes}
      role={isEmpty ? undefined : 'img'}
      aria-label={isEmpty ? undefined : label}
      aria-hidden={isEmpty ? true : undefined}
      title={isEmpty ? undefined : label}
    >
      <span className="file-count-number">{count.toLocaleString('en-US')}</span>
      <FileIcon />
    </span>
  )
}
