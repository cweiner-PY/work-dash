import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openStore } from '../store/db.js'

function finding(store, key, number, answer = null) {
  const id = store.addDecision({ subject: 'finding', ticketKey: key, question: JSON.stringify({ n: number }), status: 'pending', options: [`fix:${number}`, `skip:${number}`, 'open-session'] })
  if (answer) store.answerDecision(id, { answer, via: 'slack' })
  return id
}

test('fixAnswered finds the latest finding answered with that fix', () => {
  const store = openStore(':memory:')
  finding(store, 'PY-1', 1, 'fix:1')
  const latest = finding(store, 'PY-1', 1, 'fix:1')
  finding(store, 'PY-1', 2, 'skip:2')
  assert.equal(store.fixAnswered('PY-1', 1).id, latest)
  assert.equal(store.fixAnswered('PY-1', 2), null)
  assert.equal(store.fixAnswered('PY-2', 1), null)
})

test('droppedFixes lists fixes clicked but never marked done', () => {
  const store = openStore(':memory:')
  const done = finding(store, 'PY-1', 1, 'fix:1')
  const dropped = finding(store, 'PY-1', 2, 'fix:2')
  finding(store, 'PY-1', 3, 'skip:3')
  finding(store, 'PY-1', 4)
  store.markDecisionDone(done)
  assert.deepEqual(store.droppedFixes().map((row) => [row.id, row.ticket_key, row.answer]), [[dropped, 'PY-1', 'fix:2']])
})

test('droppedFixes can list review comment fixes', () => {
  const store = openStore(':memory:')
  const dropped = store.addDecision({ subject: 'review-comment', ticketKey: 'PY-1', question: '{}', status: 'pending', options: ['fix:4', 'skip:4'] })
  store.answerDecision(dropped, { answer: 'fix:4', via: 'slack' })
  const finding = store.addDecision({ subject: 'finding', ticketKey: 'PY-2', question: '{}', status: 'pending', options: ['fix:1'] })
  store.answerDecision(finding, { answer: 'fix:1', via: 'slack' })
  assert.deepEqual(store.droppedFixes('review-comment').map((row) => row.id), [dropped])
  assert.deepEqual(store.droppedFixes().map((row) => row.id), [finding])
})
