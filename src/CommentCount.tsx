import type { MouseEvent } from "react";
import { CommentBubbleIcon } from "./icons";

export function CommentCount({
  count,
  title,
  className,
  reserveSpace = false,
  resolved = false,
  hasUnread = false,
  onClick,
}: {
  count: number;
  title?: string;
  className?: string;
  reserveSpace?: boolean;
  resolved?: boolean;
  hasUnread?: boolean;
  onClick?: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const isEmpty = count === 0;
  if (isEmpty && !reserveSpace) return null;

  const showUnread = hasUnread && !resolved && !isEmpty;
  const label = title ?? `${count} comment${count === 1 ? "" : "s"}`;
  const classes = [
    "comment-count",
    isEmpty ? "is-empty" : "",
    resolved ? "is-resolved" : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");

  const icon = (
    <span className="comment-count-icon">
      <CommentBubbleIcon solid />
      {showUnread ? <span className="comment-count-unread-dot" aria-hidden="true" /> : null}
    </span>
  );

  if (onClick && !isEmpty) {
    const ariaLabel =
      count === 1 ? "Jump to the comment" : `Jump to first of ${count} comments`;
    const buttonTitle = title ?? `${label}. Click to jump to the first comment`;
    return (
      <button
        type="button"
        className={`${classes} comment-count-button`}
        aria-label={ariaLabel}
        title={buttonTitle}
        onClick={(event) => {
          event.stopPropagation();
          event.preventDefault();
          onClick(event);
        }}
      >
        <span className="comment-count-number">{count}</span>
        {icon}
      </button>
    );
  }

  return (
    <span
      className={classes}
      role={isEmpty ? undefined : "img"}
      aria-label={isEmpty ? undefined : label}
      aria-hidden={isEmpty ? true : undefined}
      title={isEmpty ? undefined : label}
    >
      <span className="comment-count-number">{count}</span>
      {icon}
    </span>
  );
}
