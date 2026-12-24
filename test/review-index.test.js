import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openStore } from '../store/db.js'
import { createJobs, SCHEDULES } from '../jobs/index.js'
import { createActionRouter } from '../jobs/shared/listener.js'
import { registerPlanButtons } from '../jobs/plan/index.js'
import { latestIssueCommentAt, prOnBoard, recoverReviews, registerReviewButtons, runReviewWatch } from '../jobs/review/index.js'

const REPO = 'PerformYard/PerformYard'
const memoryStore = () => openStore(':memory:', { now: () => new Date('2026-12-21T14:00:00Z') })

function item(key, prs, { title = 'Export' } = {}) {
  return { key, title, repo: REPO, jira: { statusCategory: 'In Progress' }, branches: prs.map((pr) => ({ name: pr.headRefName, repo: REPO, pr })) }
}

const board = {
  items: [
    item('PY-10', [{ number: 8392, headRefName: 'PY-10-export', lastReviewAt: '2026-12-21T09:00:00Z', reviewDecision: 'APPROVED', openThreads: 0, headSha: 'sha1' }]),
    item('PY-11', [{ number: 8393, headRefName: 'fix-typo', lastReviewAt: '2026-12-21T09:00:00Z' }]),
    item('PY-12', [{ number: 8394, headRefName: 'PY-12-done', lastReviewAt: '2026-12-21T08:00:00Z', reviewDecision: 'APPROVED', openThreads: 0, headSha: 'sha2' }]),
  ],
}

const textOf = (message) => message.blocks.filter((block) => block.type === 'section').map((block) => block.text.text).join('\n')
const optionsOf = (message) => message.blocks.filter((block) => block.type === 'actions').flatMap((block) => block.elements.map((element) => element.action_id.split(':').slice(2).join(':')))

test('review-watch runs every 15 minutes on weekdays and is a job', () => {
  assert.deepEqual(SCHEDULES['review-watch'], { everyMinutes: 15, days: [1, 2, 3, 4, 5] })
  const jobs = createJobs({ config: { automations: { plan: {} } }, store: memoryStore(), notifier: {}, getBoard: async () => ({}), dry: false })
  assert.ok(jobs.names.includes('review-watch'))
  assert.equal(typeof jobs.review.actions.handle, 'function')
})

test('the watch run records a review-watch run, enqueues only due PRs with their title, and offers Ready to Test for settled ones', async () => {
  const store = memoryStore()
  store.upsertReviewPr({ repo: REPO, prNumber: 1, ticketKey: 'PY-1', issueKey: 'PY-1', branch: 'PY-1-old', phase: 'waiting-review' })
  store.upsertReviewPr({ repo: REPO, prNumber: 8394, ticketKey: 'PY-12', issueKey: 'PY-12', branch: 'PY-12-done', phase: 'waiting-review' })
  store.updateReviewPr(REPO, 8394, { lastHandledAt: '2026-12-21T08:00:00Z' })
  const enqueued = []
  const offered = []
  await runReviewWatch({
    config: { githubLogin: 'coltw' }, store, getBoard: async () => board, trigger: 'schedule', busyBranches: () => new Set(),
    resolver: { enqueue: (due) => enqueued.push(due) },
    ready: { offerIfReady: async (repo, prNumber, pr) => offered.push([repo, prNumber, pr.headSha]) },
  }, { run: async () => ({ code: 0, stdout: '', stderr: '' }) })
  assert.deepEqual(enqueued, [{ repo: REPO, prNumber: 8392, ticketKey: 'PY-10', issueKey: 'PY-10', branch: 'PY-10-export', activityAt: '2026-12-21T09:00:00.000Z', title: 'Export' }])
  assert.deepEqual(offered, [[REPO, 8394, 'sha2']])
  const run = store.lastRun('review-watch')
  assert.equal(run.status, 'ok')
  assert.deepEqual(run.summary.due, [{ repo: REPO, prNumber: 8392 }])
  assert.deepEqual(run.summary.skipped, [{ repo: REPO, prNumber: 8393, reason: 'no ticket key' }])
})

test('a dry watch run records what is due and changes nothing', async () => {
  const store = memoryStore()
  store.upsertReviewPr({ repo: REPO, prNumber: 1, ticketKey: 'PY-1', issueKey: 'PY-1', branch: 'PY-1-old', phase: 'waiting-review' })
  const enqueued = []
  await runReviewWatch({
    config: {}, store, getBoard: async () => board, trigger: 'manual', busyBranches: () => new Set(), dry: true,
    resolver: { enqueue: (due) => enqueued.push(due) }, ready: { offerIfReady: async () => { throw new Error('should not offer') } },
  }, { run: async () => ({ code: 0, stdout: '', stderr: '' }) })
  assert.deepEqual(enqueued, [])
  assert.equal(store.lastRun('review-watch').summary.due.length, 2)
})

test('latestIssueCommentAt takes the newest general comment from a teammate, not Colt or a bot', async () => {
  const lines = [
    'pbernius-py\tUser\tMEMBER\t2026-12-21T08:00:00Z',
    'coltw\tUser\tMEMBER\t2026-12-21T12:00:00Z',
    'aws-amplify-us-east-1\tBot\tNONE\t2026-12-21T13:00:00Z',
    'jdoe\tUser\tCOLLABORATOR\t2026-12-21T10:00:00Z',
  ].join('\n')
  const calls = []
  const at = await latestIssueCommentAt(REPO, 8392, { myLogin: 'coltw', run: async (cmd, args) => { calls.push(args); return { code: 0, stdout: lines, stderr: '' } } })
  assert.equal(at, '2026-12-21T10:00:00Z')
  assert.equal(calls[0][1], `repos/${REPO}/issues/8392/comments`)
  assert.equal(await latestIssueCommentAt(REPO, 8392, { myLogin: 'coltw', run: async () => ({ code: 1, stdout: '', stderr: 'boom' }) }), null)
})

test('prOnBoard finds a PR by repo and number', () => {
  assert.equal(prOnBoard(board, REPO, 8394).headSha, 'sha2')
  assert.equal(prOnBoard(board, REPO, 1), null)
})

test('review buttons go to the review handler and plan buttons still go to plan', async () => {
  const store = memoryStore()
  const router = createActionRouter({ store })
  const handled = []
  registerPlanButtons(router, { store }, { handleAction: async (action) => { handled.push(['plan', action.decisionId]); return {} } })
  registerReviewButtons(router, { actions: { handle: async (action) => { handled.push(['review', action.decisionId]); return {} } } })
  const review = store.addDecision({ subject: 'review-comment', ticketKey: 'PY-10', question: '{}', status: 'pending', options: ['skip:4'] })
  const finding = store.addDecision({ subject: 'finding', ticketKey: 'PY-10', question: '{}', status: 'pending', options: ['skip:1'] })
  await router.handle({ decisionId: review, option: 'skip:4' })
  await router.handle({ decisionId: finding, option: 'skip:1' })
  assert.deepEqual(handled, [['review', review], ['plan', finding]])
})

function recoverySetup() {
  const store = memoryStore()
  const posted = []
  const notifier = { post: async (message) => { posted.push(message); return { channel: 'D1', ts: `7.${posted.length}` } } }
  const add = (prNumber, phase, extra = {}) => {
    store.upsertReviewPr({ repo: REPO, prNumber, ticketKey: 'PY-10', issueKey: 'PY-10', branch: `PY-10-${prNumber}`, phase })
    store.updateReviewPr(REPO, prNumber, { slackChannel: 'D1', slackTs: '5.5', ...extra })
  }
  return { store, posted, notifier, add }
}

test('recovery fails an interrupted round with Retry', async () => {
  const { store, posted, notifier, add } = recoverySetup()
  add(8392, 'resolving', { sessionId: 'review-session' })
  add(8393, 'queued')
  add(8394, 'deciding')
  const count = await recoverReviews({ store, notifier })
  assert.equal(count, 2)
  assert.equal(store.reviewPr(REPO, 8392).phase, 'failed')
  assert.equal(store.reviewPr(REPO, 8392).error, 'interrupted')
  assert.equal(store.reviewPr(REPO, 8394).phase, 'deciding')
  assert.equal(textOf(posted[0]), 'work-dash restarted while #8392 was being worked through. Retry starts it again.')
  assert.deepEqual(optionsOf(posted[0]), ['retry', 'open-session'])
  assert.deepEqual(optionsOf(posted[1]), ['retry'])
})

test('recovery offers Retry drafting for interrupted replies, but leaves replies already waiting on a click', async () => {
  const { store, posted, notifier, add } = recoverySetup()
  add(8392, 'replying', { sessionId: 'review-session' })
  add(8393, 'replying', { sessionId: 'review-session' })
  store.addDecision({ subject: 'review-replies', ticketKey: 'PY-10', question: JSON.stringify({ repo: REPO, prNumber: 8393 }), status: 'pending', options: ['post-replies', 'open-session'] })
  const count = await recoverReviews({ store, notifier })
  assert.equal(count, 1)
  assert.equal(posted.length, 1)
  assert.equal(textOf(posted[0]), 'work-dash restarted while drafting replies for #8392. Retry drafting starts it again.')
  assert.deepEqual(optionsOf(posted[0]), ['redraft', 'done', 'open-session'])
  assert.equal(store.reviewPr(REPO, 8392).phase, 'replying')
})

test('recovery re-offers a fix that a restart dropped', async () => {
  const { store, posted, notifier, add } = recoverySetup()
  add(8392, 'deciding')
  const comment = { n: 4, id: 41, kind: 'inline', category: 'issue', reviewer: 'pbernius-py', file: 'src/save.ts', line: 12, body: 'Drops the error.', proposal: 'Rethrow.', precedent: 'src/load.ts:30' }
  const question = JSON.stringify({ repo: REPO, prNumber: 8392, round: 1, ...comment })
  const dropped = store.addDecision({ subject: 'review-comment', ticketKey: 'PY-10', question, status: 'pending', options: ['fix:4', 'skip:4', 'open-session'] })
  store.answerDecision(dropped, { answer: 'fix:4', via: 'slack' })
  const count = await recoverReviews({ store, notifier })
  assert.equal(count, 1)
  assert.match(textOf(posted[0]), /^work-dash restarted before this fix ran\. Fix it again or skip it\.\n\*#4 · Issue · pbernius-py\*/)
  assert.deepEqual(optionsOf(posted[0]), ['fix:4', 'skip:4', 'open-session'])
  assert.ok(store.decision(dropped).done_at)
  assert.equal(posted[0].threadTs, '5.5')
})

test('the first watch run seeds every PR as handled up to now and starts no rounds', async () => {
  const store = memoryStore()
  const enqueued = []
  const offered = []
  await runReviewWatch({
    config: { githubLogin: 'coltw' }, store, getBoard: async () => board, trigger: 'schedule', busyBranches: () => new Set(),
    resolver: { enqueue: (due) => enqueued.push(due) },
    ready: { offerIfReady: async (repo, prNumber) => offered.push(prNumber) },
  }, { run: async () => ({ code: 0, stdout: '', stderr: '' }) })
  assert.deepEqual(enqueued, [])
  const row = store.reviewPr(REPO, 8392)
  assert.equal(row.phase, 'waiting-review')
  assert.equal(row.last_handled_at, '2026-12-21T09:00:00.000Z')
  assert.equal(row.ready_offered, '2026-12-21T09:00:00Z')
  assert.equal(store.lastRun('review-watch').summary.seeded, 2)
})
