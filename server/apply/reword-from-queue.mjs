#!/usr/bin/env node
/**
 * GIT_EDITOR helper during interactive rebase: pops the next commit message
 * (JSON-stringified line) from a queue file and writes it to the message path.
 */
import fs from 'node:fs'

const messagePath = process.argv[2]
const queuePath = process.argv[3]
if (!messagePath || !queuePath) {
  process.exit(1)
}

const raw = fs.readFileSync(queuePath, 'utf8')
const lines = raw.split('\n').filter((line) => line.length > 0)
if (lines.length === 0) {
  process.exit(1)
}

const nextLine = lines[0]
const remainder = lines.slice(1)
fs.writeFileSync(queuePath, remainder.length > 0 ? `${remainder.join('\n')}\n` : '')
fs.writeFileSync(messagePath, JSON.parse(nextLine))