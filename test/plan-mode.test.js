import { test } from 'node:test'
import assert from 'node:assert/strict'
import { suggestMode } from '../jobs/plan/mode.js'

const base = { kind: 'story', steps: 4, touches: { backend: false, security: false, migrations: false }, openQuestions: [] }
const small = { smallSteps: 5 }

test('a small frontend-only change is hands-off', () => {
  assert.deepEqual(suggestMode(base, small), { mode: 'hands-off', reason: '4 steps, frontend only' })
})

test('a bug is hands-off whatever its size', () => {
  assert.deepEqual(suggestMode({ ...base, kind: 'bug', steps: 9, touches: { ...base.touches, backend: true } }, small), { mode: 'hands-off', reason: 'bug fix, 9 steps' })
})

test('a bug that touches security or migrations is checkpoints', () => {
  assert.equal(suggestMode({ ...base, kind: 'bug', touches: { ...base.touches, security: true } }, small).mode, 'checkpoints')
  assert.equal(suggestMode({ ...base, kind: 'bug', touches: { ...base.touches, migrations: true } }, small).mode, 'checkpoints')
})

test('large, backend, security or migrations is checkpoints, with the reason', () => {
  assert.deepEqual(suggestMode({ ...base, steps: 9 }, small), { mode: 'checkpoints', reason: '9 steps' })
  assert.deepEqual(suggestMode({ ...base, touches: { ...base.touches, backend: true } }, small), { mode: 'checkpoints', reason: 'touches a backend route' })
  assert.deepEqual(suggestMode({ ...base, touches: { ...base.touches, security: true } }, small), { mode: 'checkpoints', reason: 'touches permissions' })
  assert.deepEqual(suggestMode({ ...base, touches: { ...base.touches, migrations: true } }, small), { mode: 'checkpoints', reason: 'has a migration' })
})

test('the most serious reason wins', () => {
  assert.equal(suggestMode({ ...base, steps: 12, touches: { backend: true, security: true, migrations: true } }, small).reason, 'has a migration')
})

test('exactly smallSteps steps is still small', () => {
  assert.equal(suggestMode({ ...base, steps: 5 }, small).mode, 'hands-off')
})

test('open questions mean no suggestion', () => {
  assert.equal(suggestMode({ ...base, openQuestions: ['q'] }, small), null)
})
