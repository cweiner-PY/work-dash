import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openStore } from '../store/db.js'

const at = (minute) => new Date(Date.UTC(2026, 11, 21, 16, minute)).toISOString()

test('stepTimes gives the count, median and longest of the finished runs of a step', () => {
  const store = openStore(':memory:')
  for (const [start, end] of [[0, 4], [10, 16], [20, 22]]) {
    store.addBuildStep({ ticketKey: 'PY-1', position: 1, step: 'finisher', startedAt: at(start), finishedAt: at(end), ok: true })
  }
  store.addBuildStep({ ticketKey: 'PY-1', position: 1, step: 'work', startedAt: at(0), finishedAt: at(30), ok: true })
  assert.deepEqual(store.stepTimes('finisher'), { count: 3, medianMinutes: 4, maxMinutes: 6 })
})

test('stepTimes leaves out failed runs and is null with none', () => {
  const store = openStore(':memory:')
  assert.equal(store.stepTimes('finisher'), null)
  store.addBuildStep({ ticketKey: 'PY-1', position: 1, step: 'finisher', startedAt: at(0), finishedAt: at(50), ok: false })
  assert.equal(store.stepTimes('finisher'), null)
})

test('stepTimes uses the most recent runs only', () => {
  const store = openStore(':memory:')
  for (let index = 0; index < 25; index++) {
    const minutes = index < 5 ? 40 : 2
    store.addBuildStep({ ticketKey: `PY-${index}`, position: 1, step: 'finisher', startedAt: at(0), finishedAt: at(minutes), ok: true })
  }
  assert.deepEqual(store.stepTimes('finisher'), { count: 20, medianMinutes: 2, maxMinutes: 2 })
})

test('build steps keep how long the step waited for its turn', () => {
  const store = openStore(':memory:')
  store.addBuildStep({ ticketKey: 'PY-1', position: 2, step: 'finisher', startedAt: at(5), finishedAt: at(9), ok: true, waitedMs: 180_000 })
  const row = store.db.prepare('SELECT ticket_key, position, step, ok, waited_ms FROM build_steps').get()
  assert.deepEqual({ ...row }, { ticket_key: 'PY-1', position: 2, step: 'finisher', ok: 1, waited_ms: 180_000 })
})
