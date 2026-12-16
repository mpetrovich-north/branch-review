import type { BaseSuggestion } from './types'

export function findRefreshedBase(
  suggestion: BaseSuggestion | null,
  currentBase: string,
): string | null {
  const suggestedBase = suggestion?.baseBranch.trim()
  if (!suggestedBase || suggestedBase === currentBase) return null
  return suggestedBase
}
