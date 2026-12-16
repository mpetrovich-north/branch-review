import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { DEFAULT_LAYER_CONFIG, groupFilesByLayer, type LayerConfig } from '../src/fileLayers.js'
import { orderFilesForView } from '../src/fileOrder.js'
import type { FileListView } from '../src/fileTree.js'
import { groupFilesByType } from '../src/fileTypes.js'
import type { DiffFile } from '../src/types.js'

describe('orderFilesForView', () => {
  const webApiConfig: LayerConfig = {
    layers: [
      { name: 'Web', match: ['web/**'] },
      { name: 'Api', match: ['api/**'] },
    ],
    remainder: 'other',
  }

  const cases: {
    title: string
    view: FileListView
    layerConfig: LayerConfig
    paths: string[]
    expected: string[]
  }[] = [
    {
      title: 'when the view is directory and a directory holds files from two places in the diff then its files are listed together at its first file',
      view: 'directory',
      layerConfig: DEFAULT_LAYER_CONFIG,
      paths: ['src/b.ts', 'README.md', 'src/a/x.ts', 'src/a/y.ts', 'src/c.ts'],
      expected: ['src/b.ts', 'src/a/x.ts', 'src/a/y.ts', 'src/c.ts', 'README.md'],
    },
    {
      title: 'when the view is directory and a chain of single child directories is compacted then the files keep their order',
      view: 'directory',
      layerConfig: DEFAULT_LAYER_CONFIG,
      paths: ['a/b/c/one.ts', 'a/b/c/two.ts', 'z.ts', 'a/b/c/three.ts'],
      expected: ['a/b/c/one.ts', 'a/b/c/two.ts', 'a/b/c/three.ts', 'z.ts'],
    },
    {
      title: 'when the view is directory and directories are nested then files are listed depth first',
      view: 'directory',
      layerConfig: DEFAULT_LAYER_CONFIG,
      paths: ['app/x/deep/1.ts', 'lib/2.ts', 'app/x/3.ts', 'app/4.ts', 'lib/y/5.ts'],
      expected: ['app/x/deep/1.ts', 'app/x/3.ts', 'app/4.ts', 'lib/2.ts', 'lib/y/5.ts'],
    },
    {
      title: 'when the view is type then sections follow the type order and files are sorted by path inside a section',
      view: 'type',
      layerConfig: DEFAULT_LAYER_CONFIG,
      paths: ['README.md', 'src/b.test.ts', 'src/a.ts', 'package-lock.json', 'src/c.ts', 'src/a.test.ts'],
      expected: ['src/a.ts', 'src/c.ts', 'src/a.test.ts', 'src/b.test.ts', 'package-lock.json', 'README.md'],
    },
    {
      title: 'when the view is type and only one type has files then empty sections add nothing and files are sorted by path',
      view: 'type',
      layerConfig: DEFAULT_LAYER_CONFIG,
      paths: ['src/z.ts', 'src/a.ts'],
      expected: ['src/a.ts', 'src/z.ts'],
    },
    {
      title: 'when the view is layer then sections follow the config order and files are sorted by path inside a section',
      view: 'layer',
      layerConfig: webApiConfig,
      paths: ['api/a.py', 'web/a.ts', 'api/b.py', 'web/b.ts'],
      expected: ['web/a.ts', 'web/b.ts', 'api/a.py', 'api/b.py'],
    },
    {
      title: 'when the view is layer and a file matches no layer then it goes to Other after the configured layers',
      view: 'layer',
      layerConfig: webApiConfig,
      paths: ['notes.txt', 'api/a.py', 'misc/b.txt', 'web/a.ts'],
      expected: ['web/a.ts', 'api/a.py', 'misc/b.txt', 'notes.txt'],
    },
    {
      title: 'when the view is layer and a layer has no files then empty sections add nothing',
      view: 'layer',
      layerConfig: webApiConfig,
      paths: ['api/a.py'],
      expected: ['api/a.py'],
    },
    {
      title: 'when the view is layer and a file is generated then it is listed last',
      view: 'layer',
      layerConfig: webApiConfig,
      paths: ['package-lock.json', 'web/a.ts', 'other.txt'],
      expected: ['web/a.ts', 'other.txt', 'package-lock.json'],
    },
    {
      title: 'when the view is layer and the remainder is top level directories then sections sort by name with Root first',
      view: 'layer',
      layerConfig: DEFAULT_LAYER_CONFIG,
      paths: ['zeta/a.ts', 'alpha/a.ts', 'root.ts', 'zeta/b.ts'],
      expected: ['root.ts', 'alpha/a.ts', 'zeta/a.ts', 'zeta/b.ts'],
    },
    {
      title: 'when the view is type and a section has a10 and a9 then a9 is listed before a10',
      view: 'type',
      layerConfig: DEFAULT_LAYER_CONFIG,
      paths: ['src/a10.ts', 'src/a9.ts', 'src/a2.ts'],
      expected: ['src/a2.ts', 'src/a9.ts', 'src/a10.ts'],
    },
    {
      title: 'when the view is type and a section has upper and lower case names then they are sorted ignoring case',
      view: 'type',
      layerConfig: DEFAULT_LAYER_CONFIG,
      paths: ['src/B.ts', 'src/c.ts', 'src/a.ts'],
      expected: ['src/a.ts', 'src/B.ts', 'src/c.ts'],
    },
    {
      title: 'when the view is layer and a layer has a10 and a9 then a9 is listed before a10',
      view: 'layer',
      layerConfig: webApiConfig,
      paths: ['web/a10.ts', 'api/b1.py', 'web/a9.ts', 'api/b10.py', 'api/b2.py'],
      expected: ['web/a9.ts', 'web/a10.ts', 'api/b1.py', 'api/b2.py', 'api/b10.py'],
    },
    {
      title: 'when the view is layer and a layer has upper and lower case names then they are sorted ignoring case',
      view: 'layer',
      layerConfig: webApiConfig,
      paths: ['web/B.ts', 'web/a.ts'],
      expected: ['web/a.ts', 'web/B.ts'],
    },
    {
      title: 'when there are no files then the order is empty in every view',
      view: 'directory',
      layerConfig: DEFAULT_LAYER_CONFIG,
      paths: [],
      expected: [],
    },
  ]

  for (const { title, view, layerConfig, paths, expected } of cases) {
    it(title, () => {
      const files = paths.map(buildFile)

      const ordered = orderFilesForView(files, view, layerConfig)

      const orderedPaths = ordered.map((file) => file.path)
      assert.deepEqual(orderedPaths, expected)
    })
  }

  it('when the view is type then the order matches the sidebar sections', () => {
    const files = ['src/a10.ts', 'README.md', 'src/B.ts', 'src/a9.ts', 'src/a.test.ts'].map(buildFile)

    const ordered = orderFilesForView(files, 'type', DEFAULT_LAYER_CONFIG)

    const sidebarGroups = groupFilesByType(files)
    const sidebarPaths = sidebarGroups.flatMap((group) => group.files.map((file) => file.path))
    const orderedPaths = ordered.map((file) => file.path)
    assert.deepEqual(orderedPaths, sidebarPaths)
  })

  it('when the view is layer then the order matches the sidebar sections', () => {
    const files = ['api/b10.py', 'web/a10.ts', 'notes.txt', 'api/b9.py', 'web/A.ts'].map(buildFile)

    const ordered = orderFilesForView(files, 'layer', webApiConfig)

    const sidebarGroups = groupFilesByLayer(files, webApiConfig)
    const sidebarPaths = sidebarGroups.flatMap((group) => group.files.map((file) => file.path))
    const orderedPaths = ordered.map((file) => file.path)
    assert.deepEqual(orderedPaths, sidebarPaths)
  })

  it('when the view changes then every file is kept exactly once and the input is not mutated', () => {
    const paths = ['src/b.ts', 'README.md', 'src/a.test.ts', 'src/a/x.ts']
    const files = paths.map(buildFile)

    const typeOrder = orderFilesForView(files, 'type', DEFAULT_LAYER_CONFIG)
    const directoryOrder = orderFilesForView(files, 'directory', DEFAULT_LAYER_CONFIG)

    const typePaths = typeOrder.map((file) => file.path).sort()
    const directoryPaths = directoryOrder.map((file) => file.path).sort()
    const expectedPaths = [...paths].sort()
    assert.deepEqual(typePaths, expectedPaths)
    assert.deepEqual(directoryPaths, expectedPaths)
    assert.deepEqual(files.map((file) => file.path), paths)
  })

  it('when a file path is empty then it is kept after the listed files', () => {
    const files = ['src/a.ts', '', 'src/b.ts'].map(buildFile)

    const ordered = orderFilesForView(files, 'directory', DEFAULT_LAYER_CONFIG)

    const orderedPaths = ordered.map((file) => file.path)
    assert.deepEqual(orderedPaths, ['src/a.ts', 'src/b.ts', ''])
  })

  it('when files are ordered then the result holds the input file objects', () => {
    const files = ['b.ts', 'a/c.ts'].map(buildFile)

    const ordered = orderFilesForView(files, 'directory', DEFAULT_LAYER_CONFIG)

    assert.equal(ordered[0], files[0])
    assert.equal(ordered[1], files[1])
  })
})

function buildFile(path: string): DiffFile {
  return { path, oldPath: null, status: 'modified', lines: [] }
}
