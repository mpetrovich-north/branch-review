import { formatDoctor, formatInit, initRepo, runDoctor } from './setup.js'

const USAGE = `branch-review

Usage:
  branch-review [path]            Start the review UI (scans path, default: current folder)
  branch-review doctor [repo]     Check Node, git, agent CLIs and the repo wiring
  branch-review init [repo]       Set up Cursor and Claude Code for a repo
                                  --force replaces files that already exist and differ
`

function repoArgument(args: string[]): string {
  const value = args.find((arg) => !arg.startsWith('-'))
  return value ?? process.env.BRANCH_REVIEW_CWD ?? process.cwd()
}

async function main(): Promise<number> {
  const [command, ...args] = process.argv.slice(2)

  if (command === 'doctor') {
    const report = await runDoctor(repoArgument(args))
    process.stdout.write(formatDoctor(report))
    return report.healthy ? 0 : 1
  }

  if (command === 'init') {
    try {
      const report = await initRepo(repoArgument(args), { force: args.includes('--force') })
      process.stdout.write(formatInit(report))
      return report.needsAttention ? 1 : 0
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      process.stderr.write(`Could not set up this folder: ${message}\n`)
      process.stderr.write('Run init from inside a git repository, or pass its path.\n')
      return 1
    }
  }

  process.stdout.write(USAGE)
  return command === 'help' || command === '--help' || command === '-h' ? 0 : 1
}

main().then(
  (code) => process.exit(code),
  (error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exit(1)
  },
)
