import { CommentBubbleIcon } from "./icons";

export function CommentCount({
  count,
  title,
  className,
  reserveSpace = false,
}: {
  count: number;
  title?: string;
  className?: string;
  reserveSpace?: boolean;
}) {
  const isEmpty = count === 0;
  if (isEmpty && !reserveSpace) return null;

  const label = title ?? `${count} comment${count === 1 ? "" : "s"}`;
  const classes = ["comment-count", isEmpty ? "is-empty" : "", className ?? ""]
    .filter(Boolean)
    .join(" ");
  return (
    <span
      className={classes}
      role={isEmpty ? undefined : "img"}
      aria-label={isEmpty ? undefined : label}
      aria-hidden={isEmpty ? true : undefined}
      title={isEmpty ? undefined : label}
    >
      <span className="comment-count-number">{count}</span>
      <CommentBubbleIcon solid />
    </span>
  );
}
