import { ApiError } from "@/lib/api"
import type { DashboardData, SetupStatus } from "@/lib/types"

export type ApplicationSnapshot = {
  setup: SetupStatus | null
  dashboard: DashboardData | null
  error: string | null
  staleMessage: string | null
}

export type ApplicationRefreshResult =
  | { status: "fresh" }
  | { status: "stale"; message: string }
  | { status: "unauthorized" }

export type ApplicationResults = [
  PromiseSettledResult<SetupStatus>,
  PromiseSettledResult<DashboardData>,
]

type ApplicationTransition = {
  snapshot: ApplicationSnapshot
  result: ApplicationRefreshResult
}

const setupUnavailableMessage = "Telly Tracker could not verify its setup status. Try again when the service is available."
const dashboardUnavailableMessage = "Telly Tracker could not load your dashboard. Your session was not changed."
const staleMessage = "Telly Tracker could not refresh. You are seeing the last successfully loaded data. Retry before making more changes."

export function resolveApplicationResults(
  previous: ApplicationSnapshot,
  [setupResult, dashboardResult]: ApplicationResults,
): ApplicationTransition {
  if (setupResult.status === "rejected") {
    if (previous.setup && previous.dashboard) {
      return staleTransition(previous, staleMessage)
    }
    return errorTransition(previous, setupUnavailableMessage)
  }

  const setup = setupResult.value
  if (setup.requiresOwner) {
    return {
      snapshot: { setup, dashboard: null, error: null, staleMessage: null },
      result: { status: "fresh" },
    }
  }

  if (dashboardResult.status === "fulfilled") {
    return {
      snapshot: { setup, dashboard: dashboardResult.value, error: null, staleMessage: null },
      result: { status: "fresh" },
    }
  }

  if (dashboardResult.reason instanceof ApiError && dashboardResult.reason.status === 401) {
    return {
      snapshot: { setup, dashboard: null, error: null, staleMessage: null },
      result: { status: "unauthorized" },
    }
  }

  if (previous.dashboard) {
    return staleTransition({ ...previous, setup }, staleMessage)
  }

  return errorTransition({ ...previous, setup }, dashboardUnavailableMessage)
}

function staleTransition(previous: ApplicationSnapshot, message: string): ApplicationTransition {
  return {
    snapshot: { ...previous, error: null, staleMessage: message },
    result: { status: "stale", message },
  }
}

function errorTransition(previous: ApplicationSnapshot, message: string): ApplicationTransition {
  return {
    snapshot: { ...previous, error: message, staleMessage: null },
    result: { status: "stale", message },
  }
}
