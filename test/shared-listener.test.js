import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openStore } from '../store/db.js'
import { createActionRouter, startButtonListener } from '../jobs/shared/listener.js'
import { PLAN_SUBJECTS } from '../jobs/plan/actions.js'

const decide = (store, subject) => store.addDecision({ subject, question: subject, status: 'pending', options: ['go'] })

function routed() {
  const store = openStore(':memory:')
  const router = createActionRouter({ store })
  const seen = []
  router.register(PLAN_SUBJECTS, async (action) => { seen.push(['plan', action.decisionId]); return {} })
  router.register(['review-comment'], async (action) => { seen.push(['review', action.decisionId]); return { ephemeral: 'review' } })
  return { store, router, seen }
}

test('a click goes to the job that owns its decision subject', async () => {
  const { store, router, seen } = routed()
  const id = decide(store, 'review-comment')
  assert.deepEqual(await router.handle({ decisionId: id, option: 'go' }), { ephemeral: 'review' })
  assert.deepEqual(seen, [['review', id]])
})

test('every subject job 3 writes reaches plan', async () => {
  const { store, router, seen } = routed()
  const ids = PLAN_SUBJECTS.map((subject) => decide(store, subject))
  for (const id of ids) await router.handle({ decisionId: id, option: 'go' })
  assert.deepEqual(seen, ids.map((id) => ['plan', id]))
  assert.deepEqual([...PLAN_SUBJECTS].sort(), ['checkpoint', 'finding', 'not-mine', 'plan-brief', 'plan-failed', 'ship'])
})

test('a subject no job owns is not available', async () => {
  const { store, router, seen } = routed()
  const id = decide(store, 'conflict-needs-you')
  assert.deepEqual(await router.handle({ decisionId: id, option: 'go' }), { ephemeral: 'That button isn’t available here.' })
  assert.deepEqual(seen, [])
})

test('a click on a missing decision is already handled', async () => {
  const { router } = routed()
  assert.deepEqual(await router.handle({ decisionId: 999, option: 'go' }), { ephemeral: 'Already handled.' })
})

test('a subject can have only one owner', () => {
  const { router } = routed()
  assert.throws(() => router.register(['finding'], async () => ({})), /finding/)
})

function fakeListener() {
  const made = []
  const createListener = (options) => {
    const listener = { started: false, options, start: async () => { listener.started = true }, stop: () => {}, state: () => ({ connected: true }) }
    made.push(listener)
    return listener
  }
  return { made, createListener }
}

test('startButtonListener starts a listener when the app token is set and sends clicks to the router', async () => {
  const { made, createListener } = fakeListener()
  const handled = []
  const router = { handle: async (action) => { handled.push(action); return {} } }
  const started = startButtonListener({ config: { slack: { appToken: 'xapp', userId: 'U1' } }, router, dry: false }, { createListener })
  assert.equal(made.length, 1)
  assert.equal(made[0].started, true)
  assert.equal(made[0].options.userId, 'U1')
  assert.equal(made[0].options.appToken, 'xapp')
  await made[0].options.onAction({ decisionId: 1, option: 'approve' })
  assert.deepEqual(handled, [{ decisionId: 1, option: 'approve' }])
  assert.deepEqual(started.state(), { connected: true })
})

test('startButtonListener does nothing without an app token or user, or in a dry run', () => {
  const createListener = () => { throw new Error('should not be made') }
  const router = { handle: async () => ({}) }
  assert.equal(startButtonListener({ config: { slack: { userId: 'U1' } }, router, dry: false }, { createListener }).state(), null)
  assert.equal(startButtonListener({ config: { slack: { appToken: 'x' } }, router, dry: false }, { createListener }).state(), null)
  assert.equal(startButtonListener({ config: { slack: { appToken: 'x', userId: 'U1' } }, router, dry: true }, { createListener }).state(), null)
})
