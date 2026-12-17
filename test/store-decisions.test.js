import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openStore } from '../store/db.js'

const fixedNow = () => new Date('2026-12-17T14:00:00.000Z')

function memoryStore() {
  return openStore(':memory:', { now: fixedNow })
}

test('a decision is recorded', () => {
  const store = memoryStore()
  const runId = store.startRun({ automation: 'branch-sync', trigger: 'manual' })
  const decisionId = store.addDecision({
    runId, itemId: null, subject: 'conflict-needs-you', ticketKey: 'PY-1',
    question: 'migration prefix collision', status: 'info',
  })
  const decision = store.db.prepare('SELECT * FROM decisions WHERE id = ?').get(decisionId)
  assert.equal(decision.status, 'info')
  assert.equal(decision.asked_at, '2026-12-17T14:00:00.000Z')
  store.close()
})

test('decisions has token_hash, expires_at and answered_via columns', () => {
  const store = memoryStore()
  const columns = store.db.prepare('PRAGMA table_info(decisions)').all().map((column) => column.name)
  for (const name of ['token_hash', 'expires_at', 'answered_via']) {
    assert.ok(columns.includes(name), `decisions is missing ${name}`)
  }
  store.close()
})
