import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openStore } from '../store/db.js'
import { runPlanWatch } from '../jobs/plan/index.js'

const config = { myAccountId: 'me', automations: { plan: { repos: { PY: 'PerformYard/PerformYard' } } } }
const item = { key: 'PY-1', title: 'T', jira: { assigneeAccountId: 'me', activeSprint: 'S1', statusCategory: 'To Do' } }

test('runPlanWatch records an ok run with what it queued', async () => {
  const store = openStore(':memory:')
  const queued = []
  await runPlanWatch({ config, store, trigger: 'schedule', getBoard: async () => ({ items: [item], sources: { jira: { ok: true } } }), onQueued: (key) => queued.push(key) }, { fetchByKeys: async () => [] })
  const run = store.lastRun('plan-watch')
  assert.equal(run.status, 'ok')
  assert.deepEqual(run.summary, { queued: ['PY-1'], stoodDown: [] })
  assert.deepEqual(queued, ['PY-1'])
})

test('runPlanWatch records a failed run when the board throws', async () => {
  const store = openStore(':memory:')
  await runPlanWatch({ config, store, trigger: 'schedule', getBoard: async () => { throw new Error('jira down') }, onQueued: () => {} }, { fetchByKeys: async () => [] })
  const run = store.lastRun('plan-watch')
  assert.equal(run.status, 'failed')
  assert.equal(run.error, 'jira down')
})

test('the default stand-down expires decisions and records the reason', async () => {
  const store = openStore(':memory:')
  store.addTicket({ key: 'PY-2', repo: 'PerformYard/PerformYard', title: 't', phase: 'planned' })
  const decision = store.addDecision({ subject: 'plan-brief', ticketKey: 'PY-2', question: 'q', status: 'pending' })
  const moved = { key: 'PY-2', title: 't', jira: { assigneeAccountId: 'me', activeSprint: 'S1', statusCategory: 'In Progress' } }
  await runPlanWatch({ config, store, trigger: 'schedule', getBoard: async () => ({ items: [moved], sources: { jira: { ok: true } } }), onQueued: () => {} }, { fetchByKeys: async () => [] })
  assert.equal(store.ticket('PY-2').phase, 'stood-down')
  assert.equal(store.ticket('PY-2').error, 'started-outside')
  assert.deepEqual(store.answerDecision(decision, { answer: 'approve', via: 'slack' }), { ok: false, reason: 'expired' })
})

test('a Done ticket becomes done, not stood-down', async () => {
  const store = openStore(':memory:')
  store.addTicket({ key: 'PY-3', repo: 'PerformYard/PerformYard', title: 't', phase: 'building' })
  const done = { key: 'PY-3', title: 't', jira: { assigneeAccountId: 'me', activeSprint: 'S1', statusCategory: 'Done' } }
  await runPlanWatch({ config, store, trigger: 'schedule', getBoard: async () => ({ items: [done], sources: { jira: { ok: true } } }), onQueued: () => {} }, { fetchByKeys: async () => [] })
  assert.equal(store.ticket('PY-3').phase, 'done')
})

import { startButtonListener } from '../jobs/plan/index.js'

test('startButtonListener starts a listener when the app token is set and routes clicks', async () => {
  const made = []
  const createListener = (options) => {
    const listener = { started: false, options, start: async () => { listener.started = true }, stop: () => {}, state: () => ({ connected: true }) }
    made.push(listener)
    return listener
  }
  const store = openStore(':memory:')
  const handled = []
  const started = startButtonListener(
    { config: { slack: { appToken: 'xapp', userId: 'U1' } }, store, notifier: {}, wakePlans: () => {}, dry: false },
    { createListener, handleAction: async (action, deps) => { handled.push([action, deps.store === store]); return {} } },
  )
  assert.equal(made.length, 1)
  assert.equal(made[0].started, true)
  assert.equal(made[0].options.userId, 'U1')
  await made[0].options.onAction({ decisionId: 1, option: 'approve' })
  assert.deepEqual(handled, [[{ decisionId: 1, option: 'approve' }, true]])
  assert.deepEqual(started.state(), { connected: true })
})

test('startButtonListener does nothing without an app token, or in a dry run', () => {
  const createListener = () => { throw new Error('should not be made') }
  const store = openStore(':memory:')
  assert.equal(startButtonListener({ config: { slack: { userId: 'U1' } }, store, notifier: {}, dry: false }, { createListener }).state(), null)
  assert.equal(startButtonListener({ config: { slack: { appToken: 'x', userId: 'U1' } }, store, notifier: {}, dry: true }, { createListener }).state(), null)
})

test('startButtonListener passes the builder to the handlers', async () => {
  let given = null
  const createListener = (options) => ({ options, start: async () => {}, stop: () => {}, state: () => null, ...{ fire: options.onAction } })
  const store = openStore(':memory:')
  const builds = { start: async () => {} }
  const made = []
  startButtonListener(
    { config: { slack: { appToken: 'x', userId: 'U1' } }, store, notifier: {}, builds, dry: false },
    { createListener: (options) => { const listener = createListener(options); made.push(listener); return listener }, handleAction: async (_action, deps) => { given = deps; return {} } },
  )
  await made[0].options.onAction({ decisionId: 1, option: 'continue' })
  assert.equal(given.builds, builds)
})
