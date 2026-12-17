import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openStore } from '../store/db.js'

const fixedNow = () => new Date('2026-12-17T14:00:00.000Z')

function memoryStore() {
  return openStore(':memory:', { now: fixedNow })
}

test('summaryMessage returns the run-summary message, not its thread replies', () => {
  const store = memoryStore()
  const runId = store.startRun({ automation: 'branch-sync', trigger: 'manual' })
  assert.equal(store.summaryMessage(runId), null)
  store.addSlackMessage({ runId, channel: 'D1', ts: '1.2', kind: 'run-summary' })
  store.addSlackMessage({ runId, channel: 'D1', ts: '1.3', threadTs: '1.2', kind: 'ci-update' })
  assert.deepEqual(store.summaryMessage(runId), { channel: 'D1', ts: '1.2' })
  store.close()
})
