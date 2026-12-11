export type MutationFeedback = {
  hideRetry?: boolean
  key: string
  title: string
  message: string
  variant: "default" | "destructive"
}

export function claimMutation(active: Set<string>, key: string) {
  if (active.has(key)) return false
  active.add(key)
  return true
}

export function releaseMutation(active: Set<string>, key: string) {
  active.delete(key)
}

export function rejectedMutationFeedback(key: string, label: string, error: unknown): MutationFeedback {
  return {
    key,
    title: `${label} failed`,
    message: error instanceof Error ? error.message : "The change could not be saved. Try again.",
    variant: "destructive",
  }
}

export function staleMutationFeedback(key: string, label: string): MutationFeedback {
  return {
    key,
    title: `${label} was saved`,
    message: "The change was accepted, but Telly Tracker could not refresh the dashboard. Retry the refresh; the change will not be sent twice.",
    variant: "default",
  }
}
