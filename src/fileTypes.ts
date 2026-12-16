import type { DiffFile } from './types'

export type FileType =
  | 'source'
  | 'tests'
  | 'generated'
  | 'configuration'
  | 'docs'
  | 'infrastructure'
  | 'styles'
  | 'assets'
  | 'migrations'
  | 'other'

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
  ['docs', 'Docs'],
  ['infrastructure', 'Infrastructure'],
  ['styles', 'Styles'],
  ['assets', 'Assets'],
  ['migrations', 'Migrations and data'],
  ['other', 'Other'],
]

const PATH_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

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

const MIGRATION_DIRS = new Set(['migrations'])
const MIGRATION_NAME_PATTERN =
  /(^migrations\.|api_permissions_mapping\.csv$|table_schema\.json$|\.postman_collection\.json$|^(swagger|openapi)[^/]*\.(ya?ml|json)$)/

const INFRASTRUCTURE_DIRS = new Set(['terraform', 'helm', 'cloudformation'])
const INFRASTRUCTURE_EXTENSIONS = new Set(['tf', 'tfvars', 'hcl', 'dockerfile'])
const INFRASTRUCTURE_NAME_PATTERN = /^(dockerfile|docker-compose)(\.|$)/

const STYLE_EXTENSIONS = new Set(['css', 'scss', 'sass', 'less'])
const STYLE_TOKEN_DIRS = new Set(['styles', 'design'])

const ASSET_DIRS = new Set(['static', 'public', 'assets'])
const ASSET_EXTENSIONS = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'svg',
  'ico',
  'avif',
  'woff',
  'woff2',
  'ttf',
  'otf',
  'eot',
  'zip',
  'pdf',
  'mp3',
  'mp4',
  'mov',
  'webm',
  'wav',
  'ogg',
  'm4a',
])

const DOC_DIRS = new Set(['docs', '.north-os', '.agent-os', '.planning', '.agents', '.claude'])
const DOC_EXTENSIONS = new Set(['md', 'mdx', 'mmd', 'rst', 'txt'])

const CONFIG_DIR_PREFIXES = ['.circleci/']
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
  'csv',
  'tsv',
])
const CONFIG_BASENAMES = new Set(['makefile', 'jenkinsfile', 'procfile', '.tool-versions'])
const CONFIG_NAME_PATTERN =
  /(^\.env|^requirements.*\.txt$|\.config\.|^\.[\w-]*(ignore|rc|attributes|modules|config|version)(\.\w+)?$)/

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
  'html',
  'htm',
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
 * Classifies a file path. Precedence: generated, tests, migrations and data, infrastructure,
 * styles, assets, docs, configuration, source, other.
 */
export function classifyFile(path: string): FileType {
  const segments = path.toLowerCase().split('/').filter(Boolean)
  const name = segments.pop() ?? ''
  const extension = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : ''

  if (isGenerated(segments, name)) return 'generated'
  if (isTest(segments, name)) return 'tests'
  if (isMigration(segments, name)) return 'migrations'
  if (isInfrastructure(segments, name, extension)) return 'infrastructure'
  if (isStyle(segments, name, extension)) return 'styles'
  if (isAsset(segments, extension)) return 'assets'
  if (isDocs(segments, name, extension)) return 'docs'
  if (isConfiguration(segments, name, extension)) return 'configuration'
  if (SOURCE_EXTENSIONS.has(extension)) return 'source'
  return 'other'
}

/**
 * Groups files into the non-empty type sections, sorting files by file name inside each section.
 */
export function groupFilesByType(files: DiffFile[]): FileTypeGroup[] {
  const groups = FILE_TYPE_LABELS.map(([type, label]) => ({ type, label, files: [] as DiffFile[] }))
  for (const file of files) {
    const type = classifyFile(file.path)
    groups.find((group) => group.type === type)!.files.push(file)
  }
  const nonEmptyGroups = groups.filter((group) => group.files.length > 0)
  for (const group of nonEmptyGroups) group.files.sort(compareFilesByName)
  return nonEmptyGroups
}

/**
 * Orders files by the file name the sidebar shows, ignoring case and comparing digit runs as numbers
 * (`a9` before `a10`). Files with the same name fall back to the full path so the order is deterministic.
 */
export function compareFilesByName(a: DiffFile, b: DiffFile): number {
  const nameOrder = PATH_COLLATOR.compare(findFileName(a.path), findFileName(b.path))
  if (nameOrder !== 0) return nameOrder
  const pathOrder = PATH_COLLATOR.compare(a.path, b.path)
  if (pathOrder !== 0) return pathOrder
  if (a.path < b.path) return -1
  if (a.path > b.path) return 1
  return 0
}

function findFileName(path: string): string {
  const fileName = path.slice(path.lastIndexOf('/') + 1)
  return fileName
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

function isMigration(dirs: string[], name: string): boolean {
  if (dirs.some((dir) => MIGRATION_DIRS.has(dir))) return true
  if (name.endsWith('.sql')) return true
  return MIGRATION_NAME_PATTERN.test(name)
}

function isInfrastructure(dirs: string[], name: string, extension: string): boolean {
  if (dirs.some((dir) => INFRASTRUCTURE_DIRS.has(dir))) return true
  if (INFRASTRUCTURE_EXTENSIONS.has(extension)) return true
  if (INFRASTRUCTURE_NAME_PATTERN.test(name)) return true
  const isGithubWorkflow = dirs[0] === '.github' && dirs[1] === 'workflows'
  const isGithubYaml = dirs[0] === '.github' && (extension === 'yml' || extension === 'yaml')
  return isGithubWorkflow || isGithubYaml
}

function isStyle(dirs: string[], name: string, extension: string): boolean {
  if (STYLE_EXTENSIONS.has(extension)) return true
  const isTokenFile = name.startsWith('tokens') && extension === 'json'
  return isTokenFile && dirs.some((dir) => STYLE_TOKEN_DIRS.has(dir))
}

function isAsset(dirs: string[], extension: string): boolean {
  if (dirs.some((dir) => ASSET_DIRS.has(dir))) return true
  return ASSET_EXTENSIONS.has(extension)
}

function isDocs(dirs: string[], name: string, extension: string): boolean {
  if (dirs.some((dir) => DOC_DIRS.has(dir))) return true
  if (name.startsWith('requirements') || name === 'cmakelists.txt') return false
  return DOC_EXTENSIONS.has(extension)
}

function isConfiguration(dirs: string[], name: string, extension: string): boolean {
  const dirPath = `${dirs.join('/')}/`
  if (CONFIG_DIR_PREFIXES.some((prefix) => dirPath.startsWith(prefix))) return true
  if (CONFIG_BASENAMES.has(name)) return true
  if (CONFIG_EXTENSIONS.has(extension)) return true
  return CONFIG_NAME_PATTERN.test(name)
}
