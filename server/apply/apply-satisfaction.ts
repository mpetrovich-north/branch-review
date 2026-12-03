import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { Comment } from '../schema.js'

function foldInstruction(comment: Comment): boolean {
  return /\bfold\b/i.test(comment.body)
}

/** True when a line comment that asked to remove text is already satisfied in the tree. */
export async function commentChangeAlreadyApplied(
  repoRoot: string,
  comment: Comment,
): Promise<boolean> {
  // Only line comments carry a line type and a snippet.
  if (comment.kind !== 'line') {
    return false
  }
  if (comment.lineType !== 'removed') {
    return false
  }
  if (!foldInstruction(comment)) {
    return false
  }
  const filePath = path.join(repoRoot, comment.path)
  let content: string
  try {
    content = await readFile(filePath, 'utf8')
  } catch {
    return false
  }
  const snippet = comment.snippet?.trim()
  if (!snippet) {
    return false
  }
  return !content.includes(snippet)
}