import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openStore } from '../store/db.js'
import { defaultComeBack, defaultStandDown, recoverTickets, runPlanWatch } from '../jobs/plan/index.js'

const config = { myAccountId: 'me', automations: { plan: { repos: { PY: 'PerformYard/PerformYard' } } } }
const item = { key: 'PY-1', title: 'T', jira: { assigneeAccountId: 'me', activeSprint: 'S1', statusCategory: 'To Do' } }

test('runPlanWatch records an ok run with what it queued', async () => {
  const store = openStore(':memory:')
  const queued = []
  await runPlanWatch({ config, store, trigger: 'schedule', getBoard: async () => ({ items: [item], sources: { jira: { ok: true } } }), onQueued: (key) => queued.push(key) }, { fetchByKeys: async () => [] })
  const run = store.lastRun('plan-watch')
  assert.equal(run.status, 'ok')
  assert.deepEqual(run.summary, { queued: ['PY-1'], stoodDown: [], returned: [] })
  assert.deepEqual(queued, ['PY-1'])
})

test('runPlanWatch records a failed run when the board throws', async () => {
  const store = openStore(':memory:')
  await runPlanWatch({ config, store, trigger: 'schedule', getBoard: async () => { throw new Error('jira down') }, onQueued: () => {} }, { fetchByKeys: async () => [] })
  const run = store.lastRun('plan-watch')
  assert.equal(run.status, 'failed')
  assert.equal(run.error, 'jira down')
})

function standDownContext(phase) {
  const store = openStore(':memory:')
  store.addTicket({ key: 'PY-2', repo: 'PerformYard/PerformYard', title: 't', phase })
  store.updateTicket('PY-2', { slackChannel: 'D1', slackTs: '5.5', brief: { facts: { steps: 2, touches: {} }, changes: [], openQuestions: [] } })
  const posted = []
  const updated = []
  const removed = []
  const stopped = []
  const deps = {
    store, config: { ...config, jiraSite: 'https://j.test' },
    notifier: { post: async (message) => { posted.push(message); return { channel: 'D1', ts: '6.6' } }, update: async (message) => { updated.push(message); return { ok: true } } },
    builds: { stop: async (key) => { stopped.push(key) } },
    removeCheckout: async (key) => { removed.push(key) },
  }
  const watch = (jira) => runPlanWatch(
    { config, store, trigger: 'schedule', onQueued: () => {}, standDown: defaultStandDown(deps), comeBack: defaultComeBack(deps), getBoard: async () => ({ items: [{ key: 'PY-2', title: 't', jira: { assigneeAccountId: 'me', activeSprint: 'S1', sprintFieldPresent: true, ...jira } }], sources: { jira: { ok: true } } }) },
    { fetchByKeys: async () => [] },
  )
  return { store, posted, updated, removed, stopped, watch }
}

const sectionText = (message) => message.blocks.filter((block) => block.type === 'section').map((block) => block.text.text).join('\n')
const hasButtons = (message) => message.blocks.some((block) => block.type === 'actions')

test('started outside: phase follows Jira, start buttons go, the thread says so', async () => {
  const context = standDownContext('planned')
  const decision = context.store.addDecision({ subject: 'plan-brief', ticketKey: 'PY-2', question: 'q', status: 'pending' })
  await context.watch({ statusCategory: 'In Progress' })
  assert.equal(context.store.ticket('PY-2').phase, 'handed-off')
  assert.equal(context.store.ticket('PY-2').error, 'started-outside')
  assert.deepEqual(context.store.answerDecision(decision, { answer: 'approve', via: 'slack' }), { ok: false, reason: 'expired' })
  assert.equal(hasButtons(context.updated[0]), false)
  assert.match(sectionText(context.posted[0]), /started outside work-dash/)
  assert.equal(context.posted[0].threadTs, '5.5')
})

test('unassigned or out of the sprint before a start: stood down with the reason', async () => {
  const unassigned = standDownContext('approved')
  await unassigned.watch({ statusCategory: 'To Do', assigneeAccountId: 'someone' })
  assert.equal(unassigned.store.ticket('PY-2').phase, 'stood-down')
  assert.match(sectionText(unassigned.posted[0]), /no longer assigned to you/)
  const left = standDownContext('planned')
  await left.watch({ statusCategory: 'To Do', activeSprint: null })
  assert.match(sectionText(left.posted[0]), /left the active sprint/)
})

test('done: the ticket checkout is removed and the thread says so', async () => {
  const context = standDownContext('shipped')
  await context.watch({ statusCategory: 'Done' })
  assert.equal(context.store.ticket('PY-2').phase, 'done')
  assert.deepEqual(context.removed, ['PY-2'])
  assert.match(sectionText(context.posted[0]), /Done in Jira/)
})

test('done during a build: the build is stopped and cleanup waits for the next pass', async () => {
  const context = standDownContext('building')
  await context.watch({ statusCategory: 'Done' })
  assert.deepEqual(context.stopped, ['PY-2'])
  assert.deepEqual(context.removed, [])
  assert.equal(context.store.ticket('PY-2').phase, 'building')
})

test('a stood-down ticket back in the sprint and assigned gets its brief and buttons again', async () => {
  const context = standDownContext('stood-down')
  await context.watch({ statusCategory: 'To Do' })
  assert.equal(context.store.ticket('PY-2').phase, 'planned')
  assert.equal(context.store.ticket('PY-2').error, null)
  const actionIds = context.updated[0].blocks.filter((block) => block.type === 'actions').flatMap((block) => block.elements.map((element) => element.action_id))
  assert.ok(actionIds.some((id) => id.endsWith(':approve')))
  assert.match(sectionText(context.posted[0]), /back in the sprint/)
  assert.equal(context.store.lastRun('plan-watch').summary.returned.length, 1)
})

test('recoverTickets: planning becomes failed, building becomes stopped, each with a thread reply', async () => {
  const store = openStore(':memory:')
  for (const [key, phase] of [['PY-1', 'planning'], ['PY-2', 'building'], ['PY-3', 'build-queued'], ['PY-4', 'planned']]) {
    store.addTicket({ key, repo: 'PerformYard/PerformYard', title: key, phase })
    store.updateTicket(key, { slackTs: `${key}.ts`, sessionId: 'sess' })
  }
  const posted = []
  const notifier = { post: async (message) => { posted.push(message); return { channel: 'D1', ts: '9.9' } } }
  assert.equal(await recoverTickets({ store, notifier }), 3)
  assert.equal(store.ticket('PY-1').phase, 'failed')
  assert.equal(store.ticket('PY-2').phase, 'stopped')
  assert.equal(store.ticket('PY-3').phase, 'stopped')
  assert.equal(store.ticket('PY-4').phase, 'planned')
  assert.deepEqual(posted.map((message) => message.threadTs), ['PY-1.ts', 'PY-2.ts', 'PY-3.ts'])
  const options = (message) => message.blocks.filter((block) => block.type === 'actions').flatMap((block) => block.elements.map((element) => element.action_id.split(':').slice(2).join(':')))
  assert.deepEqual(options(posted[0]), ['replan', 'open-session'])
  assert.deepEqual(options(posted[1]), ['continue', 'open-session'])
  assert.match(sectionText(posted[1]), /work-dash restarted/)
})

test('recoverTickets re-offers fixes clicked before a restart that never ran', async () => {
  const store = openStore(':memory:')
  for (const [key, phase] of [['PY-1', 'ready-to-ship'], ['PY-2', 'handed-off']]) {
    store.addTicket({ key, repo: 'PerformYard/PerformYard', title: key, phase })
    store.updateTicket(key, { slackTs: `${key}.ts` })
  }
  const question = JSON.stringify({ n: 2, position: 1, priority: 'should fix', issue: 'Mongo error replaces the real one.', fix: 'Catch and log the write.', precedent: 'sync-job.ts:23-29', file: 'api-client.ts:366' })
  const dropped = store.addDecision({ subject: 'finding', ticketKey: 'PY-1', question, status: 'pending', options: ['fix:2', 'skip:2', 'open-session'] })
  store.answerDecision(dropped, { answer: 'fix:2', via: 'slack' })
  const other = store.addDecision({ subject: 'finding', ticketKey: 'PY-2', question, status: 'pending', options: ['fix:2', 'skip:2', 'open-session'] })
  store.answerDecision(other, { answer: 'fix:2', via: 'slack' })
  const posted = []
  const notifier = { post: async (message) => { posted.push(message); return { channel: 'D1', ts: '9.9' } } }
  assert.equal(await recoverTickets({ store, notifier }), 1)
  assert.equal(posted.length, 1)
  assert.equal(posted[0].threadTs, 'PY-1.ts')
  assert.match(sectionText(posted[0]), /^work-dash restarted before this fix ran\. Fix it again or skip it\.\n\*Finding 2\* · PR 1 · should fix\n\*Issue:\* Mongo error replaces the real one\./)
  const pending = store.pendingDecisions('PY-1')
  assert.deepEqual(pending.map((row) => [row.subject, row.options]), [['finding', ['fix:2', 'skip:2', 'open-session']]])
  assert.equal(pending[0].question, question)
  assert.equal(store.droppedFixes().map((row) => row.ticket_key).join(), 'PY-2')
})

import { registerPlanButtons } from '../jobs/plan/index.js'
import { createActionRouter } from '../jobs/shared/listener.js'

test('registerPlanButtons sends plan clicks to the plan handler with the builder', async () => {
  const store = openStore(':memory:')
  const router = createActionRouter({ store })
  const builds = { start: async () => {} }
  let given = null
  registerPlanButtons(router, { store, builds }, { handleAction: async (action, deps) => { given = [action, deps]; return {} } })
  const id = store.addDecision({ subject: 'checkpoint', question: 'q', status: 'pending', options: ['continue'] })
  await router.handle({ decisionId: id, option: 'continue' })
  assert.deepEqual(given[0], { decisionId: id, option: 'continue' })
  assert.equal(given[1].builds, builds)
  assert.equal(given[1].store, store)
})
