import { groupFilesByLayer, type LayerConfig } from './fileLayers.js'
import { buildFileTree, type FileListView, type FileTreeNode } from './fileTree.js'
import { groupFilesByType } from './fileTypes.js'
import type { DiffFile } from './types.js'

/**
 * Orders files the way the sidebar shows them for a view. The sidebar builds its tree and
 * sections with the same grouping functions, so the two orders cannot drift.
 */
export function orderFilesForView(
  files: DiffFile[],
  view: FileListView,
  layerConfig: LayerConfig,
): DiffFile[] {
  const orderedFiles = listFilesInViewOrder(files, view, layerConfig)
  const orderedPaths = new Set(orderedFiles.map((file) => file.path))
  const unlistedFiles = files.filter((file) => !orderedPaths.has(file.path))
  const allFiles = [...orderedFiles, ...unlistedFiles]
  return allFiles
}

function listFilesInViewOrder(
  files: DiffFile[],
  view: FileListView,
  layerConfig: LayerConfig,
): DiffFile[] {
  if (view === 'type') {
    const typeGroups = groupFilesByType(files)
    return typeGroups.flatMap((group) => group.files)
  }
  if (view === 'layer') {
    const layerGroups = groupFilesByLayer(files, layerConfig)
    return layerGroups.flatMap((group) => group.files)
  }
  const tree = buildFileTree(files)
  return listTreeFiles(tree)
}

function listTreeFiles(nodes: FileTreeNode[]): DiffFile[] {
  return nodes.flatMap((node) => (node.kind === 'dir' ? listTreeFiles(node.children) : [node.file]))
}
