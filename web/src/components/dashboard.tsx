import { type MouseEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import {
  ArrowLeftIcon,
  CalendarDaysIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  FilmIcon,
  HeartIcon,
  ListChecksIcon,
  LoaderCircleIcon,
  LogOutIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  SettingsIcon,
  ShieldCheckIcon,
  Trash2Icon,
  TvIcon,
} from "lucide-react"

import { AdminPortal } from "@/components/admin-portal"
import { AccountSecurity } from "@/components/account-security"
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { MediaArtwork } from "@/components/media-artwork"
import { ProviderDiscovery } from "@/components/provider-discovery"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Separator } from "@/components/ui/separator"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { api, ApiError } from "@/lib/api"
import type { ApplicationRefreshResult } from "@/lib/application-state"
import { claimMutation, rejectedMutationFeedback, releaseMutation, staleMutationFeedback, type MutationFeedback } from "@/lib/mutation-feedback"
import { isPlainNavigationActivation } from "@/lib/navigation"
import type { DashboardData, Episode, EpisodeSort, LibraryItem, ReleaseItem, UnwatchedReleasePage, UpcomingItem } from "@/lib/types"

type DashboardProps = {
  data: DashboardData
  onRefresh: () => Promise<ApplicationRefreshResult>
  onLogout: () => void
  refreshMessage: string | null
  refreshing: boolean
}
type DashboardView = "home" | "library" | "discover" | "release-calendar" | "account" | "admin"
type LibraryMediaFilter = "ALL" | LibraryItem["type"]
type LibrarySort = "TITLE_ASC" | "LATEST_EPISODE_DESC" | "RELEASE_DESC" | "RELEASE_ASC"
type ReleaseWindowFilter = "ALL" | "UNWATCHED"
type WatchUpdate =
  | { status: "saved" | "blocked" | "unauthorized" }
  | { status: "incomplete"; message: string }

const emptyUnwatchedReleasePage: UnwatchedReleasePage = { items: [], total: 0, nextCursor: null }

const dashboardViews: Array<{ id: DashboardView; label: string }> = [
  { id: "home", label: "Home" },
  { id: "library", label: "Library" },
  { id: "discover", label: "Discover" },
  { id: "release-calendar", label: "Release Calendar" },
]

function getViewFromLocation(isAdmin: boolean): DashboardView {
  const view = window.location.hash.slice(1).split("/", 1)[0]
  if (view === "upcoming") return "release-calendar"
  if (view === "account") return "account"
  if (view === "admin") return isAdmin ? "admin" : "home"
  return dashboardViews.some((item) => item.id === view) ? view as DashboardView : "home"
}

function getLibraryMediaIdFromLocation() {
  const [view, mediaId] = window.location.hash.slice(1).split("/")
  if (view !== "library" || !mediaId) return null
  try {
    return decodeURIComponent(mediaId)
  } catch {
    return null
  }
}

export function Dashboard({ data, onRefresh, onLogout, refreshMessage, refreshing: applicationRefreshing }: DashboardProps) {
  const mainRef = useRef<HTMLElement>(null)
  const librarySearchRef = useRef<HTMLInputElement>(null)
  const focusRequestRef = useRef<"heading" | { mediaId: string } | null>(null)
  const currentLibraryMediaIdRef = useRef<string | null>(getLibraryMediaIdFromLocation())
  const [currentDate] = useState(() => new Date())
  const [activeView, setActiveView] = useState<DashboardView>(() => getViewFromLocation(data.user.isAdmin))
  const [libraryMediaId, setLibraryMediaId] = useState<string | null>(getLibraryMediaIdFromLocation)
  const [libraryQuery, setLibraryQuery] = useState("")
  const [libraryMediaType, setLibraryMediaType] = useState<LibraryMediaFilter>("ALL")
  const [librarySort, setLibrarySort] = useState<LibrarySort>("TITLE_ASC")
  const [librarySelectionMode, setLibrarySelectionMode] = useState(false)
  const [selectedLibraryIds, setSelectedLibraryIds] = useState<Set<string>>(() => new Set())
  const [libraryBulkUpdating, setLibraryBulkUpdating] = useState(false)
  const [releaseWindowFilter, setReleaseWindowFilter] = useState<ReleaseWindowFilter>("ALL")
  const [unwatchedReleasePage, setUnwatchedReleasePage] = useState<UnwatchedReleasePage>(emptyUnwatchedReleasePage)
  const [unwatchedLoading, setUnwatchedLoading] = useState(false)
  const [unwatchedError, setUnwatchedError] = useState<string | null>(null)
  const [unwatchedReloadToken, setUnwatchedReloadToken] = useState(0)
  const [syncMessage, setSyncMessage] = useState<string | null>(null)
  const [duplicateCleanupOpen, setDuplicateCleanupOpen] = useState(false)
  const [libraryMessage, setLibraryMessage] = useState<string | null>(null)
  const [recentEpisodeDialogOpen, setRecentEpisodeDialogOpen] = useState(false)
  const [markingRecentEpisodes, setMarkingRecentEpisodes] = useState(false)
  const [releaseWindowMessage, setReleaseWindowMessage] = useState<string | null>(null)
  const logoutPending = useRef(false)
  const logoutRetry = useRef<HTMLButtonElement>(null)
  const [loggingOut, setLoggingOut] = useState(false)
  const [logoutFailed, setLogoutFailed] = useState(false)
  const activeMutationsRef = useRef(new Set<string>())
  const mutationRetriesRef = useRef(new Map<string, () => Promise<void>>())
  const [pendingMutations, setPendingMutations] = useState<Set<string>>(() => new Set())
  const [mutationFeedback, setMutationFeedback] = useState<MutationFeedback | null>(null)
  const mutationsDisabled = refreshMessage !== null
  const libraryEmpty = !data.library?.length
  const writesBlocked = useRef(mutationsDisabled)
  useLayoutEffect(() => { writesBlocked.current = mutationsDisabled }, [mutationsDisabled])
  useLayoutEffect(() => {
    if (logoutFailed && !loggingOut) logoutRetry.current?.focus()
  }, [logoutFailed, loggingOut])
  const visibleLibrary = useMemo(() => {
    const normalizedLibraryQuery = libraryQuery.trim().toLowerCase()
    return [...(data.library ?? [])]
      .filter((item) => libraryMediaType === "ALL" || item.type === libraryMediaType)
      .filter((item) => !normalizedLibraryQuery || item.title.toLowerCase().includes(normalizedLibraryQuery))
      .sort((left, right) => {
        if (librarySort === "LATEST_EPISODE_DESC") return latestLibraryActivityTime(right) - latestLibraryActivityTime(left)
        if (librarySort === "RELEASE_DESC") return new Date(right.releaseDate).getTime() - new Date(left.releaseDate).getTime()
        if (librarySort === "RELEASE_ASC") return new Date(left.releaseDate).getTime() - new Date(right.releaseDate).getTime()
        return left.title.localeCompare(right.title)
      })
  }, [data.library, libraryMediaType, libraryQuery, librarySort])
  const selectedLibraryItem = useMemo(
    () => (data.library ?? []).find((item) => item.id === libraryMediaId) ?? null,
    [data.library, libraryMediaId]
  )
  const selectedLibraryItems = useMemo(
    () => (data.library ?? []).filter((item) => selectedLibraryIds.has(item.id)),
    [data.library, selectedLibraryIds]
  )
  const selectedWatchPending = selectedLibraryItems.some((item) =>
    pendingMutations.has(`movie:${item.id}`) || item.episodes.some((episode) => pendingMutations.has(`episode:${episode.id}`)),
  )
  const nextUpcoming = useMemo(
    () => data.upcoming.filter((item) => new Date(item.date).getTime() > currentDate.getTime()),
    [currentDate, data.upcoming]
  )
  const releaseWindowItems = useMemo(
    () => releaseWindowFilter === "UNWATCHED"
      ? unwatchedReleasePage.items
      : data.upcoming.filter((item) => isInCalendarWindow(item.date, currentDate)),
    [currentDate, data.upcoming, releaseWindowFilter, unwatchedReleasePage.items]
  )
  const recentUnwatchedEpisodes = useMemo(
    () => data.upcoming.filter((item) => item.kind === "EPISODE" && !item.watched && isRecentlyReleased(item.date, currentDate)),
    [currentDate, data.upcoming]
  )
  const recentWatchPending = recentUnwatchedEpisodes.some((episode) => pendingMutations.has(`episode:${episode.id}`))
  useEffect(() => {
    const syncView = (restoreFocus = false) => {
      if (window.location.hash.split("/", 1)[0] === "#upcoming") {
        window.history.replaceState(null, "", window.location.hash.replace("#upcoming", "#release-calendar"))
      }
      const nextView = getViewFromLocation(data.user.isAdmin)
      const nextLibraryMediaId = getLibraryMediaIdFromLocation()
      if (restoreFocus) {
        focusRequestRef.current = currentLibraryMediaIdRef.current && !nextLibraryMediaId
          ? { mediaId: currentLibraryMediaIdRef.current }
          : "heading"
      }
      currentLibraryMediaIdRef.current = nextLibraryMediaId
      setActiveView(nextView)
      setLibraryMediaId(nextLibraryMediaId)
    }
    syncView(false)
    const restoreView = () => syncView(true)
    window.addEventListener("hashchange", restoreView)
    window.addEventListener("popstate", restoreView)
    return () => {
      window.removeEventListener("hashchange", restoreView)
      window.removeEventListener("popstate", restoreView)
    }
  }, [data.user.isAdmin])

  useLayoutEffect(() => {
    const request = focusRequestRef.current
    if (!request) return
    focusRequestRef.current = null

    const target = request === "heading"
      ? mainRef.current?.querySelector<HTMLElement>("h1")
      : mainRef.current?.querySelector<HTMLElement>(`[data-library-title-id="${CSS.escape(request.mediaId)}"]`)
        ?? mainRef.current?.querySelector<HTMLElement>("#library-heading")
    if (!target) return
    if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1")
    target.focus({ preventScroll: true })
  }, [activeView, libraryMediaId])

  useEffect(() => {
    if (activeView !== "release-calendar" || releaseWindowFilter !== "UNWATCHED") return
    const controller = new AbortController()
    api<UnwatchedReleasePage>(unwatchedReleasePath(), { signal: controller.signal })
      .then((page) => {
        setUnwatchedReleasePage(page)
        setUnwatchedError(null)
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === "AbortError") return
        setUnwatchedError(error instanceof ApiError ? error.message : "Unwatched releases could not be loaded")
      })
      .finally(() => { if (!controller.signal.aborted) setUnwatchedLoading(false) })
    return () => controller.abort()
  }, [activeView, releaseWindowFilter, unwatchedReloadToken])

  function goToView(view: DashboardView) {
    if (activeView !== view) window.history.pushState(null, "", `#${view}`)
    focusRequestRef.current = "heading"
    currentLibraryMediaIdRef.current = null
    setActiveView(view)
    setLibraryMediaId(null)
    window.scrollTo({ top: 0, behavior: "auto" })
  }

  function navigate(event: MouseEvent<HTMLAnchorElement>, view: DashboardView) {
    if (!isPlainNavigationActivation(event)) return
    event.preventDefault()
    goToView(view)
  }

  function clearLibraryFilters() {
    setLibraryQuery("")
    setLibraryMediaType("ALL")
    librarySearchRef.current?.focus()
  }

  function openLibraryTitle(event: MouseEvent<HTMLAnchorElement>, mediaId: string) {
    if (!isPlainNavigationActivation(event)) return
    event.preventDefault()
    window.history.pushState(null, "", `#library/${encodeURIComponent(mediaId)}`)
    focusRequestRef.current = "heading"
    currentLibraryMediaIdRef.current = mediaId
    setActiveView("library")
    setLibraryMediaId(mediaId)
    window.scrollTo({ top: 0, behavior: "auto" })
  }

  function closeLibraryTitle() {
    window.history.pushState(null, "", "#library")
    focusRequestRef.current = libraryMediaId ? { mediaId: libraryMediaId } : "heading"
    currentLibraryMediaIdRef.current = null
    setLibraryMediaId(null)
    window.scrollTo({ top: 0, behavior: "auto" })
  }

  function mutationPending(key: string) {
    return pendingMutations.has(key)
  }

  function updatePendingMutations() {
    setPendingMutations(new Set(activeMutationsRef.current))
  }

  async function retryMutationRefresh(key: string, label: string, onFresh: () => void) {
    if (!claimMutation(activeMutationsRef.current, key)) return
    updatePendingMutations()
    try {
      const result = await onRefresh()
      if (result.status === "fresh") {
        onFresh()
        mutationRetriesRef.current.delete(key)
        setMutationFeedback((current) => current?.key === key ? null : current)
      } else if (result.status === "stale") {
        setMutationFeedback(staleMutationFeedback(key, label))
      }
    } finally {
      releaseMutation(activeMutationsRef.current, key)
      updatePendingMutations()
    }
  }

  async function runMutation<T>(
    key: string,
    label: string,
    write: () => Promise<T>,
    onFresh?: (value: T) => void,
    reconcileRejected = false,
  ) {
    if (writesBlocked.current || !claimMutation(activeMutationsRef.current, key)) return
    updatePendingMutations()
    mutationRetriesRef.current.delete(key)
    if (!reconcileRejected) mutationRetriesRef.current.set(key, () => runMutation(key, label, write, onFresh))
    setMutationFeedback((current) => current?.key === key ? null : current)
    try {
      let value: T
      try {
        value = await write()
      } catch (error) {
        if (reconcileRejected) {
          const refresh = await onRefresh()
          if (refresh.status === "unauthorized") return
          setMutationFeedback({
            key,
            title: `${label} could not be confirmed`,
            message: refresh.status === "stale"
              ? "Retry the dashboard refresh before making another change."
              : "Check the refreshed dashboard before repeating this action.",
            variant: "destructive",
            hideRetry: true,
          })
        } else {
          setMutationFeedback(rejectedMutationFeedback(key, label, error))
        }
        return
      }

      const result = await onRefresh()
      if (result.status === "fresh") {
        onFresh?.(value)
        mutationRetriesRef.current.delete(key)
        setMutationFeedback((current) => current?.key === key ? null : current)
      } else if (result.status === "stale") {
        mutationRetriesRef.current.set(key, () => retryMutationRefresh(key, label, () => onFresh?.(value)))
        setMutationFeedback(staleMutationFeedback(key, label))
      }
    } finally {
      releaseMutation(activeMutationsRef.current, key)
      updatePendingMutations()
    }
  }

  function retryMutation(key: string) {
    void mutationRetriesRef.current.get(key)?.()
  }

  async function toggleFavorite(mediaId: string, favorite: boolean) {
    await runMutation(
      `favorite:${mediaId}`,
      "Favorite update",
      () => api(`/api/library/${mediaId}`, { method: "PATCH", body: JSON.stringify({ favorite: !favorite }) }),
      () => setUnwatchedReleasePage((page) => ({
        ...page,
        items: page.items.map((item) => item.mediaId === mediaId ? { ...item, favorite: !favorite } : item),
      })),
    )
  }

  async function loadMoreUnwatchedReleases() {
    if (!unwatchedReleasePage.nextCursor || unwatchedLoading) return
    setUnwatchedError(null)
    setUnwatchedLoading(true)
    try {
      const nextPage = await api<UnwatchedReleasePage>(unwatchedReleasePath(unwatchedReleasePage.nextCursor))
      setUnwatchedReleasePage((page) => ({
        items: [...page.items, ...nextPage.items],
        total: nextPage.total,
        nextCursor: nextPage.nextCursor,
      }))
    } catch (error) {
      setUnwatchedError(error instanceof ApiError ? error.message : "More unwatched releases could not be loaded")
    } finally {
      setUnwatchedLoading(false)
    }
  }

  async function setEpisodeWatched(episodeId: string, watched: boolean) {
    await runMutation(
      `episode:${episodeId}`,
      "Episode update",
      () => api(`/api/episodes/${episodeId}`, { method: "PATCH", body: JSON.stringify({ watched }) }),
    )
  }

  function reloadUnwatchedReleases() {
    if (releaseWindowFilter !== "UNWATCHED") return
    setUnwatchedReleasePage(emptyUnwatchedReleasePage)
    setUnwatchedLoading(true)
    setUnwatchedReloadToken((value) => value + 1)
  }

  async function updateWatchState(episodeIds: string[], movieIds: string[], watched: boolean): Promise<WatchUpdate> {
    const keys = [...episodeIds.map((id) => `episode:${id}`), ...movieIds.map((id) => `movie:${id}`)]
    if (writesBlocked.current || keys.some((key) => activeMutationsRef.current.has(key))) return { status: "blocked" }
    for (const key of keys) claimMutation(activeMutationsRef.current, key)
    updatePendingMutations()

    let accepted = 0
    let failure: string | null = null
    try {
      try {
        const batchSize = 500
        for (let start = 0; start < episodeIds.length; start += batchSize) {
          const batch = episodeIds.slice(start, start + batchSize)
          await api("/api/episodes", { method: "PATCH", body: JSON.stringify({ episodeIds: batch, watched }) })
          accepted += batch.length
        }
        for (const mediaId of movieIds) {
          await api(`/api/library/${mediaId}`, {
            method: "PATCH",
            body: JSON.stringify({ status: watched ? "WATCHED" : "PLANNED" }),
          })
          accepted += 1
        }
      } catch (error) {
        failure = error instanceof ApiError ? error.message : "The request could not be confirmed."
      }

      const result = await onRefresh()
      if (result.status === "unauthorized") return { status: "unauthorized" }
      if (result.status === "fresh") reloadUnwatchedReleases()
      if (failure !== null) {
        const progress = accepted ? `Confirmed ${accepted} of ${keys.length} changes. ` : ""
        const next = result.status === "stale"
          ? "Retry the dashboard refresh before trying again."
          : "Check the updated watch states before retrying remaining changes."
        return { status: "incomplete", message: `${progress}${failure} ${next}` }
      }
      if (result.status === "stale") {
        return { status: "incomplete", message: "The watch changes were accepted by the server." }
      }
      return { status: "saved" }
    } finally {
      for (const key of keys) releaseMutation(activeMutationsRef.current, key)
      updatePendingMutations()
    }
  }

  async function setMovieWatched(mediaId: string, watched: boolean) {
    await runMutation(
      `movie:${mediaId}`,
      "Movie update",
      () => api(`/api/library/${mediaId}`, {
        method: "PATCH",
        body: JSON.stringify({ status: watched ? "WATCHED" : "PLANNED" }),
      }),
    )
  }

  async function setReleaseWatched(item: ReleaseItem) {
    if (item.kind === "EPISODE") await setEpisodeWatched(item.id, !item.watched)
    else await setMovieWatched(item.mediaId, !item.watched)
  }

  async function setCalendarEpisodeWatched(item: UpcomingItem) {
    if (item.kind !== "EPISODE" || !hasReleased(item.date)) return
    setReleaseWindowMessage(null)
    const watched = !item.watched
    await runMutation(
      `episode:${item.id}`,
      "Episode update",
      () => api(`/api/episodes/${item.id}`, { method: "PATCH", body: JSON.stringify({ watched }) }),
      () => {
      if (releaseWindowFilter === "UNWATCHED" && watched) {
        setUnwatchedReleasePage((page) => ({
          ...page,
          items: page.items.filter((release) => release.id !== item.id),
          total: Math.max(0, page.total - 1),
        }))
      }
      setReleaseWindowMessage(`${item.title} ${item.detail} marked ${watched ? "watched" : "not watched"}.`)
      },
    )
  }

  function toggleLibrarySelection(mediaId: string, selected: boolean) {
    setSelectedLibraryIds((current) => {
      const next = new Set(current)
      if (selected) next.add(mediaId)
      else next.delete(mediaId)
      return next
    })
  }

  function clearLibrarySelection() {
    setSelectedLibraryIds(new Set())
  }

  function selectVisibleLibrary() {
    setSelectedLibraryIds((current) => new Set([...current, ...visibleLibrary.map((item) => item.id)]))
  }

  function toggleLibrarySelectionMode() {
    setLibrarySelectionMode((current) => !current)
    clearLibrarySelection()
  }

  async function updateSelectedLibraryWatched(watched: boolean) {
    if (writesBlocked.current || selectedLibraryItems.length === 0 || libraryBulkUpdating) return

    const episodeIds = selectedLibraryItems.flatMap((item) => item.type === "SHOW"
      ? item.episodes
          .filter((episode) => hasReleased(episode.airDate) && episode.watched !== watched)
          .map((episode) => episode.id)
      : [])
    const movieIds = selectedLibraryItems
      .filter((item) => item.type === "MOVIE" && hasReleased(item.releaseDate) && (item.status === "WATCHED") !== watched)
      .map((item) => item.id)

    if (episodeIds.length === 0 && movieIds.length === 0) {
      setLibraryMessage(`The selected released titles are already marked ${watched ? "watched" : "not watched"}.`)
      return
    }

    setLibraryBulkUpdating(true)
    setLibraryMessage(null)
    try {
      const outcome = await updateWatchState(episodeIds, movieIds, watched)
      if (outcome.status === "incomplete") setLibraryMessage(outcome.message)
      if (outcome.status === "saved") {
        const selectedCount = selectedLibraryItems.length
        clearLibrarySelection()
        setLibraryMessage(`${selectedCount} selected ${selectedCount === 1 ? "title" : "titles"} marked ${watched ? "watched" : "not watched"}. Only released movies and aired episodes were changed.`)
      }
    } finally {
      setLibraryBulkUpdating(false)
    }
  }

  async function markRecentEpisodesWatched() {
    if (writesBlocked.current || recentUnwatchedEpisodes.length === 0 || markingRecentEpisodes) return
    setMarkingRecentEpisodes(true)
    setRecentEpisodeDialogOpen(false)
    setReleaseWindowMessage(null)
    try {
      const episodeIds = recentUnwatchedEpisodes.map((item) => item.id)
      const outcome = await updateWatchState(episodeIds, [], true)
      if (outcome.status === "incomplete") setReleaseWindowMessage(outcome.message)
      if (outcome.status === "saved") {
        setReleaseWindowMessage(`Marked ${episodeIds.length} recently released ${episodeIds.length === 1 ? "episode" : "episodes"} watched. Movies and future episodes were not changed.`)
      }
    } finally {
      setMarkingRecentEpisodes(false)
    }
  }

  async function addToLibrary(mediaId: string) {
    await runMutation(
      `catalog:${mediaId}`,
      "Library update",
      () => api(`/api/library/${mediaId}`, { method: "PATCH", body: JSON.stringify({ status: "PLANNED" }) }),
    )
  }

  async function removeFromLibrary(mediaId: string) {
    await runMutation(
      `remove:${mediaId}`,
      "Library removal",
      () => api(`/api/library/${mediaId}`, { method: "DELETE" }),
      () => {
        if (currentLibraryMediaIdRef.current === mediaId) closeLibraryTitle()
      },
      true,
    )
  }

  async function removeDuplicateEntries() {
    if (writesBlocked.current) return
    setDuplicateCleanupOpen(false)
    setLibraryMessage(null)
    await runMutation(
      "duplicates",
      "Duplicate cleanup",
      () => api<{ removedEntries: number; groups: number; skippedGroups: number; transferredEpisodes: number }>(
        "/api/library/duplicates",
        { method: "DELETE" },
      ),
      (result) => setLibraryMessage(
        result.removedEntries === 0
          ? result.skippedGroups > 0
            ? `${result.skippedGroups} duplicate ${result.skippedGroups === 1 ? "group was" : "groups were"} left unchanged because its watch history could not be transferred safely.`
            : "No duplicate library entries were found."
          : `Removed ${result.removedEntries} duplicate ${result.removedEntries === 1 ? "entry" : "entries"} across ${result.groups - result.skippedGroups} ${result.groups - result.skippedGroups === 1 ? "title" : "titles"}.${result.skippedGroups > 0 ? ` ${result.skippedGroups} unsafe ${result.skippedGroups === 1 ? "group was" : "groups were"} left unchanged.` : ""}`,
      ),
      true,
    )
  }

  async function refreshMedia(mediaId: string) {
    if (writesBlocked.current) return
    setSyncMessage(null)
    await runMutation(
      `metadata:${mediaId}`,
      "Metadata refresh",
      () => api(`/api/media/${mediaId}/refresh`, { method: "POST" }),
      () => setSyncMessage("Provider metadata is up to date."),
      true,
    )
  }

  async function retryDashboard() {
    if (mutationFeedback?.variant === "default") {
      await mutationRetriesRef.current.get(mutationFeedback.key)?.()
      return
    }
    if ((await onRefresh()).status === "fresh") reloadUnwatchedReleases()
  }

  async function logout() {
    if (logoutPending.current) return
    logoutPending.current = true
    setLoggingOut(true)
    try {
      await api("/api/auth/logout", { method: "POST" })
      onLogout()
    } catch {
      setLogoutFailed(true)
    } finally {
      logoutPending.current = false
      setLoggingOut(false)
    }
  }

  return (
    <div className="dashboard-shell">
      <a className="skip-link" href="#main-content" onClick={(event) => {
        event.preventDefault()
        mainRef.current?.focus()
      }}>Skip to main content</a>
      <header className="topbar">
        <a className="brand" href="#home" aria-label="Telly Tracker home" onClick={(event) => navigate(event, "home")}>
          <img className="brand-logo" src="/telly-tracker-logo.svg" alt="" />
        </a>
        <nav aria-label="Primary navigation">
          {dashboardViews.map((view) => (
            <a key={view.id} className={activeView === view.id ? "nav-active" : undefined} href={`#${view.id}`} aria-current={activeView === view.id ? "page" : undefined} onClick={(event) => navigate(event, view.id)}>
              {view.label}
            </a>
          ))}
        </nav>
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button className="profile-trigger" variant="ghost" />} aria-label={`Open account menu for ${data.user.name}`}>
            <Avatar><AvatarFallback>{data.user.name.slice(0, 2).toUpperCase()}</AvatarFallback></Avatar>
            <span className="profile-trigger-name">{data.user.name}</span>
            <ChevronDownIcon aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent className="profile-menu">
            <DropdownMenuGroup>
              <DropdownMenuLabel className="profile-menu-identity">
                <span>{data.user.name}</span>
                <span>{data.user.email}</span>
              </DropdownMenuLabel>
              <DropdownMenuItem onClick={() => goToView("account")}>
                <SettingsIcon />Account settings
              </DropdownMenuItem>
              {data.user.isAdmin ? (
                <DropdownMenuItem onClick={() => goToView("admin")}>
                  <ShieldCheckIcon />Administration settings
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuItem className="profile-menu-signout" disabled={loggingOut} onClick={logout}>
                <LogOutIcon />{loggingOut ? "Signing out…" : "Log out"}
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </header>

      <main ref={mainRef} id="main-content" data-view={activeView} className="dashboard-main" tabIndex={-1}>
        {logoutFailed ? (
          <Alert variant="destructive">
            <LogOutIcon aria-hidden="true" />
            <AlertTitle>Could not confirm sign-out</AlertTitle>
            <AlertDescription>Try again to finish signing out.</AlertDescription>
            <Button ref={logoutRetry} className="col-start-2 mt-2 justify-self-start" type="button" size="sm" variant="outline" disabled={loggingOut} onClick={logout}>
              {loggingOut ? "Signing out…" : "Retry sign-out"}
            </Button>
          </Alert>
        ) : loggingOut ? <p className="empty-copy" role="status">Signing out…</p> : null}
        {refreshMessage ? (
          <Alert variant="destructive">
            <RefreshCwIcon aria-hidden="true" />
            <AlertTitle>Updates are temporarily unavailable</AlertTitle>
            <AlertDescription>{refreshMessage}</AlertDescription>
            <AlertAction><Button type="button" size="sm" variant="outline" disabled={applicationRefreshing} onClick={retryDashboard}>{applicationRefreshing ? "Retrying…" : "Retry"}</Button></AlertAction>
          </Alert>
        ) : null}
        {mutationFeedback ? (
          <Alert variant={mutationFeedback.variant} aria-live="assertive">
            <RefreshCwIcon aria-hidden="true" />
            <AlertTitle>{mutationFeedback.title}</AlertTitle>
            <AlertDescription>{mutationFeedback.message}</AlertDescription>
            {mutationFeedback.hideRetry || mutationsDisabled ? null : <AlertAction>
              <Button type="button" size="sm" variant="outline" disabled={mutationPending(mutationFeedback.key)} onClick={() => retryMutation(mutationFeedback.key)}>
                {mutationPending(mutationFeedback.key) ? "Retrying…" : "Try again"}
              </Button>
            </AlertAction>}
          </Alert>
        ) : null}
        {activeView === "home" ? (
          <>
            <section className="welcome">
              <h1 tabIndex={-1}>Good evening, {data.user.name}</h1>
              <p className="welcome-lead">Know what aired. Track what you watched.</p>
              <p>Review recent releases, check what lands next, or update any episode in your library.</p>
            </section>
            {libraryEmpty ? <FindFirstTitle onDiscover={(event) => navigate(event, "discover")} /> : null}
            <div className="content-split">
              <section aria-labelledby="new-releases-heading">
                <SectionHeading id="new-releases-heading">Released in the last 30 days</SectionHeading>
                <ReleaseList items={data.newReleases ?? []} onWatched={setReleaseWatched} pendingMutations={pendingMutations} mutationsDisabled={mutationsDisabled} />
              </section>
              <UpcomingPanel items={nextUpcoming.slice(0, 6)} onFavorite={toggleFavorite} pendingMutations={pendingMutations} mutationsDisabled={mutationsDisabled} />
            </div>
            <Separator />
            <section className="home-summary" aria-labelledby="home-library-heading">
              <SectionHeading id="home-library-heading">Tracking summary</SectionHeading>
              <LibrarySummary data={data} />
            </section>
          </>
        ) : null}

        {activeView === "library" ? (
          <section className="library-view" aria-labelledby="library-heading">
            {selectedLibraryItem ? (
              <LibraryDetail
                key={`${selectedLibraryItem.id}:${data.user.episodeSort}`}
                item={selectedLibraryItem}
                defaultEpisodeSort={data.user.episodeSort}
                onBack={closeLibraryTitle}
                onEpisodeWatched={setEpisodeWatched}
                onEpisodesWatched={(ids, watched) => updateWatchState(ids, [], watched)}
                onFavorite={toggleFavorite}
                onMovieWatched={setMovieWatched}
                onRemove={removeFromLibrary}
                pendingMutations={pendingMutations}
                mutationsDisabled={mutationsDisabled}
              />
            ) : libraryEmpty ? (
              <>
                <ViewHeading id="library-heading" title="Your library" />
                <FindFirstTitle onDiscover={(event) => navigate(event, "discover")} />
              </>
            ) : (
              <>
                <ViewHeading id="library-heading" title="Your library" detail="Browse your tracked movies and shows, then open a title to manage its watch history." />
                <LibrarySummary data={data} />
                {libraryMessage ? <p className="library-operation-message" role="status">{libraryMessage}</p> : null}
                <div className="library-toolbar">
                  <label className="library-search">
                    <SearchIcon aria-hidden="true" />
                    <span className="sr-only">Search your library</span>
                    <Input ref={librarySearchRef} value={libraryQuery} onChange={(event) => setLibraryQuery(event.target.value)} placeholder="Search your library" />
                  </label>
                  <div className="library-toolbar-controls">
                    <ToggleGroup value={[libraryMediaType]} onValueChange={(values) => {
                      const next = values[0] as LibraryMediaFilter | undefined
                      if (next) setLibraryMediaType(next)
                    }} variant="outline" spacing={0} aria-label="Filter library by media type">
                      <ToggleGroupItem value="ALL">All</ToggleGroupItem>
                      <ToggleGroupItem value="SHOW">TV shows</ToggleGroupItem>
                      <ToggleGroupItem value="MOVIE">Movies</ToggleGroupItem>
                    </ToggleGroup>
                    <label className="library-sort">
                      <span>Sort by</span>
                      <NativeSelect value={librarySort} onChange={(event) => setLibrarySort(event.target.value as LibrarySort)} aria-label="Sort library">
                        <NativeSelectOption value="TITLE_ASC">Title A–Z</NativeSelectOption>
                        <NativeSelectOption value="LATEST_EPISODE_DESC">Newest episodes</NativeSelectOption>
                        <NativeSelectOption value="RELEASE_DESC">Newest title</NativeSelectOption>
                        <NativeSelectOption value="RELEASE_ASC">Oldest title</NativeSelectOption>
                      </NativeSelect>
                    </label>
                    <Button variant={librarySelectionMode ? "secondary" : "outline"} size="sm" onClick={toggleLibrarySelectionMode}>
                      <CheckIcon data-icon="inline-start" />{librarySelectionMode ? "Done selecting" : "Select titles"}
                    </Button>
                    {data.summary.duplicateEntries > 0 ? (
                      <AlertDialog open={duplicateCleanupOpen} onOpenChange={setDuplicateCleanupOpen}>
                        <AlertDialogTrigger disabled={mutationsDisabled || mutationPending("duplicates")} render={<Button variant="outline" size="sm" />}>
                          <Trash2Icon data-icon="inline-start" />Remove {data.summary.duplicateEntries} duplicate{data.summary.duplicateEntries === 1 ? "" : "s"}
                        </AlertDialogTrigger>
                        <AlertDialogContent>
                          <AlertDialogHeader>
                            <AlertDialogTitle>Clean up duplicate library entries?</AlertDialogTitle>
                            <AlertDialogDescription>
                              Telly Tracker will keep the best provider-backed copy in each same-title, same-type, same-year group. Favorites and watch status are combined, and matching episode history is transferred before {data.summary.duplicateEntries} redundant {data.summary.duplicateEntries === 1 ? "entry is" : "entries are"} removed. Any group whose watch history cannot be transferred safely is left unchanged.
                            </AlertDialogDescription>
                          </AlertDialogHeader>
                          <AlertDialogFooter>
                            <AlertDialogCancel>Cancel</AlertDialogCancel>
                            <AlertDialogAction variant="destructive" disabled={mutationsDisabled || mutationPending("duplicates")} onClick={removeDuplicateEntries}>
                              {mutationPending("duplicates") ? "Cleaning up…" : "Remove duplicates"}
                            </AlertDialogAction>
                          </AlertDialogFooter>
                        </AlertDialogContent>
                      </AlertDialog>
                    ) : null}
                    <p className="library-result-count" aria-live="polite">{visibleLibrary.length} {visibleLibrary.length === 1 ? "title" : "titles"}</p>
                  </div>
                </div>
                {librarySelectionMode ? (
                  <div className="library-bulk-toolbar" aria-label="Bulk library actions">
                    <span>{selectedLibraryIds.size} selected</span>
                    <Button size="sm" variant="ghost" disabled={libraryBulkUpdating || visibleLibrary.length === 0 || visibleLibrary.every((item) => selectedLibraryIds.has(item.id))} onClick={selectVisibleLibrary}>Select visible</Button>
                    <Button size="sm" variant="ghost" disabled={libraryBulkUpdating || selectedLibraryIds.size === 0} onClick={clearLibrarySelection}>Clear</Button>
                    <div className="library-bulk-actions">
                      <Button size="sm" variant="outline" disabled={mutationsDisabled || selectedWatchPending || libraryBulkUpdating || selectedLibraryIds.size === 0} onClick={() => updateSelectedLibraryWatched(false)}>Mark not watched</Button>
                      <Button size="sm" disabled={mutationsDisabled || selectedWatchPending || libraryBulkUpdating || selectedLibraryIds.size === 0} onClick={() => updateSelectedLibraryWatched(true)}>
                        {libraryBulkUpdating ? <LoaderCircleIcon className="animate-spin" data-icon="inline-start" /> : <CheckIcon data-icon="inline-start" />}
                        Mark watched
                      </Button>
                    </div>
                  </div>
                ) : null}
                <div className="library-grid">
                  {visibleLibrary.map((item) => (
                    <LibraryCoverCard
                      key={item.id}
                      item={item}
                      onOpen={openLibraryTitle}
                      onFavorite={toggleFavorite}
                      pending={mutationPending(`favorite:${item.id}`)}
                      mutationsDisabled={mutationsDisabled}
                      selectionMode={librarySelectionMode}
                      selected={selectedLibraryIds.has(item.id)}
                      onSelectedChange={(selected) => toggleLibrarySelection(item.id, selected)}
                    />
                  ))}
                  {visibleLibrary.length === 0 ? (
                    <div className="empty-copy library-empty">
                      <p>No tracked titles match those filters.</p>
                      <Button className="mt-3" variant="outline" onClick={clearLibraryFilters}>Clear filters</Button>
                    </div>
                  ) : null}
                </div>
              </>
            )}
          </section>
        ) : null}

        {activeView === "discover" ? (
          <section aria-labelledby="discover-heading">
            <ViewHeading id="discover-heading" title="Discover" detail="Search TMDB for a title to track, with TVmaze episode schedules when available." />
            <ProviderDiscovery onImported={onRefresh} mutationsDisabled={mutationsDisabled} />
            <h2 className="catalog-heading">From your catalog</h2>
            {syncMessage ? <p className="provider-message" role="status">{syncMessage}</p> : null}
            <div className="discover-rail">
              {data.discover.map((item) => (
                <article className="discover-item" key={item.id}>
                  <MediaArtwork className="discover-art" backdrop={item.backdrop} title={item.title} />
                  <div className="discover-copy">
                    <Badge variant="outline">{item.type === "SHOW" ? "Series" : "Movie"} · {new Date(item.releaseDate).getUTCFullYear()}</Badge>
                    <h3>{item.title}</h3><p>{item.synopsis}</p>
                    {item.syncError ? <p className="sync-error">Last sync failed</p> : null}
                  </div>
                  <div className="discover-actions">
                    {getImdbTitleUrl(item.imdbId) ? (
                      <a className={buttonVariants({ variant: "ghost", size: "sm" })} href={getImdbTitleUrl(item.imdbId) ?? undefined} target="_blank" rel="noreferrer">
                        <ExternalLinkIcon data-icon="inline-start" />IMDb
                      </a>
                    ) : null}
                    {item.providerBacked ? (
                      <Button variant="ghost" size="icon" aria-label={`Refresh ${item.title} metadata`} disabled={mutationsDisabled || mutationPending(`metadata:${item.id}`)} onClick={() => refreshMedia(item.id)}>
                        {mutationPending(`metadata:${item.id}`) ? <LoaderCircleIcon className="animate-spin" /> : <RefreshCwIcon />}
                      </Button>
                    ) : null}
                    <Button variant={item.inLibrary ? "secondary" : "outline"} disabled={item.inLibrary || mutationsDisabled || mutationPending(`catalog:${item.id}`)} onClick={() => addToLibrary(item.id)}>
                      {mutationPending(`catalog:${item.id}`) ? <LoaderCircleIcon className="animate-spin" data-icon="inline-start" /> : item.inLibrary ? <CheckIcon data-icon="inline-start" /> : <PlusIcon data-icon="inline-start" />}
                      {mutationPending(`catalog:${item.id}`) ? "Adding…" : item.inLibrary ? "Tracked" : "Track title"}
                    </Button>
                  </div>
                </article>
              ))}
              {data.discover.length === 0 ? <p className="empty-copy">No catalog titles are available.</p> : null}
            </div>
          </section>
        ) : null}

        {activeView === "release-calendar" ? (
          <section aria-labelledby="upcoming-page-heading">
            <ViewHeading
              id="upcoming-page-heading"
              title="Release calendar"
              detail={releaseWindowFilter === "UNWATCHED" ? "Every unwatched episode and movie across past, today, and future." : "Tracked episodes and movies from the last two weeks through the next two weeks."}
            />
            <div className="release-window-toolbar" aria-label="Release calendar filters">
              <ToggleGroup variant="outline" size="sm" spacing={0} value={[releaseWindowFilter]} onValueChange={(values) => {
                const next = values[0] as ReleaseWindowFilter | undefined
                if (next) {
                  if (next === "UNWATCHED") {
                    setUnwatchedReleasePage(emptyUnwatchedReleasePage)
                    setUnwatchedError(null)
                    setUnwatchedLoading(true)
                  }
                  setReleaseWindowFilter(next)
                }
              }}>
                <ToggleGroupItem value="ALL">All releases</ToggleGroupItem>
                <ToggleGroupItem value="UNWATCHED">Unwatched</ToggleGroupItem>
              </ToggleGroup>
              <div className="release-window-toolbar-actions">
                <span className="release-window-count">{releaseWindowFilter === "UNWATCHED"
                  ? unwatchedLoading && unwatchedReleasePage.items.length === 0
                    ? "Loading releases"
                    : `${unwatchedReleasePage.items.length} of ${unwatchedReleasePage.total} releases`
                  : `${releaseWindowItems.length} ${releaseWindowItems.length === 1 ? "release" : "releases"}`}</span>
                <AlertDialog open={recentEpisodeDialogOpen} onOpenChange={setRecentEpisodeDialogOpen}>
                  <AlertDialogTrigger render={<Button variant="outline" size="sm" />} disabled={mutationsDisabled || recentWatchPending || markingRecentEpisodes || recentUnwatchedEpisodes.length === 0}>
                    {markingRecentEpisodes ? <LoaderCircleIcon className="animate-spin" data-icon="inline-start" /> : <CheckIcon data-icon="inline-start" />}
                    Mark recent episodes watched
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>Mark {recentUnwatchedEpisodes.length} recent {recentUnwatchedEpisodes.length === 1 ? "episode" : "episodes"} watched?</AlertDialogTitle>
                      <AlertDialogDescription>
                        This marks every unwatched episode released during the last 14 days through today. Movies and future episodes will not change.
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>Cancel</AlertDialogCancel>
                      <AlertDialogAction disabled={mutationsDisabled || recentWatchPending || markingRecentEpisodes} onClick={markRecentEpisodesWatched}>
                        {markingRecentEpisodes ? "Marking…" : "Mark episodes watched"}
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </div>
            </div>
            {releaseWindowMessage ? <p className="release-window-message" role="status">{releaseWindowMessage}</p> : null}
            <ReleaseWindowGrid
              items={releaseWindowItems}
              onFavorite={toggleFavorite}
              onEpisodeWatched={setCalendarEpisodeWatched}
              onOpen={openLibraryTitle}
              pendingMutations={pendingMutations}
              mutationsDisabled={mutationsDisabled}
              referenceDate={currentDate}
              emptyMessage={releaseWindowFilter === "UNWATCHED"
                ? unwatchedLoading
                  ? "Loading unwatched releases…"
                  : unwatchedError ?? "No unwatched releases remain in your tracked library."
                : "No tracked releases match this four-week window."}
            />
            {releaseWindowFilter === "UNWATCHED" && unwatchedError && releaseWindowItems.length > 0
              ? <p className="release-window-error" role="alert">{unwatchedError}</p>
              : null}
            {releaseWindowFilter === "UNWATCHED" && unwatchedReleasePage.nextCursor
              ? <div className="release-window-pagination">
                  <Button variant="outline" disabled={unwatchedLoading} onClick={loadMoreUnwatchedReleases}>
                    {unwatchedLoading ? <LoaderCircleIcon className="animate-spin" data-icon="inline-start" /> : null}
                    {unwatchedLoading ? "Loading…" : "Load more"}
                  </Button>
                </div>
              : null}
            {releaseWindowFilter === "UNWATCHED" && unwatchedError && releaseWindowItems.length === 0 && !unwatchedLoading
              ? <div className="release-window-pagination">
                  <Button variant="outline" onClick={() => {
                    setUnwatchedError(null)
                    setUnwatchedLoading(true)
                    setUnwatchedReloadToken((value) => value + 1)
                  }}>Try again</Button>
                </div>
              : null}
          </section>
        ) : null}

        {activeView === "admin" && data.user.isAdmin ? <AdminPortal /> : null}
        {activeView === "account" ? <AccountSecurity onRefreshDashboard={onRefresh} /> : null}

        {activeView !== "admin" && activeView !== "account" ? <footer className="provider-credits" aria-label="Media data credits">
          <a href="https://www.themoviedb.org" target="_blank" rel="noreferrer" aria-label="The Movie Database">
            <img src="https://www.themoviedb.org/assets/2/v4/logos/v2/blue_square_2-d537fb228cf3ded904ef09b136fe3fec72548ebc1fea3fbbd1ad9e36364db38b.svg" alt="TMDB" />
          </a>
          <p>This product uses the TMDB API but is not endorsed or certified by TMDB.</p>
          <p>Television episode data provided by <a href="https://www.tvmaze.com" target="_blank" rel="noreferrer">TVmaze</a> under CC BY-SA.</p>
        </footer> : null}
      </main>
    </div>
  )
}

function ViewHeading({ id, title, detail }: { id: string; title: string; detail?: string }) {
  return <header className="view-heading"><h1 id={id} tabIndex={-1}>{title}</h1>{detail ? <p>{detail}</p> : null}</header>
}

function FindFirstTitle({ onDiscover }: { onDiscover: (event: MouseEvent<HTMLAnchorElement>) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-4 rounded-xl border border-border bg-card/50 p-4">
      <p className="text-sm text-muted-foreground">Your library is empty.</p>
      <a className={buttonVariants()} data-slot="button" href="#discover" onClick={onDiscover}>Find a title</a>
    </div>
  )
}

function LibrarySummary({ data }: { data: DashboardData }) {
  return (
    <div className="summary-grid">
      <SummaryCard icon={TvIcon} count={data.summary.trackedShows} label="Series tracked" detail="Complete episode lists" />
      <SummaryCard icon={FilmIcon} count={data.summary.trackedMovies} label="Movies tracked" detail={`${data.summary.watchedMovies} marked watched`} />
      <SummaryCard icon={ListChecksIcon} count={data.summary.watchedEpisodes} label="Episodes watched" detail="Across every tracked series" />
      <SummaryCard icon={HeartIcon} count={data.summary.favorites} label="Favorites" detail="Pinned in your library" />
    </div>
  )
}

function LibraryCoverCard({ item, onOpen, onFavorite, pending, mutationsDisabled, selectionMode, selected, onSelectedChange }: {
  item: LibraryItem
  onOpen: (event: MouseEvent<HTMLAnchorElement>, mediaId: string) => void
  onFavorite: (id: string, favorite: boolean) => Promise<void>
  pending: boolean
  mutationsDisabled: boolean
  selectionMode: boolean
  selected: boolean
  onSelectedChange: (selected: boolean) => void
}) {
  const releasedEpisodes = item.episodes.filter((episode) => hasReleased(episode.airDate))
  const watchedReleased = releasedEpisodes.filter((episode) => episode.watched).length
  const schedule = getShowSchedule(item)
  return (
    <article className="library-cover-card" data-selected={selected || undefined}>
      <a
        className="library-cover-link"
        data-library-title-id={item.id}
        href={`#library/${encodeURIComponent(item.id)}`}
        onClick={(event) => {
          if (selectionMode) {
            event.preventDefault()
            onSelectedChange(!selected)
            return
          }
          onOpen(event, item.id)
        }}
        aria-label={selectionMode ? `${selected ? "Deselect" : "Select"} ${item.title}` : `Open ${item.title}`}
      >
        <MediaArtwork className="library-poster" backdrop={item.poster || item.backdrop} title={item.title} />
        <span className="library-cover-gradient" aria-hidden="true" />
        <Badge className="library-cover-type" variant="secondary">{item.type === "SHOW" ? "TV show" : "Movie"}</Badge>
      </a>
      {selectionMode ? (
        <span className="library-cover-select">
          <Checkbox
            checked={selected}
            onCheckedChange={(checked) => onSelectedChange(checked === true)}
            aria-label={`Select ${item.title}`}
          />
        </span>
      ) : null}
      <Button className="library-cover-favorite" variant="secondary" size="icon" disabled={pending || mutationsDisabled} aria-label={`${item.favorite ? "Remove" : "Add"} ${item.title} ${item.favorite ? "from" : "to"} favorites`} onClick={() => onFavorite(item.id, item.favorite)}>
        {pending ? <LoaderCircleIcon className="animate-spin" /> : <HeartIcon className={item.favorite ? "heart-filled" : ""} />}
      </Button>
      <div className="library-cover-copy">
        <a href={`#library/${encodeURIComponent(item.id)}`} onClick={(event) => {
          if (selectionMode) {
            event.preventDefault()
            onSelectedChange(!selected)
            return
          }
          onOpen(event, item.id)
        }} title={item.title}>{item.title}</a>
        <p>{formatYear(item.releaseDate)} · {item.type === "SHOW" ? `${watchedReleased} of ${releasedEpisodes.length} watched` : item.status === "WATCHED" ? "Watched" : "Not watched"}</p>
        {schedule ? <p className="library-cover-status"><CalendarDaysIcon aria-hidden="true" />{schedule.summary}</p> : null}
      </div>
    </article>
  )
}

function LibraryDetail({ item, defaultEpisodeSort, onBack, onEpisodeWatched, onEpisodesWatched, onFavorite, onMovieWatched, onRemove, pendingMutations, mutationsDisabled }: {
  item: LibraryItem
  defaultEpisodeSort: EpisodeSort
  onBack: () => void
  onEpisodeWatched: (id: string, watched: boolean) => Promise<void>
  onEpisodesWatched: (ids: string[], watched: boolean) => Promise<WatchUpdate>
  onFavorite: (id: string, favorite: boolean) => Promise<void>
  onMovieWatched: (id: string, watched: boolean) => Promise<void>
  onRemove: (id: string) => Promise<void>
  pendingMutations: ReadonlySet<string>
  mutationsDisabled: boolean
}) {
  const [selectedEpisodeIds, setSelectedEpisodeIds] = useState<Set<string>>(() => new Set())
  const selectionAnchorId = useRef<string | null>(null)
  const [bulkUpdating, setBulkUpdating] = useState(false)
  const removing = pendingMutations.has(`remove:${item.id}`)
  const [removeOpen, setRemoveOpen] = useState(false)
  const [operationMessage, setOperationMessage] = useState<string | null>(null)
  const [episodeSort, setEpisodeSort] = useState<EpisodeSort>(defaultEpisodeSort)
  const orderedEpisodes = useMemo(() => [...item.episodes].sort((left, right) => {
    if (episodeSort === "NEWEST_FIRST") {
      const dateDifference = new Date(right.airDate).getTime() - new Date(left.airDate).getTime()
      if (dateDifference !== 0) return dateDifference
      return right.season - left.season || right.number - left.number
    }
    return left.season - right.season || left.number - right.number
  }), [episodeSort, item.episodes])
  const seasonGroups = useMemo(() => {
    const groups = new Map<number, Episode[]>()
    for (const episode of orderedEpisodes) groups.set(episode.season, [...(groups.get(episode.season) ?? []), episode])
    return [...groups.entries()]
  }, [orderedEpisodes])
  const releasedEpisodes = orderedEpisodes.filter((episode) => hasReleased(episode.airDate))
  const episodeWritePending = releasedEpisodes.some((episode) => pendingMutations.has(`episode:${episode.id}`))
  const bulkDisabled = mutationsDisabled || bulkUpdating || episodeWritePending
  const watchedReleased = releasedEpisodes.filter((episode) => episode.watched).length
  const allReleasedWatched = releasedEpisodes.length > 0 && watchedReleased === releasedEpisodes.length
  const movieWatched = item.status === "WATCHED"
  const movieReleased = hasReleased(item.releaseDate)
  const imdbUrl = getImdbTitleUrl(item.imdbId)
  const schedule = getShowSchedule(item)

  function toggleEpisodeSelection(episodeId: string, selected: boolean, extendRange: boolean) {
    setSelectedEpisodeIds((current) => {
      const next = new Set(current)
      const anchorIndex = selectionAnchorId.current
        ? releasedEpisodes.findIndex((episode) => episode.id === selectionAnchorId.current)
        : -1
      const episodeIndex = releasedEpisodes.findIndex((episode) => episode.id === episodeId)
      if (extendRange && anchorIndex >= 0 && episodeIndex >= 0) {
        const start = Math.min(anchorIndex, episodeIndex)
        const end = Math.max(anchorIndex, episodeIndex)
        for (const episode of releasedEpisodes.slice(start, end + 1)) {
          if (selected) next.add(episode.id)
          else next.delete(episode.id)
        }
      } else {
        if (selected) next.add(episodeId)
        else next.delete(episodeId)
        selectionAnchorId.current = episodeId
      }
      return next
    })
  }

  function selectAllReleasedEpisodes() {
    selectionAnchorId.current = null
    setSelectedEpisodeIds(new Set(releasedEpisodes.map((episode) => episode.id)))
  }

  function clearEpisodeSelection() {
    selectionAnchorId.current = null
    setSelectedEpisodeIds(new Set())
  }

  function toggleSeasonSelection(episodes: Episode[]) {
    const releasedSeasonEpisodes = episodes.filter((episode) => hasReleased(episode.airDate))
    const allSelected = releasedSeasonEpisodes.length > 0 && releasedSeasonEpisodes.every((episode) => selectedEpisodeIds.has(episode.id))
    selectionAnchorId.current = null
    setSelectedEpisodeIds((current) => {
      const next = new Set(current)
      for (const episode of releasedSeasonEpisodes) {
        if (allSelected) next.delete(episode.id)
        else next.add(episode.id)
      }
      return next
    })
  }

  async function updateEpisodes(watched: boolean, allAired = false) {
    if (bulkDisabled) return
    const episodeIds = releasedEpisodes
      .filter((episode) => (allAired || selectedEpisodeIds.has(episode.id)) && episode.watched !== watched)
      .map((episode) => episode.id)
    if (episodeIds.length === 0) {
      setOperationMessage(`Those episodes are already marked ${watched ? "watched" : "not watched"}.`)
      return
    }
    setBulkUpdating(true)
    setOperationMessage(null)
    try {
      const outcome = await onEpisodesWatched(episodeIds, watched)
      if (outcome.status === "incomplete") setOperationMessage(outcome.message)
      if (outcome.status === "saved") {
        clearEpisodeSelection()
        const scope = allAired ? " across every aired season" : ""
        setOperationMessage(`${episodeIds.length} ${episodeIds.length === 1 ? "episode" : "episodes"} marked ${watched ? "watched" : "not watched"}${scope}.`)
      }
    } finally {
      setBulkUpdating(false)
    }
  }

  async function removeTitle() {
    if (mutationsDisabled || removing) return
    setRemoveOpen(false)
    await onRemove(item.id)
  }

  return (
    <article className="library-detail">
      <Button className="library-back" variant="ghost" onClick={onBack}><ArrowLeftIcon data-icon="inline-start" />Back to library</Button>
      <div className="library-detail-hero">
        <MediaArtwork className="library-detail-backdrop" backdrop={item.backdrop} />
        <div className="library-detail-shade" aria-hidden="true" />
        <MediaArtwork className="library-detail-poster" backdrop={item.poster || item.backdrop} title={item.title} />
        <div className="library-detail-copy">
          <Badge variant="secondary">{item.type === "SHOW" ? "TV show" : "Movie"} · {formatYear(item.releaseDate)}</Badge>
          <h1 id="library-heading" tabIndex={-1}>{item.title}</h1>
          <p className="library-detail-synopsis">{item.synopsis || "No synopsis is available yet."}</p>
          {item.type === "SHOW" ? (
            <>
              <p className="library-detail-progress">{watchedReleased} of {releasedEpisodes.length} released episodes watched · {item.episodes.length} known total</p>
              {schedule ? <p className="library-detail-status"><CalendarDaysIcon aria-hidden="true" /><span>{schedule.label}</span>{schedule.detail ? ` · ${schedule.detail}` : ""}</p> : null}
            </>
          ) : (
            <p className="library-detail-progress">{movieReleased ? `Released ${formatDate(item.releaseDate)}` : `Releases ${formatDate(item.releaseDate)}`}</p>
          )}
        </div>
        <div className="library-detail-actions">
          {imdbUrl ? (
            <a className={buttonVariants({ variant: "outline" })} href={imdbUrl} target="_blank" rel="noreferrer">
              <ExternalLinkIcon data-icon="inline-start" />IMDb
            </a>
          ) : null}
          {item.type === "MOVIE" ? (
            <Button variant={movieWatched ? "secondary" : "outline"} disabled={!movieReleased || mutationsDisabled || pendingMutations.has(`movie:${item.id}`)} onClick={() => onMovieWatched(item.id, !movieWatched)}>
              {pendingMutations.has(`movie:${item.id}`) ? <LoaderCircleIcon className="animate-spin" data-icon="inline-start" /> : movieWatched ? <CheckIcon data-icon="inline-start" /> : null}
              {pendingMutations.has(`movie:${item.id}`) ? "Updating…" : movieReleased ? movieWatched ? "Watched" : "Mark watched" : "Not released"}
            </Button>
          ) : null}
          <Button variant="outline" disabled={mutationsDisabled || pendingMutations.has(`favorite:${item.id}`)} aria-label={`${item.favorite ? "Remove" : "Add"} ${item.title} ${item.favorite ? "from" : "to"} favorites`} onClick={() => onFavorite(item.id, item.favorite)}>
            {pendingMutations.has(`favorite:${item.id}`) ? <LoaderCircleIcon className="animate-spin" data-icon="inline-start" /> : <HeartIcon data-icon="inline-start" className={item.favorite ? "heart-filled" : ""} />}{pendingMutations.has(`favorite:${item.id}`) ? "Updating…" : item.favorite ? "Favorited" : "Favorite"}
          </Button>
          <AlertDialog open={removeOpen} onOpenChange={setRemoveOpen}>
            <AlertDialogTrigger disabled={mutationsDisabled || removing} render={<Button variant="ghost" />} aria-label={`Remove ${item.title} from library`}>
              <Trash2Icon data-icon="inline-start" />Remove
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Remove {item.title}?</AlertDialogTitle>
                <AlertDialogDescription>This removes the title from your library. Episode watch history is kept in case you add it again.</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction variant="destructive" disabled={mutationsDisabled || removing} onClick={removeTitle}>{removing ? "Removing…" : "Remove title"}</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>
      </div>
      {operationMessage ? <p className="library-operation-message" role="status">{operationMessage}</p> : null}
      {item.type === "SHOW" ? (
        <div className="episode-browser library-detail-episodes">
          <div className="episode-browser-heading">
            <div><span>Episode guide</span><h2>Every known episode</h2></div>
            <div className="episode-browser-heading-actions">
              <label className="episode-sort">
                <span className="sr-only">Episode order</span>
                <NativeSelect value={episodeSort} onChange={(event) => setEpisodeSort(event.target.value as EpisodeSort)} aria-label="Episode order">
                  <NativeSelectOption value="SEASON_ASC">Season &amp; episode</NativeSelectOption>
                  <NativeSelectOption value="NEWEST_FIRST">Newest episodes first</NativeSelectOption>
                </NativeSelect>
              </label>
              <p>{watchedReleased} watched · {releasedEpisodes.length - watchedReleased} available</p>
            </div>
          </div>
          {releasedEpisodes.length > 0 ? (
            <div className="episode-bulk-toolbar" aria-label="Bulk episode actions">
              <span>{selectedEpisodeIds.size} selected</span>
              <Button size="sm" variant="ghost" disabled={bulkUpdating || selectedEpisodeIds.size === releasedEpisodes.length} onClick={selectAllReleasedEpisodes}>Select released</Button>
              <Button size="sm" variant="ghost" disabled={bulkUpdating || selectedEpisodeIds.size === 0} onClick={clearEpisodeSelection}>Clear</Button>
              <p className="episode-range-hint">Shift-click to select a range</p>
              <div className="episode-bulk-actions">
                <Button size="sm" variant="outline" disabled={bulkDisabled || allReleasedWatched} onClick={() => updateEpisodes(true, true)}>Mark all aired watched</Button>
                <Button size="sm" variant="outline" disabled={bulkDisabled || selectedEpisodeIds.size === 0} onClick={() => updateEpisodes(false)}>Mark not watched</Button>
                <Button size="sm" disabled={bulkDisabled || selectedEpisodeIds.size === 0} onClick={() => updateEpisodes(true)}>
                  {bulkUpdating ? <LoaderCircleIcon data-icon="inline-start" className="animate-spin" /> : <CheckIcon data-icon="inline-start" />}
                  Mark watched
                </Button>
              </div>
            </div>
          ) : null}
          {seasonGroups.map(([season, episodes]) => (
            <section className="episode-season" key={season} aria-labelledby={`${item.id}-season-${season}`}>
              <div className="episode-season-heading">
                <h4 id={`${item.id}-season-${season}`}>{season === 0 ? "Specials" : `Season ${season}`}</h4>
                {episodes.some((episode) => hasReleased(episode.airDate)) ? (
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={bulkUpdating}
                    aria-label={`${episodes.filter((episode) => hasReleased(episode.airDate)).every((episode) => selectedEpisodeIds.has(episode.id)) ? "Clear" : "Select all released episodes in"} ${season === 0 ? "Specials" : `Season ${season}`}`}
                    onClick={() => toggleSeasonSelection(episodes)}
                  >
                    {episodes.filter((episode) => hasReleased(episode.airDate)).every((episode) => selectedEpisodeIds.has(episode.id)) ? "Clear season" : "Select all"}
                  </Button>
                ) : null}
              </div>
              <div className="episode-list">
                {episodes.map((episode) => (
                  <EpisodeRow
                    key={episode.id}
                    episode={episode}
                    selected={selectedEpisodeIds.has(episode.id)}
                    onSelectedChange={(selected, extendRange) => toggleEpisodeSelection(episode.id, selected, extendRange)}
                    onWatched={onEpisodeWatched}
                    pending={pendingMutations.has(`episode:${episode.id}`)}
                    mutationsDisabled={mutationsDisabled}
                  />
                ))}
              </div>
            </section>
          ))}
          {item.episodes.length === 0 ? <p className="empty-copy">No episode schedule is available from TVmaze yet.</p> : null}
        </div>
      ) : null}
    </article>
  )
}

function EpisodeRow({ episode, selected, onSelectedChange, onWatched, pending, mutationsDisabled }: {
  episode: Episode
  selected: boolean
  onSelectedChange: (selected: boolean, extendRange: boolean) => void
  onWatched: (id: string, watched: boolean) => Promise<void>
  pending: boolean
  mutationsDisabled: boolean
}) {
  const released = hasReleased(episode.airDate)
  const extendRange = useRef(false)
  return (
    <article className="episode-row">
      <Checkbox
        checked={selected}
        disabled={!released}
        onPointerDown={(event) => { extendRange.current = event.shiftKey }}
        onKeyDown={() => { extendRange.current = false }}
        onCheckedChange={(checked) => {
          onSelectedChange(checked === true, extendRange.current)
          extendRange.current = false
        }}
        aria-label={`Select ${episode.title}`}
      />
      <span className="episode-number">S{episode.season} E{episode.number}</span>
      <div><h5>{episode.title}</h5><time dateTime={episode.airDate}>{formatDate(episode.airDate)}{episode.runtime > 0 ? ` · ${episode.runtime} min` : ""}</time></div>
      <Badge variant={episode.watched ? "secondary" : "outline"}>{episode.watched ? "Watched" : released ? isRecent(episode.airDate) ? "New" : "Available" : "Upcoming"}</Badge>
      <Button size="sm" variant={episode.watched ? "secondary" : "outline"} disabled={!released || mutationsDisabled || pending} onClick={() => onWatched(episode.id, !episode.watched)}>
        {pending ? <LoaderCircleIcon className="animate-spin" data-icon="inline-start" /> : episode.watched ? <CheckIcon data-icon="inline-start" /> : null}
        {pending ? "Updating…" : released ? episode.watched ? "Watched" : "Mark watched" : "Not aired"}
      </Button>
    </article>
  )
}

function ReleaseList({ items, onWatched, pendingMutations, mutationsDisabled }: {
  items: ReleaseItem[]
  onWatched: (item: ReleaseItem) => Promise<void>
  pendingMutations: ReadonlySet<string>
  mutationsDisabled: boolean
}) {
  return (
    <div className="release-list">
      {items.map((item) => {
        const key = item.kind === "EPISODE" ? `episode:${item.id}` : `movie:${item.mediaId}`
        const pending = pendingMutations.has(key)
        return (
        <article className="release-row" key={`${item.kind}:${item.id}`}>
          <MediaArtwork className="upcoming-art" backdrop={item.backdrop} title={item.title} />
          <div className="upcoming-copy">
            <h3 title={item.title}>{item.title}</h3>
            <p>{item.detail}</p>
            <time dateTime={item.date}>{formatDate(item.date)}</time>
          </div>
          <Button size="sm" variant={item.watched ? "secondary" : "outline"} disabled={mutationsDisabled || pending} onClick={() => onWatched(item)}>
            {pending ? <LoaderCircleIcon className="animate-spin" data-icon="inline-start" /> : item.watched ? <CheckIcon data-icon="inline-start" /> : null}{pending ? "Updating…" : item.watched ? "Watched" : "Mark watched"}
          </Button>
        </article>
        )
      })}
      {items.length === 0 ? <p className="empty-copy">No tracked titles were released in the last 30 days.</p> : null}
    </div>
  )
}

function UpcomingPanel({ items, onFavorite, pendingMutations, mutationsDisabled }: {
  items: UpcomingItem[]
  onFavorite: (id: string, favorite: boolean) => Promise<void>
  pendingMutations: ReadonlySet<string>
  mutationsDisabled: boolean
}) {
  return (
    <section className="upcoming-panel" aria-labelledby="upcoming-heading">
      <SectionHeading id="upcoming-heading">Coming next</SectionHeading>
      <div className="timeline">
        {items.map((item) => <UpcomingRow key={item.id} item={item} onFavorite={onFavorite} pending={pendingMutations.has(`favorite:${item.mediaId}`)} mutationsDisabled={mutationsDisabled} />)}
        {items.length === 0 ? <p className="empty-copy">No upcoming releases are scheduled.</p> : null}
      </div>
    </section>
  )
}

function ReleaseWindowGrid({ items, onFavorite, onEpisodeWatched, onOpen, pendingMutations, mutationsDisabled, referenceDate, emptyMessage }: {
  items: UpcomingItem[]
  onFavorite: (id: string, favorite: boolean) => Promise<void>
  onEpisodeWatched: (item: UpcomingItem) => Promise<void>
  onOpen: (event: MouseEvent<HTMLAnchorElement>, mediaId: string) => void
  pendingMutations: ReadonlySet<string>
  mutationsDisabled: boolean
  referenceDate: Date
  emptyMessage: string
}) {
  return (
    <div className="release-window-grid">
      {items.map((item) => {
        const relative = formatReleaseDistance(item.date, referenceDate)
        const favoritePending = pendingMutations.has(`favorite:${item.mediaId}`)
        const episodePending = pendingMutations.has(`episode:${item.id}`)
        return (
          <article className="release-window-card" data-period={relative.period} key={item.id}>
            <a className="release-window-card-link" href={`#library/${encodeURIComponent(item.mediaId)}`} onClick={(event) => onOpen(event, item.mediaId)} aria-label={`Open ${item.title}`}>
              <div className="release-window-visual">
                <MediaArtwork className="release-window-art" backdrop={item.backdrop} title={item.title} />
                <Badge className="release-window-status" variant={relative.period === "today" ? "default" : "secondary"}>{relative.label}</Badge>
              </div>
              <div className="release-window-copy">
                <time dateTime={item.date}>{formatWeekdayDate(item.date)}</time>
                <h2 title={item.title}>{item.title}</h2>
                <p>{item.detail}</p>
              </div>
            </a>
            <Button className="release-window-favorite" variant="ghost" size="icon" disabled={mutationsDisabled || favoritePending} aria-label={`${item.favorite ? "Remove" : "Add"} ${item.title} ${item.favorite ? "from" : "to"} favorites`} onClick={() => onFavorite(item.mediaId, item.favorite)}>
              {favoritePending ? <LoaderCircleIcon className="animate-spin" /> : <HeartIcon className={item.favorite ? "heart-filled" : ""} />}
            </Button>
            {item.kind === "EPISODE" && hasReleased(item.date) ? (
              <div className="release-window-card-actions">
                <Button
                  size="sm"
                  variant={item.watched ? "secondary" : "outline"}
                  disabled={mutationsDisabled || episodePending}
                  onClick={() => onEpisodeWatched(item)}
                >
                  {episodePending
                    ? <LoaderCircleIcon className="animate-spin" data-icon="inline-start" />
                    : item.watched ? <CheckIcon data-icon="inline-start" /> : null}
                  {episodePending ? "Updating…" : item.watched ? "Watched" : "Mark watched"}
                </Button>
              </div>
            ) : null}
          </article>
        )
      })}
      {items.length === 0 ? <p className="empty-copy release-window-empty">{emptyMessage}</p> : null}
    </div>
  )
}

function SectionHeading({ id, children }: { id: string; children: string }) {
  return <h2 id={id} className="section-heading">{children} <ChevronRightIcon aria-hidden="true" /></h2>
}

function UpcomingRow({ item, onFavorite, pending, mutationsDisabled }: {
  item: UpcomingItem
  onFavorite: (id: string, favorite: boolean) => Promise<void>
  pending: boolean
  mutationsDisabled: boolean
}) {
  const date = new Date(item.date)
  return (
    <article className="upcoming-row">
      <time dateTime={item.date}><span>{date.toLocaleDateString(undefined, { weekday: "short", timeZone: "UTC" })}</span>{date.toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" })}</time>
      <div className="timeline-dot" aria-hidden="true" /><MediaArtwork className="upcoming-art" backdrop={item.backdrop} title={item.title} />
      <div className="upcoming-copy"><h3 title={item.title}>{item.title}</h3><Badge variant="secondary">{item.detail}</Badge></div>
      <Button variant="ghost" size="icon" disabled={mutationsDisabled || pending} aria-label={`${item.favorite ? "Remove" : "Add"} ${item.title} ${item.favorite ? "from" : "to"} favorites`} onClick={() => onFavorite(item.mediaId, item.favorite)}>
        {pending ? <LoaderCircleIcon className="animate-spin" /> : <HeartIcon className={item.favorite ? "heart-filled" : ""} />}
      </Button>
    </article>
  )
}

function SummaryCard({ icon: Icon, count, label, detail }: { icon: typeof CalendarDaysIcon; count: number; label: string; detail: string }) {
  return (
    <Card size="sm" className="summary-card">
      <CardHeader>
        <div className="summary-icon"><Icon aria-hidden="true" /></div>
        <div className="summary-copy">
          <CardTitle>{label}</CardTitle>
          <span className="summary-count">{count}</span>
          <CardDescription>{detail}</CardDescription>
        </div>
      </CardHeader>
    </Card>
  )
}

function hasReleased(date: string) {
  return new Date(date).getTime() <= Date.now()
}

function latestLibraryActivityTime(item: LibraryItem) {
  if (item.type === "MOVIE") return new Date(item.releaseDate).getTime()
  let latest = new Date(item.releaseDate).getTime()
  for (const episode of item.episodes) {
    const episodeTime = new Date(episode.airDate).getTime()
    if (episodeTime <= Date.now() && episodeTime > latest) latest = episodeTime
  }
  return latest
}

function getShowSchedule(item: LibraryItem) {
  if (item.type !== "SHOW") return null
  const nextEpisode = item.episodes
    .filter((episode) => !hasReleased(episode.airDate))
    .reduce<Episode | null>((next, episode) => !next || new Date(episode.airDate) < new Date(next.airDate) ? episode : next, null)
  if (nextEpisode) {
    const relative = formatFutureDistance(nextEpisode.airDate)
    return {
      label: "Next episode",
      detail: `${formatDate(nextEpisode.airDate)} · ${relative}`,
      summary: `Next ${formatShortDate(nextEpisode.airDate)} · ${relative}`,
    }
  }

  const status = item.productionStatus?.trim() ?? ""
  const normalizedStatus = status.toLowerCase()
  if (normalizedStatus.includes("ended") || normalizedStatus.includes("cancel")) {
    const label = normalizedStatus.includes("cancel") ? "Canceled" : "Ended"
    return {
      label,
      detail: item.endDate ? formatDate(item.endDate) : null,
      summary: item.endDate ? `${label} · ${formatShortDate(item.endDate)}` : label,
    }
  }
  if (!status && item.episodes.length === 0) {
    return { label: "No schedule data", detail: null, summary: "No schedule data" }
  }

  const latestReleasedEpisode = item.episodes
    .filter((episode) => hasReleased(episode.airDate))
    .reduce<Episode | null>((latest, episode) => !latest || new Date(episode.airDate) > new Date(latest.airDate) ? episode : latest, null)
  const twoYearsAgo = Date.now() - 730 * 24 * 60 * 60 * 1000
  if (latestReleasedEpisode && new Date(latestReleasedEpisode.airDate).getTime() < twoYearsAgo) {
    return {
      label: "Long hiatus",
      detail: `No new episode since ${formatDate(latestReleasedEpisode.airDate)} · status unconfirmed`,
      summary: "Long hiatus · status unconfirmed",
    }
  }

  const label = displayProductionStatus(status)
  return {
    label,
    detail: "No upcoming date announced",
    summary: `${label} · no upcoming date`,
  }
}

function displayProductionStatus(status: string) {
  if (!status) return "No schedule data"
  if (status.toLowerCase() === "to be determined") return "Status pending"
  return status
}

function formatFutureDistance(date: string) {
  const days = Math.max(0, Math.ceil((new Date(date).getTime() - Date.now()) / (24 * 60 * 60 * 1000)))
  if (days === 0) return "today"
  if (days === 1) return "tomorrow"
  if (days < 14) return `in ${days} days`
  const weeks = Math.round(days / 7)
  return `in ${weeks} ${weeks === 1 ? "week" : "weeks"}`
}

function formatReleaseDistance(date: string, referenceDate: Date): { label: string; period: "past" | "today" | "future" } {
  const days = releaseDayOffset(date, referenceDate)
  if (days === 0) return { label: "Today", period: "today" }
  if (days === -1) return { label: "Yesterday", period: "past" }
  if (days === 1) return { label: "Tomorrow", period: "future" }
  const distance = formatCalendarDistance(Math.abs(days))
  if (days < 0) return { label: `${distance} ago`, period: "past" }
  return { label: `In ${distance}`, period: "future" }
}

function releaseDayOffset(date: string, referenceDate: Date) {
  const release = new Date(date)
  const releaseDay = Date.UTC(release.getUTCFullYear(), release.getUTCMonth(), release.getUTCDate())
  const today = Date.UTC(referenceDate.getUTCFullYear(), referenceDate.getUTCMonth(), referenceDate.getUTCDate())
  return Math.round((releaseDay - today) / (24 * 60 * 60 * 1000))
}

function isInCalendarWindow(date: string, referenceDate: Date) {
  const days = releaseDayOffset(date, referenceDate)
  return days >= -14 && days <= 14
}

function isRecentlyReleased(date: string, referenceDate: Date) {
  const days = releaseDayOffset(date, referenceDate)
  return days >= -14 && days <= 0
}

function formatCalendarDistance(days: number) {
  if (days < 14) return `${days} days`
  if (days < 60) {
    const weeks = Math.round(days / 7)
    return `${weeks} ${weeks === 1 ? "week" : "weeks"}`
  }
  if (days < 730) {
    const months = Math.round(days / 30)
    return `${months} ${months === 1 ? "month" : "months"}`
  }
  const years = Math.round(days / 365)
  return `${years} ${years === 1 ? "year" : "years"}`
}

function unwatchedReleasePath(cursor?: string) {
  const parameters = new URLSearchParams()
  if (cursor) parameters.set("cursor", cursor)
  const suffix = parameters.toString()
  return `/api/releases/unwatched${suffix ? `?${suffix}` : ""}`
}

function isRecent(date: string) {
  return new Date(date).getTime() >= Date.now() - 30 * 24 * 60 * 60 * 1000
}

function formatDate(date: string) {
  return new Date(date).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })
}

function formatShortDate(date: string) {
  return new Date(date).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" })
}

function formatWeekdayDate(date: string) {
  return new Date(date).toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric", timeZone: "UTC" })
}

function formatYear(date: string) {
  return new Date(date).getUTCFullYear()
}

function getImdbTitleUrl(imdbId: string | null) {
  return imdbId && /^tt\d+$/.test(imdbId) ? `https://www.imdb.com/title/${imdbId}/` : null
}
