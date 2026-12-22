import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openStore } from '../store/db.js'
import { BUILD_ALLOWED_TOOLS } from '../jobs/claude.js'
import { createResolver } from '../jobs/review/resolve.js'

const REPO = 'PerformYard/PerformYard'
const comments = [
  { n: 4, id: 41, kind: 'inline', category: 'issue', reviewer: 'pbernius-py', file: 'src/save.ts', line: 12, body: 'Drops the error.', issue: 'Swallowed.', proposal: 'Rethrow.', precedent: 'src/load.ts:30', recommend: 'fix' },
  { n: 5, id: 42, kind: 'inline', category: 'question', reviewer: 'pbernius-py', file: 'src/save.ts', line: 40, body: 'Why?', issue: 'Asks why.', proposal: 'Because.', precedent: 'no precedent', recommend: 'answer' },
]
const okResult = { ok: true, docsDir: '/docs/PY/PY-10:Export', round: 2, comments, filtered: { outdated: 0, replied: 0, bots: 0 } }
const due = (overrides = {}) => ({ repo: REPO, prNumber: 8392, ticketKey: 'PY-10', issueKey: 'PY-10', branch: 'PY-10-export', activityAt: '2026-12-21T09:00:00Z', ...overrides })

function setup({ result = okResult, outcome = null, failOn = null, maxRuns = undefined, jobTicket = true, gate = null, dirty = false } = {}) {
  const store = openStore(':memory:', { now: () => new Date('2026-12-21T14:00:00Z') })
  if (jobTicket) {
    store.addTicket({ key: 'PY-10', repo: REPO, title: 'Export', phase: 'shipped' })
    store.updateTicket('PY-10', { checkout: '/auto/tickets/PY-10', docsDir: '/docs/PY/PY-10:Export', slackChannel: 'D1', slackTs: '5.5' })
  }
  const posted = []
  const gitCalls = []
  const spawned = []
  const resolver = createResolver(
    {
      config: { docsDir: '/docs', automations: { logsDir: '/logs', ticketsDir: '/auto/tickets', review: { maxRuns }, checkouts: { [REPO]: { kind: 'worktree', base: '/base', dir: '/auto/PY' } } } },
      store,
      notifier: { post: async (message) => { posted.push(message); return { channel: 'D1', ts: `7.${posted.length}` } } },
    },
    {
      run: async (cmd, args) => {
        gitCalls.push(args)
        if (args.includes('--git-dir')) return { code: 1, stdout: '', stderr: 'not a repo' }
        if (failOn && args.includes(failOn)) return { code: 1, stdout: '', stderr: 'Not possible to fast-forward' }
        if (args.includes('--porcelain')) return { code: 0, stdout: dirty ? ' M src/save.ts\n' : '', stderr: '' }
        return { code: 0, stdout: '', stderr: '' }
      },
      spawnSkill: async (options) => {
        spawned.push(options)
        if (gate) await gate(options)
        return outcome ?? { code: 0, result, sessionId: 'review-session' }
      },
    },
  )
  return { store, resolver, posted, gitCalls, spawned }
}

const textOf = (message) => message.blocks.filter((block) => block.type === 'section').map((block) => block.text.text).join('\n')
const optionsOf = (message) => message.blocks.filter((block) => block.type === 'actions').flatMap((block) => block.elements.map((element) => element.action_id.split(':').slice(2).join(':')))
const decisionIdOf = (message) => Number(message.blocks.find((block) => block.type === 'actions').elements[0].action_id.split(':')[1])

test('a round posts its header and one card per comment in the ticket thread and stores the round', async () => {
  const { store, resolver, posted, spawned } = setup()
  resolver.enqueue(due())
  await resolver.idle()
  assert.equal(posted.length, 3)
  assert.ok(posted.every((message) => message.threadTs === '5.5'))
  assert.match(textOf(posted[0]), /^Round 2 · #8392 · 2 comments from pbernius-py/)
  assert.deepEqual(optionsOf(posted[1]), ['fix:4', 'skip:4', 'open-session'])
  assert.deepEqual(optionsOf(posted[2]), ['reply:5', 'skip:5', 'open-session'])
  const decision = store.decision(decisionIdOf(posted[1]))
  assert.equal(decision.subject, 'review-comment')
  assert.equal(decision.ticket_key, 'PY-10')
  assert.deepEqual(JSON.parse(decision.question), { repo: REPO, prNumber: 8392, round: 2, ...comments[0] })
  const row = store.reviewPr(REPO, 8392)
  assert.equal(row.phase, 'deciding')
  assert.equal(row.round, 2)
  assert.equal(row.session_id, 'review-session')
  assert.equal(row.docs_dir, '/docs/PY/PY-10:Export')
  assert.deepEqual(row.comments, comments)
  assert.deepEqual(row.outcomes, {})
  assert.equal(spawned[0].prompt, '/resolve-code-review --unattended --pr 8392 --docs /docs/PY/PY-10:Export')
  assert.deepEqual(spawned[0].allowedTools, BUILD_ALLOWED_TOOLS)
  assert.equal(spawned[0].timeoutMs, 30 * 60_000)
  assert.equal(spawned[0].logPath, '/logs/review/PerformYard-8392-round1.jsonl')
})

test('a job 3 ticket uses its own checkout and brings the branch up to date there', async () => {
  const { resolver, gitCalls, spawned } = setup()
  resolver.enqueue(due())
  await resolver.idle()
  assert.equal(spawned[0].cwd, '/auto/tickets/PY-10')
  assert.ok(!gitCalls.some((args) => args.includes('worktree')))
  assert.deepEqual(gitCalls.map((args) => args.slice(2)), [
    ['status', '--porcelain'],
    ['fetch', 'origin', 'PY-10-export'],
    ['switch', 'PY-10-export'],
    ['merge', '--ff-only', 'origin/PY-10-export'],
  ])
})

test('a hand-made PR gets a ticket checkout and its own top-level message', async () => {
  const { store, resolver, posted, gitCalls, spawned } = setup({ jobTicket: false })
  resolver.enqueue(due({ ticketKey: 'PY-20', issueKey: 'PY-20', branch: 'PY-20-typo', prNumber: 8400, title: 'Fix typo' }))
  await resolver.idle()
  assert.ok(gitCalls.some((args) => args.includes('worktree') && args.includes('/auto/tickets/PY-20')))
  assert.equal(spawned[0].cwd, '/auto/tickets/PY-20')
  assert.equal(spawned[0].prompt, '/resolve-code-review --unattended --pr 8400')
  assert.equal(posted[0].threadTs, undefined)
  assert.equal(textOf(posted[0]), '*PY-20* · Fix typo — review from pbernius-py on #8400')
  assert.ok(posted.slice(1).every((message) => message.threadTs === '7.1'))
  const row = store.reviewPr(REPO, 8400)
  assert.equal(row.slack_ts, '7.1')
  assert.equal(row.checkout, '/auto/tickets/PY-20')
})

test('a branch that cannot fast-forward fails with Retry and never starts the skill', async () => {
  const { store, resolver, posted, spawned } = setup({ failOn: '--ff-only' })
  resolver.enqueue(due())
  await resolver.idle()
  assert.equal(spawned.length, 0)
  const row = store.reviewPr(REPO, 8392)
  assert.equal(row.phase, 'failed')
  assert.match(row.error, /fast-forward/)
  assert.match(textOf(posted.at(-1)), /^Review on #8392 couldn't be worked through: /)
  assert.deepEqual(optionsOf(posted.at(-1)), ['retry'])
  assert.equal(store.decision(decisionIdOf(posted.at(-1))).subject, 'review-failed')
})

test('a run with no result line fails with Retry and Open session', async () => {
  const { store, resolver, posted } = setup({ outcome: { code: 0, result: null, sessionId: 'review-session' } })
  resolver.enqueue(due())
  await resolver.idle()
  const row = store.reviewPr(REPO, 8392)
  assert.equal(row.phase, 'failed')
  assert.equal(row.error, 'no result')
  assert.equal(row.session_id, 'review-session')
  assert.equal(textOf(posted.at(-1)), "Review on #8392 couldn't be worked through: no result")
  assert.deepEqual(optionsOf(posted.at(-1)), ['retry', 'open-session'])
})

test('retry runs a failed PR again', async () => {
  const { store, resolver, spawned } = setup()
  resolver.enqueue(due())
  await resolver.idle()
  store.updateReviewPr(REPO, 8392, { phase: 'failed', error: 'boom' })
  assert.equal(resolver.retry(REPO, 8392), true)
  await resolver.idle()
  assert.equal(spawned.length, 2)
  assert.equal(store.reviewPr(REPO, 8392).phase, 'deciding')
  assert.equal(store.reviewPr(REPO, 8392).error, null)
  assert.equal(resolver.retry(REPO, 1), false)
})

test('a round with no new comments waits for review and posts nothing', async () => {
  const { store, resolver, posted } = setup({ result: { ok: true, docsDir: '/docs/PY/PY-10:Export', round: 1, comments: [], filtered: { outdated: 0, replied: 3, bots: 0 } } })
  resolver.enqueue(due())
  await resolver.idle()
  assert.equal(posted.length, 0)
  const row = store.reviewPr(REPO, 8392)
  assert.equal(row.phase, 'waiting-review')
  assert.equal(row.last_handled_at, '2026-12-21T09:00:00Z')
})

test('enqueueing a PR that is already running is ignored', async () => {
  let release
  const held = new Promise((done) => { release = done })
  const { resolver, spawned } = setup({ gate: () => held })
  resolver.enqueue(due())
  await new Promise((done) => setImmediate(done))
  resolver.enqueue(due())
  release()
  await resolver.idle()
  assert.equal(spawned.length, 1)
})

test('with maxRuns 1 a second PR waits until the first finishes', async () => {
  let release
  const held = new Promise((done) => { release = done })
  const { store, resolver, spawned } = setup({ maxRuns: 1, gate: (options) => (options.prompt.includes('8392') ? held : null) })
  resolver.enqueue(due())
  resolver.enqueue(due({ prNumber: 8393, branch: 'PY-10-more' }))
  await new Promise((done) => setImmediate(done))
  assert.equal(spawned.length, 1)
  assert.equal(store.reviewPr(REPO, 8393).phase, 'queued')
  release()
  await resolver.idle()
  assert.equal(spawned.length, 2)
  assert.equal(store.reviewPr(REPO, 8393).phase, 'deciding')
})

test('a checkout with uncommitted changes is left alone and the run fails with Retry', async () => {
  const { store, resolver, posted, gitCalls, spawned } = setup({ dirty: true })
  resolver.enqueue(due())
  await resolver.idle()
  assert.equal(spawned.length, 0)
  assert.ok(!gitCalls.some((args) => args.includes('switch')))
  assert.equal(store.reviewPr(REPO, 8392).phase, 'failed')
  assert.match(textOf(posted.at(-1)), /\/auto\/tickets\/PY-10 has uncommitted changes/)
})

test('a round the skill already wrote but returned without comments is reported, not dropped', async () => {
  const { store, resolver, posted } = setup({ result: { ok: true, docsDir: '/docs/PY/PY-10:Export', round: 3, comments: [], filtered: {} } })
  store.upsertReviewPr({ ...due(), phase: 'failed' })
  store.updateReviewPr(REPO, 8392, { round: 2 })
  resolver.retry(REPO, 8392)
  await resolver.idle()
  const row = store.reviewPr(REPO, 8392)
  assert.equal(row.phase, 'failed')
  assert.equal(row.round, 3)
  assert.equal(textOf(posted.at(-1)), "Round 3 on #8392 is in code-review.md but came back with no comments, likely written by an earlier run that didn't finish. Open session to work through it, or Done to close the round.")
  assert.deepEqual(optionsOf(posted.at(-1)), ['open-session', 'done'])
  assert.equal(store.decision(decisionIdOf(posted.at(-1))).subject, 'review-failed')
})
