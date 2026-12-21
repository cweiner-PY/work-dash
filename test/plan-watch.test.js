import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openStore } from '../store/db.js'
import { watchTickets } from '../jobs/plan/watch.js'

const config = { myAccountId: 'me', automations: { plan: { repos: { PY: 'PerformYard/PerformYard' } } } }

const qualifying = (key, jira = {}) => ({
  key, title: `Title ${key}`,
  jira: { assigneeAccountId: 'me', activeSprint: 'S1', sprintFieldPresent: true, statusCategory: 'To Do', status: 'TO DO', ...jira },
})

function harness({ items = [], jiraOk = true, byKeys = async () => [] } = {}) {
  const store = openStore(':memory:', { now: () => new Date('2026-12-18T15:00:00Z') })
  const queued = []
  const stoodDown = []
  const returned = []
  const deps = (overrides = {}) => ({
    config,
    store,
    getBoard: async () => ({ items, sources: { jira: { ok: jiraOk } } }),
    fetchByKeys: byKeys,
    onQueued: (key) => queued.push(key),
    standDown: async (key, reason) => stoodDown.push([key, reason]),
    comeBack: async (key) => returned.push(key),
    ...overrides,
  })
  return { store, deps, queued, stoodDown, returned }
}

test('a qualifying ticket with no row is queued once', async () => {
  const { store, deps, queued } = harness({ items: [qualifying('PY-1')] })
  assert.deepEqual((await watchTickets(deps())).queued, ['PY-1'])
  assert.deepEqual({ ...store.ticket('PY-1') }.phase, 'queued')
  assert.equal(store.ticket('PY-1').title, 'Title PY-1')
  assert.equal(store.ticket('PY-1').repo, 'PerformYard/PerformYard')
  assert.deepEqual((await watchTickets(deps())).queued, [])
  assert.deepEqual(queued, ['PY-1'])
})

test('tickets that do not qualify are not queued', async () => {
  const { deps } = harness({ items: [qualifying('PY-1', { statusCategory: 'In Progress' }), qualifying('PY-2', { activeSprint: null }), { key: null, jira: null }] })
  assert.deepEqual((await watchTickets(deps())).queued, [])
})

test('a ticket whose project has no repo is skipped, not thrown', async () => {
  const { deps } = harness({ items: [qualifying('ABC-1'), qualifying('PY-1')] })
  assert.deepEqual((await watchTickets(deps())).queued, ['PY-1'])
})

test('a board whose Jira source failed never stands anything down', async () => {
  const { store, deps, stoodDown } = harness({ items: [], jiraOk: false })
  store.addTicket({ key: 'PY-2', repo: 'PerformYard/PerformYard', title: 't', phase: 'planned' })
  const result = await watchTickets(deps())
  assert.deepEqual(result.stoodDown, [])
  assert.deepEqual(stoodDown, [])
})

test('a ticket on the board that moved on is stood down with its reason', async () => {
  const { store, deps, stoodDown } = harness({ items: [qualifying('PY-2', { statusCategory: 'In Progress' })] })
  store.addTicket({ key: 'PY-2', repo: 'PerformYard/PerformYard', title: 't', phase: 'approved' })
  assert.deepEqual((await watchTickets(deps())).stoodDown, ['PY-2'])
  assert.deepEqual(stoodDown, [['PY-2', 'started-outside']])
})

test('a ticket missing from a clean board is fetched by key before standing down', async () => {
  const asked = []
  const byKeys = async (_config, keys) => { asked.push(keys); return [{ key: 'PY-2', statusCategory: 'Done', assigneeAccountId: 'me', activeSprint: null }] }
  const { store, deps, stoodDown } = harness({ items: [], byKeys })
  store.addTicket({ key: 'PY-2', repo: 'PerformYard/PerformYard', title: 't', phase: 'planned' })
  await watchTickets(deps())
  assert.deepEqual(asked, [['PY-2']])
  assert.deepEqual(stoodDown, [['PY-2', 'done']])
})

test('a by-key fetch that fails stands nothing down', async () => {
  const { store, deps, stoodDown } = harness({ items: [], byKeys: async () => { throw new Error('jira 500') } })
  store.addTicket({ key: 'PY-2', repo: 'PerformYard/PerformYard', title: 't', phase: 'planned' })
  await watchTickets(deps())
  assert.deepEqual(stoodDown, [])
})

test('a ticket the by-key fetch does not return stands nothing down', async () => {
  const { store, deps, stoodDown } = harness({ items: [] })
  store.addTicket({ key: 'PY-2', repo: 'PerformYard/PerformYard', title: 't', phase: 'planned' })
  await watchTickets(deps())
  assert.deepEqual(stoodDown, [])
})

test('finished or stood-down tickets are not checked again', async () => {
  const asked = []
  const { store, deps } = harness({ items: [], byKeys: async (_config, keys) => { asked.push(keys); return [] } })
  for (const [key, phase] of [['PY-3', 'done'], ['PY-4', 'stood-down']]) store.addTicket({ key, repo: 'PerformYard/PerformYard', title: 't', phase })
  await watchTickets(deps())
  assert.deepEqual(asked, [])
})

test('a subtask assigned to me is never queued', async () => {
  const { deps, queued } = harness({ items: [qualifying('PY-101', { subtask: true })] })
  assert.deepEqual((await watchTickets(deps())).queued, [])
  assert.deepEqual(queued, [])
})

test('a stood-down ticket that qualifies again comes back once', async () => {
  const { store, deps, queued, returned } = harness({ items: [qualifying('PY-4')] })
  store.addTicket({ key: 'PY-4', repo: 'PerformYard/PerformYard', title: 't', phase: 'stood-down' })
  const result = await watchTickets(deps())
  assert.deepEqual(result.returned, ['PY-4'])
  assert.deepEqual(returned, ['PY-4'])
  assert.deepEqual(queued, [])
})

test('a ticket left as not mine is cleaned up when it goes Done', async () => {
  const { store, deps, stoodDown } = harness({ items: [qualifying('PY-5', { statusCategory: 'Done' })] })
  store.addTicket({ key: 'PY-5', repo: 'PerformYard/PerformYard', title: 't', phase: 'not-mine' })
  await watchTickets(deps())
  assert.deepEqual(stoodDown, [['PY-5', 'done']])
})
