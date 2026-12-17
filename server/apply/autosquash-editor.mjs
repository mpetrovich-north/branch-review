import fs from 'node:fs'
import path from 'node:path'

const todo = process.argv[2]
const dir = process.env.BRANCH_REVIEW_REBASE
const plan = JSON.parse(fs.readFileSync(path.join(dir, 'plan.json'), 'utf8'))
const lines = fs.readFileSync(todo, 'utf8').split('\n')
const steps = []
for (const line of lines) {
  if (!line || line.startsWith('#')) continue
  const [verb, short] = line.split(' ')
  const matches = plan.filter(({ sha }) => sha.startsWith(short))
  if (!['pick', 'fixup'].includes(verb) || matches.length !== 1) {
    throw new Error(`Unsupported rebase instruction: ${line}`)
  }
  steps.push({ ...matches[0], verb })
}
if (new Set(steps.map(({ sha }) => sha)).size !== plan.length || steps.length !== plan.length) {
  throw new Error('The rebase does not cover the reviewed commits.')
}

// Replace only guided fixups with their verified detached pieces.
for (const { sha, pieces } of plan) {
  if (!pieces) continue
  const index = steps.findIndex((step) => step.sha === sha)
  steps.splice(index, 1, ...pieces)
}

// Git matches subjects, not Review-Target trailers.
const last = new Map()
for (const { sha, target } of plan.flatMap((entry) => entry.pieces ?? [entry])) {
  if (!target) continue
  const previous = last.get(target) ?? target
  const index = steps.findIndex((step) => step.sha === sha)
  const step = steps[index]
  if (steps[index - 1]?.sha !== previous || step.verb !== 'fixup') {
    steps.splice(index, 1)
    const anchor = steps.findIndex((entry) => entry.sha === previous)
    steps.splice(anchor + 1, 0, { ...step, verb: 'fixup' })
  }
  last.set(target, sha)
}

const edits = new Map()
for (const { sha, message } of plan) {
  if (message === undefined) continue
  fs.writeFileSync(path.join(dir, sha), message)
  edits.set(last.get(sha) ?? sha, sha)
}
const result = []
let current
for (const { sha, target, verb } of steps) {
  if (verb === 'pick') current = sha
  if (target ? target !== current : verb !== 'pick') throw new Error(`Invalid target for ${sha}`)
  result.push(`${verb} ${sha}`)
  const edit = edits.get(sha)
  if (edit) result.push(`exec git commit --amend --allow-empty -F "$BRANCH_REVIEW_REBASE/${edit}"`)
}
fs.writeFileSync(todo, `${result.join('\n')}\n`)
