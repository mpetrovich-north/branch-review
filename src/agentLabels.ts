import type { ApplyDriver } from './types.js'

const SHORT_AGENT_LABELS: Record<ApplyDriver, string> = {
  cursor: 'Cursor',
  claude: 'Claude',
}

/** Short name for an agent in the picker and in messages. */
export function shortAgentLabel(driver: ApplyDriver): string {
  return SHORT_AGENT_LABELS[driver]
}
