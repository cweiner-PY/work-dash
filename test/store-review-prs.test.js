import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openStore } from '../store/db.js'

const memoryStore = () => openStore(':memory:', { now: () => new Date('2026-12-21T14:00:00.000Z') })
const due = { repo: 'org/PerformYard', prNumber: 8392, ticketKey: 'PY-10', issueKey: 'PY-12', branch: 'PY-12-fix', phase: 'queued', activityAt: '2026-12-21T09:00:00.000Z' }

test('upsertReviewPr adds a row and reviewPr reads it back', () => {
  const store = memoryStore()
  store.upsertReviewPr(due)
  const row = store.reviewPr('org/PerformYard', 8392)
  assert.equal(row.ticket_key, 'PY-10')
  assert.equal(row.issue_key, 'PY-12')
  assert.equal(row.branch, 'PY-12-fix')
  assert.equal(row.phase, 'queued')
  assert.equal(row.round, 0)
  assert.equal(row.activity_at, '2026-12-21T09:00:00.000Z')
  assert.equal(store.reviewPr('org/PerformYard', 1), null)
})

test('a second upsert updates the due fields and keeps the session and round', () => {
  const store = memoryStore()
  store.upsertReviewPr(due)
  store.updateReviewPr('org/PerformYard', 8392, { sessionId: 'session-1', round: 2, phase: 'waiting-review' })
  store.upsertReviewPr({ ...due, phase: 'queued', activityAt: '2026-12-21T12:00:00.000Z' })
  const row = store.reviewPr('org/PerformYard', 8392)
  assert.equal(row.session_id, 'session-1')
  assert.equal(row.round, 2)
  assert.equal(row.phase, 'queued')
  assert.equal(row.activity_at, '2026-12-21T12:00:00.000Z')
})

test('updateReviewPr round-trips comments and outcomes as JSON', () => {
  const store = memoryStore()
  store.upsertReviewPr(due)
  store.updateReviewPr('org/PerformYard', 8392, { comments: [{ n: 1, id: 55 }], outcomes: { 1: { kind: 'skipped' } } })
  const row = store.reviewPr('org/PerformYard', 8392)
  assert.deepEqual(row.comments, [{ n: 1, id: 55 }])
  assert.deepEqual(row.outcomes, { 1: { kind: 'skipped' } })
})

test('updateReviewPr refuses an unknown field', () => {
  const store = memoryStore()
  store.upsertReviewPr(due)
  assert.throws(() => store.updateReviewPr('org/PerformYard', 8392, { nope: 1 }), /unknown review field: nope/)
})

test('reviewPrsInPhases and reviewPrsForTicket filter rows', () => {
  const store = memoryStore()
  store.upsertReviewPr(due)
  store.upsertReviewPr({ ...due, prNumber: 8393, ticketKey: 'PY-20', issueKey: 'PY-20', branch: 'PY-20-x', phase: 'resolving' })
  assert.deepEqual(store.reviewPrsInPhases(['resolving']).map((row) => row.pr_number), [8393])
  assert.deepEqual(store.reviewPrsInPhases([]), [])
  assert.deepEqual(store.reviewPrsForTicket('PY-10').map((row) => row.pr_number), [8392])
})

test('reviewThread prefers the job 3 ticket thread, then a review row’s, else null', () => {
  const store = memoryStore()
  assert.equal(store.reviewThread('PY-10'), null)
  store.upsertReviewPr(due)
  store.updateReviewPr('org/PerformYard', 8392, { slackChannel: 'D1', slackTs: '5.5' })
  assert.deepEqual(store.reviewThread('PY-10'), { channel: 'D1', ts: '5.5' })
  store.addTicket({ key: 'PY-10', repo: 'PerformYard', phase: 'shipped' })
  store.updateTicket('PY-10', { slackChannel: 'D2', slackTs: '9.9' })
  assert.deepEqual(store.reviewThread('PY-10'), { channel: 'D2', ts: '9.9' })
})

test('hasReviewPrs is false until the first row exists', () => {
  const store = memoryStore()
  assert.equal(store.hasReviewPrs(), false)
  store.upsertReviewPr(due)
  assert.equal(store.hasReviewPrs(), true)
})
