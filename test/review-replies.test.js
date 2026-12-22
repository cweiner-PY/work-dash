import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore } from '../store/db.js'
import { createReplies, parseProposedReplies, reviewFileOf } from '../jobs/review/replies.js'
import { repliesMessage } from '../jobs/review/cards.js'

const REPO = 'PerformYard/PerformYard'
const inline = { n: 4, id: 41, kind: 'inline', category: 'issue', reviewer: 'pbernius-py', file: 'src/save.ts', line: 12, body: 'Drops the error.' }
const general = { n: 5, id: 52, kind: 'issue', category: 'question', reviewer: 'jdoe', file: null, line: null, body: 'Why?' }
const skipped = { n: 6, id: 63, kind: 'inline', category: 'nit', reviewer: 'jdoe', file: 'src/a.ts', line: 1, body: 'Typo.' }

const reviewFile = (replies) => `# Code Review — PY PR #8392

## Notes

---

## Proposed Replies

${replies}
`
const drafted = reviewFile(`### Reply to #4 — 41
Fixed — it rethrows now.

---

### Reply to #5 — 52
It keeps the old order for exports.

---

### Reply to #6 — 63 *(skip — no reply needed)*

---
`)

function setup({ jobTicket = true, outcomes = { 4: { kind: 'fixed', commit: 'abc123' }, 5: { kind: 'answer' }, 6: { kind: 'skipped' } }, failIds = [], reviews = '', draftResult = null, file = drafted } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'review-replies-'))
  const docsDir = join(root, 'PY-10:Export')
  mkdirSync(docsDir, { recursive: true })
  writeFileSync(join(docsDir, 'code-review.md'), file)
  const store = openStore(':memory:', { now: () => new Date('2026-12-21T14:00:00Z') })
  if (jobTicket) {
    store.addTicket({ key: 'PY-10', repo: REPO, title: 'Export', phase: 'shipped' })
    store.updateTicket('PY-10', { checkout: '/auto/tickets/PY-10', docsDir, slackChannel: 'D1', slackTs: '5.5' })
    store.setTicketPrs('PY-10', [{ position: 1, title: 'Export', subtaskKey: null }])
    store.updateTicketPr('PY-10', 1, { branch: 'PY-10-export', prNumber: 8392 })
  }
  store.upsertReviewPr({ repo: REPO, prNumber: 8392, ticketKey: 'PY-10', issueKey: 'PY-10', branch: 'PY-10-export', phase: 'replying', activityAt: '2026-12-21T09:00:00Z' })
  store.updateReviewPr(REPO, 8392, { checkout: '/auto/tickets/PY-10', docsDir, sessionId: 'review-session', round: 2, comments: [inline, general, skipped], outcomes, slackChannel: 'D1', slackTs: '5.5' })
  const posted = []
  const ghCalls = []
  const spawned = []
  const offered = []
  const replies = createReplies(
    {
      config: { githubLogin: 'coltw', docsDir: root, automations: { logsDir: '/logs' } },
      store,
      notifier: { post: async (message) => { posted.push(message); return { channel: 'D1', ts: `7.${posted.length}` } } },
      ready: { offerIfReady: async (repo, prNumber) => { offered.push([repo, prNumber]) } },
    },
    {
      run: async (cmd, args) => {
        if (cmd === 'git') return { code: 0, stdout: '', stderr: '' }
        ghCalls.push(args)
        if (args.some((arg) => failIds.some((id) => arg.includes(`/comments/${id}/replies`)))) return { code: 1, stdout: '', stderr: 'gh: Not Found (HTTP 404)' }
        if (args[1]?.endsWith('/reviews')) return { code: 0, stdout: reviews, stderr: '' }
        return { code: 0, stdout: '{}', stderr: '' }
      },
      spawnSkill: async (options) => {
        spawned.push(options)
        return { code: 0, result: draftResult ?? { ok: true, replies: [{ n: 4, id: 41, kind: 'inline', body: 'Fixed — it rethrows now.' }, { n: 5, id: 52, kind: 'issue', body: 'It keeps the old order for exports.' }] }, sessionId: 'review-session' }
      },
    },
  )
  return { root, docsDir, store, replies, posted, ghCalls, spawned, offered, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

const textOf = (message) => message.blocks.filter((block) => block.type === 'section').map((block) => block.text.text).join('\n')
const optionsOf = (message) => message.blocks.filter((block) => block.type === 'actions').flatMap((block) => block.elements.map((element) => element.action_id.split(':').slice(2).join(':')))
const decisionOf = (store, message) => store.decision(Number(message.blocks.find((block) => block.type === 'actions').elements[0].action_id.split(':')[1]))

test('parseProposedReplies reads each reply and marks skips', () => {
  assert.deepEqual(parseProposedReplies(drafted), [
    { n: 4, id: 41, skip: false, body: 'Fixed — it rethrows now.' },
    { n: 5, id: 52, skip: false, body: 'It keeps the old order for exports.' },
    { n: 6, id: 63, skip: true, body: '' },
  ])
})

test('repliesMessage lists the drafts and adds the pull note only when asked', () => {
  const replies = [{ n: 4, body: 'Fixed.' }]
  assert.doesNotMatch(repliesMessage({ replies, pulledNote: false, branch: 'PY-20-typo', file: '/d/code-review.md' }), /pull/)
  assert.match(repliesMessage({ replies, pulledNote: true, branch: 'PY-20-typo', file: '/d/code-review.md' }), /Fixes were pushed from work-dash's copy; pull PY-20-typo in your checkout before working on it\./)
})

test('draft resumes the session with each outcome and posts the replies with Post replies and Open session', async () => {
  const context = setup()
  try {
    await context.replies.draft(REPO, 8392)
    assert.equal(context.spawned[0].resume, 'review-session')
    assert.equal(context.spawned[0].prompt, '/resolve-code-review --unattended --replies\n#4 fixed in abc123\n#5 answer as proposed\n#6 skipped')
    const message = context.posted.at(-1)
    assert.match(textOf(message), /Fixed — it rethrows now\./)
    assert.doesNotMatch(textOf(message), /pull PY-10-export/)
    assert.deepEqual(optionsOf(message), ['post-replies', 'done', 'open-session'])
    assert.equal(decisionOf(context.store, message).subject, 'review-replies')
    assert.equal(context.store.reviewPr(REPO, 8392).phase, 'replying')
  } finally {
    context.cleanup()
  }
})

test('draft on a hand-made PR with a fix tells Colt to pull the branch', async () => {
  const context = setup({ jobTicket: false })
  try {
    await context.replies.draft(REPO, 8392)
    assert.match(textOf(context.posted.at(-1)), /pull PY-10-export in your checkout/)
  } finally {
    context.cleanup()
  }
})

test('a draft that fails offers Retry drafting and Open session', async () => {
  const context = setup({ draftResult: { ok: false, error: 'file missing' } })
  try {
    await context.replies.draft(REPO, 8392)
    assert.equal(textOf(context.posted.at(-1)), "Replies weren't drafted: file missing")
    assert.deepEqual(optionsOf(context.posted.at(-1)), ['redraft', 'done', 'open-session'])
  } finally {
    context.cleanup()
  }
})

test('post replies inline through the replies endpoint and to general comments through the issue endpoint', async () => {
  const context = setup()
  try {
    await context.replies.post(REPO, 8392)
    const posts = context.ghCalls.filter((args) => args.includes('POST'))
    assert.deepEqual(posts, [
      ['api', `repos/${REPO}/pulls/8392/comments/41/replies`, '-X', 'POST', '-f', 'body=Fixed — it rethrows now.'],
      ['api', `repos/${REPO}/issues/8392/comments`, '-X', 'POST', '-f', 'body=It keeps the old order for exports.'],
    ])
    assert.ok(context.posted.some((message) => textOf(message) === 'Posted 2 replies.'))
  } finally {
    context.cleanup()
  }
})

test('an edited reply in the file wins over the drafted one', async () => {
  const context = setup()
  try {
    writeFileSync(join(context.docsDir, 'code-review.md'), drafted.replace('Fixed — it rethrows now.', 'Done, it rethrows.'))
    await context.replies.post(REPO, 8392)
    assert.ok(context.ghCalls.some((args) => args.includes('body=Done, it rethrows.')))
  } finally {
    context.cleanup()
  }
})

test('a failed reply is listed with Post again, which posts only that one', async () => {
  const context = setup({ failIds: [41] })
  try {
    await context.replies.post(REPO, 8392)
    const message = context.posted.at(-1)
    assert.equal(textOf(message), 'Posted 1 reply. Failed: #4 (gh: Not Found (HTTP 404))')
    assert.deepEqual(optionsOf(message), ['post-again', 'done', 'open-session'])
    const decision = decisionOf(context.store, message)
    assert.deepEqual(JSON.parse(decision.question).only, [4])
    context.ghCalls.length = 0
    await context.replies.post(REPO, 8392, { only: [4] })
    const posts = context.ghCalls.filter((args) => args.includes('POST'))
    assert.equal(posts.length, 1)
    assert.ok(posts[0][1].endsWith('/comments/41/replies'))
  } finally {
    context.cleanup()
  }
})

test('after posting, re-request lists only reviewers who asked for changes or commented, and sends exactly them', async () => {
  const reviews = [
    'pbernius-py\tCHANGES_REQUESTED\t2026-12-21T08:00:00Z\tMEMBER',
    'jdoe\tCOMMENTED\t2026-12-21T08:30:00Z\tMEMBER',
    'asmith\tCOMMENTED\t2026-12-21T07:00:00Z\tMEMBER',
    'asmith\tAPPROVED\t2026-12-21T08:45:00Z\tMEMBER',
    'coltw\tCOMMENTED\t2026-12-21T09:00:00Z\tMEMBER',
  ].join('\n')
  const context = setup({ reviews })
  try {
    await context.replies.post(REPO, 8392)
    const message = context.posted.at(-1)
    assert.equal(textOf(message), 'Re-request review from pbernius-py, jdoe?')
    assert.deepEqual(optionsOf(message), ['rerequest', 'not-now'])
    assert.equal(decisionOf(context.store, message).subject, 'review-rerequest')
    await context.replies.rerequest(REPO, 8392)
    const sent = context.ghCalls.find((args) => args[1]?.endsWith('/requested_reviewers'))
    assert.deepEqual(sent, ['api', `repos/${REPO}/pulls/8392/requested_reviewers`, '-X', 'POST', '-f', 'reviewers[]=pbernius-py', '-f', 'reviewers[]=jdoe'])
    assert.equal(context.store.reviewPr(REPO, 8392).phase, 'waiting-review')
  } finally {
    context.cleanup()
  }
})

test('with no one to re-request, posting settles straight away', async () => {
  const context = setup({ reviews: 'asmith\tAPPROVED\t2026-12-21T08:45:00Z\tMEMBER' })
  try {
    await context.replies.post(REPO, 8392)
    assert.ok(!context.posted.some((message) => optionsOf(message).includes('rerequest')))
    assert.equal(context.store.reviewPr(REPO, 8392).phase, 'waiting-review')
    assert.deepEqual(context.offered, [[REPO, 8392]])
  } finally {
    context.cleanup()
  }
})

test('settle waits for review from the round’s activity time and offers Ready to Test', async () => {
  const context = setup()
  try {
    await context.replies.settle(REPO, 8392)
    const row = context.store.reviewPr(REPO, 8392)
    assert.equal(row.phase, 'waiting-review')
    assert.equal(row.last_handled_at, '2026-12-21T09:00:00Z')
    assert.deepEqual(context.offered, [[REPO, 8392]])
  } finally {
    context.cleanup()
  }
})

test('reviewFileOf matches the whole PR number', () => {
  const root = mkdtempSync(join(tmpdir(), 'review-file-'))
  try {
    writeFileSync(join(root, 'code-review.md'), '# Code Review — PY PR #123\n')
    writeFileSync(join(root, 'code-review-pr2.md'), '# Code Review — PY PR #12\n')
    assert.equal(reviewFileOf(root, 12), join(root, 'code-review-pr2.md'))
    assert.equal(reviewFileOf(root, 123), join(root, 'code-review.md'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a reply from an earlier round with the same number is not posted to this round’s comment', async () => {
  const stale = drafted.replace('### Reply to #6', '### Reply to #4 — 99\nAn old reply.\n\n---\n\n### Reply to #6')
  const context = setup({ file: stale })
  try {
    await context.replies.post(REPO, 8392)
    const posts = context.ghCalls.filter((args) => args.includes('POST'))
    assert.ok(posts.some((args) => args.includes('body=Fixed — it rethrows now.')))
    assert.ok(!posts.some((args) => args.includes('body=An old reply.')))
  } finally {
    context.cleanup()
  }
})

test('posting again never re-posts a reply that already went out', async () => {
  const context = setup({ failIds: [41] })
  try {
    await context.replies.post(REPO, 8392)
    assert.equal(context.store.reviewPr(REPO, 8392).outcomes[5].posted, true)
    context.ghCalls.length = 0
    await context.replies.post(REPO, 8392)
    const posts = context.ghCalls.filter((args) => args.includes('POST'))
    assert.deepEqual(posts.map((args) => args[1]), [`repos/${REPO}/pulls/8392/comments/41/replies`])
  } finally {
    context.cleanup()
  }
})

test('drafting without a docs folder fails with Retry drafting and never starts the session', async () => {
  const context = setup()
  try {
    context.store.updateReviewPr(REPO, 8392, { docsDir: null })
    await context.replies.draft(REPO, 8392)
    assert.equal(context.spawned.length, 0)
    assert.equal(textOf(context.posted.at(-1)), "Replies weren't drafted: no docs folder for #8392")
  } finally {
    context.cleanup()
  }
})
