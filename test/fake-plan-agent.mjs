// Stand-in for the agent that Apply comments runs. It is driven by FAKE_SCENARIO
// so tests never depend on a real agent CLI. It runs inside the scratch worktree.
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'

const prompt = process.env.BRANCH_REVIEW_PROMPT ?? ''
const scenario = process.env.FAKE_SCENARIO ?? ''

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8' }).trim()
}

function report(value) {
  console.log(`BRANCH_REVIEW_REPORT_BEGIN\n${JSON.stringify(value)}\nBRANCH_REVIEW_REPORT_END`)
}

const ids = [...prompt.matchAll(/\[comment (\w+)\]/g)].map((match) => match[1])
const oldSha = git('rev-parse', 'HEAD')

function allComments(status, summary, conflictsWith = []) {
  return ids.map((id) => ({
    id,
    status,
    summary,
    conflictsWith: conflictsWith.filter((other) => other !== id),
  }))
}

if (scenario === 'split') {
  git('reset', '--soft', 'HEAD~1')
  git('reset', '--quiet')
  git('add', 'calc.js')
  git('commit', '--quiet', '-m', 'Sum item values')
  const first = git('rev-parse', 'HEAD')
  git('add', 'version.js')
  git('commit', '--quiet', '-m', 'Add version constant')
  const second = git('rev-parse', 'HEAD')
  report({
    comments: allComments('applied', 'Split into two commits.'),
    commits: [{ old: oldSha, new: [first, second] }],
  })
} else if (scenario === 'conflict') {
  writeFileSync('stray.txt', 'work that must be thrown away\n')
  git('add', 'stray.txt')
  git('commit', '--quiet', '-m', 'Stray commit')
  report({
    comments: allComments('conflict', 'These two requests cannot both hold.', ids),
    commits: [],
  })
} else if (scenario === 'answer') {
  report({ comments: allComments('answered', 'Because it adds the values.'), commits: [] })
} else if (scenario === 'already-applied') {
  // Claim applied without rewriting history (comment already satisfied at tip).
  report({
    comments: allComments('applied', 'Already present at the tip.'),
    commits: [],
  })
} else if (scenario === 'append-comment-marker') {
  // Appends a comment marker to calc.js on HEAD (assumes fixup already folded).
  const current = readFileSync('calc.js', 'utf8')
  writeFileSync('calc.js', `${current}// comment-applied\n`, 'utf8')
  git('add', 'calc.js')
  git('commit', '--quiet', '--amend', '--no-edit')
  const nextSha = git('rev-parse', 'HEAD')
  report({
    comments: allComments('applied', 'Appended marker to calc.js.'),
    commits: [{ old: oldSha, new: [nextSha] }],
  })
} else if (scenario === 'edit-first-commit-alpha') {
  // Edits alpha.txt in HEAD~1 while keeping the fixup commit at HEAD.
  const firstSha = git('rev-parse', 'HEAD~1')
  const secondSha = git('rev-parse', 'HEAD')
  const firstSubject = git('show', '-s', '--format=%s', firstSha)
  git('checkout', '--quiet', firstSha)
  const current = readFileSync('alpha.txt', 'utf8')
  writeFileSync('alpha.txt', `${current}comment-fix\n`, 'utf8')
  git('add', 'alpha.txt')
  git('commit', '--quiet', '--amend', '-m', firstSubject)
  const newFirst = git('rev-parse', 'HEAD')
  git('cherry-pick', secondSha)
  const newSecond = git('rev-parse', 'HEAD')
  git('branch', '-f', 'branch-review/plan', newSecond)
  git('checkout', '--quiet', 'branch-review/plan')
  report({
    comments: allComments('applied', 'Updated alpha.txt in first commit.'),
    commits: [
      { old: firstSha, new: [newFirst] },
      { old: secondSha, new: [newSecond] },
    ],
  })
} else if (scenario === 'add-fix-commit') {
  const current = readFileSync('calc.js', 'utf8')
  writeFileSync('calc.js', `${current}// comment-applied\n`, 'utf8')
  git('add', 'calc.js')
  const firstId = ids[0] ?? 'UNKNOWN'
  git('commit', '--quiet', '-m', `fix(review): Apply comment\n\nApplies review comment ${firstId}.`)
  report({
    comments: allComments('applied', 'Added fix commit on top of HEAD.'),
    commits: [],
  })
} else if (scenario === 'dirty') {
  writeFileSync('calc.js', 'changed and not committed\n')
  report({ comments: allComments('applied', 'Edited.'), commits: [] })
} else if (scenario === 'no-report') {
  console.log('All done.')
} else {
  console.error(`Unknown FAKE_SCENARIO: ${scenario}`)
  process.exit(2)
}
