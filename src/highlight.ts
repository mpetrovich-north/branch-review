import { useEffect, useMemo, useState } from 'react'
import {
  bundledLanguagesInfo,
  createHighlighter,
  type BundledLanguage,
  type Highlighter,
  type ThemedToken,
} from 'shiki'
import { fetchCommitFileSource, getActiveRepoPath } from './api'
import type { DiffFile } from './types'

const LIGHT_THEME = 'github-light'
const DARK_THEME = 'github-dark'

export type LineTokens = ThemedToken[] | null

let highlighterPromise: Promise<Highlighter> | null = null

function getHighlighter(): Promise<Highlighter> {
  if (!highlighterPromise) {
    highlighterPromise = createHighlighter({
      themes: [LIGHT_THEME, DARK_THEME],
      langs: [],
    })
  }
  return highlighterPromise
}

/** Warm the WASM engine early so the first diff paint is faster. */
export function prefetchHighlighter(): void {
  void getHighlighter()
}

const langByAlias: Map<string, string> = (() => {
  const map = new Map<string, string>()
  for (const info of bundledLanguagesInfo) {
    map.set(info.id, info.id)
    for (const alias of info.aliases ?? []) {
      map.set(alias, info.id)
    }
  }
  // Extensions Shiki does not list as aliases
  map.set('svg', 'xml')
  map.set('htm', 'html')
  map.set('mjs', 'javascript')
  map.set('cjs', 'javascript')
  map.set('mts', 'typescript')
  map.set('cts', 'typescript')
  map.set('pyi', 'python')
  map.set('pyx', 'python')
  map.set('gql', 'graphql')
  map.set('tf', 'terraform')
  map.set('tfvars', 'terraform')
  map.set('hbs', 'handlebars')
  map.set('njk', 'jinja')
  return map
})()

const SPECIAL_NAMES: Record<string, string> = {
  dockerfile: 'docker',
  makefile: 'make',
  gemfile: 'ruby',
  rakefile: 'ruby',
  brewfile: 'ruby',
  podfile: 'ruby',
  '.env': 'dotenv',
  '.env.local': 'dotenv',
  '.env.development': 'dotenv',
  '.env.production': 'dotenv',
  '.env.test': 'dotenv',
  'cmakelists.txt': 'cmake',
}

export function languageForPath(path: string): string | undefined {
  const base = path.split(/[/\\]/).pop() ?? path
  const lower = base.toLowerCase()

  if (SPECIAL_NAMES[lower]) return SPECIAL_NAMES[lower]
  if (lower.startsWith('.env.')) return 'dotenv'
  if (lower.startsWith('dockerfile')) return 'docker'

  const dot = lower.indexOf('.')
  if (dot < 0) return langByAlias.get(lower)

  // Longest compound suffix first: foo.svelte.ts → svelte.ts → ts
  const afterFirst = lower.slice(dot + 1)
  const parts = afterFirst.split('.')
  for (let i = 0; i < parts.length; i++) {
    const ext = parts.slice(i).join('.')
    const lang = langByAlias.get(ext)
    if (lang) return lang
  }
  return undefined
}

async function ensureLanguage(lang: string): Promise<boolean> {
  const highlighter = await getHighlighter()
  if (highlighter.getLoadedLanguages().includes(lang)) return true
  try {
    await highlighter.loadLanguage(lang as BundledLanguage)
    return true
  } catch {
    return false
  }
}

function tokenize(code: string, lang: string, highlighter: Highlighter): ThemedToken[][] {
  return highlighter.codeToTokens(code, {
    lang: lang as BundledLanguage,
    themes: {
      light: LIGHT_THEME,
      dark: DARK_THEME,
    },
    defaultColor: 'light-dark()',
  }).tokens
}

/**
 * Highlight one hunk (lines between @@ delimiters). Token state must not cross
 * hunk boundaries — the skipped file context between hunks is not in the diff.
 */
function highlightHunk(
  lines: DiffFile['lines'],
  start: number,
  end: number,
  lang: string,
  highlighter: Highlighter,
  out: LineTokens[],
): void {
  const oldParts: string[] = []
  const newParts: string[] = []
  const oldMap: (number | null)[] = []
  const newMap: (number | null)[] = []

  for (let i = start; i < end; i++) {
    const line = lines[i]!
    if (line.type === 'added') {
      oldMap.push(null)
      newMap.push(newParts.length)
      newParts.push(line.content)
    } else if (line.type === 'removed') {
      oldMap.push(oldParts.length)
      newMap.push(null)
      oldParts.push(line.content)
    } else {
      oldMap.push(oldParts.length)
      newMap.push(newParts.length)
      oldParts.push(line.content)
      newParts.push(line.content)
    }
  }

  const oldTokens =
    oldParts.length === 0 ? [] : tokenize(oldParts.join('\n'), lang, highlighter)
  const newTokens =
    newParts.length === 0 ? [] : tokenize(newParts.join('\n'), lang, highlighter)

  for (let i = 0; i < end - start; i++) {
    const line = lines[start + i]!
    const displayIndex = start + i
    if (line.type === 'removed') {
      const idx = oldMap[i]
      out[displayIndex] = idx === null ? null : (oldTokens[idx] ?? [])
    } else {
      const idx = newMap[i]
      out[displayIndex] = idx === null ? null : (newTokens[idx] ?? [])
    }
  }
}

const sourceCache = new Map<string, Promise<string | null>>()

function sourceKey(sha: string, path: string, side: 'old' | 'new'): string {
  return `${getActiveRepoPath() ?? ''}\0${sha}\0${side}\0${path}`
}

/** Whole-file text on one side of a commit; null when absent or unreadable. */
export function loadSource(sha: string, path: string, side: 'old' | 'new'): Promise<string | null> {
  const key = sourceKey(sha, path, side)
  let cached = sourceCache.get(key)
  if (!cached) {
    cached = fetchCommitFileSource(sha, path, side).catch(() => {
      sourceCache.delete(key)
      return null
    })
    sourceCache.set(key, cached)
  }
  return cached
}

function tokensMatchContent(tokens: ThemedToken[] | undefined, content: string): boolean {
  if (!tokens) return false
  const text = tokens.map((token) => token.content).join('')
  return text === content.replace(/\r$/, '')
}

/** Syntax tokens for each line of one side of a file, indexed by line number - 1. */
type SideTokens = ThemedToken[][]

/** Tokens for the whole file on each side of a commit. */
type FileTokens = { oldTokens: SideTokens; newTokens: SideTokens }

const sideTokensCache = new Map<string, SideTokens>()

/** Tokenizes one side of a file once, so a changed diff does not tokenize it again. */
function tokenizeSide(
  sha: string,
  path: string,
  side: 'old' | 'new',
  source: string,
  lang: string,
  highlighter: Highlighter,
): SideTokens {
  const key = `${sourceKey(sha, path, side)}\0${lang}`
  let cached = sideTokensCache.get(key)
  if (!cached) {
    cached = tokenize(source, lang, highlighter)
    sideTokensCache.set(key, cached)
  }
  return cached
}

/**
 * Tokenizes the whole file on each side as grammar context, so a hunk that
 * starts inside a docstring or block comment still tokenizes correctly.
 * Returns null when a source is missing.
 */
async function loadFileTokens(
  path: string,
  oldPath: string | null,
  sha: string,
  lang: string,
  highlighter: Highlighter,
  needsOld: boolean,
  needsNew: boolean,
): Promise<FileTokens | null> {
  const oldSourcePath = oldPath ?? path
  const [oldSource, newSource] = await Promise.all([
    needsOld ? loadSource(sha, oldSourcePath, 'old') : null,
    needsNew ? loadSource(sha, path, 'new') : null,
  ])
  if ((needsOld && oldSource === null) || (needsNew && newSource === null)) return null
  return {
    oldTokens:
      oldSource === null ? [] : tokenizeSide(sha, oldSourcePath, 'old', oldSource, lang, highlighter),
    newTokens:
      newSource === null ? [] : tokenizeSide(sha, path, 'new', newSource, lang, highlighter),
  }
}

/**
 * Looks up the tokens of each diff row in the whole-file tokens. Returns null
 * when a tokenized line does not match its diff row; the caller then falls
 * back to per-hunk highlighting.
 */
function tokensFromFileTokens(lines: DiffFile['lines'], fileTokens: FileTokens): LineTokens[] | null {
  const out: LineTokens[] = []
  for (const line of lines) {
    if (line.type === 'meta') {
      out.push(null)
      continue
    }
    const lineNumber = line.type === 'removed' ? line.oldLine : line.newLine
    const sideTokens = line.type === 'removed' ? fileTokens.oldTokens : fileTokens.newTokens
    const tokens = lineNumber === null ? undefined : sideTokens[lineNumber - 1]
    if (!tokensMatchContent(tokens, line.content)) return null
    out.push(tokens ?? null)
  }
  return out
}

/** Highlight each @@ hunk on its own; grammar state does not cross omitted context. */
function highlightPerHunk(
  file: DiffFile,
  lang: string,
  highlighter: Highlighter,
): LineTokens[] | null {
  const out: LineTokens[] = file.lines.map(() => null)

  try {
    let hunkStart = -1
    for (let i = 0; i <= file.lines.length; i++) {
      const line = file.lines[i]
      const isBoundary = i === file.lines.length || line?.type === 'meta'
      if (isBoundary) {
        if (hunkStart >= 0 && hunkStart < i) {
          highlightHunk(file.lines, hunkStart, i, lang, highlighter, out)
        }
        hunkStart = -1
        continue
      }
      if (hunkStart < 0) hunkStart = i
    }
  } catch {
    return null
  }

  return out
}

/** What a diff file needs to be highlighted, once the language and sources are loaded. */
type Highlighting = {
  path: string
  sha: string
  lang: string
  highlighter: Highlighter
  /** Null when a source is missing; rows are then tokenized hunk by hunk. */
  fileTokens: FileTokens | null
}

/** Loads the language, the highlighter, and the whole-file tokens for one diff file. */
async function prepareHighlighting(
  path: string,
  oldPath: string | null,
  sha: string,
  needsOld: boolean,
  needsNew: boolean,
): Promise<Highlighting | null> {
  const lang = languageForPath(path)
  if (!lang) return null
  if (!(await ensureLanguage(lang))) return null

  const highlighter = await getHighlighter()
  let fileTokens: FileTokens | null = null
  try {
    fileTokens = await loadFileTokens(path, oldPath, sha, lang, highlighter, needsOld, needsNew)
  } catch {
    /* fall back to per-hunk highlighting */
  }
  return { path, sha, lang, highlighter, fileTokens }
}

/**
 * Tokens for each row of a diff file. Prefers the whole-file tokens, so the
 * visible context window does not change the grammar state; falls back to
 * per-hunk tokenizing when they do not match the rows.
 */
function tokensForLines(file: DiffFile, highlighting: Highlighting): LineTokens[] | null {
  if (highlighting.fileTokens) {
    const full = tokensFromFileTokens(file.lines, highlighting.fileTokens)
    if (full) return full
  }
  return highlightPerHunk(file, highlighting.lang, highlighting.highlighter)
}

/**
 * Highlights one diff file; null while loading or when the path has no
 * language (the caller shows plain text). The tokens for the whole file load
 * once. A change to the rows, such as revealing more context, is then
 * highlighted in the same render, so revealed rows do not flash unstyled.
 */
export function useHighlightedDiff(file: DiffFile, sha: string): LineTokens[] | null {
  const { path, oldPath, lines } = file
  const needsOld = lines.some((line) => line.type === 'removed')
  const needsNew = lines.some((line) => line.type !== 'removed' && line.type !== 'meta')
  const [highlighting, setHighlighting] = useState<Highlighting | null>(null)

  useEffect(() => {
    let cancelled = false
    void prepareHighlighting(path, oldPath, sha, needsOld, needsNew).then((result) => {
      if (!cancelled) setHighlighting(result)
    })
    return () => {
      cancelled = true
    }
  }, [path, oldPath, sha, needsOld, needsNew])

  return useMemo(() => {
    if (!highlighting || highlighting.path !== path || highlighting.sha !== sha) return null
    try {
      return tokensForLines(file, highlighting)
    } catch {
      return null
    }
  }, [highlighting, path, sha, file])
}
