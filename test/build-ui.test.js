import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isStale } from '../cli/build-ui.js'

test('isStale rebuilds when there is no build yet', () => {
  assert.equal(isStale(null, 0), true)
  assert.equal(isStale(null, 1_000), true)
})

test('isStale rebuilds only when a source is newer than the build', () => {
  assert.equal(isStale(2_000, 1_000), false)
  assert.equal(isStale(2_000, 2_000), false)
  assert.equal(isStale(2_000, 2_001), true)
})
