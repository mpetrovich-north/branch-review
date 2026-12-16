import { useEffect, useState } from 'react'
import { fetchLayers, getActiveRepoPath } from './api'
import { DEFAULT_LAYER_CONFIG, resolveLayerConfig, type LayerConfig } from './fileLayers'

const layerConfigByRepo = new Map<string, LayerConfig>()

/**
 * Loads the repo's `.branch-review/layers.json` while the Layer view is on.
 * Shows the last loaded config (or the default) until the fresh one arrives.
 */
export function useLayerConfig(enabled: boolean): LayerConfig {
  const repoPath = getActiveRepoPath() ?? ''
  const [loaded, setLoaded] = useState<{ repoPath: string; config: LayerConfig } | null>(null)

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    fetchLayers()
      .then(({ layers }) => {
        const config = resolveLayerConfig(layers)
        layerConfigByRepo.set(repoPath, config)
        if (!cancelled) setLoaded({ repoPath, config })
      })
      .catch(() => {
        console.warn('branch-review: could not load layers config, using the last known layers')
      })
    return () => {
      cancelled = true
    }
  }, [enabled, repoPath])

  if (loaded?.repoPath === repoPath) return loaded.config
  return layerConfigByRepo.get(repoPath) ?? DEFAULT_LAYER_CONFIG
}
