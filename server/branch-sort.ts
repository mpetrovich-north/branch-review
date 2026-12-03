/** Sorts branch names so numeric segments order naturally (e.g. …-2 before …-10). */
export function compareBranchNames(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
}

export function sortBranchNames(names: Iterable<string>): string[] {
  return [...names].sort(compareBranchNames)
}