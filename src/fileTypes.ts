import type { DiffFile } from './types'

export type FileType = 'source' | 'tests' | 'generated' | 'configuration' | 'other'

export type FileTypeGroup = {
  type: FileType
  label: string
  files: DiffFile[]
}

const FILE_TYPE_LABELS: [FileType, string][] = [
  ['source', 'Source'],
  ['tests', 'Tests'],
  ['generated', 'Generated'],
  ['configuration', 'Configuration'],
  ['other', 'Other'],
]

const GENERATED_DIRS = new Set(['dist', 'build', '__generated__', '__snapshots__', 'generated'])
const GENERATED_BASENAMES = new Set([
  'package-lock.json',
  'npm-shrinkwrap.json',
  'pnpm-lock.yaml',
  'go.sum',
  'gradle.lockfile',
  '.terraform.lock.hcl',
])
const GENERATED_NAME_PATTERN =
  /(\.lockb?$|\.min\.(js|css)$|\.(js|css)\.map$|\.snap$|[._]generated\.|\.pb\.go$|_pb2(_grpc)?\.pyi?$)/

const TEST_DIRS = new Set(['test', 'tests', '__tests__', 'spec', 'e2e'])
const TEST_NAME_PATTERN = /(\.(test|spec)\.|^test_.+\.py$|_(test|spec)\.[^.]+$|^conftest\.py$)/

const CONFIG_DIR_PREFIXES = ['.github/workflows/', '.circleci/']
const CONFIG_EXTENSIONS = new Set([
  'json',
  'jsonc',
  'json5',
  'yaml',
  'yml',
  'toml',
  'ini',
  'cfg',
  'conf',
  'properties',
  'env',
  'tf',
  'tfvars',
  'hcl',
  'csv',
  'tsv',
  'dockerfile',
])
const CONFIG_BASENAMES = new Set(['makefile', 'jenkinsfile', 'procfile', '.tool-versions'])
const CONFIG_NAME_PATTERN =
  /(^dockerfile(\.|$)|^\.env|\.config\.|^\.[\w-]*(ignore|rc|attributes|modules|config|version)(\.\w+)?$)/

const SOURCE_EXTENSIONS = new Set([
  'ts',
  'tsx',
  'mts',
  'cts',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'py',
  'pyi',
  'go',
  'rs',
  'java',
  'kt',
  'kts',
  'scala',
  'rb',
  'php',
  'cs',
  'swift',
  'c',
  'h',
  'cc',
  'cpp',
  'hpp',
  'dart',
  'lua',
  'ex',
  'exs',
  'hs',
  'svelte',
  'vue',
  'astro',
  'css',
  'scss',
  'sass',
  'less',
  'html',
  'htm',
  'sql',
  'graphql',
  'gql',
  'proto',
  'sh',
  'bash',
  'zsh',
  'fish',
  'ps1',
])

/**
 * Classifies a file path. Precedence: generated, tests, configuration, source, other.
 */
export function classifyFile(path: string): FileType {
  const segments = path.toLowerCase().split('/').filter(Boolean)
  const name = segments.pop() ?? ''
  const extension = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : ''

  if (isGenerated(segments, name)) return 'generated'
  if (isTest(segments, name)) return 'tests'
  if (isConfiguration(segments, name, extension)) return 'configuration'
  if (SOURCE_EXTENSIONS.has(extension)) return 'source'
  return 'other'
}

/**
 * Groups files into the non-empty type sections, keeping diff order inside each section.
 */
export function groupFilesByType(files: DiffFile[]): FileTypeGroup[] {
  const groups = FILE_TYPE_LABELS.map(([type, label]) => ({ type, label, files: [] as DiffFile[] }))
  for (const file of files) {
    const type = classifyFile(file.path)
    groups.find((group) => group.type === type)!.files.push(file)
  }
  const nonEmptyGroups = groups.filter((group) => group.files.length > 0)
  return nonEmptyGroups
}

function isGenerated(dirs: string[], name: string): boolean {
  if (dirs.some((dir) => GENERATED_DIRS.has(dir))) return true
  if (GENERATED_BASENAMES.has(name)) return true
  return GENERATED_NAME_PATTERN.test(name)
}

function isTest(dirs: string[], name: string): boolean {
  if (dirs.some((dir) => TEST_DIRS.has(dir))) return true
  return TEST_NAME_PATTERN.test(name)
}

function isConfiguration(dirs: string[], name: string, extension: string): boolean {
  const dirPath = `${dirs.join('/')}/`
  if (CONFIG_DIR_PREFIXES.some((prefix) => dirPath.startsWith(prefix))) return true
  if (CONFIG_BASENAMES.has(name)) return true
  if (CONFIG_EXTENSIONS.has(extension)) return true
  return CONFIG_NAME_PATTERN.test(name)
}
