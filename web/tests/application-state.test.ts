import assert from "node:assert/strict"
import test from "node:test"

import { ApiError } from "../src/lib/api.ts"
import { resolveApplicationResults, type ApplicationSnapshot } from "../src/lib/application-state.ts"
import type { DashboardData, SetupStatus } from "../src/lib/types.ts"

const setupComplete: SetupStatus = {
  requiresOwner: false,
  setupComplete: true,
  smtp: { source: "database", enabled: false },
}
const ownerSetup: SetupStatus = { ...setupComplete, requiresOwner: true, setupComplete: false }
const dashboard = {
  user: { name: "Synthetic Eagle", email: "eagle@example.test", isAdmin: true, episodeSort: "SEASON_ASC" },
  library: [],
  newReleases: [],
  upcoming: [],
  discover: [],
  summary: { trackedShows: 0, trackedMovies: 0, watchedEpisodes: 0, watchedMovies: 0, favorites: 0, duplicateGroups: 0, duplicateEntries: 0 },
} satisfies DashboardData
const empty: ApplicationSnapshot = { setup: null, dashboard: null, error: null, staleMessage: null }
const loaded: ApplicationSnapshot = { ...empty, setup: setupComplete, dashboard }
const fulfilled = <T>(value: T): PromiseFulfilledResult<T> => ({ status: "fulfilled", value })
const rejected = (reason: unknown): PromiseRejectedResult => ({ status: "rejected", reason })

test("routes only a dashboard 401 with known setup to signed out", () => {
  const transition = resolveApplicationResults(empty, [fulfilled(setupComplete), rejected(new ApiError("Unauthorized", 401))])
  assert.equal(transition.result.status, "unauthorized")
  assert.equal(transition.snapshot.dashboard, null)
  assert.equal(transition.snapshot.error, null)
})

test("shows owner setup even when the unauthenticated dashboard rejects", () => {
  const transition = resolveApplicationResults(empty, [fulfilled(ownerSetup), rejected(new ApiError("Unauthorized", 401))])
  assert.equal(transition.result.status, "fresh")
  assert.equal(transition.snapshot.setup?.requiresOwner, true)
  assert.equal(transition.snapshot.error, null)
})

test("treats setup rejection as a service failure instead of sign-out", () => {
  const transition = resolveApplicationResults(empty, [rejected(new ApiError("Unavailable", 500)), rejected(new ApiError("Unauthorized", 401))])
  assert.equal(transition.result.status, "stale")
  assert.match(transition.snapshot.error ?? "", /setup status/i)
})

test("treats an initial dashboard 500 or network rejection as unavailable", () => {
  for (const reason of [new ApiError("Unavailable", 500), new TypeError("Failed to fetch")]) {
    const transition = resolveApplicationResults(empty, [fulfilled(setupComplete), rejected(reason)])
    assert.equal(transition.result.status, "stale")
    assert.match(transition.snapshot.error ?? "", /could not load your dashboard/i)
  }
})

test("preserves last-known dashboard data when refresh fails", () => {
  const transition = resolveApplicationResults(loaded, [fulfilled(setupComplete), rejected(new TypeError("Failed to fetch"))])
  assert.equal(transition.result.status, "stale")
  assert.equal(transition.snapshot.dashboard, dashboard)
  assert.match(transition.snapshot.staleMessage ?? "", /last successfully loaded data/i)
})

test("replaces stale state after a later successful refresh", () => {
  const stale = { ...loaded, staleMessage: "Old data" }
  const transition = resolveApplicationResults(stale, [fulfilled(setupComplete), fulfilled(dashboard)])
  assert.equal(transition.result.status, "fresh")
  assert.equal(transition.snapshot.staleMessage, null)
  assert.equal(transition.snapshot.error, null)
})

test("expires the current dashboard on a refresh 401", () => {
  const transition = resolveApplicationResults(loaded, [fulfilled(setupComplete), rejected(new ApiError("Session expired", 401))])
  assert.equal(transition.result.status, "unauthorized")
  assert.equal(transition.snapshot.dashboard, null)
})
