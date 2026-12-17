import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  fetchApplyDrivers,
  fetchBranches,
  fetchComments,
  fetchCommits,
  fetchDiff,
  fetchMeta,
  fetchRepos,
  fetchSuggestedBase,
  getActiveRepoPath,
  pickRepoRoot,
  readStoredRepoPath,
  applyOpenComments,
  cleanupReviewCommits,
  saveConfig,
  setActiveRepoPath,
  setReviewed,
} from './api'
import {
  countOpenCommentsBySha,
  countResolvedCommentsBySha,
  hasMessageEdit,
} from './comments'
import { CommentCount } from './CommentCount'
import { CommitReview } from './CommitReview'
import { BranchNameCopy, CommitShaCopy } from './CommitShaCopy'
import {
  areAllCommitsReviewed,
  countUnreviewed,
  filterCommits,
  parseCommitFilter,
  planBulkReviewToggle,
  sumCommitStats,
  type CommitFilter,
} from './commitFilter'
import { DiffStat } from './DiffStat'
import { FileCount } from './FileCount'
import { findRefreshedBase } from './branchRefresh'
import { RefreshIcon, SealCheckIcon } from './icons'
import type {
  ApplyDriver,
  Comment,
  CommitSummary,
  DiffFile,
  DriversReport,
  DriverStatus,
  MessageEdit,
  MetaResponse,
  RepoInfo,
} from './types'
import { ApplyControls } from './ApplyControls'
import {
  countCommentsToApply,
  hasApplyingComments,
  hasPendingCommitCleanups,
  type ApplyButtonAction,
} from './applyButtonState'
import { missingAgentMessage } from './agentLabels'
import { isInternalReviewBranch } from './internal-branches'
import { parseViewUrl, replaceViewUrl } from './viewUrl'
import './App.css'

/** One line under the agent picker, or null when nothing needs fixing. */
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
const LOAD_ALL_REMOTES_VALUE = '__load_all_remotes__'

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

const COMMIT_FILTER_KEY = 'branch-review.commitFilter'

function readStoredCommitFilter(): CommitFilter {
  try {
    return parseCommitFilter(localStorage.getItem(COMMIT_FILTER_KEY))
  } catch {
    return parseCommitFilter(null)
  }
}

function writeStoredCommitFilter(filter: CommitFilter): void {
  try {
    localStorage.setItem(COMMIT_FILTER_KEY, filter)
  } catch {
    /* ignore */
  }
}

type CommitFilterTab = {
  value: CommitFilter
  label: string
  title: string
  ariaLabel: string
}

function buildCommitFilterTabs(
  totalCount: number,
  unreviewedCount: number,
): CommitFilterTab[] {
  const tabs: CommitFilterTab[] = [
    {
      value: 'all',
      label: 'All',
      title: 'Show all commits',
      ariaLabel: `All, ${formatCommitCount(totalCount)}`,
    },
    {
      value: 'unreviewed',
      label: `${unreviewedCount} Unreviewed`,
      title: 'Show only unreviewed commits',
      ariaLabel: `Unreviewed, ${formatCommitCount(unreviewedCount)}`,
    },
  ]
  return tabs
}

function formatCommitCount(count: number): string {
  return `${count} ${count === 1 ? 'commit' : 'commits'}`
}

const COMMIT_TOTAL_TITLES: Record<CommitFilter, string> = {
  all: 'Sum of the changes in all commits',
  unreviewed: 'Sum of the changes in unreviewed commits',
}

const COMMIT_EMPTY_MESSAGES: Record<CommitFilter, string> = {
  all: 'No commits',
  unreviewed: 'No unreviewed commits',
}

export default function App() {
  const [repos, setRepos] = useState<RepoInfo[]>([])
  const [repoPath, setRepoPath] = useState<string | null>(null)
  const [meta, setMeta] = useState<MetaResponse | null>(null)
  const [allRemoteBranches, setAllRemoteBranches] = useState<string[] | null>(null)
  const [loadingAllRemotes, setLoadingAllRemotes] = useState(false)
  const [refreshingBranches, setRefreshingBranches] = useState<'branch' | 'base' | null>(null)
  const [baseDraft, setBaseDraft] = useState('main')
  const [reviewDraft, setReviewDraft] = useState('')
  const [commits, setCommits] = useState<CommitSummary[]>([])
  const [selectedSha, setSelectedSha] = useState<string | null>(null)
  const [files, setFiles] = useState<DiffFile[]>([])
  const [comments, setComments] = useState<Comment[]>([])
  const [messageEdits, setMessageEdits] = useState<Record<string, MessageEdit>>({})
  const [reviewedShas, setReviewedShas] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [diffLoading, setDiffLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [resolvingBase, setResolvingBase] = useState(false)
  const [savingConfig, setSavingConfig] = useState(false)
  const [applyDrivers, setApplyDrivers] = useState<DriversReport | null>(null)
  const [applyingAction, setApplyingAction] = useState<'apply-comments' | 'cleanup-commits' | null>(
    null,
  )
  const [commitsCollapsed, setCommitsCollapsedState] = useState(readStoredCommitsCollapsed)
  const [activeFilePath, setActiveFilePath] = useState<string | null>(
    () => parseViewUrl().filePath,
  )
  const [seedFilePath, setSeedFilePath] = useState<string | null>(
    () => parseViewUrl().filePath,
  )
  const [commitsScrolled, setCommitsScrolled] = useState(false)
  const [commitFilter, setCommitFilter] = useState<CommitFilter>(readStoredCommitFilter)
  const [bulkReviewing, setBulkReviewing] = useState(false)
  const hydrated = useRef(false)
  const baseSuggestGen = useRef(0)
  const configSaveGen = useRef(0)
  const autoApplyToggleInFlight = useRef(false)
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
    setCommits(keepPreviousIfEqual(commitRes.commits))
    setComments(keepPreviousIfEqual(commentRes.comments))
    setMessageEdits(keepPreviousIfEqual(commentRes.messageEdits ?? {}))
    setReviewedShas(keepPreviousIfEqual(commentRes.reviewedShas ?? []))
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
        autoApplyModel: current.config?.autoApplyModel,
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
      baseSuggestGen.current += 1
      configSaveGen.current += 1
      baseLockedRef.current = false
      setResolvingBase(false)
      setError(null)
      setCommits([])
      setFiles([])
      setComments([])
      setMessageEdits({})
      setSelectedSha(null)
      setReviewDraft(REVIEW_BRANCH_PLACEHOLDER)
      setBaseDraft('')
      setAllRemoteBranches(null)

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

  const selectReviewBranch = useCallback(async (nextReview: string) => {
    const requestedRepo = getActiveRepoPath()
    const gen = ++baseSuggestGen.current
    configSaveGen.current += 1
    baseLockedRef.current = false
    setReviewDraft(nextReview)

    const trimmed = nextReview.trim()
    if (!trimmed || !requestedRepo) {
      setResolvingBase(false)
      return
    }

    setResolvingBase(true)
    setError(null)
    try {
      const res = await fetchSuggestedBase(trimmed)
      if (baseSuggestGen.current !== gen || getActiveRepoPath() !== requestedRepo) return
      if (!baseLockedRef.current && res.suggestedBase?.baseBranch) {
        setBaseDraft(res.suggestedBase.baseBranch)
      }
    } catch {
      /* keep prior base */
    } finally {
      if (baseSuggestGen.current === gen && getActiveRepoPath() === requestedRepo) {
        setResolvingBase(false)
      }
    }
  }, [])

  useEffect(() => {
    if (!hydrated.current || !meta || !getActiveRepoPath() || resolvingBase) return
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
    setSavingConfig(true)
    setError(null)
    saveConfig({
      baseBranch,
      reviewBranch,
      autoApply: meta?.config?.autoApply,
      autoApplyDriver: meta?.config?.autoApplyDriver,
      autoApplyModel: meta?.config?.autoApplyModel,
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

    return () => {
      cancelled = true
    }
  }, [reviewDraft, baseDraft, resolvingBase, meta, loadReviewData, repoPath])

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
      if (url.reviewBranch && url.baseBranch) {
        baseSuggestGen.current += 1
        baseLockedRef.current = true
        setResolvingBase(false)
        setReviewDraft(url.reviewBranch)
        setBaseDraft(url.baseBranch)
      } else if (url.reviewBranch) {
        void selectReviewBranch(url.reviewBranch)
      } else if (url.baseBranch) {
        baseSuggestGen.current += 1
        baseLockedRef.current = true
        setResolvingBase(false)
        setBaseDraft(url.baseBranch)
      }
      if (url.commitSha && commits.length > 0) {
        const sha = matchCommitSha(commits, url.commitSha)
        if (sha) setSelectedSha(sha)
      }
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [repos, repoPath, commits, loadRepo, selectReviewBranch])

  useEffect(() => {
    if (!repoPath || !hydrated.current || resolvingBase) return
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
  }, [repoPath, repos, reviewDraft, baseDraft, resolvingBase, selectedSha, activeFilePath])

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

  const localBranches = meta?.branches.local
  const reviewOptions = useMemo(
    () =>
      partitionBranchOptions(
        localBranches ? { local: localBranches, remote: [] } : undefined,
        reviewDraft && reviewDraft !== REVIEW_BRANCH_PLACEHOLDER ? reviewDraft : null,
      ),
    [localBranches, reviewDraft],
  )

  const remoteBranches = allRemoteBranches ?? meta?.branches.remote
  const baseOptions = useMemo(
    () =>
      partitionBranchOptions(
        localBranches && remoteBranches
          ? { local: localBranches, remote: remoteBranches }
          : undefined,
        baseDraft,
      ),
    [localBranches, remoteBranches, baseDraft],
  )

  const reviewedSet = useMemo(() => new Set(reviewedShas), [reviewedShas])

  const commentCountBySha = useMemo(
    () => countOpenCommentsBySha(comments, messageEdits),
    [comments, messageEdits],
  )

  const resolvedCommentCountBySha = useMemo(
    () => countResolvedCommentsBySha(comments),
    [comments],
  )

  const visibleCommits = useMemo(
    () => filterCommits(commits, commitFilter, reviewedSet),
    [commits, commitFilter, reviewedSet],
  )

  const commitTotal = useMemo(() => sumCommitStats(visibleCommits), [visibleCommits])

  const allVisibleReviewed = useMemo(
    () => areAllCommitsReviewed(visibleCommits, reviewedSet),
    [visibleCommits, reviewedSet],
  )

  const commitFilterTabs = useMemo(
    () => buildCommitFilterTabs(commits.length, countUnreviewed(commits, reviewedSet)),
    [commits, reviewedSet],
  )

  const bulkReviewLabel = allVisibleReviewed
    ? 'Mark all listed commits as unreviewed'
    : 'Mark all listed commits as reviewed'

  function changeCommitFilter(filter: CommitFilter) {
    setCommitFilter(filter)
    writeStoredCommitFilter(filter)
  }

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
  const commentsToApplyCount = countCommentsToApply(comments)
  const hasCleanupChanges = hasPendingCommitCleanups({ commits, messageEdits })
  const anyCommentApplying = hasApplyingComments(comments)
  const activeApplyingAction =
    applyingAction ?? (anyCommentApplying ? 'apply-comments' : null)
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
      })
      .catch(() => {
        /* keep last commit list */
      })
  }, [comments, commits, ready, autoApplyEnabled])

  useEffect(() => {
    if (!ready || !getActiveRepoPath() || resolvingBase || savingConfig) {
      return
    }
    const handle = window.setInterval(() => {
      loadReviewData().catch(() => {
        /* keep last snapshot */
      })
    }, 3000)
    return () => window.clearInterval(handle)
  }, [ready, repoPath, resolvingBase, savingConfig, loadReviewData])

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

  async function loadAllRemoteBranches() {
    const requestedRepo = repoPath
    setLoadingAllRemotes(true)
    try {
      const { branches } = await fetchBranches('all')
      if (getActiveRepoPath() === requestedRepo) setAllRemoteBranches(branches.remote)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load remote branches')
    } finally {
      setLoadingAllRemotes(false)
    }
  }

  async function refreshBranches(button: 'branch' | 'base') {
    const requestedRepo = repoPath
    const remotes = allRemoteBranches ? 'all' : 'mine'
    setRefreshingBranches(button)
    try {
      const { branches } = await fetchBranches(remotes)
      if (getActiveRepoPath() !== requestedRepo) return
      setMeta((m) => (m ? { ...m, branches } : m))
      if (allRemoteBranches) setAllRemoteBranches(branches.remote)
      if (button === 'base') await reselectBase(requestedRepo)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to refresh branches')
    } finally {
      setRefreshingBranches(null)
    }
  }

  async function reselectBase(requestedRepo: string | null) {
    const reviewBranch = reviewDraft.trim()
    if (!reviewBranch) return
    const { suggestedBase } = await fetchSuggestedBase(reviewBranch)
    if (getActiveRepoPath() !== requestedRepo) return
    const refreshedBase = findRefreshedBase(suggestedBase, baseDraft)
    if (refreshedBase) selectBase(refreshedBase)
  }

  function selectBase(base: string) {
    baseSuggestGen.current += 1
    baseLockedRef.current = true
    setResolvingBase(false)
    setBaseDraft(base)
  }

  async function changeScanDirectory() {
    setLoading(true)
    setError(null)
    baseSuggestGen.current += 1
    configSaveGen.current += 1
    setResolvingBase(false)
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

  function isDriverMissing(driver: ApplyDriver): boolean {
    return applyDrivers?.drivers.find((status) => status.driver === driver)?.installed === false
  }

  /** Explains the missing agent. Returns the installed agent to keep, or null when none is. */
  function explainMissingDriver(driver: ApplyDriver): ApplyDriver | null {
    window.alert(missingAgentMessage(driver))
    const installed = (['cursor', 'claude'] as const).filter((entry) => !isDriverMissing(entry))
    return installed.find((entry) => entry === chosenDriver) ?? installed[0] ?? null
  }

  async function toggleAutoApply(checked: boolean) {
    if (!ready) {
      return
    }
    if (checked && isDriverMissing(chosenDriver)) {
      window.alert(missingAgentMessage(chosenDriver))
      return
    }
    if (autoApplyToggleInFlight.current) {
      return
    }
    autoApplyToggleInFlight.current = true
    setError(null)
    const previous = meta?.config?.autoApply
    setMeta((current) =>
      current?.config ? { ...current, config: { ...current.config, autoApply: checked } } : current,
    )
    try {
      const { config } = await saveConfig({
        baseBranch: baseDraft.trim(),
        reviewBranch: reviewDraft.trim(),
        autoApply: checked,
        autoApplyDriver: meta?.config?.autoApplyDriver,
        autoApplyModel: meta?.config?.autoApplyModel,
        autoApplyDelaySeconds: meta?.config?.autoApplyDelaySeconds ?? 0,
      })
      setMeta((current) => (current ? { ...current, config } : current))
    } catch (e) {
      setMeta((current) =>
        current?.config
          ? { ...current, config: { ...current.config, autoApply: previous } }
          : current,
      )
      setError(e instanceof Error ? e.message : 'Failed to update auto-apply')
    } finally {
      autoApplyToggleInFlight.current = false
    }
  }

  async function toggleReviewed(sha: string) {
    setError(null)
    try {
      const file = await setReviewed(sha, !reviewedSet.has(sha))
      setReviewedShas(file.reviewedShas ?? [])
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to update reviewed state')
    }
  }

  async function toggleAllVisibleReviewed() {
    if (bulkReviewing || visibleCommits.length === 0) {
      return
    }
    const plan = planBulkReviewToggle(visibleCommits, reviewedSet)
    if (plan.shas.length === 0) {
      return
    }
    setBulkReviewing(true)
    setError(null)
    let latestReviewedShas: string[] | null = null
    try {
      for (const sha of plan.shas) {
        const file = await setReviewed(sha, plan.targetReviewed)
        latestReviewedShas = file.reviewedShas ?? []
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to update reviewed state')
    } finally {
      if (latestReviewedShas !== null) {
        setReviewedShas(latestReviewedShas)
      }
      setBulkReviewing(false)
    }
  }

  async function changeApplyDriver(requested: ApplyDriver) {
    if (!ready) {
      return
    }
    const driver = isDriverMissing(requested) ? explainMissingDriver(requested) : requested
    if (driver === null || driver === chosenDriver) {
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
        autoApplyModel: meta?.config?.autoApplyModel,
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

  async function changeApplyModel(nextModel: string) {
    if (!ready) {
      return
    }
    const normalized = nextModel.trim() || undefined
    if (normalized === meta?.config?.autoApplyModel) {
      return
    }
    setSavingConfig(true)
    setError(null)
    try {
      const { config } = await saveConfig({
        baseBranch: baseDraft.trim(),
        reviewBranch: reviewDraft.trim(),
        autoApply: meta?.config?.autoApply,
        autoApplyDriver: meta?.config?.autoApplyDriver,
        autoApplyModel: normalized,
        autoApplyDelaySeconds: meta?.config?.autoApplyDelaySeconds ?? 0,
      })
      setMeta((current) => (current ? { ...current, config } : current))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to change the apply model')
    } finally {
      setSavingConfig(false)
    }
  }

  async function runApplyAction(action: Exclude<ApplyButtonAction, null>) {
    if (!ready || applyingAction !== null) {
      return
    }
    if (action === 'apply-comments' && isDriverMissing(chosenDriver)) {
      window.alert(missingAgentMessage(chosenDriver))
      return
    }
    const confirmMessage =
      action === 'apply-comments'
        ? 'This will apply all open comments by adding new commits on top of the review branch. Existing commits, fixup commits, and commit message edits will not be rewritten yet. If any comment conflicts or cannot be applied, nothing is applied. This can take several minutes. Are you sure you want to do this?'
        : 'This will auto-squash fixup and "fix(review):" commits into their target commits, apply edited commit messages, and rewrite the review branch. If anything conflicts, nothing is applied. The old tip is saved under refs/branch-review/backup. This can take several minutes. Are you sure you want to do this?'
    const confirmed = window.confirm(confirmMessage)
    if (!confirmed) {
      return
    }
    setApplyingAction(action)
    setError(null)

    let messageEditsDropped = 0
    try {
      const result =
        action === 'apply-comments'
          ? await applyOpenComments()
          : await cleanupReviewCommits()
      messageEditsDropped = result.messageEditsDropped
    } catch (e) {
      const fallback =
        action === 'apply-comments'
          ? 'Failed to apply comments'
          : 'Failed to clean up commits'
      const message = e instanceof Error ? e.message : fallback
      // The agent may have recorded conflict replies or errors on comments before failing.
      await loadReviewData().catch(() => {})
      setError(message)
      setApplyingAction(null)
      return
    }

    // Apply already updated the branch. Refresh config tips, then reload. A reload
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
          autoApplyModel: meta?.config?.autoApplyModel,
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
      const prefix =
        action === 'apply-comments' ? 'Comments applied' : 'Commits cleaned up'
      setError(`${prefix}, but the view failed to refresh: ${detail}`)
    } finally {
      setApplyingAction(null)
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
      <div className="branch-fields">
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
            {repos.map((r) => (
              <option key={r.path} value={r.path} title={r.path}>
                {r.name}
              </option>
            ))}
            <option value={CHANGE_DIRECTORY_VALUE}>Other...</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="review-branch">Branch</label>
          <select
            id="review-branch"
            value={reviewDraft}
            onChange={(e) => {
              void selectReviewBranch(e.target.value)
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
          <button
            type="button"
            className="icon-button"
            title="Refresh branches"
            aria-label="Refresh branches"
            aria-busy={refreshingBranches === 'branch' || undefined}
            disabled={!meta || refreshingBranches !== null}
            onClick={() => void refreshBranches('branch')}
          >
            <RefreshIcon />
          </button>
        </div>
        <div className="field">
          <label htmlFor="base-branch">Base</label>
          <select
            id="base-branch"
            value={baseDraft}
            onChange={(e) => {
              if (e.target.value === LOAD_ALL_REMOTES_VALUE) {
                void loadAllRemoteBranches()
                return
              }
              selectBase(e.target.value)
            }}
            disabled={!meta || loadingAllRemotes}
          >
            <BranchOptionGroups local={baseOptions.local} remote={baseOptions.remote} />
            {allRemoteBranches ? null : (
              <option value={LOAD_ALL_REMOTES_VALUE}>Load all remote branches</option>
            )}
          </select>
          <button
            type="button"
            className="icon-button"
            title="Refresh base"
            aria-label="Refresh base"
            aria-busy={refreshingBranches === 'base' || undefined}
            disabled={!meta || refreshingBranches !== null}
            onClick={() => void refreshBranches('base')}
          >
            <RefreshIcon />
          </button>
        </div>
        <ApplyControls
          autoApply={autoApplyEnabled}
          openCommentCount={commentsToApplyCount}
          hasCleanupChanges={hasCleanupChanges}
          applying={activeApplyingAction !== null}
          applyingAction={activeApplyingAction}
          disabled={!ready}
          scopeKey={`${repoPath}:${reviewDraft}`}
          driver={chosenDriver}
          driverDisabled={savingConfig || resolvingBase}
          model={meta?.config?.autoApplyModel ?? ''}
          onApply={(action) => void runApplyAction(action)}
          onToggleAutoApply={(checked) => void toggleAutoApply(checked)}
          onChangeDriver={(driver) => void changeApplyDriver(driver)}
          onChangeModel={(nextModel) => void changeApplyModel(nextModel)}
        />
      </div>
      {driverHint ? <p className="apply-driver-hint">{driverHint}</p> : null}
      {savingConfig || resolvingBase ? (
        <span className="muted updating-label">Updating…</span>
      ) : null}
    </div>
  )

  return (
    <div className="app-shell">
      {error ? <p className="error banner">{error}</p> : null}

      <div className={`main-layout${commitsCollapsed ? ' commits-collapsed' : ''}`}>
        <aside
          className={`commit-list${commitsCollapsed ? ' is-collapsed' : ''}`}
          onClick={commitsCollapsed ? () => setCommitsCollapsed(false) : undefined}
        >
          <div className="commit-list-header">
            {commitsCollapsed ? (
              <button
                type="button"
                className="commit-list-toggle"
                aria-expanded={false}
                title="Show commits"
                onClick={(event) => {
                  event.stopPropagation()
                  setCommitsCollapsed(false)
                }}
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
                      <path
                        fill="currentColor"
                        d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8Z"
                      />
                    </svg>
                    <span className="visually-hidden">Project on GitHub</span>
                  </a>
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
                  {meta.config?.reviewBranch ? (
                    <BranchNameCopy branch={meta.config.reviewBranch} />
                  ) : null}
                  {commits.length === 0 ? (
                    <>
                      <h2 className="file-type-heading commit-list-section-heading">
                        0 Commits
                      </h2>
                      <p className="empty-state">No commits</p>
                    </>
                  ) : (
                    <>
                      <div className="commit-list-tabs" role="tablist" aria-label="Commit filter">
                        {commitFilterTabs.map((tab) => {
                          const isSelected = commitFilter === tab.value
                          return (
                            <button
                              key={tab.value}
                              type="button"
                              role="tab"
                              aria-selected={isSelected}
                              aria-label={tab.ariaLabel}
                              title={tab.title}
                              className={`commit-list-tab${isSelected ? ' active' : ''}`}
                              onClick={() => changeCommitFilter(tab.value)}
                            >
                              {tab.label}
                            </button>
                          )
                        })}
                      </div>
                      <div
                        className={`commit-list-count${commitsScrolled ? ' is-scrolled' : ''}`}
                      >
                        <h2 className="file-type-heading commit-list-section-heading">
                          {visibleCommits.length}{' '}
                          {visibleCommits.length === 1 ? 'Commit' : 'Commits'}
                        </h2>
                        <span className="commit-row-stats">
                          {visibleCommits.length > 0 ? (
                            <span
                              className="commit-list-total"
                              title={COMMIT_TOTAL_TITLES[commitFilter]}
                            >
                              <DiffStat {...commitTotal} />
                            </span>
                          ) : null}
                          <button
                            type="button"
                            className={`commit-reviewed${allVisibleReviewed ? ' is-reviewed' : ''}`}
                            title={bulkReviewLabel}
                            aria-label={bulkReviewLabel}
                            aria-pressed={allVisibleReviewed}
                            disabled={visibleCommits.length === 0 || bulkReviewing}
                            onClick={() => void toggleAllVisibleReviewed()}
                          >
                            <SealCheckIcon checked={allVisibleReviewed} />
                          </button>
                        </span>
                      </div>
                      {visibleCommits.length === 0 ? (
                        <p className="empty-state">{COMMIT_EMPTY_MESSAGES[commitFilter]}</p>
                      ) : (
                        <div
                          className="commit-list-scroll"
                          onScroll={(e) => {
                            setCommitsScrolled(e.currentTarget.scrollTop > 0)
                          }}
                        >
                          <ol>
                            {visibleCommits.map((c) => {
                              const reviewed = reviewedSet.has(c.sha)
                              const openCount = commentCountBySha.get(c.sha) ?? 0
                              const resolvedCount = resolvedCommentCountBySha.get(c.sha) ?? 0
                              const commentCount = openCount || resolvedCount
                              const onlyResolved = openCount === 0
                              const editedMessage = hasMessageEdit(messageEdits[c.sha])
                              const openCommentCount = editedMessage
                                ? openCount - 1
                                : openCount
                              const commentCountTitle = editedMessage
                                ? openCommentCount > 0
                                  ? `${openCommentCount} comment${
                                      openCommentCount === 1 ? '' : 's'
                                    }, commit message edited`
                                  : 'Commit message edited'
                                : onlyResolved
                                  ? `${resolvedCount} resolved comment${
                                      resolvedCount === 1 ? '' : 's'
                                    }`
                                  : `${openCount} comment${openCount === 1 ? '' : 's'}`
                              return (
                                <li
                                  key={c.sha}
                                  className={`commit-row${c.sha === selectedSha ? ' active' : ''}`}
                                  onClick={() => {
                                    setSeedFilePath(null)
                                    setSelectedSha(c.sha)
                                    window.scrollTo(0, 0)
                                  }}
                                >
                                  <button type="button" className="commit-select">
                                    <span className="subject">
                                      {messageEdits[c.sha]?.subject ?? c.subject}
                                    </span>
                                  </button>
                                  <span className="sha-row">
                                    <span className="sha-row-main">
                                      <CommitShaCopy sha={c.sha} shortSha={c.shortSha} />
                                    </span>
                                    <span className="commit-row-stats">
                                      <FileCount count={c.fileCount} />
                                      <DiffStat {...c.stats} />
                                      <CommentCount
                                        count={commentCount}
                                        resolved={onlyResolved}
                                        title={commentCountTitle}
                                      />
                                      <button
                                        type="button"
                                        className={`commit-reviewed${reviewed ? ' is-reviewed' : ''}`}
                                        title={reviewed ? 'Mark as not reviewed' : 'Mark as reviewed'}
                                        aria-label={
                                          reviewed ? 'Mark as not reviewed' : 'Mark as reviewed'
                                        }
                                        aria-pressed={reviewed}
                                        onClick={(e) => {
                                          e.stopPropagation()
                                          void toggleReviewed(c.sha)
                                        }}
                                      >
                                        <SealCheckIcon checked={reviewed} />
                                      </button>
                                    </span>
                                  </span>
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
                commentCount={commentCountBySha.get(selected.sha) ?? 0}
                resolvedCommentCount={resolvedCommentCountBySha.get(selected.sha) ?? 0}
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
            <p className="empty-state">Select a commit to review</p>
          )}
        </main>
      </div>
    </div>
  )
}

/** State updater that keeps the previous value when the polled data did not change, so the poll skips a re-render. */
function keepPreviousIfEqual<T>(next: T): (prev: T) => T {
  const nextKey = JSON.stringify(next)
  return (prev) => (JSON.stringify(prev) === nextKey ? prev : next)
}
