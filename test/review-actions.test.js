import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openStore } from '../store/db.js'
import { createReviewActions, REVIEW_SUBJECTS } from '../jobs/review/actions.js'
import { commentButtons } from '../jobs/review/cards.js'

const REPO = 'PerformYard/PerformYard'
const issue = { n: 4, id: 41, kind: 'inline', category: 'issue', reviewer: 'pbernius-py', file: 'src/save.ts', line: 12, body: 'Drops the error.', issue: 'Swallowed.', proposal: 'Rethrow.', precedent: 'src/load.ts:30', recommend: 'fix' }
const question = { n: 5, id: 42, kind: 'inline', category: 'question', reviewer: 'pbernius-py', file: 'src/save.ts', line: 40, body: 'Why?', issue: 'Asks why.', proposal: 'Because.', precedent: 'no precedent', recommend: 'answer' }

function setup({ fix = async () => ({ code: 0, result: { ok: true, commit: 'abc123' }, sessionId: 'review-session' }) } = {}) {
  const store = openStore(':memory:', { now: () => new Date('2026-12-21T14:00:00Z') })
  store.upsertReviewPr({ repo: REPO, prNumber: 8392, ticketKey: 'PY-10', issueKey: 'PY-10', branch: 'PY-10-export', phase: 'deciding', activityAt: '2026-12-21T09:00:00Z' })
  store.updateReviewPr(REPO, 8392, {
    checkout: '/auto/tickets/PY-10', docsDir: '/docs/PY/PY-10:Export', sessionId: 'review-session', round: 2,
    comments: [issue, question], outcomes: {}, slackChannel: 'D1', slackTs: '5.5',
  })
  const card = (comment) => {
    const { options } = commentButtons(comment)
    return store.addDecision({ subject: 'review-comment', ticketKey: 'PY-10', question: JSON.stringify({ repo: REPO, prNumber: 8392, round: 2, ...comment }), status: 'pending', options })
  }
  const posted = []
  const updated = []
  const spawned = []
  const launched = []
  const drafted = []
  const retried = []
  const calls = []
  const actions = createReviewActions(
    {
      config: { docsDir: '/docs', automations: { logsDir: '/logs' } },
      store,
      notifier: {
        post: async (message) => { posted.push(message); return { channel: 'D1', ts: `7.${posted.length}` } },
        update: async (message) => { updated.push(message); return { ok: true } },
      },
      ready: { move: async (repo, prNumber) => { calls.push(['move', repo, prNumber]) } },
      resolver: { retry: (repo, prNumber) => { retried.push([repo, prNumber]); return true } },
      replies: {
        draft: async (repo, prNumber) => { drafted.push([repo, prNumber]) },
        post: async (repo, prNumber, options = {}) => { calls.push(['post', repo, prNumber, options]) },
        rerequest: async (repo, prNumber, options = {}) => { calls.push(['rerequest', repo, prNumber, options]) },
        settle: async (repo, prNumber) => { calls.push(['settle', repo, prNumber]) },
      },
    },
    {
      run: async () => ({ code: 0, stdout: '', stderr: '' }),
      spawnSkill: async (options) => { spawned.push(options); return fix(options) },
      launch: async (options) => { launched.push(options); return { ok: true } },
      now: () => new Date('2026-12-21T14:05:00Z'),
    },
  )
  return { store, actions, card, posted, updated, spawned, launched, drafted, retried, calls }
}

const click = (decisionId, option) => ({
  decisionId, option, channel: 'D1', messageTs: '7.9', messageText: 'card',
  messageBlocks: [{ type: 'section', text: { type: 'mrkdwn', text: 'card' } }, { type: 'actions', elements: [{ type: 'button', text: { type: 'plain_text', text: 'Skip' }, action_id: `decision:${decisionId}:${option}` }] }],
})
const textOf = (message) => message.blocks.filter((block) => block.type === 'section').map((block) => block.text.text).join('\n')
const optionsOf = (message) => message.blocks.filter((block) => block.type === 'actions').flatMap((block) => block.elements.map((element) => element.action_id.split(':').slice(2).join(':')))

test('REVIEW_SUBJECTS lists every subject the resolver owns', () => {
  assert.deepEqual(REVIEW_SUBJECTS, ['review-comment', 'review-failed', 'review-replies', 'review-rerequest', 'ready-to-test'])
})

test('skip records the outcome and closes the card', async () => {
  const { store, actions, card, updated } = setup()
  await actions.handle(click(card(issue), 'skip:4'))
  assert.deepEqual(store.reviewPr(REPO, 8392).outcomes, { 4: { kind: 'skipped' } })
  assert.equal(updated.length, 1)
  assert.ok(!updated[0].blocks.some((block) => block.type === 'actions'))
})

test('reply on a question records an answer', async () => {
  const { store, actions, card } = setup()
  await actions.handle(click(card(question), 'reply:5'))
  assert.deepEqual(store.reviewPr(REPO, 8392).outcomes, { 5: { kind: 'answer' } })
})

test('fix runs in the review session, records the commit and says it was pushed', async () => {
  const { store, actions, card, posted, spawned } = setup()
  const decisionId = card(issue)
  await actions.handle(click(decisionId, 'fix:4'))
  await actions.idle()
  assert.equal(spawned.length, 1)
  assert.equal(spawned[0].resume, 'review-session')
  assert.equal(spawned[0].cwd, '/auto/tickets/PY-10')
  assert.match(spawned[0].prompt, /^Fix review comment #4 on branch PY-10-export \(src\/save\.ts\): Drops the error\. Proposal: Rethrow\. Precedent: src\/load\.ts:30/)
  assert.deepEqual(store.reviewPr(REPO, 8392).outcomes, { 4: { kind: 'fixed', commit: 'abc123' } })
  assert.equal(textOf(posted.at(-1)), '#4 fixed and pushed to PY-10-export.')
  assert.equal(posted.at(-1).threadTs, '5.5')
  assert.ok(store.decision(decisionId).done_at)
})

test('a fix that fails offers the card again with Fix, Skip and Open session', async () => {
  const { store, actions, card, posted } = setup({ fix: async () => ({ code: 0, result: { ok: false, error: 'tests failed' } }) })
  const decisionId = card(issue)
  await actions.handle(click(decisionId, 'fix:4'))
  await actions.idle()
  const offered = posted.at(-1)
  assert.equal(textOf(offered), "#4 fix didn't finish: tests failed")
  assert.deepEqual(optionsOf(offered), ['fix:4', 'skip:4', 'open-session'])
  const again = store.decision(Number(offered.blocks.at(-1).elements[0].action_id.split(':')[1]))
  assert.equal(again.subject, 'review-comment')
  assert.equal(again.question, store.decision(decisionId).question)
  assert.ok(store.decision(decisionId).done_at)
  assert.deepEqual(store.reviewPr(REPO, 8392).outcomes, {})
})

test('open session keeps the buttons and resumes the review session in its checkout', async () => {
  const { store, actions, card, updated, launched } = setup()
  const decisionId = card(issue)
  await actions.handle(click(decisionId, 'open-session'))
  assert.equal(updated.length, 0)
  assert.equal(store.decision(decisionId).status, 'pending')
  assert.match(launched[0].script, /cd '\/auto\/tickets\/PY-10'/)
  assert.match(launched[0].script, /claude --add-dir '\/docs\/PY' --resume 'review-session'/)
})

test('a second click on the same card is already handled', async () => {
  const { actions, card } = setup()
  const decisionId = card(issue)
  await actions.handle(click(decisionId, 'skip:4'))
  assert.deepEqual(await actions.handle(click(decisionId, 'skip:4')), { ephemeral: 'Already handled.' })
  assert.deepEqual(await actions.handle(click(9999, 'skip:4')), { ephemeral: 'Already handled.' })
})

test('the last outcome drafts replies once, and not while a fix is still running', async () => {
  let release
  const held = new Promise((done) => { release = done })
  const { store, actions, card, drafted } = setup({ fix: async () => { await held; return { code: 0, result: { ok: true, commit: 'abc123' } } } })
  await actions.handle(click(card(issue), 'fix:4'))
  await actions.handle(click(card(question), 'reply:5'))
  assert.deepEqual(drafted, [])
  release()
  await actions.idle()
  assert.deepEqual(drafted, [[REPO, 8392]])
  await actions.settleIfDone(REPO, 8392)
  assert.deepEqual(drafted, [[REPO, 8392]])
  assert.equal(store.reviewPr(REPO, 8392).phase, 'replying')
})

test('retry on a failed round runs the resolver again', async () => {
  const { store, actions, retried } = setup()
  const decisionId = store.addDecision({ subject: 'review-failed', ticketKey: 'PY-10', question: JSON.stringify({ repo: REPO, prNumber: 8392 }), status: 'pending', options: ['retry', 'open-session'] })
  await actions.handle(click(decisionId, 'retry'))
  assert.deepEqual(retried, [[REPO, 8392]])
})

const prDecision = (store, subject, options, extra = {}) => store.addDecision({ subject, ticketKey: 'PY-10', question: JSON.stringify({ repo: REPO, prNumber: 8392, ...extra }), status: 'pending', options })

test('post replies, post again and retry drafting go to the replies step', async () => {
  const { store, actions, calls, drafted } = setup()
  await actions.handle(click(prDecision(store, 'review-replies', ['post-replies', 'open-session']), 'post-replies'))
  await actions.handle(click(prDecision(store, 'review-replies', ['post-again', 'open-session'], { only: [4] }), 'post-again'))
  await actions.handle(click(prDecision(store, 'review-replies', ['redraft', 'open-session']), 'redraft'))
  assert.deepEqual(calls, [['post', REPO, 8392, {}], ['post', REPO, 8392, { only: [4] }]])
  assert.deepEqual(drafted, [[REPO, 8392]])
})

test('re-request sends the offered reviewers, and Not now settles the PR', async () => {
  const { store, actions, calls } = setup()
  await actions.handle(click(prDecision(store, 'review-rerequest', ['rerequest', 'not-now'], { reviewers: ['pbernius-py'] }), 'rerequest'))
  await actions.handle(click(prDecision(store, 'review-rerequest', ['rerequest', 'not-now'], { reviewers: ['pbernius-py'] }), 'not-now'))
  assert.deepEqual(calls, [['rerequest', REPO, 8392, { reviewers: ['pbernius-py'] }], ['settle', REPO, 8392]])
})

test('Not now on Ready to Test does nothing else', async () => {
  const { store, actions, calls } = setup()
  assert.deepEqual(await actions.handle(click(prDecision(store, 'ready-to-test', ['ready-to-test', 'not-now']), 'not-now')), {})
  assert.deepEqual(calls, [])
})

test('Move to Ready to Test moves the PR’s issue', async () => {
  const { store, actions, calls } = setup()
  await actions.handle(click(prDecision(store, 'ready-to-test', ['ready-to-test', 'not-now']), 'ready-to-test'))
  assert.deepEqual(calls, [['move', REPO, 8392]])
})

test('Done closes a stuck replies step or a lost round by settling the PR', async () => {
  const { store, actions, calls } = setup()
  await actions.handle(click(prDecision(store, 'review-replies', ['post-again', 'done', 'open-session'], { only: [4] }), 'done'))
  await actions.handle(click(prDecision(store, 'review-failed', ['open-session', 'done']), 'done'))
  assert.deepEqual(calls, [['settle', REPO, 8392], ['settle', REPO, 8392]])
})
