// Stand-in for the agent that Apply review fixes runs. It is driven by FAKE_SCENARIO
// so tests never depend on a real agent CLI. It runs inside the scratch worktree.
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'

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
} else if (scenario === 'dirty') {
  writeFileSync('calc.js', 'changed and not committed\n')
  report({ comments: allComments('applied', 'Edited.'), commits: [] })
} else if (scenario === 'no-report') {
  console.log('All done.')
} else {
  console.error(`Unknown FAKE_SCENARIO: ${scenario}`)
  process.exit(2)
}
