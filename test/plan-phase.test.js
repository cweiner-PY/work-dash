import { test } from 'node:test'
import assert from 'node:assert/strict'
import { derivePhase, ticketPhases } from '../jobs/plan/phase.js'
import { openStore } from '../store/db.js'

function itemWith({ statusCategory = 'In Progress', status = statusCategory, prs = [] } = {}) {
  return {
    jira: { statusCategory, status },
    branches: prs.map((pr, index) => ({ pr: { number: index + 1, isDraft: false, reviewDecision: null, requiredChecks: { known: true, failing: [] }, ...pr } })),
  }
}

test('before a build starts, work-dash’s own phase is the phase', () => {
  assert.equal(derivePhase({ phase: 'planned' }, itemWith({ statusCategory: 'To Do' })), 'planned')
  assert.equal(derivePhase({ phase: 'approved' }, itemWith({ statusCategory: 'To Do' })), 'approved')
})

test('Done in Jira is done whatever work-dash thinks', () => {
  assert.equal(derivePhase({ phase: 'building' }, itemWith({ statusCategory: 'Done' })), 'done')
  assert.equal(derivePhase({ phase: 'planned' }, itemWith({ statusCategory: 'Done' })), 'done')
})

test('Ready To Test is testing', () => {
  assert.equal(derivePhase({ phase: 'building' }, itemWith({ status: 'Ready To Test' })), 'testing')
})

test('an open non-draft PR or In Code Review is code review', () => {
  assert.equal(derivePhase({ phase: 'ready-to-ship' }, itemWith({ prs: [{ isDraft: false }] })), 'code-review')
  assert.equal(derivePhase({ phase: 'shipped' }, itemWith({ status: 'In Code Review', prs: [{ isDraft: true }] })), 'code-review')
})

test('every PR approved with green required checks is ready to merge', () => {
  const green = { reviewDecision: 'APPROVED', requiredChecks: { known: true, failing: [] } }
  assert.equal(derivePhase({ phase: 'shipped' }, itemWith({ prs: [green, green] })), 'ready-to-merge')
  assert.equal(derivePhase({ phase: 'shipped' }, itemWith({ prs: [green, { ...green, requiredChecks: { known: true, failing: ['ci'] } }] })), 'code-review')
  assert.equal(derivePhase({ phase: 'shipped' }, itemWith({ prs: [{ ...green, requiredChecks: { known: false, failing: [] } }] })), 'code-review')
})

test('a build’s own state wins over plain In Progress', () => {
  assert.equal(derivePhase({ phase: 'building' }, itemWith({ prs: [{ isDraft: true }] })), 'building')
  assert.equal(derivePhase({ phase: 'waiting' }, itemWith()), 'waiting')
  assert.equal(derivePhase({ phase: 'stopped' }, itemWith()), 'stopped')
})

test('handed-off or shipped with nothing further in Jira is in progress', () => {
  assert.equal(derivePhase({ phase: 'handed-off' }, itemWith({ prs: [{ isDraft: true }] })), 'in-progress')
})

test('no board item keeps the stored phase', () => {
  assert.equal(derivePhase({ phase: 'building' }, null), 'building')
})

test('ticketPhases derives each tracked ticket’s phase from the board, leaving out done ones', () => {
  const store = openStore(':memory:')
  store.addTicket({ key: 'PY-1', repo: 'r', title: 'One', phase: 'shipped' })
  store.addTicket({ key: 'PY-2', repo: 'r', title: 'Two', phase: 'planned' })
  store.addTicket({ key: 'PY-3', repo: 'r', title: 'Three', phase: 'done' })
  const board = { items: [{ key: 'PY-1', ...itemWith({ prs: [{ isDraft: false }] }) }] }
  assert.deepEqual(ticketPhases(store, board), [
    { key: 'PY-1', title: 'One', phase: 'code-review', stored: 'shipped' },
    { key: 'PY-2', title: 'Two', phase: 'planned', stored: 'planned' },
  ])
})
