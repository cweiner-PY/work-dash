import { test } from 'node:test'
import assert from 'node:assert/strict'
import { qualifies, repoForKey, standDownReason } from '../jobs/plan/gate.js'

const me = { myAccountId: 'me' }
const item = (jira) => ({ key: 'PY-1', jira: { assigneeAccountId: 'me', activeSprint: 'S1', sprintFieldPresent: true, statusCategory: 'To Do', status: 'TO DO', ...jira } })

test('qualifies: assigned to me, active sprint, To Do', () => {
  assert.equal(qualifies(item({}), me), true)
  assert.equal(qualifies(item({ activeSprint: null }), me), false)
  assert.equal(qualifies(item({ statusCategory: 'In Progress' }), me), false)
  assert.equal(qualifies(item({ assigneeAccountId: 'other' }), me), false)
  assert.equal(qualifies({ key: 'PY-1', jira: null }, me), false)
})

test('standDownReason: a planned or approved ticket moved on by someone else started outside', () => {
  const moved = item({ statusCategory: 'In Progress' })
  assert.equal(standDownReason({ phase: 'planned' }, moved, me), 'started-outside')
  assert.equal(standDownReason({ phase: 'approved' }, moved, me), 'started-outside')
  assert.equal(standDownReason({ phase: 'building' }, moved, me), null)
})

test('standDownReason: unassigned, left the sprint, or done', () => {
  assert.equal(standDownReason({ phase: 'planned' }, item({ assigneeAccountId: 'other' }), me), 'unassigned')
  assert.equal(standDownReason({ phase: 'planned' }, item({ assigneeAccountId: null }), me), 'unassigned')
  assert.equal(standDownReason({ phase: 'approved' }, item({ activeSprint: null }), me), 'left-sprint')
  assert.equal(standDownReason({ phase: 'building' }, item({ statusCategory: 'Done' }), me), 'done')
  assert.equal(standDownReason({ phase: 'planned' }, item({}), me), null)
})

test('standDownReason: a started ticket leaving the sprint keeps going', () => {
  assert.equal(standDownReason({ phase: 'building' }, item({ activeSprint: null, statusCategory: 'In Progress' }), me), null)
  assert.equal(standDownReason({ phase: 'waiting' }, item({ assigneeAccountId: 'other', statusCategory: 'In Progress' }), me), null)
})

test('standDownReason never acts without the ticket', () => {
  assert.equal(standDownReason({ phase: 'planned' }, null, me), null)
  assert.equal(standDownReason({ phase: 'planned' }, { key: 'PY-1', jira: null }, me), null)
})

test('repoForKey maps the project prefix', () => {
  const config = { automations: { plan: { repos: { PY: 'PerformYard/PerformYard', LOGAN: 'PerformYard/Logan' } } } }
  assert.equal(repoForKey('PY-15684', config), 'PerformYard/PerformYard')
  assert.equal(repoForKey('LOGAN-12', config), 'PerformYard/Logan')
  assert.throws(() => repoForKey('ABC-1', config), /no repo configured for ABC/)
})

test('qualifies: a subtask never qualifies, even assigned to me in To Do', () => {
  assert.equal(qualifies(item({ subtask: true }), me), false)
})

test('standDownReason: a missing sprint field never reads as leaving the sprint', () => {
  assert.equal(standDownReason({ phase: 'planned' }, item({ activeSprint: null, sprintFieldPresent: false }), me), null)
})
