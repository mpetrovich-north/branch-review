import type { ApplyDriver } from './types.js'

const SHORT_AGENT_LABELS: Record<ApplyDriver, string> = {
  cursor: 'Cursor',
  claude: 'Claude',
}

/** Short name for an agent in the picker and in messages. */
export function shortAgentLabel(driver: ApplyDriver): string {
  return SHORT_AGENT_LABELS[driver]
}

const MISSING_AGENT_MESSAGES: Record<ApplyDriver, string> = {
  cursor:
    'Cursor is not installed. Install the Cursor CLI with `curl https://cursor.com/install -fsS | bash`, then run `agent login` in your terminal. Make sure the `cursor-agent` command (or `agent`) works in your terminal, then reload this page.',
  claude:
    'Claude is not installed. Install Claude Code with `npm install -g @anthropic-ai/claude-code`, then run `claude` once in your terminal to sign in. Make sure the `claude` command works in your terminal, then reload this page.',
}

/** Plain steps for a user who picked an agent that is not installed. */
export function missingAgentMessage(driver: ApplyDriver): string {
  return MISSING_AGENT_MESSAGES[driver]
}
