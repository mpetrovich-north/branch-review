import { classifyFile, compareFilesByName } from './fileTypes.js'
import type { DiffFile } from './types.js'

export type LayerRule = {
  name: string
  match: string[]
}

export type LayerConfig = {
  layers: LayerRule[]
  /** What happens to files no layer matches: one `Other` section, or one section per top-level directory. */
  remainder: 'other' | 'top-level-dir'
}

export type LayerGroup = {
  name: string
  files: DiffFile[]
}

export const GENERATED_LAYER = 'Generated'
const OTHER_LAYER = 'Other'
const ROOT_LAYER = 'Root'

export const DEFAULT_LAYER_CONFIG: LayerConfig = {
  layers: [
    {
      name: 'Infrastructure',
      match: ['**/terraform/**', '.github/**', '**/Dockerfile*', '**/*.tf'],
    },
    { name: 'Docs', match: ['**/*.md', 'docs/**'] },
  ],
  remainder: 'top-level-dir',
}

/**
 * Turns the parsed contents of `.branch-review/layers.json` into a layer config.
 * Missing config gives the default. Invalid config logs a warning and gives the default.
 */
export function resolveLayerConfig(raw: unknown): LayerConfig {
  if (raw === null || raw === undefined) return DEFAULT_LAYER_CONFIG
  const config = parseLayerConfig(raw)
  if (config) return config
  console.warn(
    'branch-review: ignoring .branch-review/layers.json. Expected { "layers": [{ "name": string, "match": string[] }] }. Using the default layers.',
  )
  return DEFAULT_LAYER_CONFIG
}

/**
 * Groups files into the non-empty layer sections. Sections follow the config order,
 * then the remainder sections, then Generated. Files are sorted by file name inside a section.
 */
export function groupFilesByLayer(files: DiffFile[], config: LayerConfig): LayerGroup[] {
  const configuredNames = [...new Set(config.layers.map((rule) => rule.name))]
  const groups = new Map<string, DiffFile[]>(configuredNames.map((name) => [name, []]))
  const remainderNames = new Set<string>()

  for (const file of files) {
    const name = findLayerName(file.path, config)
    if (!groups.has(name)) {
      groups.set(name, [])
      if (!configuredNames.includes(name) && name !== GENERATED_LAYER) remainderNames.add(name)
    }
    groups.get(name)!.push(file)
  }

  const sortedRemainderNames = [...remainderNames].sort(compareRemainderNames)
  const orderedNames = [...configuredNames, ...sortedRemainderNames, GENERATED_LAYER]
  const uniqueNames = [...new Set(orderedNames)]
  const sections = uniqueNames.map((name) => ({ name, files: groups.get(name) ?? [] }))
  const nonEmptySections = sections.filter((section) => section.files.length > 0)
  for (const section of nonEmptySections) section.files.sort(compareFilesByName)
  return nonEmptySections
}

/**
 * Finds the layer for a path. Generated files go to Generated, then the first rule that
 * matches wins, then the remainder rule applies.
 */
export function findLayerName(path: string, config: LayerConfig): string {
  if (classifyFile(path) === 'generated') return GENERATED_LAYER
  const rule = config.layers.find((candidate) => matchesAnyGlob(path, candidate.match))
  if (rule) return rule.name
  if (config.remainder === 'top-level-dir') return findTopLevelDirName(path)
  return OTHER_LAYER
}

/**
 * Checks a path against ordered globs. Supports `**`, `*`, `?` and `{a,b}`.
 */
export function matchesAnyGlob(path: string, globs: string[]): boolean {
  return globs.some((glob) => globToRegExp(glob).test(path))
}

function parseLayerConfig(raw: unknown): LayerConfig | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const layers = (raw as { layers?: unknown }).layers
  if (!Array.isArray(layers)) return null
  const rules: LayerRule[] = []
  for (const layer of layers) {
    const rule = parseLayerRule(layer)
    if (!rule) return null
    rules.push(rule)
  }
  const config: LayerConfig = { layers: rules, remainder: 'other' }
  return config
}

function parseLayerRule(raw: unknown): LayerRule | null {
  if (typeof raw !== 'object' || raw === null) return null
  const { name, match } = raw as { name?: unknown; match?: unknown }
  if (typeof name !== 'string' || name.trim() === '') return null
  if (!Array.isArray(match)) return null
  if (!match.every((glob) => typeof glob === 'string')) return null
  const rule: LayerRule = { name, match: match as string[] }
  return rule
}

function findTopLevelDirName(path: string): string {
  const slashIndex = path.indexOf('/')
  if (slashIndex === -1) return ROOT_LAYER
  const topLevelDirName = `${path.slice(0, slashIndex)}/`
  return topLevelDirName
}

function compareRemainderNames(a: string, b: string): number {
  if (a === ROOT_LAYER) return -1
  if (b === ROOT_LAYER) return 1
  if (a === OTHER_LAYER) return 1
  if (b === OTHER_LAYER) return -1
  return a.localeCompare(b)
}

const globCache = new Map<string, RegExp>()

function globToRegExp(glob: string): RegExp {
  const cached = globCache.get(glob)
  if (cached) return cached
  const regExp = new RegExp(`^${translateGlob(glob)}$`)
  globCache.set(glob, regExp)
  return regExp
}

function translateGlob(glob: string): string {
  let source = ''
  let braceDepth = 0
  let index = 0
  while (index < glob.length) {
    const char = glob[index]!
    if (glob.startsWith('**/', index)) {
      source += '(?:.*/)?'
      index += 3
    } else if (glob.startsWith('**', index)) {
      source += '.*'
      index += 2
    } else if (char === '*') {
      source += '[^/]*'
      index += 1
    } else if (char === '?') {
      source += '[^/]'
      index += 1
    } else if (char === '{') {
      braceDepth += 1
      source += '(?:'
      index += 1
    } else if (char === '}' && braceDepth > 0) {
      braceDepth -= 1
      source += ')'
      index += 1
    } else if (char === ',' && braceDepth > 0) {
      source += '|'
      index += 1
    } else {
      source += char.replace(/[.+^$()|[\]\\{}]/g, '\\$&')
      index += 1
    }
  }
  source += ')'.repeat(braceDepth)
  return source
}
