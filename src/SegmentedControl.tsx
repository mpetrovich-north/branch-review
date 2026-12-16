export type SegmentedOption<T extends string> = {
  value: T
  label: string
  title: string
  ariaLabel?: string
}

export function SegmentedControl<T extends string>({
  value,
  options,
  label,
  onChange,
}: {
  value: T
  options: SegmentedOption<T>[]
  label: string
  onChange: (value: T) => void
}) {
  return (
    <div className="segmented-control" role="radiogroup" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={value === option.value}
          aria-label={option.ariaLabel ?? option.title}
          title={option.title}
          className={value === option.value ? 'active' : undefined}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}
