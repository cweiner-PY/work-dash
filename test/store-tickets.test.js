import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openStore } from '../store/db.js'

const fixedNow = () => new Date('2026-12-18T14:00:00.000Z')

function memoryStore() {
  return openStore(':memory:', { now: fixedNow })
}

function pick(row, names) {
  return Object.fromEntries(names.map((name) => [name, row[name]]))
}

test('migration 002 adds tickets and ticket_prs', () => {
  const store = memoryStore()
  const tables = store.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((row) => row.name)
  assert.ok(tables.includes('tickets'))
  assert.ok(tables.includes('ticket_prs'))
  store.close()
})

test('a ticket is added once and updated by field', () => {
  const store = memoryStore()
  store.addTicket({ key: 'PY-1', repo: 'PerformYard/PerformYard', title: 'Export', phase: 'planning' })
  assert.throws(() => store.addTicket({ key: 'PY-1', repo: 'PerformYard/PerformYard', title: 'Export', phase: 'planning' }))
  store.updateTicket('PY-1', { phase: 'planned', openQuestions: 2, slackTs: '1.2' })
  assert.deepEqual(pick(store.ticket('PY-1'), ['phase', 'open_questions', 'slack_ts', 'updated_at']), {
    phase: 'planned', open_questions: 2, slack_ts: '1.2', updated_at: '2026-12-18T14:00:00.000Z',
  })
  assert.equal(store.ticket('PY-404'), null)
  store.close()
})

test('updateTicket refuses an unknown field', () => {
  const store = memoryStore()
  store.addTicket({ key: 'PY-1', repo: 'PerformYard/PerformYard', title: 'Export', phase: 'planning' })
  assert.throws(() => store.updateTicket('PY-1', { colour: 'red' }), /unknown ticket field: colour/)
  store.close()
})

test('ticketsInPhases lists tickets in any of the phases', () => {
  const store = memoryStore()
  store.addTicket({ key: 'PY-1', repo: 'PerformYard/PerformYard', title: 'A', phase: 'planned' })
  store.addTicket({ key: 'PY-2', repo: 'PerformYard/PerformYard', title: 'B', phase: 'building' })
  store.addTicket({ key: 'PY-3', repo: 'PerformYard/PerformYard', title: 'C', phase: 'queued' })
  assert.deepEqual(store.ticketsInPhases(['planned', 'building']).map((row) => row.key), ['PY-1', 'PY-2'])
  store.close()
})

test('setTicketPrs keeps PRs already built', () => {
  const store = memoryStore()
  store.addTicket({ key: 'PY-1', repo: 'PerformYard/PerformYard', title: 'Export', phase: 'planned' })
  store.setTicketPrs('PY-1', [{ position: 1, title: 'A' }, { position: 2, title: 'B' }])
  store.updateTicketPr('PY-1', 1, { state: 'opened', prNumber: 10 })
  store.setTicketPrs('PY-1', [{ position: 1, title: 'A2' }, { position: 2, title: 'B2' }, { position: 3, title: 'C' }])
  assert.deepEqual(store.ticketPrs('PY-1').map((pr) => [pr.position, pr.title, pr.state]),
    [[1, 'A', 'opened'], [2, 'B2', 'pending'], [3, 'C', 'pending']])
  assert.equal(store.ticketPrs('PY-1')[0].pr_number, 10)
  store.close()
})

test('setTicketPrs drops pending PRs the new split no longer has', () => {
  const store = memoryStore()
  store.addTicket({ key: 'PY-1', repo: 'PerformYard/PerformYard', title: 'Export', phase: 'planned' })
  store.setTicketPrs('PY-1', [{ position: 1, title: 'A' }, { position: 2, title: 'B' }, { position: 3, title: 'C' }])
  store.updateTicketPr('PY-1', 3, { subtaskKey: 'PY-103' })
  store.setTicketPrs('PY-1', [{ position: 1, title: 'A' }])
  assert.deepEqual(store.ticketPrs('PY-1').map((pr) => [pr.position, pr.subtask_key]), [[1, null]])
  store.close()
})

test('a ticket keeps its brief inputs as JSON', () => {
  const store = memoryStore()
  store.addTicket({ key: 'PY-1', repo: 'PerformYard/PerformYard', title: 'Export', phase: 'planned' })
  store.updateTicket('PY-1', { brief: { facts: { steps: 3 }, changes: ['x'] } })
  assert.deepEqual(store.ticketBrief('PY-1'), { facts: { steps: 3 }, changes: ['x'] })
  assert.equal(store.ticketBrief('PY-404'), null)
  store.close()
})

test('shipDone round-trips as a list of finished ship steps', () => {
  const store = openStore(':memory:')
  store.addTicket({ key: 'PY-1', repo: 'PerformYard/PerformYard', phase: 'ready-to-ship' })
  assert.deepEqual(store.ticketShipDone('PY-1'), [])
  store.updateTicket('PY-1', { shipDone: ['ready:10', 'qa-impact'] })
  assert.deepEqual(store.ticketShipDone('PY-1'), ['ready:10', 'qa-impact'])
})
