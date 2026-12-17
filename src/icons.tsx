import type { ReactNode } from 'react'
import type { DiffFile } from './types'

type IconProps = {
  className?: string
  title?: string
}

function Svg({
  children,
  className,
  title,
}: IconProps & { children: ReactNode }) {
  return (
    <svg
      className={className}
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden={title ? undefined : true}
      role={title ? 'img' : undefined}
    >
      {title ? <title>{title}</title> : null}
      {children}
    </svg>
  )
}

export function FolderIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path
        d="M1.5 4h4l1 1.25H14.5v7.25a1.25 1.25 0 0 1-1.25 1.25H2.75A1.25 1.25 0 0 1 1.5 12.5V4Z"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinejoin="round"
      />
    </Svg>
  )
}

export function FileIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path
        d="M3.75 1.75h5.19L12.25 5.06v9.19a1 1 0 0 1-1 1h-7.5a1 1 0 0 1-1-1V2.75a1 1 0 0 1 1-1Z"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinejoin="round"
      />
      <path
        d="M8.75 1.75V4.5a1 1 0 0 0 1 1h2.75"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinejoin="round"
      />
    </Svg>
  )
}

export function PlusIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path
        d="M8 3.25v9.5M3.25 8h9.5"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </Svg>
  )
}

export function StatusAddedIcon(props: IconProps) {
  return (
    <Svg {...props} title={props.title ?? 'Added'}>
      <path
        d="M8 3.25v9.5M3.25 8h9.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </Svg>
  )
}

export function StatusDeletedIcon(props: IconProps) {
  return (
    <Svg {...props} title={props.title ?? 'Deleted'}>
      <path
        d="M4.25 4.25l7.5 7.5M11.75 4.25l-7.5 7.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </Svg>
  )
}

/** Stacked +/- like GitHub’s modified marker. */
export function StatusModifiedIcon(props: IconProps) {
  return (
    <Svg {...props} title={props.title ?? 'Modified'}>
      <path
        d="M8 2.75v4.5M5.75 5h4.5"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
      />
      <path
        d="M5.5 11.25h5"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
      />
    </Svg>
  )
}

export function StatusRenamedIcon(props: IconProps) {
  return (
    <Svg {...props} title={props.title ?? 'Renamed'}>
      <path
        d="M2.75 8h8.5M8.5 4.75 11.75 8 8.5 11.25"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  )
}

export function StatusIcon({
  status,
  className,
}: {
  status: DiffFile['status']
  className?: string
}) {
  switch (status) {
    case 'added':
      return <StatusAddedIcon className={className} />
    case 'deleted':
      return <StatusDeletedIcon className={className} />
    case 'renamed':
      return <StatusRenamedIcon className={className} />
    default:
      return <StatusModifiedIcon className={className} />
  }
}

/** GitHub-style commit marker: a bead on a horizontal string. */
export function CommitIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path
        d="M1.5 8h4.25M10.25 8H14.5"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
      />
      <circle cx="8" cy="8" r="2.35" stroke="currentColor" strokeWidth="1.25" />
    </Svg>
  )
}

export function BranchIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="4.5" cy="3.5" r="1.75" stroke="currentColor" strokeWidth="1.25" />
      <circle cx="4.5" cy="12.5" r="1.75" stroke="currentColor" strokeWidth="1.25" />
      <circle cx="11.5" cy="5.5" r="1.75" stroke="currentColor" strokeWidth="1.25" />
      <path
        d="M4.5 5.25v5.5M11.5 7.25c0 2.5-2 3.25-7 3.25"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
      />
    </Svg>
  )
}

export function CopyIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <rect
        x="5.25"
        y="5.25"
        width="8"
        height="8"
        rx="1.25"
        stroke="currentColor"
        strokeWidth="1.25"
      />
      <path
        d="M10.75 5.25v-1A1.25 1.25 0 0 0 9.5 3h-5.25A1.25 1.25 0 0 0 3 4.25V9.5a1.25 1.25 0 0 0 1.25 1.25h1"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  )
}

/** Two arrows from below that join into one shared head. */
export function MergeIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path
        d="M4.25 13.25 8 6.5 11.75 13.25M8 6.5V2.75M5.75 4.75 8 2.75l2.25 2"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  )
}

export function CommentBubbleIcon({
  solid = false,
  ...props
}: IconProps & { solid?: boolean }) {
  return (
    <Svg {...props} className={props.className}>
      <path
        d="M2.5 2.75h11a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1H7.2L4 14.25v-2.999H2.5a1 1 0 0 1-1-1v-6.5a1 1 0 0 1 1-1Z"
        fill={solid ? 'var(--edit-mark-bg)' : 'none'}
        stroke={solid ? 'var(--edit-mark)' : 'currentColor'}
        strokeWidth="1.25"
        strokeLinejoin="round"
      />
    </Svg>
  )
}

export function CaretLeftIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path
        d="M9.75 3.25 5.25 8l4.5 4.75"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  )
}

export function CaretRightIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path
        d="M6.25 3.25 10.75 8l-4.5 4.75"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  )
}

export function SidebarIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <rect
        x="1.75"
        y="2.5"
        width="12.5"
        height="11"
        rx="1.5"
        stroke="currentColor"
        strokeWidth="1.25"
      />
      <path d="M6 2.5v11" stroke="currentColor" strokeWidth="1.25" />
    </Svg>
  )
}

export function CollapseAllIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path
        d="M4.25 2.75 8 6.5l3.75-3.75M4.25 13.25 8 9.5l3.75 3.75"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  )
}

export function ExpandAllIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path
        d="M4.25 6 8 2.25 11.75 6M4.25 10 8 13.75 11.75 10"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  )
}

export function EditIcon({
  filled = false,
  ...props
}: IconProps & { filled?: boolean }) {
  return (
    <Svg {...props}>
      <path
        d="M9.6 3.15 12.85 6.4 5.7 13.55H2.45v-3.25L9.6 3.15Z"
        fill={filled ? 'currentColor' : 'none'}
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinejoin="round"
      />
      <path
        d="M8.35 4.4 11.6 7.65"
        stroke={filled ? 'var(--surface)' : 'currentColor'}
        strokeWidth="1.25"
        strokeLinecap="round"
      />
    </Svg>
  )
}

export function TrashIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path
        d="M3.25 4.5h9.5M6.25 4.5V3.4c0-.5.4-.9.9-.9h1.7c.5 0 .9.4.9.9V4.5M5.1 4.5l.55 8.1c.05.55.5.95 1.05.95h2.6c.55 0 1-.4 1.05-.95l.55-8.1"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  )
}

export function SealCheckIcon({
  checked = false,
  ...props
}: IconProps & { checked?: boolean }) {
  return (
    <Svg {...props}>
      <path
        d="M15.00 8.00L14.70 8.66L13.98 9.19L13.23 9.59L12.80 9.99L12.82 10.58L13.07 11.39L13.21 12.27L12.95 12.95L12.27 13.21L11.39 13.07L10.58 12.82L9.99 12.80L9.59 13.23L9.19 13.98L8.66 14.70L8.00 15.00L7.34 14.70L6.81 13.98L6.41 13.23L6.01 12.80L5.42 12.82L4.61 13.07L3.73 13.21L3.05 12.95L2.79 12.27L2.93 11.39L3.18 10.58L3.20 9.99L2.77 9.59L2.02 9.19L1.30 8.66L1.00 8.00L1.30 7.34L2.02 6.81L2.77 6.41L3.20 6.01L3.18 5.42L2.93 4.61L2.79 3.73L3.05 3.05L3.73 2.79L4.61 2.93L5.42 3.18L6.01 3.20L6.41 2.77L6.81 2.02L7.34 1.30L8.00 1.00L8.66 1.30L9.19 2.02L9.59 2.77L9.99 3.20L10.58 3.18L11.39 2.93L12.27 2.79L12.95 3.05L13.21 3.73L13.07 4.61L12.82 5.42L12.80 6.01L13.23 6.41L13.98 6.81L14.70 7.34Z"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinejoin="round"
        fill={checked ? 'currentColor' : 'none'}
      />
      {checked ? (
        <path
          d="M5.4 8.15 7.25 10 10.7 6.2"
          stroke="var(--surface)"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : null}
    </Svg>
  )
}

export function CheckIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path
        d="M3.5 8.25 6.6 11.25 12.5 4.75"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  )
}

/** Sparkle: hand this comment to an agent. */
export function AgentIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path
        d="M7.25 2.5 8.4 6.1 12 7.25 8.4 8.4 7.25 12 6.1 8.4 2.5 7.25 6.1 6.1Z"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M11.9 10.1 12.4 11.6 13.9 12.1 12.4 12.6 11.9 14.1 11.4 12.6 9.9 12.1 11.4 11.6Z"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  )
}

export function ClockIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="8" cy="8" r="5.25" stroke="currentColor" strokeWidth="1.5" fill="none" />
      <path
        d="M8 5v3.2l2.1 1.2"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  )
}

export function PauseIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path
        d="M5.5 4.5v7M10.5 4.5v7"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </Svg>
  )
}

export function SpinnerIcon(props: IconProps) {
  return (
    <Svg {...props} className={`icon-spinner${props.className ? ` ${props.className}` : ''}`}>
      <circle
        cx="8"
        cy="8"
        r="5.25"
        stroke="currentColor"
        strokeWidth="1.5"
        fill="none"
        strokeDasharray="20 12"
      />
    </Svg>
  )
}

/** Undo: from bottom-left → right → up → arrowhead pointing left. */
export function UndoIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path
        d="M3.75 11.25h5.5a3.75 3.75 0 0 0 0-7.5H5.35"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M7.2 2.35 4.5 3.75 7.2 5.15"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  )
}

export function RefreshIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path
        d="M2 8a6 6 0 0 1 6-6 6.5 6.5 0 0 1 4.5 1.8L14 5.3M14 2v3.3h-3.3M14 8a6 6 0 0 1-6 6 6.5 6.5 0 0 1-4.5-1.8L2 10.7M5.3 10.7H2V14"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  )
}

export function SlidersIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path
        d="M2 4.5h6M11.5 4.5H14M2 11.5h2.5M8 11.5h6"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
      />
      <circle cx="9.75" cy="4.5" r="1.75" stroke="currentColor" strokeWidth="1.25" />
      <circle cx="6.25" cy="11.5" r="1.75" stroke="currentColor" strokeWidth="1.25" />
    </Svg>
  )
}
