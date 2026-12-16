/**
 * Decides whether a file section runs the one-shot jump to a comment. Only a request number
 * the section has not handled yet may jump, so re-renders with new comment arrays never repeat it.
 */
export function shouldFocusComment(
  request: number,
  handledRequest: number,
  focusCommentId: string | null,
  fileCommentIds: string[],
): boolean {
  if (request === handledRequest) return false
  if (!focusCommentId) return false
  const isInFile = fileCommentIds.includes(focusCommentId)
  return isInFile
}
