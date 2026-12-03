import { getRepoRoot } from '../git.js'
import { listCommitsNotInBase } from '../git.js'
import { isConfigReady, mutateComments, readComments, readConfig } from '../review-store.js'
import { reanchorLineCommentsOnCommits } from './reanchor-line-comments.js'

export type ReanchorCommentsResult = { updated: number }

/** Re-anchors line comments after a fold or other history rewrite. */
export async function reanchorReviewLineComments(repoPath: string): Promise<ReanchorCommentsResult> {
  const config = await readConfig(repoPath)
  if (!isConfigReady(config)) {
    throw Object.assign(new Error('Select a review branch and base branch first.'), { status: 400 })
  }

  const reviewBranch = config.reviewBranch!
  const baseBranch = config.baseBranch
  const root = await getRepoRoot(repoPath)

  const [commits, file] = await Promise.all([
    listCommitsNotInBase(root, baseBranch, reviewBranch),
    readComments(repoPath, reviewBranch, baseBranch),
  ])

  const commitShas = new Set(commits.map((commit) => commit.sha))
  for (const comment of file.comments) {
    if (comment.kind === 'line') {
      commitShas.add(comment.commitSha)
    }
  }

  const patches = await reanchorLineCommentsOnCommits(root, commitShas, file.comments)
  if (patches.size === 0) {
    return { updated: 0 }
  }

  await mutateComments(repoPath, reviewBranch, baseBranch, (next) => {
    next.comments = next.comments.map((comment) => patches.get(comment.id) ?? comment)
  })

  return { updated: patches.size }
}