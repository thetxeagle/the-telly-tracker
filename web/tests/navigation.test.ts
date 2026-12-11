import assert from "node:assert/strict"
import test from "node:test"

import { isPlainNavigationActivation } from "../src/lib/navigation.ts"

const plainActivation = {
  button: 0,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
}

test("plain primary activation stays in the dashboard navigation owner", () => {
  assert.equal(isPlainNavigationActivation(plainActivation), true)
})

test("modified and non-primary activations preserve native link behavior", () => {
  for (const activation of [
    { ...plainActivation, button: 1 },
    { ...plainActivation, metaKey: true },
    { ...plainActivation, ctrlKey: true },
    { ...plainActivation, shiftKey: true },
    { ...plainActivation, altKey: true },
  ]) {
    assert.equal(isPlainNavigationActivation(activation), false)
  }
})
