import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import {
  DEFAULT_LAYER_CONFIG,
  findLayerName,
  groupFilesByLayer,
  matchesAnyGlob,
  resolveLayerConfig,
  type LayerConfig,
} from '../src/fileLayers.js'
import type { DiffFile } from '../src/types.js'

const northPreset = resolveLayerConfig(
  JSON.parse(readFileSync(new URL('../docs/layers.north.example.json', import.meta.url), 'utf8')),
)

describe('matchesAnyGlob', () => {
  const cases: { title: string; glob: string; matches: string[]; misses: string[] }[] = [
    {
      title: 'when the glob starts with a double star slash then it matches at any depth including the root',
      glob: '**/*.tf',
      matches: ['main.tf', 'infra/main.tf', 'a/b/c/main.tf'],
      misses: ['main.tfvars', 'infra/main.tf.bak'],
    },
    {
      title: 'when the glob ends with slash double star then it matches everything below the directory',
      glob: '.github/**',
      matches: ['.github/CODEOWNERS', '.github/workflows/ci.yml'],
      misses: ['src/.github/ci.yml', '.githubx/ci.yml'],
    },
    {
      title: 'when the glob has a single star then it does not cross a slash',
      glob: 'frontend/*/src/lib/api/**',
      matches: ['frontend/web/src/lib/api/client.ts', 'frontend/web/src/lib/api/v2/client.ts'],
      misses: ['frontend/web/extra/src/lib/api/client.ts', 'frontend/src/lib/api/client.ts'],
    },
    {
      title: 'when the glob has a question mark then it matches one non slash character',
      glob: 'src/file?.ts',
      matches: ['src/file1.ts', 'src/fileA.ts'],
      misses: ['src/file.ts', 'src/file12.ts', 'src/file/.ts'],
    },
    {
      title: 'when the glob has braces then it matches any listed alternative',
      glob: 'services/*/{lambdas,lib}/**',
      matches: ['services/cost/lambdas/a/handler.py', 'services/cost/lib/util.py'],
      misses: ['services/cost/glue/job.py', 'services/cost/libs/util.py'],
    },
    {
      title: 'when the glob has a double star in the middle then it matches zero or more directories',
      glob: '**/lambdas/*/**/handler.py',
      matches: [
        'services/cost/lambdas/saved_views/handler.py',
        'services/cost/lambdas/saved_views/api/handler.py',
        'lambdas/saved_views/handler.py',
      ],
      misses: ['services/cost/lambdas/handler.py', 'services/cost/lambdas/saved_views/my_handler.py'],
    },
    {
      title: 'when the glob has regular expression characters then they match literally',
      glob: 'a+b/(x).ts',
      matches: ['a+b/(x).ts'],
      misses: ['aab/x.ts', 'a+b/xx.ts'],
    },
    {
      title: 'when the glob has an unclosed brace then it does not throw',
      glob: 'src/{a,b',
      matches: ['src/a', 'src/b'],
      misses: ['src/c'],
    },
  ]

  for (const { title, glob, matches, misses } of cases) {
    it(title, () => {
      const actualMatches = matches.map((path) => [path, matchesAnyGlob(path, [glob])])
      const expectedMatches = matches.map((path) => [path, true])
      const actualMisses = misses.map((path) => [path, matchesAnyGlob(path, [glob])])
      const expectedMisses = misses.map((path) => [path, false])

      assert.deepEqual(actualMatches, expectedMatches)
      assert.deepEqual(actualMisses, expectedMisses)
    })
  }

  it('when there are no globs then nothing matches', () => {
    assert.equal(matchesAnyGlob('a.ts', []), false)
  })
})

describe('findLayerName with the North preset', () => {
  const cases: { layer: string; paths: string[] }[] = [
    {
      layer: 'Infrastructure',
      paths: [
        'services/cost-visibility-saved-views/terraform/main.tf',
        'services/cost-visibility-saved-views/terraform/prod.tfvars',
        'services/cost-visibility-saved-views/terraform/queue.tftest.hcl',
        'services/ai/helm/values.yaml',
        'services/ai/docker/entrypoint.sh',
        'services/ai/Dockerfile.dev',
        '.github/workflows/ci.yml',
        'Makefile',
        'tools/deploy/release.sh',
      ],
    },
    {
      layer: 'API',
      paths: [
        'services/cost-visibility-saved-views/lambdas/saved_views/routes.py',
        'services/cost-visibility-saved-views/lambdas/saved_views/v2/models.py',
        'services/cost-visibility-saved-views/lambdas/saved_views/handler_factory.py',
        'services/cost-visibility-saved-views/docs/Cost_API_Permissions_Mapping.csv',
        'services/cost-visibility-saved-views/swagger.yaml',
        'services/cost-visibility-saved-views/openapi.json',
        'packages/north-api/src/client.py',
        'packages/north-lambda-api/src/handler.py',
      ],
    },
    {
      layer: 'Backend: Handlers',
      paths: [
        'services/cost-visibility-saved-views/lambdas/saved_views/handler.py',
        'services/cost-visibility-saved-views/glue/etl_job.py',
      ],
    },
    {
      layer: 'Backend: Domain and services',
      paths: [
        'services/cost-visibility-saved-views/lib/domain/saved_view_manager.py',
        'services/cost-visibility-saved-views/lib/cost_service.py',
        'services/cost-visibility-saved-views/lib/saved_view_requests.py',
        'services/cost-visibility-saved-views/lib/requests.py',
        'services/ai/code/core/agent.py',
        'services/ai/code/workflows/forecast.py',
      ],
    },
    {
      layer: 'Backend: Persistence',
      paths: [
        'services/cost-visibility-saved-views/lib/saved_view_repository.py',
        'services/cost-visibility-saved-views/lib/saved_view_store.py',
        'services/cost-visibility-saved-views/lib/saved_view_accessor.py',
        'services/cost-visibility-saved-views/lib/records.py',
        'services/cost-visibility-saved-views/lib/saved_view_records.py',
        'services/cost-visibility-saved-views/migrations/0001_init.sql',
      ],
    },
    {
      layer: 'Backend: Other',
      paths: [
        'services/cost-visibility-saved-views/lib/util.py',
        'services/cost-visibility-saved-views/scripts/seed.py',
        'services/ai/lib/logging.py',
      ],
    },
    {
      layer: 'Shared',
      paths: ['packages/north-core/src/money.py', 'packages/north-ui/src/Button.ts'],
    },
    {
      layer: 'Frontend: API client',
      paths: [
        'frontend/app/src/lib/api/saved-views.ts',
        'frontend/app/src/lib/schemas/saved-view.ts',
        'frontend/app/src/lib/types/saved-view.ts',
      ],
    },
    {
      layer: 'Frontend: State',
      paths: ['frontend/app/src/lib/stores/saved-views.svelte.ts'],
    },
    {
      layer: 'Frontend: UI',
      paths: [
        'frontend/app/src/routes/cost/+page.svelte',
        'frontend/app/src/lib/components/SavedViewManager.svelte',
      ],
    },
    {
      layer: 'Frontend: Other',
      paths: ['frontend/app/vite.config.ts', 'frontend/app/src/lib/utils/format.ts'],
    },
    {
      layer: 'Docs and specs',
      paths: [
        'README.md',
        'docs/architecture.mmd',
        '.north-os/specs/PD-1689/spec.json',
        '.agent-os/product/roadmap.md',
        '.planning/phase-1.md',
        '.agents/skills/tdd/SKILL.md',
        '.claude/settings.json',
      ],
    },
    {
      layer: 'Tooling and config',
      paths: ['tools/lint.py', 'config/dev.yaml', 'nx.json', 'pyproject.toml', '.pre-commit-config.yaml'],
    },
    {
      layer: 'Other',
      paths: ['LICENSE', 'package.json', 'scratch/notes.json'],
    },
    {
      layer: 'Generated',
      paths: ['uv.lock', 'frontend/app/package-lock.json', 'services/ai/dist/app.js'],
    },
  ]

  for (const { layer, paths } of cases) {
    it(`when the path belongs to ${layer} then it is assigned to ${layer}`, () => {
      const actual = paths.map((path) => [path, findLayerName(path, northPreset)])
      const expected = paths.map((path) => [path, layer])

      assert.deepEqual(actual, expected)
    })
  }

  it('when a path matches several layers then the first layer in the config wins', () => {
    const path = 'services/cost-visibility-saved-views/terraform/README.md'

    const layer = findLayerName(path, northPreset)

    assert.equal(layer, 'Infrastructure')
  })

  it('when a test file lives in a layer then it keeps that layer', () => {
    const path = 'services/cost-visibility-saved-views/lib/test_util.py'

    const layer = findLayerName(path, northPreset)

    assert.equal(layer, 'Backend: Other')
  })

  it('when a file is a lock file inside a configured layer then it is generated', () => {
    const path = 'services/ai/terraform/.terraform.lock.hcl'

    const layer = findLayerName(path, northPreset)

    assert.equal(layer, 'Generated')
  })
})

describe('findLayerName with the default layers', () => {
  const cases: { title: string; path: string; layer: string }[] = [
    { title: 'when the file is Terraform then it is infrastructure', path: 'infra/main.tf', layer: 'Infrastructure' },
    { title: 'when the file is under .github then it is infrastructure', path: '.github/workflows/ci.yml', layer: 'Infrastructure' },
    { title: 'when the file is a Dockerfile then it is infrastructure', path: 'api/Dockerfile', layer: 'Infrastructure' },
    { title: 'when the file is Markdown then it is docs', path: 'services/cost/README.md', layer: 'Docs' },
    { title: 'when the file is under docs then it is docs', path: 'docs/guide.txt', layer: 'Docs' },
    { title: 'when the file is at the repo root then it is Root', path: 'package.json', layer: 'Root' },
    { title: 'when the file is in a top level directory then the layer is that directory', path: 'src/lib/view.ts', layer: 'src/' },
    { title: 'when the file is a test then it stays in its top level directory', path: 'test/view.test.ts', layer: 'test/' },
    { title: 'when the file is a lock file then it is generated', path: 'web/yarn.lock', layer: 'Generated' },
  ]

  for (const { title, path, layer } of cases) {
    it(title, () => {
      const actual = findLayerName(path, DEFAULT_LAYER_CONFIG)

      assert.equal(actual, layer)
    })
  }
})

describe('resolveLayerConfig', () => {
  it('when there is no config then the default layers are used', () => {
    assert.equal(resolveLayerConfig(null), DEFAULT_LAYER_CONFIG)
    assert.equal(resolveLayerConfig(undefined), DEFAULT_LAYER_CONFIG)
  })

  it('when the config is valid then its layers are used and unmatched files go to Other', () => {
    const raw = { layers: [{ name: 'Web', match: ['web/**'] }] }

    const config = resolveLayerConfig(raw)

    assert.deepEqual(config, { layers: [{ name: 'Web', match: ['web/**'] }], remainder: 'other' })
    assert.equal(findLayerName('server/app.py', config), 'Other')
  })

  const invalidCases: { title: string; raw: unknown }[] = [
    { title: 'when the config is a string then the default is used', raw: 'nope' },
    { title: 'when the config is an array then the default is used', raw: [] },
    { title: 'when layers is missing then the default is used', raw: {} },
    { title: 'when layers is not an array then the default is used', raw: { layers: 'web' } },
    { title: 'when a layer has no name then the default is used', raw: { layers: [{ match: ['a'] }] } },
    { title: 'when a layer has a blank name then the default is used', raw: { layers: [{ name: ' ', match: ['a'] }] } },
    { title: 'when a layer match is not an array then the default is used', raw: { layers: [{ name: 'A', match: 'a' }] } },
    { title: 'when a layer match has a non string then the default is used', raw: { layers: [{ name: 'A', match: [1] }] } },
    { title: 'when a layer is not an object then the default is used', raw: { layers: [null] } },
  ]

  for (const { title, raw } of invalidCases) {
    it(title, () => {
      const warnings: unknown[][] = []
      const originalWarn = console.warn
      console.warn = (...args: unknown[]) => warnings.push(args)

      try {
        const config = resolveLayerConfig(raw)

        assert.equal(config, DEFAULT_LAYER_CONFIG)
        assert.equal(warnings.length, 1)
      } finally {
        console.warn = originalWarn
      }
    })
  }
})

describe('groupFilesByLayer', () => {
  it('when files match different layers then sections follow the config order and hide empty layers', () => {
    const config: LayerConfig = {
      layers: [
        { name: 'Backend', match: ['api/**'] },
        { name: 'Frontend', match: ['web/**'] },
        { name: 'Unused', match: ['nothing/**'] },
      ],
      remainder: 'other',
    }
    const files = [buildFile('web/a.ts'), buildFile('api/a.py'), buildFile('web/b.ts')]

    const groups = groupFilesByLayer(files, config)

    const sections = groups.map((group) => [group.name, group.files.map((file) => file.path)])
    assert.deepEqual(sections, [
      ['Backend', ['api/a.py']],
      ['Frontend', ['web/a.ts', 'web/b.ts']],
    ])
  })

  it('when a layer has numbered and mixed case names then files are sorted naturally by path', () => {
    const config: LayerConfig = {
      layers: [{ name: 'Web', match: ['web/**'] }],
      remainder: 'other',
    }
    const files = [buildFile('web/a10.ts'), buildFile('web/B.ts'), buildFile('web/a9.ts'), buildFile('web/a.ts')]

    const groups = groupFilesByLayer(files, config)

    const webPaths = groups[0]!.files.map((file) => file.path)
    assert.deepEqual(webPaths, ['web/a.ts', 'web/a9.ts', 'web/a10.ts', 'web/B.ts'])
  })

  it('when files are unmatched or generated then Other and Generated come last', () => {
    const config: LayerConfig = {
      layers: [{ name: 'Web', match: ['web/**'] }],
      remainder: 'other',
    }
    const files = [buildFile('uv.lock'), buildFile('LICENSE'), buildFile('web/a.ts')]

    const groups = groupFilesByLayer(files, config)

    const names = groups.map((group) => group.name)
    assert.deepEqual(names, ['Web', 'Other', 'Generated'])
  })

  it('when the default layers are used then top level directories get one section each in name order', () => {
    const files = [
      buildFile('test/a.test.ts'),
      buildFile('src/b.ts'),
      buildFile('package.json'),
      buildFile('README.md'),
      buildFile('infra/main.tf'),
      buildFile('src/a.ts'),
      buildFile('bun.lockb'),
    ]

    const groups = groupFilesByLayer(files, DEFAULT_LAYER_CONFIG)

    const sections = groups.map((group) => [group.name, group.files.map((file) => file.path)])
    assert.deepEqual(sections, [
      ['Infrastructure', ['infra/main.tf']],
      ['Docs', ['README.md']],
      ['Root', ['package.json']],
      ['src/', ['src/a.ts', 'src/b.ts']],
      ['test/', ['test/a.test.ts']],
      ['Generated', ['bun.lockb']],
    ])
  })

  it('when two layers share a name then their files merge into the first section', () => {
    const config: LayerConfig = {
      layers: [
        { name: 'Web', match: ['web/**'] },
        { name: 'Api', match: ['api/**'] },
        { name: 'Web', match: ['site/**'] },
      ],
      remainder: 'other',
    }
    const files = [buildFile('site/a.ts'), buildFile('api/a.py'), buildFile('web/a.ts')]

    const groups = groupFilesByLayer(files, config)

    const sections = groups.map((group) => [group.name, group.files.map((file) => file.path)])
    assert.deepEqual(sections, [
      ['Web', ['site/a.ts', 'web/a.ts']],
      ['Api', ['api/a.py']],
    ])
  })

  it('when there are no files then no sections are returned', () => {
    const groups = groupFilesByLayer([], northPreset)

    assert.deepEqual(groups, [])
  })
})

function buildFile(path: string): DiffFile {
  return { path, oldPath: null, status: 'modified', lines: [] }
}
