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

function pendingDecision(store, overrides = {}) {
  return store.addDecision({ subject: 'plan-brief', ticketKey: 'PY-1', question: 'q', status: 'pending', ...overrides })
}

test('a decision keeps its options and Slack message', () => {
  const store = memoryStore()
  const id = pendingDecision(store, { options: ['approve', 'replan'], slackChannel: 'D1', slackTs: '1.1' })
  store.setDecisionMessage(id, { channel: 'D2', ts: '2.2' })
  const row = store.db.prepare('SELECT options, slack_channel, slack_ts FROM decisions WHERE id = ?').get(id)
  assert.deepEqual({ ...row }, { options: '["approve","replan"]', slack_channel: 'D2', slack_ts: '2.2' })
  store.close()
})

test('answerDecision answers a pending decision once', () => {
  const store = memoryStore()
  const id = pendingDecision(store, { options: ['approve'] })
  const first = store.answerDecision(id, { answer: 'approve', via: 'slack' })
  assert.equal(first.ok, true)
  assert.equal(first.decision.id, id)
  assert.deepEqual(store.answerDecision(id, { answer: 'approve', via: 'slack' }), { ok: false, reason: 'not-pending' })
  const row = store.db.prepare('SELECT status, answer, answered_via, answered_at, token_hash FROM decisions WHERE id = ?').get(id)
  assert.deepEqual({ ...row }, {
    status: 'answered', answer: '"approve"', answered_via: 'slack', answered_at: '2026-12-17T14:00:00.000Z', token_hash: null,
  })
  store.close()
})

test('answerDecision refuses an expired or missing decision', () => {
  const store = memoryStore()
  const id = pendingDecision(store)
  assert.equal(store.expireDecisions('PY-1'), 1)
  assert.deepEqual(store.answerDecision(id, { answer: 'approve', via: 'slack' }), { ok: false, reason: 'expired' })
  assert.deepEqual(store.answerDecision(999, { answer: 'x', via: 'slack' }), { ok: false, reason: 'missing' })
  store.close()
})

test('answerDecision refuses a decision past its expires_at', () => {
  const store = memoryStore()
  const id = pendingDecision(store)
  store.db.prepare("UPDATE decisions SET expires_at = '2026-12-17T13:00:00.000Z' WHERE id = ?").run(id)
  assert.deepEqual(store.answerDecision(id, { answer: 'approve', via: 'slack' }), { ok: false, reason: 'expired' })
  store.close()
})

test('pendingDecisions lists only pending decisions of the ticket', () => {
  const store = memoryStore()
  const kept = pendingDecision(store)
  pendingDecision(store, { ticketKey: 'PY-2' })
  const answered = pendingDecision(store)
  store.answerDecision(answered, { answer: 'approve', via: 'slack' })
  pendingDecision(store, { status: 'info' })
  assert.deepEqual(store.pendingDecisions('PY-1').map((row) => row.id), [kept])
  store.close()
})

test('decision reads one decision with its options parsed', () => {
  const store = memoryStore()
  const id = pendingDecision(store, { options: ['approve'] })
  assert.deepEqual(store.decision(id).options, ['approve'])
  assert.equal(store.decision(999), null)
  store.close()
})
