#!/usr/bin/env node
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(__dirname, '..')
const tsx = path.join(root, 'node_modules/tsx/dist/cli.mjs')
const callerCwd = process.cwd()

// `branch-review doctor` and `branch-review init` run a one-off command.
// Anything else is the folder to scan, and starts the server.
const SUBCOMMANDS = new Set(['doctor', 'init', 'help', '--help', '-h'])
const first = process.argv[2]
const isSubcommand = first !== undefined && SUBCOMMANDS.has(first)

const scanRoot = !isSubcommand && first ? path.resolve(first) : undefined
const port = process.env.PORT ?? '8787'

const entry = isSubcommand ? 'server/cli.ts' : 'server/index.ts'
const args = isSubcommand ? process.argv.slice(2) : scanRoot ? [scanRoot] : []

const child = spawn(process.execPath, [tsx, path.join(root, entry), ...args], {
  cwd: root,
  stdio: 'inherit',
  env: {
    ...process.env,
    PORT: port,
    BRANCH_REVIEW_CWD: process.env.BRANCH_REVIEW_CWD ?? callerCwd,
    NODE_ENV: process.env.NODE_ENV ?? 'production',
  },
})

child.on('exit', (code) => process.exit(code ?? 0))
