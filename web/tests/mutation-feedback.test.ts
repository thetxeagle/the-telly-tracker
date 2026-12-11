import assert from "node:assert/strict"
import test from "node:test"

import {
  claimMutation,
  rejectedMutationFeedback,
  releaseMutation,
  staleMutationFeedback,
} from "../src/lib/mutation-feedback.ts"

test("a mutation key can only be claimed once until it is released", () => {
  const active = new Set<string>()

  assert.equal(claimMutation(active, "episode:1"), true)
  assert.equal(claimMutation(active, "episode:1"), false)
  assert.equal(claimMutation(active, "episode:2"), true)

  releaseMutation(active, "episode:1")
  assert.equal(claimMutation(active, "episode:1"), true)
})

test("rejected writes remain distinct from accepted writes with stale data", () => {
  assert.deepEqual(rejectedMutationFeedback("favorite:1", "Favorite update", new Error("Service unavailable")), {
    key: "favorite:1",
    title: "Favorite update failed",
    message: "Service unavailable",
    variant: "destructive",
  })
  assert.deepEqual(staleMutationFeedback("favorite:1", "Favorite update"), {
    key: "favorite:1",
    title: "Favorite update was saved",
    message: "The change was accepted, but Telly Tracker could not refresh the dashboard. Retry the refresh; the change will not be sent twice.",
    variant: "default",
  })
})
