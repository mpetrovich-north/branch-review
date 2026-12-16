import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  fetchApplyDrivers,
  fetchComments,
  fetchCommits,
  fetchDiff,
  fetchMeta,
  fetchRepos,
  fetchSuggestedBase,
  getActiveRepoPath,
  pickRepoRoot,
  readStoredRepoPath,
  applyReviewFixes,
  saveConfig,
  setActiveRepoPath,
} from './api'
import { countOpenCommentsBySha, hasMessageEdit } from './comments'
import { CommitReview } from './CommitReview'
import { DiffStat } from './DiffStat'
import {
  CheckboxIcon,
  CommentBubbleIcon,
  CommitIcon,
  CheckIcon,
  InfoIcon,
  MergeIcon,
  MoonIcon,
  SunIcon,
} from './icons'
import { effectiveTheme, toggleStoredTheme, type ThemePreference } from './theme'
import type {
  ApplyDriver,
  Comment,
  CommitSummary,
  DiffFile,
  DiffStatCounts,
  DriversReport,
  DriverStatus,
  MessageEdit,
  MetaResponse,
  RepoInfo,
} from './types'
import { isInternalReviewBranch } from './internal-branches'
import { parseViewUrl, replaceViewUrl } from './viewUrl'
import './App.css'

/** One line under the "Apply with" picker, or null when nothing needs fixing. */
function applyDriverHint(status: DriverStatus | undefined): string | null {
  if (!status) {
    return null
  }
  if (!status.installed || status.signedIn === false) {
    return `${status.summary}. ${status.hint ?? ''}`.trim()
  }
  return null
}

const REVIEW_BRANCH_PLACEHOLDER = ''
const CHANGE_DIRECTORY_VALUE = '__change_directory__'

function configIsReady(
  config: MetaResponse['config'],
): config is MetaResponse['config'] & { baseBranch: string; reviewBranch: string } {
  return Boolean(config?.baseBranch && config.reviewBranch)
}

/** True when the view URL refers to `repoPath`. */
function viewUrlMatchesRepo(
  url: { repoName: string | null; repoPath: string | null },
  repoPath: string,
): boolean {
  if (url.repoPath && url.repoPath === repoPath) return true
  if (!url.repoName) return false
  if (url.repoName === repoPath) return true
  const base = repoPath.replace(/\/+$/, '').split('/').pop()
  return Boolean(base && url.repoName === base)
}

function metaHasBranch(meta: MetaResponse, name: string): boolean {
  const trimmed = name.trim()
  if (!trimmed || isInternalReviewBranch(trimmed)) return false
  const { local, remote } = meta.branches
  if (local.includes(trimmed) || remote.includes(trimmed)) return true
  return remote.some((r) => r === `origin/${trimmed}` || r.endsWith(`/${trimmed}`))
}

function isReviewBranchChoice(name: string | null | undefined): boolean {
  const trimmed = name?.trim()
  return Boolean(trimmed && !isInternalReviewBranch(trimmed))
}

function isCompareBranchChoice(
  name: string | null | undefined,
  meta: MetaResponse,
): boolean {
  const trimmed = name?.trim()
  if (!isReviewBranchChoice(trimmed)) return false
  return metaHasBranch(meta, trimmed!)
}

function withBranch(branches: string[], extra: string | null | undefined): string[] {
  if (!extra) return branches
  if (branches.includes(extra)) return branches
  return [extra, ...branches]
}

function partitionBranchOptions(
  lists: { local: string[]; remote: string[] } | undefined,
  extra: string | null | undefined,
): { local: string[]; remote: string[] } {
  const local = [...(lists?.local ?? [])]
  const remote = (lists?.remote ?? []).filter((b) => !local.includes(b))
  if (!extra) return { local, remote }
  if (local.includes(extra) || remote.includes(extra)) return { local, remote }
  return { local: withBranch(local, extra), remote }
}

function BranchOptionGroups({
  local,
  remote,
}: {
  local: string[]
  remote: string[]
}) {
  return (
    <>
      {local.length > 0 ? (
        <optgroup label="Local">
          {local.map((b) => (
            <option key={`local:${b}`} value={b}>
              {b}
            </option>
          ))}
        </optgroup>
      ) : null}
      {remote.length > 0 ? (
        <optgroup label="Remote">
          {remote.map((b) => (
            <option key={`remote:${b}`} value={b}>
              {b}
            </option>
          ))}
        </optgroup>
      ) : null}
    </>
  )
}

function pickInitialRepo(repos: RepoInfo[]): string | null {
  const url = parseViewUrl()
  const inList = (path: string | null | undefined) =>
    Boolean(path && repos.some((r) => r.path === path))

  // Prefer tab-local sources: URL ?repo=, then sessionStorage, then basename.
  if (inList(url.repoPath)) return url.repoPath
  const stored = readStoredRepoPath()
  if (inList(stored)) return stored
  if (url.repoName) {
    const byName = repos.find((r) => r.name === url.repoName)
    if (byName) return byName.path
    const byPath = repos.find((r) => r.path === url.repoName)
    if (byPath) return byPath.path
  }
  return repos[0]?.path ?? null
}

function matchCommitSha(
  commits: CommitSummary[],
  want: string | null | undefined,
): string | null {
  if (!want) return null
  const exact = commits.find((c) => c.sha === want)
  if (exact) return exact.sha
  const prefix = commits.find(
    (c) => c.sha.startsWith(want) || want.startsWith(c.sha) || c.shortSha === want,
  )
  return prefix?.sha ?? null
}

const COMMITS_COLLAPSED_KEY = 'branch-review.commitsCollapsed'

function readStoredCommitsCollapsed(): boolean {
  try {
    return localStorage.getItem(COMMITS_COLLAPSED_KEY) === '1'
  } catch {
    return false
  }
}

function writeStoredCommitsCollapsed(collapsed: boolean): void {
  try {
    localStorage.setItem(COMMITS_COLLAPSED_KEY, collapsed ? '1' : '0')
  } catch {
    /* ignore */
  }
}

export default function App() {
  const [repos, setRepos] = useState<RepoInfo[]>([])
  const [repoPath, setRepoPath] = useState<string | null>(null)
  const [meta, setMeta] = useState<MetaResponse | null>(null)
  const [baseDraft, setBaseDraft] = useState('main')
  const [reviewDraft, setReviewDraft] = useState('')
  const [commits, setCommits] = useState<CommitSummary[]>([])
  const [branchStats, setBranchStats] = useState<DiffStatCounts | null>(null)
  const [selectedSha, setSelectedSha] = useState<string | null>(null)
  const [files, setFiles] = useState<DiffFile[]>([])
  const [comments, setComments] = useState<Comment[]>([])
  const [messageEdits, setMessageEdits] = useState<Record<string, MessageEdit>>({})
  const [reviewedShas, setReviewedShas] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [diffLoading, setDiffLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [savingConfig, setSavingConfig] = useState(false)
  const [applyDrivers, setApplyDrivers] = useState<DriversReport | null>(null)
  const [applyingReviewFixes, setApplyingReviewFixes] = useState(false)
  const [commitsCollapsed, setCommitsCollapsedState] = useState(readStoredCommitsCollapsed)
  const [theme, setTheme] = useState<ThemePreference>(() => effectiveTheme())
  const [activeFilePath, setActiveFilePath] = useState<string | null>(
    () => parseViewUrl().filePath,
  )
  const [seedFilePath, setSeedFilePath] = useState<string | null>(
    () => parseViewUrl().filePath,
  )
  const [commitsScrolled, setCommitsScrolled] = useState(false)
  const [showReviewed, setShowReviewed] = useState(true)
  const [showMerges, setShowMerges] = useState(true)
  const hydrated = useRef(false)
  const configSaveGen = useRef(0)
  const preferShaRef = useRef<string | null>(parseViewUrl().commitSha)
  /** When true, do not overwrite baseDraft from suggest-base (saved or user-picked). */
  const baseLockedRef = useRef(false)
  /** Apply-commit shas seen on the last comment poll (auto-apply commit refresh). */
  const applyShasSeenRef = useRef<Set<string> | null>(null)

  function setCommitsCollapsed(collapsed: boolean) {
    setCommitsCollapsedState(collapsed)
    writeStoredCommitsCollapsed(collapsed)
  }

  const loadReviewData = useCallback(async () => {
    const [commitRes, commentRes] = await Promise.all([fetchCommits(), fetchComments()])
    setCommits(commitRes.commits)
    setBranchStats(commitRes.stats)
    setComments(commentRes.comments)
    setMessageEdits(commentRes.messageEdits ?? {})
    setReviewedShas(commentRes.reviewedShas ?? [])
    setSelectedSha((prev) => {
      const fromUrl = matchCommitSha(commitRes.commits, preferShaRef.current)
      if (fromUrl) return fromUrl
      if (prev && commitRes.commits.some((c) => c.sha === prev)) return prev
      return commitRes.commits[0]?.sha ?? null
    })
  }, [])

  const syncConfigBeforeLoad = useCallback(
    async (
      current: MetaResponse,
      reviewBranch: string,
      baseBranch: string,
    ): Promise<MetaResponse> => {
      if (
        current.config?.reviewBranch === reviewBranch &&
        current.config?.baseBranch === baseBranch
      ) {
        return current
      }
      // /api/commits reads disk config, not the URL. Write first so a stale
      // renamed branch in config.json cannot break a valid URL reload.
      const { config } = await saveConfig({
        baseBranch,
        reviewBranch,
        autoApply: current.config?.autoApply,
        autoApplyDriver: current.config?.autoApplyDriver,
        autoApplyDelaySeconds: current.config?.autoApplyDelaySeconds ?? 0,
      })
      return { ...current, config }
    },
    [],
  )

  const loadRepo = useCallback(
    async (nextRepo: string) => {
      // Snapshot before state updates rewrite the address bar mid-load.
      const url = parseViewUrl()
      const urlCommitSha = url.commitSha ?? preferShaRef.current
      if (urlCommitSha) {
        preferShaRef.current = urlCommitSha
      }
      setActiveRepoPath(nextRepo)
      setRepoPath(nextRepo)
      hydrated.current = false
      // Cancel in-flight config saves and drop the previous repo's branches so
      // we never PUT a compare branch that does not exist in the new repo.
      configSaveGen.current += 1
      baseLockedRef.current = false
      setError(null)
      setCommits([])
      setBranchStats(null)
      setFiles([])
      setComments([])
      setMessageEdits({})
      setSelectedSha(null)
      setReviewDraft(REVIEW_BRANCH_PLACEHOLDER)
      setBaseDraft('')

      const m = await fetchMeta()
      setMeta(m)
      const urlForThisRepo = viewUrlMatchesRepo(url, nextRepo)
      const urlBranchesOk =
        urlForThisRepo &&
        isCompareBranchChoice(url.reviewBranch, m) &&
        isCompareBranchChoice(url.baseBranch, m)

      if (urlBranchesOk && url.reviewBranch && url.baseBranch) {
        setReviewDraft(url.reviewBranch)
        setBaseDraft(url.baseBranch)
        baseLockedRef.current = true
        setSeedFilePath(url.filePath)
        setActiveFilePath(url.filePath)
        const synced = await syncConfigBeforeLoad(m, url.reviewBranch, url.baseBranch)
        setMeta(synced)
        await loadReviewData()
      } else if (
        configIsReady(m.config) &&
        isReviewBranchChoice(m.config.reviewBranch) &&
        metaHasBranch(m, m.config.reviewBranch)
      ) {
        setReviewDraft(m.config.reviewBranch)
        if (isCompareBranchChoice(m.config.baseBranch, m)) {
          setBaseDraft(m.config.baseBranch)
          baseLockedRef.current = true
          await loadReviewData()
        } else {
          // Saved review branch is fine; re-pick compare for this repo.
          setBaseDraft(m.suggestedBase?.baseBranch ?? m.defaultBaseBranch)
          baseLockedRef.current = false
        }
      } else {
        setReviewDraft(REVIEW_BRANCH_PLACEHOLDER)
        setBaseDraft(m.suggestedBase?.baseBranch ?? m.defaultBaseBranch)
        baseLockedRef.current = false
      }
      hydrated.current = true
    },
    [loadReviewData, syncConfigBeforeLoad],
  )

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const listed = await fetchRepos()
        if (cancelled) return
        setRepos(listed.repos)
        const initial = pickInitialRepo(listed.repos)
        if (!initial) {
          setActiveRepoPath(null)
          setRepoPath(null)
          setMeta(null)
          return
        }
        await loadRepo(initial)
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : 'Failed to load')
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [loadRepo])

  useEffect(() => {
    if (!hydrated.current || !reviewDraft.trim() || !getActiveRepoPath()) return
    let cancelled = false
    const handle = window.setTimeout(() => {
      const review = reviewDraft.trim()
      fetchSuggestedBase(review)
        .then((res) => {
          if (cancelled) return
          // Keep a saved or manually chosen base; unlock happens when review changes.
          if (baseLockedRef.current) return
          if (res.suggestedBase) {
            setBaseDraft(res.suggestedBase.baseBranch)
          }
        })
        .catch(() => {
          /* keep prior base */
        })
    }, 200)
    return () => {
      cancelled = true
      window.clearTimeout(handle)
    }
  }, [reviewDraft, repoPath])

  useEffect(() => {
    if (!hydrated.current || !meta || !getActiveRepoPath()) return
    const reviewBranch = reviewDraft.trim()
    const baseBranch = baseDraft.trim()
    if (!reviewBranch || !baseBranch || reviewBranch === baseBranch) {
      setSavingConfig(false)
      return
    }
    if (meta.config?.reviewBranch === reviewBranch && meta.config?.baseBranch === baseBranch) {
      setSavingConfig(false)
      return
    }

    const gen = ++configSaveGen.current
    let cancelled = false
    const handle = window.setTimeout(() => {
      setSavingConfig(true)
      setError(null)
      saveConfig({
        baseBranch,
        reviewBranch,
        autoApply: meta?.config?.autoApply,
        autoApplyDriver: meta?.config?.autoApplyDriver,
        autoApplyDelaySeconds: meta?.config?.autoApplyDelaySeconds ?? 0,
      })
        .then(async ({ config }) => {
          if (cancelled || configSaveGen.current !== gen) return
          setMeta((m) => (m ? { ...m, config } : m))
          await loadReviewData()
        })
        .catch((e) => {
          if (!cancelled && configSaveGen.current === gen) {
            setError(e instanceof Error ? e.message : 'Failed to save config')
          }
        })
        .finally(() => {
          if (configSaveGen.current === gen) setSavingConfig(false)
        })
    }, 250)

    return () => {
      cancelled = true
      window.clearTimeout(handle)
    }
  }, [reviewDraft, baseDraft, meta, loadReviewData, repoPath])

  useEffect(() => {
    const repo = repos.find((r) => r.path === repoPath)?.name
    const branch = reviewDraft.trim()
    if (repo && branch) {
      document.title = `Branch Review: ${repo}/${branch}`
    } else if (repo) {
      document.title = `Branch Review: ${repo}`
    } else {
      document.title = 'Branch Review'
    }
  }, [repos, repoPath, reviewDraft])

  useEffect(() => {
    setCommitsScrolled(false)
  }, [commits, repoPath, commitsCollapsed])

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const sync = () => setTheme(effectiveTheme())
    mq.addEventListener('change', sync)
    return () => mq.removeEventListener('change', sync)
  }, [])

  useEffect(() => {
    const onPopState = () => {
      const url = parseViewUrl()
      preferShaRef.current = url.commitSha
      setSeedFilePath(url.filePath)
      setActiveFilePath(url.filePath)

      if (repos.length > 0) {
        const match =
          (url.repoPath ? repos.find((r) => r.path === url.repoPath) : undefined) ??
          (url.repoName
            ? (repos.find((r) => r.name === url.repoName) ??
              repos.find((r) => r.path === url.repoName))
            : undefined)
        if (match && match.path !== repoPath) {
          void loadRepo(match.path).catch((e) => {
            setError(e instanceof Error ? e.message : 'Failed to switch repo')
          })
          return
        }
      }
      if (url.reviewBranch) setReviewDraft(url.reviewBranch)
      if (url.baseBranch) setBaseDraft(url.baseBranch)
      if (url.commitSha && commits.length > 0) {
        const sha = matchCommitSha(commits, url.commitSha)
        if (sha) setSelectedSha(sha)
      }
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [repos, repoPath, commits, loadRepo])

  useEffect(() => {
    if (!repoPath || !hydrated.current) return
    const repo = repos.find((r) => r.path === repoPath)
    if (!repo) return
    const review = reviewDraft.trim()
    const base = baseDraft.trim()
    const commitForUrl = selectedSha ?? preferShaRef.current
    replaceViewUrl({
      repoName: repo.name,
      repoPath,
      reviewBranch: review || null,
      baseBranch: base || null,
      commitSha: commitForUrl,
      filePath: activeFilePath,
    })
    if (selectedSha && preferShaRef.current === selectedSha) {
      preferShaRef.current = null
    }
  }, [
    repoPath,
    repos,
    reviewDraft,
    baseDraft,
    selectedSha,
    activeFilePath,
  ])

  const needsReviewPick = Boolean(meta && !configIsReady(meta.config))
  const showSetupHint = needsReviewPick && !commitsCollapsed

  useEffect(() => {
    if (!selectedSha) {
      setFiles([])
      return
    }
    let cancelled = false
    setDiffLoading(true)
    fetchDiff(selectedSha)
      .then((res) => {
        if (!cancelled) setFiles(res.files)
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof Error ? e.message : 'Failed to load diff')
      })
      .finally(() => {
        if (!cancelled) setDiffLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [selectedSha, repoPath])

  const reviewOptions = useMemo(
    () =>
      partitionBranchOptions(
        meta?.branches,
        reviewDraft && reviewDraft !== REVIEW_BRANCH_PLACEHOLDER ? reviewDraft : null,
      ),
    [meta?.branches, reviewDraft],
  )

  const baseOptions = useMemo(
    () => partitionBranchOptions(meta?.branches, baseDraft),
    [meta?.branches, baseDraft],
  )

  const reviewedSet = useMemo(() => new Set(reviewedShas), [reviewedShas])

  const commentCountBySha = useMemo(
    () => countOpenCommentsBySha(comments, messageEdits),
    [comments, messageEdits],
  )

  const visibleCommits = useMemo(
    () =>
      commits.filter((c) => {
        if (!showReviewed && reviewedSet.has(c.sha)) return false
        if (!showMerges && c.isMerge) return false
        return true
      }),
    [commits, reviewedSet, showMerges, showReviewed],
  )

  const deepLinkPinnedSha =
    selectedSha &&
    preferShaRef.current === selectedSha &&
    commits.some((c) => c.sha === selectedSha) &&
    !visibleCommits.some((c) => c.sha === selectedSha)
      ? selectedSha
      : null

  useLayoutEffect(() => {
    if (!selectedSha) return
    if (visibleCommits.some((c) => c.sha === selectedSha)) return
    // Deep links (e.g. apply-commit URLs) may target commits hidden by filters.
    if (deepLinkPinnedSha) return
    const oldIndex = commits.findIndex((c) => c.sha === selectedSha)
    const next =
      visibleCommits.find((c) => commits.findIndex((x) => x.sha === c.sha) >= oldIndex) ??
      visibleCommits[visibleCommits.length - 1] ??
      null
    setSelectedSha(next?.sha ?? null)
  }, [visibleCommits, selectedSha, commits, deepLinkPinnedSha])

  const ready = configIsReady(meta?.config ?? null)
  const autoApplyEnabled = meta?.config?.autoApply === true
  const chosenDriver: ApplyDriver =
    meta?.config?.autoApplyDriver ?? applyDrivers?.suggested ?? 'cursor'
  const chosenDriverStatus = applyDrivers?.drivers.find((status) => status.driver === chosenDriver)
  const driverHint = applyDriverHint(chosenDriverStatus)

  useEffect(() => {
    fetchApplyDrivers()
      .then(setApplyDrivers)
      .catch(() => {
        /* the picker still works without detection */
      })
  }, [])

  useEffect(() => {
    applyShasSeenRef.current = null
  }, [repoPath, reviewDraft, baseDraft])

  useEffect(() => {
    if (!ready || !autoApplyEnabled) {
      return
    }

    const applyShas = comments
      .map((comment) => comment.applyCommitSha)
      .filter((sha): sha is string => Boolean(sha))
    const current = new Set(applyShas)

    if (applyShasSeenRef.current === null) {
      applyShasSeenRef.current = current
      return
    }

    const newlyApplied = applyShas.filter((sha) => !applyShasSeenRef.current!.has(sha))
    applyShasSeenRef.current = current

    if (newlyApplied.length === 0) {
      return
    }

    const missingOnBranch = newlyApplied.some((sha) => !commits.some((commit) => commit.sha === sha))
    if (!missingOnBranch) {
      return
    }

    fetchCommits()
      .then((commitRes) => {
        setCommits(commitRes.commits)
        setBranchStats(commitRes.stats)
      })
      .catch(() => {
        /* keep last commit list */
      })
  }, [comments, commits, ready, autoApplyEnabled])

  useEffect(() => {
    if (!ready || !getActiveRepoPath()) {
      return
    }
    const handle = window.setInterval(() => {
      loadReviewData().catch(() => {
        /* keep last snapshot */
      })
    }, 3000)
    return () => window.clearInterval(handle)
  }, [ready, repoPath, loadReviewData])

  async function onRepoChange(next: string) {
    if (next === CHANGE_DIRECTORY_VALUE) {
      await changeScanDirectory()
      return
    }
    setLoading(true)
    try {
      await loadRepo(next)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to switch repo')
    } finally {
      setLoading(false)
    }
  }

  async function changeScanDirectory() {
    setLoading(true)
    setError(null)
    configSaveGen.current += 1
    try {
      const listed = await pickRepoRoot()
      if (listed.cancelled) return
      setRepos(listed.repos)
      // The list also holds recent repos from elsewhere. Switch only to a repo
      // in the chosen folder, or the current repo would stay selected.
      const chosenRoot = listed.roots[0]?.replace(/\/+$/, '') ?? ''
      const reposInRoot = listed.repos.filter(
        (r) => r.path === chosenRoot || r.path.startsWith(`${chosenRoot}/`),
      )
      const next =
        reposInRoot.find((r) => r.path === chosenRoot)?.path ??
        pickInitialRepo(reposInRoot)
      if (!next) {
        setError('No repos found in that directory.')
        return
      }
      await loadRepo(next)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to change directory')
    } finally {
      setLoading(false)
    }
  }

  if (loading && !meta && repos.length === 0) {
    return (
      <div className="app-shell">
        <div className="main-layout">
          <aside className="commit-list">
            <div className="commit-list-header">
              <div className="commit-list-heading">
                <h1 className="commit-list-title">Branch Review</h1>
              </div>
            </div>
          </aside>
          <main className="main-pane">
            <div className="page-loading" role="status" aria-live="polite">
              <span className="page-loading-spinner" aria-hidden="true" />
              <p className="page-loading-text">Loading repositories…</p>
            </div>
          </main>
        </div>
      </div>
    )
  }

  const noRepos = repos.length === 0

  async function toggleAutoApply(checked: boolean) {
    if (!ready) {
      return
    }
    setSavingConfig(true)
    setError(null)
    try {
      const { config } = await saveConfig({
        baseBranch: baseDraft.trim(),
        reviewBranch: reviewDraft.trim(),
        autoApply: checked,
        autoApplyDriver: meta?.config?.autoApplyDriver,
        autoApplyDelaySeconds: meta?.config?.autoApplyDelaySeconds ?? 0,
      })
      setMeta((current) => (current ? { ...current, config } : current))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to update auto-apply')
    } finally {
      setSavingConfig(false)
    }
  }

  async function changeApplyDriver(driver: ApplyDriver) {
    if (!ready) {
      return
    }
    setSavingConfig(true)
    setError(null)
    try {
      const { config } = await saveConfig({
        baseBranch: baseDraft.trim(),
        reviewBranch: reviewDraft.trim(),
        autoApply: meta?.config?.autoApply,
        autoApplyDriver: driver,
        autoApplyDelaySeconds: meta?.config?.autoApplyDelaySeconds ?? 0,
      })
      setMeta((current) => (current ? { ...current, config } : current))
      // Re-check, so the hint reflects an install or login done since the page loaded.
      fetchApplyDrivers(true)
        .then(setApplyDrivers)
        .catch(() => {
          /* keep the last report */
        })
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to change the apply agent')
    } finally {
      setSavingConfig(false)
    }
  }

  async function runApplyReviewFixes() {
    if (!ready || applyingReviewFixes) {
      return
    }
    const confirmed = window.confirm(
      'This will give every open comment to the apply agent in one run. The agent may split, combine or reorder commits to satisfy all of them. If two comments conflict, nothing is applied. Then it moves each "fix(review):" commit into the commit it applies to, applies edited commit messages, and rewrites the review branch. The old tip is saved under refs/branch-review/backup. This can take several minutes. Are you sure you want to do this?',
    )
    if (!confirmed) {
      return
    }
    setApplyingReviewFixes(true)
    setError(null)

    let messageEditsDropped = 0
    try {
      const result = await applyReviewFixes()
      messageEditsDropped = result.messageEditsDropped
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Failed to apply review fixes'
      // The agent may have added fix commits or marked comments as failed before the error.
      await loadReviewData().catch(() => {})
      setError(message)
      setApplyingReviewFixes(false)
      return
    }

    // Apply already rewrote the branch. Refresh config tips, then reload. A reload
    // failure must not look like the apply itself failed.
    try {
      const reviewBranch = reviewDraft.trim()
      const baseBranch = baseDraft.trim()
      if (reviewBranch && baseBranch) {
        const { config } = await saveConfig({
          baseBranch,
          reviewBranch,
          autoApply: meta?.config?.autoApply,
          autoApplyDriver: meta?.config?.autoApplyDriver,
          autoApplyDelaySeconds: meta?.config?.autoApplyDelaySeconds ?? 0,
        })
        setMeta((current) => (current ? { ...current, config } : current))
      } else {
        setMeta(await fetchMeta())
      }
      await loadReviewData()
      if (messageEditsDropped > 0) {
        setError(
          `${messageEditsDropped} commit message edit(s) were dropped, because the agent rewrote those commits. Check the new messages and edit them again if needed.`,
        )
      }
    } catch (e) {
      const detail = e instanceof Error ? e.message : 'Unknown error'
      setError(`Review fixes applied, but the view failed to refresh: ${detail}`)
    } finally {
      setApplyingReviewFixes(false)
    }
  }

  const selected =
    visibleCommits.find((c) => c.sha === selectedSha) ??
    (deepLinkPinnedSha
      ? (commits.find((c) => c.sha === deepLinkPinnedSha) ?? null)
      : null)
  const selectedIndex = selected ? commits.findIndex((c) => c.sha === selected.sha) : -1
  const visibleIndex = selected
    ? visibleCommits.findIndex((c) => c.sha === selected.sha)
    : -1
  const prevVisible =
    visibleIndex > 0 ? visibleCommits[visibleIndex - 1] : undefined
  const nextVisible =
    visibleIndex >= 0 && visibleIndex < visibleCommits.length - 1
      ? visibleCommits[visibleIndex + 1]
      : undefined

  const branchControls = (
    <div className="branch-controls">
      <div className="field">
        <label htmlFor="repo-path">Repo</label>
        <select
          id="repo-path"
          value={repoPath ?? ''}
          onChange={(e) => {
            void onRepoChange(e.target.value)
          }}
        >
          {noRepos ? (
            <option value="" disabled>
              No repos
            </option>
          ) : null}
          <option value={CHANGE_DIRECTORY_VALUE}>Change directory…</option>
          {repos.map((r) => (
            <option key={r.path} value={r.path} title={r.path}>
              {r.name}
            </option>
          ))}
        </select>
      </div>
      <div className="field">
        <label htmlFor="review-branch">Review branch</label>
        <select
          id="review-branch"
          value={reviewDraft}
          onChange={(e) => {
            baseLockedRef.current = false
            setReviewDraft(e.target.value)
          }}
          disabled={!meta}
        >
          {reviewDraft === REVIEW_BRANCH_PLACEHOLDER ? (
            <option value={REVIEW_BRANCH_PLACEHOLDER} disabled>
              Select branch
            </option>
          ) : null}
          <BranchOptionGroups local={reviewOptions.local} remote={reviewOptions.remote} />
        </select>
      </div>
      <div className="field">
        <label htmlFor="base-branch">Compare to</label>
        <select
          id="base-branch"
          value={baseDraft}
          onChange={(e) => {
            baseLockedRef.current = true
            setBaseDraft(e.target.value)
          }}
          disabled={!meta}
        >
          <BranchOptionGroups local={baseOptions.local} remote={baseOptions.remote} />
        </select>
      </div>
      <label className="commit-filter-toggle auto-apply-toggle">
        <input
          type="checkbox"
          className="visually-hidden"
          checked={autoApplyEnabled}
          disabled={!ready}
          onChange={(e) => void toggleAutoApply(e.target.checked)}
        />
        <CheckboxIcon checked={autoApplyEnabled} />
        Auto Apply Changes
        <span
          className="auto-apply-info"
          role="img"
          aria-label="What Auto Apply Changes does"
          title="Adds commits with the requested changes or comment replies for questions."
          onClick={(event) => {
            event.preventDefault()
            event.stopPropagation()
          }}
          onMouseDown={(event) => {
            event.preventDefault()
            event.stopPropagation()
          }}
        >
          <InfoIcon className="auto-apply-info-icon" />
        </span>
      </label>
      <div className="field">
        <label htmlFor="apply-driver">Apply with</label>
        <select
          id="apply-driver"
          value={chosenDriver}
          disabled={!ready || savingConfig}
          onChange={(e) => void changeApplyDriver(e.target.value as ApplyDriver)}
        >
          {(['cursor', 'claude'] as const).map((driver) => {
            const status = applyDrivers?.drivers.find((entry) => entry.driver === driver)
            const label = status?.label ?? (driver === 'cursor' ? 'Cursor Agent' : 'Claude Code')
            return (
              <option key={driver} value={driver}>
                {status && !status.installed ? `${label} (not installed)` : label}
              </option>
            )
          })}
        </select>
        {driverHint ? <p className="apply-driver-hint">{driverHint}</p> : null}
      </div>
      <button
        type="button"
        className="btn ghost apply-review-fixes-button"
        title={
          'Give every open comment to the apply agent (it may split, combine or reorder commits), fold each "fix(review):" commit into its target commit, apply edited commit subjects and bodies, and rewrite the review branch.'
        }
        disabled={!ready || applyingReviewFixes}
        onClick={() => void runApplyReviewFixes()}
      >
        {applyingReviewFixes ? 'Applying…' : 'Apply review fixes'}
      </button>
      {savingConfig ? <span className="muted updating-label">Updating…</span> : null}
    </div>
  )

  return (
    <div className="app-shell">
      {error ? <p className="error banner">{error}</p> : null}

      <div className={`main-layout${commitsCollapsed ? ' commits-collapsed' : ''}`}>
        <aside className={`commit-list${commitsCollapsed ? ' is-collapsed' : ''}`}>
          <div className="commit-list-header">
            {commitsCollapsed ? (
              <button
                type="button"
                className="commit-list-toggle"
                aria-expanded={false}
                title="Show commits"
                onClick={() => setCommitsCollapsed(false)}
              >
                <svg
                  className="commit-list-toggle-icon"
                  viewBox="0 0 16 16"
                  aria-hidden="true"
                >
                  <path
                    d="M6.5 3.25 11 8l-4.5 4.75"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                <span className="visually-hidden">Show commits</span>
              </button>
            ) : (
              <>
                <div className="commit-list-heading">
                  <h1 className="commit-list-title">Branch Review</h1>
                  <a
                    className="commit-list-help"
                    href="https://github.com/mpetrovich-north/branch-review"
                    target="_blank"
                    rel="noopener noreferrer"
                    title="Project on GitHub"
                  >
                    <svg
                      className="commit-list-help-icon"
                      viewBox="0 0 16 16"
                      aria-hidden="true"
                    >
                      <circle
                        cx="8"
                        cy="8"
                        r="6.25"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.25"
                      />
                      <circle cx="8" cy="5.35" r="0.7" fill="currentColor" />
                      <path
                        d="M8 7.25v4"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.25"
                        strokeLinecap="round"
                      />
                    </svg>
                    <span className="visually-hidden">Project on GitHub</span>
                  </a>
                  <button
                    type="button"
                    className="theme-toggle"
                    title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
                    aria-label={
                      theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'
                    }
                    onClick={() => setTheme(toggleStoredTheme())}
                  >
                    {theme === 'dark' ? <SunIcon /> : <MoonIcon />}
                  </button>
                </div>
                <button
                  type="button"
                  className="commit-list-toggle"
                  aria-expanded={true}
                  aria-controls="commit-list-body"
                  title="Hide commits"
                  onClick={() => setCommitsCollapsed(true)}
                >
                  <svg
                    className="commit-list-toggle-icon"
                    viewBox="0 0 16 16"
                    aria-hidden="true"
                  >
                    <path
                      d="M9.5 3.25 5 8l4.5 4.75"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                  <span className="visually-hidden">Hide commits</span>
                </button>
              </>
            )}
          </div>

          {!commitsCollapsed ? branchControls : null}

          {!commitsCollapsed ? (
            <div id="commit-list-body" className="commit-list-body">
              {noRepos ? null : !meta ? (
                <p className="empty">Loading repository…</p>
              ) : !ready ? null : (
                <>
                  <div className="commit-list-branch">
                    <h2 className="commit-list-branch-name" title={reviewDraft}>
                      {reviewDraft}
                    </h2>
                    <div className="commit-list-branch-meta">
                      <p
                        className="commit-list-branch-vs"
                        title={`vs. ${baseDraft.trim()}`}
                      >
                        vs. {baseDraft.trim()}
                      </p>
                      {branchStats ? <DiffStat {...branchStats} /> : null}
                    </div>
                  </div>
                  {commits.length === 0 ? (
                    <p className="empty">No commits ahead of the base branch.</p>
                  ) : (
                    <>
                      <div
                        className={`commit-list-count${commitsScrolled ? ' is-scrolled' : ''}`}
                      >
                        <span>
                          {commits.length} {commits.length === 1 ? 'commit' : 'commits'}
                        </span>
                        <span className="commit-list-filters">
                          <label
                            className="commit-filter-toggle"
                            title="Show reviewed commits"
                          >
                            <input
                              type="checkbox"
                              className="visually-hidden"
                              checked={showReviewed}
                              onChange={(e) => setShowReviewed(e.target.checked)}
                            />
                            <CheckboxIcon checked={showReviewed} />
                            Reviewed
                          </label>
                          <label className="commit-filter-toggle" title="Show merge commits">
                            <input
                              type="checkbox"
                              className="visually-hidden"
                              checked={showMerges}
                              onChange={(e) => setShowMerges(e.target.checked)}
                            />
                            <CheckboxIcon checked={showMerges} />
                            Merges
                          </label>
                        </span>
                      </div>
                      {visibleCommits.length === 0 ? (
                        <p className="empty">No commits to show.</p>
                      ) : (
                        <div
                          className="commit-list-scroll"
                          onScroll={(e) => {
                            setCommitsScrolled(e.currentTarget.scrollTop > 0)
                          }}
                        >
                          <ol>
                            {commits.map((c) => {
                              if (!showReviewed && reviewedSet.has(c.sha)) return null
                              if (!showMerges && c.isMerge) return null
                              const commentCount = commentCountBySha.get(c.sha) ?? 0
                              const editedMessage = hasMessageEdit(messageEdits[c.sha])
                              const openCommentCount = editedMessage
                                ? commentCount - 1
                                : commentCount
                              const commentCountTitle = editedMessage
                                ? openCommentCount > 0
                                  ? `${openCommentCount} comment${
                                      openCommentCount === 1 ? '' : 's'
                                    }, commit message edited`
                                  : 'Commit message edited'
                                : `${commentCount} comment${commentCount === 1 ? '' : 's'}`
                              return (
                                <li key={c.sha}>
                                  <button
                                    type="button"
                                    className={c.sha === selectedSha ? 'active' : ''}
                                    onClick={() => {
                                      setSeedFilePath(null)
                                      setSelectedSha(c.sha)
                                      window.scrollTo(0, 0)
                                    }}
                                  >
                                    <span
                                      className={`idx${reviewedSet.has(c.sha) ? ' is-reviewed' : ''}`}
                                    >
                                      {reviewedSet.has(c.sha) ? (
                                        <CheckIcon
                                          className="commit-list-type-icon"
                                          title="Reviewed"
                                        />
                                      ) : c.isMerge ? (
                                        <MergeIcon
                                          className="commit-list-type-icon"
                                          title="Merge commit"
                                        />
                                      ) : (
                                        <CommitIcon
                                          className="commit-list-type-icon"
                                          title="Commit"
                                        />
                                      )}
                                    </span>
                                    <span className="subject">
                                      {messageEdits[c.sha]?.subject ?? c.subject}
                                    </span>
                                    <span className="sha-row">
                                      <span className="sha-row-main">
                                        <code className="sha">{c.shortSha}</code>
                                        {commentCount > 0 ? (
                                          <span
                                            className="commit-list-comments"
                                            title={commentCountTitle}
                                          >
                                              <CommentBubbleIcon solid />
                                            <span>{commentCount}</span>
                                          </span>
                                        ) : null}
                                      </span>
                                      <DiffStat {...c.stats} />
                                    </span>
                                  </button>
                                </li>
                              )
                            })}
                          </ol>
                        </div>
                      )}
                    </>
                  )}
                </>
              )}
            </div>
          ) : null}
        </aside>

        <main className="main-pane">
          {noRepos ? (
            <p className="empty">No repos found in that directory.</p>
          ) : showSetupHint ? (
            <div className="setup-hint">
              <svg
                className="setup-hint-arrow"
                width="36"
                height="16"
                viewBox="0 0 36 16"
                fill="none"
                xmlns="http://www.w3.org/2000/svg"
                aria-hidden="true"
              >
                <path
                  d="M34 8H6M10 3.5 4 8l6 4.5"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              <p className="setup-hint-text">Select a review branch to begin</p>
            </div>
          ) : !meta || !ready ? (
            meta ? (
              <p className="muted setup-wait">Select a review branch to begin</p>
            ) : (
              <div className="page-loading" role="status" aria-live="polite">
                <span className="page-loading-spinner" aria-hidden="true" />
                <p className="page-loading-text">Loading repository…</p>
              </div>
            )
          ) : selected ? (
            diffLoading ? (
              <div className="page-loading" role="status" aria-live="polite">
                <span className="page-loading-spinner" aria-hidden="true" />
                <p className="page-loading-text">Loading diff…</p>
              </div>
            ) : (
              <CommitReview
                commit={selected}
                files={files}
                comments={comments}
                autoApplyEnabled={autoApplyEnabled}
                messageEdit={messageEdits[selected.sha]}
                reviewed={reviewedSet.has(selected.sha)}
                onReviewFileChange={(file) => {
                  setComments(file.comments)
                  setMessageEdits(file.messageEdits ?? {})
                  setReviewedShas(file.reviewedShas ?? [])
                }}
                initialFilePath={seedFilePath}
                onFilePathChange={setActiveFilePath}
                nav={{
                  index: selectedIndex,
                  total: commits.length,
                  canPrev: Boolean(prevVisible),
                  canNext: Boolean(nextVisible),
                  onPrev: () => {
                    if (!prevVisible) return
                    setSeedFilePath(null)
                    setSelectedSha(prevVisible.sha)
                    window.scrollTo(0, 0)
                  },
                  onNext: () => {
                    if (!nextVisible) return
                    setSeedFilePath(null)
                    setSelectedSha(nextVisible.sha)
                    window.scrollTo(0, 0)
                  },
                }}
              />
            )
          ) : (
            <p className="empty">Select a commit to review.</p>
          )}
        </main>
      </div>
    </div>
  )
}
