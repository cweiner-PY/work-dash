import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openStore } from '../store/db.js'

const fixedNow = () => new Date('2026-12-17T14:00:00.000Z')

function memoryStore() {
  return openStore(':memory:', { now: fixedNow })
}

test('a run round-trips', () => {
  const store = memoryStore()
  const runId = store.startRun({ automation: 'branch-sync', trigger: 'manual' })
  store.finishRun(runId, { status: 'ok', summary: { updated: 2 } })
  const run = store.lastRun('branch-sync')
  assert.equal(run.id, runId)
  assert.equal(run.status, 'ok')
  assert.equal(run.trigger, 'manual')
  assert.equal(run.summary.updated, 2)
  assert.equal(run.started_at, '2026-12-17T14:00:00.000Z')
  assert.equal(run.finished_at, '2026-12-17T14:00:00.000Z')
  store.close()
})

test('lastRun is null for an automation that never ran', () => {
  const store = memoryStore()
  assert.equal(store.lastRun('branch-sync'), null)
  store.close()
})

test('runningRuns lists only unfinished runs of that automation', () => {
  const store = memoryStore()
  const finished = store.startRun({ automation: 'branch-sync', trigger: 'schedule' })
  store.finishRun(finished, { status: 'ok' })
  const running = store.startRun({ automation: 'branch-sync', trigger: 'schedule' })
  store.startRun({ automation: 'plan', trigger: 'manual' })
  assert.deepEqual(store.runningRuns('branch-sync').map((run) => run.id), [running])
  store.close()
})

test('runningRuns with no automation lists every unfinished run', () => {
  const store = memoryStore()
  const sync = store.startRun({ automation: 'branch-sync', trigger: 'schedule' })
  const plan = store.startRun({ automation: 'plan', trigger: 'manual' })
  assert.deepEqual(store.runningRuns().map((run) => run.id), [sync, plan])
  store.close()
})

test('foreign keys are enforced', () => {
  const store = memoryStore()
  assert.throws(() => store.addEvent(999, null, 'x'))
  store.close()
})

test('items update and events record against them', () => {
  const store = memoryStore()
  const runId = store.startRun({ automation: 'branch-sync', trigger: 'manual' })
  const itemId = store.addItem(runId, {
    repo: 'PerformYard/PerformYard', ticketKey: 'PY-1', prNumber: 7701, branch: 'py-1',
    baseBranch: 'master', headBefore: 'aaa', outcome: 'updated', detail: { baseHead: 'bbb' },
  })
  store.updateItem(itemId, { headAfter: 'ccc', outcome: 'conflict_resolved' })
  store.addEvent(runId, itemId, 'pushed', { sha: 'ccc' })
  const item = store.db.prepare('SELECT * FROM run_items WHERE id = ?').get(itemId)
  assert.equal(item.head_after, 'ccc')
  assert.equal(item.outcome, 'conflict_resolved')
  assert.deepEqual(JSON.parse(item.detail), { baseHead: 'bbb' })
  const event = store.db.prepare('SELECT * FROM events WHERE run_item_id = ?').get(itemId)
  assert.equal(event.kind, 'pushed')
  assert.deepEqual(JSON.parse(event.payload), { sha: 'ccc' })
  store.close()
})

test('lastOutcome finds the latest item for a head', () => {
  let tick = 0
  const store = openStore(':memory:', { now: () => new Date(Date.UTC(2026, 11, 17, 14, tick++)) })
  const key = { repo: 'PerformYard/PerformYard', branch: 'py-1', headBefore: 'aaa' }
  const first = store.startRun({ automation: 'branch-sync', trigger: 'schedule' })
  store.addItem(first, { ...key, outcome: 'failed', detail: { baseHead: 'zzz' } })
  const second = store.startRun({ automation: 'branch-sync', trigger: 'schedule' })
  store.addItem(second, { ...key, outcome: 'needs_you', detail: { baseHead: 'abc' } })
  const found = store.lastOutcome(key)
  assert.equal(found.outcome, 'needs_you')
  assert.equal(found.baseHead, 'abc')
  assert.equal(found.at, store.lastRun('branch-sync').started_at)
  assert.notEqual(found.at, store.db.prepare('SELECT started_at FROM runs WHERE id = ?').get(first).started_at)
  assert.deepEqual(found.detail, { baseHead: 'abc' })
  assert.equal(store.lastOutcome({ ...key, headBefore: 'other' }), null)
  store.close()
})
