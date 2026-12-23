import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runBranchSync } from '../jobs/branch-sync/run.js'
import { openStore } from '../store/db.js'

const REPO = 'PerformYard/PerformYard'
const now = () => new Date('2026-12-17T16:00:00.000Z')

function pr(number, overrides = {}) {
  return {
    number, headRefName: `py-${number}`, headSha: `sha${number}`, baseRefName: 'master',
    isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'BEHIND',
    baseCompare: { behind: 2, known: true }, ...overrides,
  }
}

function boardOf(entries) {
  return {
    items: entries.map(({ pr: entry, slotDir = null }) => ({
      key: `PY-${entry.number}`, repo: REPO, jira: { statusCategory: 'In Progress' },
      branches: [{ name: entry.headRefName, repo: REPO, pr: entry, slot: slotDir ? { dir: slotDir } : null, detached: false }],
    })),
  }
}

function fakeRun(replies = {}) {
  const calls = []
  const run = async (cmd, args, options = {}) => {
    calls.push({ cmd, args, cwd: options.cwd, timeout: options.timeout })
    const line = [cmd, ...args].join(' ')
    for (const [pattern, reply] of Object.entries(replies)) {
      if (line.includes(pattern)) {
        if (reply instanceof Error) throw reply
        return { code: 0, stdout: '', stderr: '', ...reply }
      }
    }
    if (line.startsWith('git rev-list')) return { code: 0, stdout: '0\n', stderr: '' }
    if (line.endsWith('branch --show-current')) return { code: 0, stdout: 'py-1\n', stderr: '' }
    return { code: 0, stdout: '', stderr: '' }
  }
  const ran = (pattern) => calls.some((call) => [call.cmd, ...call.args].join(' ').includes(pattern))
  return { run, calls, ran }
}

function fakeNotifier(result = { via: 'slack', channel: 'D1', ts: '9.9' }) {
  const posts = []
  return {
    posts,
    post: async (message) => { posts.push(message); return result },
    update: async () => ({ ok: true }),
  }
}

async function sync(entries, { replies, store = openStore(':memory:', { now }), notifier = fakeNotifier(), watching = new Set(), busyBranches = () => new Set(), dry = false, boards = null, resolveConflict, watchCi } = {}) {
  const fake = fakeRun(replies)
  const boardQueue = boards ? [...boards] : null
  let boardReads = 0
  const getBoard = async () => {
    boardReads++
    return boardQueue ? (boardQueue.length > 1 ? boardQueue.shift() : boardQueue[0]) : boardOf(entries)
  }
  const resolved = []
  const watched = []
  const result = await runBranchSync(
    { config: {}, store, notifier, trigger: 'manual', watching, busyBranches },
    {
      run: fake.run, now, getBoard, dry,
      resolveConflict: resolveConflict ?? (async (target) => { resolved.push(target); return { outcome: 'conflict_resolved', headAfter: 'new', files: [] } }),
      watchCi: watchCi ?? (async (watches) => { watched.push(...watches) }),
    },
  )
  const items = store.db.prepare('SELECT * FROM run_items ORDER BY id').all()
  const events = store.db.prepare('SELECT kind, payload FROM events ORDER BY id').all()
  return { ...result, fake, store, notifier, items, events, resolved, watched, boardReads: () => boardReads }
}

test('current PR runs no gh', async () => {
  const outcome = await sync([{ pr: pr(1, { baseCompare: { behind: 0, known: true } }) }])
  assert.equal(outcome.fake.calls.filter((call) => call.cmd === 'gh').length, 0)
  assert.equal(outcome.items[0].outcome, 'current')
  assert.equal(outcome.summary.current, 1)
})

test('behind and mergeable updates the branch through REST, pinned to the head it saw, and records updated', async () => {
  const outcome = await sync([{ pr: pr(1) }])
  assert.ok(outcome.fake.ran(`gh api repos/${REPO}/pulls/1/update-branch -X PUT -f expected_head_sha=sha1`))
  assert.equal(outcome.items[0].outcome, 'updated')
  assert.deepEqual(outcome.events.map((event) => event.kind), ['gathered', 'update_branch', 'pushed'])
  assert.equal(outcome.summary.updated, 1)
  const run = outcome.store.lastRun('branch-sync')
  assert.equal(run.status, 'ok')
})

test('a failed gh pr update-branch is a failed item with the reason', async () => {
  const outcome = await sync([{ pr: pr(1) }], { replies: { 'pulls/1/update-branch': { code: 1, stderr: 'gh: head branch is protected (HTTP 422)' } } })
  assert.equal(outcome.items[0].outcome, 'failed')
  assert.match(JSON.parse(outcome.items[0].detail).reason, /422/)
  assert.equal(outcome.store.lastRun('branch-sync').status, 'partial')
})

test('in-use slot is skipped and touches nothing', async () => {
  const outcome = await sync([{ pr: pr(1), slotDir: '/Users/me/Work/PY-2' }], {
    replies: { 'status --porcelain': { stdout: ' M a.ts\n' } },
  })
  assert.equal(outcome.items[0].outcome, 'in_use')
  assert.deepEqual(JSON.parse(outcome.items[0].detail), { slot: 'PY-2', reason: 'local changes' })
  assert.ok(!outcome.fake.ran('update-branch'))
  assert.ok(!outcome.fake.ran('pull --ff-only'))
})

function seedNeedsYou(store, { baseHead = 'base1', stillSince } = {}) {
  const earlier = store.startRun({ automation: 'branch-sync', trigger: 'schedule' })
  store.addItem(earlier, {
    repo: REPO, ticketKey: 'PY-1', prNumber: 1, branch: 'py-1', baseBranch: 'master', headBefore: 'sha1',
    outcome: 'needs_you', detail: { baseHead, reason: 'migration prefix collision', ...(stillSince ? { stillSince } : {}) },
  })
  store.finishRun(earlier, { status: 'ok' })
}

const conflicting = () => pr(1, { mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' })

test('a needs_you head with an unmoved base is not retried', async () => {
  const store = openStore(':memory:', { now })
  seedNeedsYou(store, { stillSince: '2026-12-15T13:00:00.000Z' })
  const outcome = await sync([{ pr: conflicting() }], { store, replies: { 'git/ref/heads/master': { stdout: 'base1\n' } } })
  assert.equal(outcome.resolved.length, 0)
  const item = outcome.items.at(-1)
  assert.equal(item.outcome, 'needs_you')
  assert.deepEqual(JSON.parse(item.detail), {
    baseHead: 'base1', reason: 'migration prefix collision', stillSince: '2026-12-15T13:00:00.000Z',
  })
})

test('the first repeat of a needs_you dates it from the earlier run', async () => {
  const store = openStore(':memory:', { now })
  seedNeedsYou(store)
  const outcome = await sync([{ pr: conflicting() }], { store, replies: { 'git/ref/heads/master': { stdout: 'base1\n' } } })
  assert.equal(JSON.parse(outcome.items.at(-1).detail).stillSince, '2026-12-17T16:00:00.000Z')
})

test('the same head after the base moved is retried', async () => {
  const store = openStore(':memory:', { now })
  seedNeedsYou(store)
  const outcome = await sync([{ pr: conflicting() }], { store, replies: { 'git/ref/heads/master': { stdout: 'base2\n' } } })
  assert.equal(outcome.resolved.length, 1)
  assert.equal(outcome.items.at(-1).outcome, 'conflict_resolved')
})

test('a conflicting PR goes to resolveConflict with the run context', async () => {
  let context = null
  const outcome = await sync([{ pr: conflicting() }], {
    resolveConflict: async (target, ctx) => {
      context = ctx
      return { outcome: 'needs_you', reason: 'timed out', baseHead: 'b' }
    },
  })
  assert.equal(context.itemId, outcome.items[0].id)
  assert.equal(context.runId, outcome.runId)
  assert.equal(outcome.items[0].outcome, 'needs_you')
  assert.equal(JSON.parse(outcome.items[0].detail).reason, 'timed out')
})

test('slot is ff-pulled after an update', async () => {
  const outcome = await sync([{ pr: pr(1), slotDir: '/Users/me/Work/PY-1' }])
  const pull = outcome.fake.calls.find((call) => call.args.includes('pull'))
  assert.deepEqual(pull.args, ['-C', '/Users/me/Work/PY-1', 'pull', '--ff-only'])
  assert.ok(outcome.events.some((event) => event.kind === 'slot_synced'))
})

test('a slot that cannot fast-forward is left behind and said so', async () => {
  const outcome = await sync([{ pr: pr(1), slotDir: '/Users/me/Work/PY-1' }], {
    replies: { 'pull --ff-only': { code: 1, stderr: 'Not possible to fast-forward' } },
  })
  assert.ok(outcome.events.some((event) => event.kind === 'slot_left_behind'))
  assert.equal(outcome.items[0].outcome, 'updated')
  assert.equal(JSON.parse(outcome.items[0].detail).slotLeftBehind, true)
})

test('dry run calls no gh and no git that writes', async () => {
  const outcome = await sync([{ pr: pr(1), slotDir: '/Users/me/Work/PY-1' }], { dry: true })
  assert.ok(!outcome.fake.ran('update-branch'))
  assert.ok(!outcome.fake.ran('pull --ff-only'))
  assert.equal(outcome.items[0].outcome, 'updated')
  assert.equal(JSON.parse(outcome.items[0].detail).dry, true)
  assert.equal(outcome.watched.length, 0)
})

test('an exception in one target marks it failed and the run continues', async () => {
  const outcome = await sync([{ pr: pr(1) }, { pr: pr(2) }], { replies: { 'pulls/1/update-branch': new Error('boom') } })
  assert.equal(outcome.items[0].outcome, 'failed')
  assert.equal(JSON.parse(outcome.items[0].detail).reason, 'boom')
  assert.equal(outcome.items[1].outcome, 'updated')
  assert.equal(outcome.store.lastRun('branch-sync').status, 'partial')
})

test('a PR still under an earlier run’s CI watch is excluded and untouched', async () => {
  const outcome = await sync([{ pr: pr(1) }, { pr: pr(2) }], { watching: new Set([`${REPO}#1`]) })
  assert.deepEqual(outcome.items.map((item) => item.pr_number), [2])
  assert.ok(!outcome.fake.ran('pulls/1/update-branch'))
  const gathered = JSON.parse(outcome.events[0].payload)
  assert.deepEqual(gathered.excluded, [{ ticketKey: 'PY-1', prNumber: 1, reason: 'ci watch in progress' }])
})

test('behind unknown is read once more, then failed', async () => {
  const unknown = pr(1, { baseCompare: { behind: null, known: false } })
  const outcome = await sync([{ pr: unknown }])
  assert.equal(outcome.boardReads(), 2)
  assert.equal(outcome.items[0].outcome, 'failed')
  assert.equal(JSON.parse(outcome.items[0].detail).reason, 'behind unknown')
})

test('behind unknown that resolves on the re-read is updated', async () => {
  const unknown = boardOf([{ pr: pr(1, { baseCompare: { behind: null, known: false } }) }])
  const known = boardOf([{ pr: pr(1) }])
  const outcome = await sync([], { boards: [unknown, known] })
  assert.equal(outcome.items[0].outcome, 'updated')
})

test('a stack child is re-read after its parent is updated', async () => {
  const before = boardOf([{ pr: pr(11) }, { pr: pr(12, { baseRefName: 'py-11', baseCompare: { behind: 0, known: true } }) }])
  const after = boardOf([{ pr: pr(11) }, { pr: pr(12, { baseRefName: 'py-11', baseCompare: { behind: 1, known: true } }) }])
  const outcome = await sync([], { boards: [before, after] })
  assert.deepEqual(outcome.items.map((item) => [item.pr_number, item.outcome]), [[11, 'updated'], [12, 'updated']])
  assert.equal(outcome.boardReads(), 2)
})

test('the summary is posted and recorded, then CI is watched for pushed PRs', async () => {
  const outcome = await sync([{ pr: pr(1) }, { pr: pr(2, { baseCompare: { behind: 0, known: true } }) }])
  assert.equal(outcome.notifier.posts.length, 1)
  assert.match(outcome.notifier.posts[0].text, /^\*Branch sync · \d\d:\d\d\* · 2 open PRs/)
  assert.deepEqual(outcome.store.summaryMessage(outcome.runId), { channel: 'D1', ts: '9.9' })
  assert.deepEqual(outcome.watched.map((watch) => [watch.target.prNumber, watch.outcome]), [[1, 'updated']])
  assert.equal(outcome.watched[0].itemId, outcome.items[0].id)
})

test('a summary that fell back to mac records notify_failed and the run is still ok', async () => {
  const outcome = await sync([{ pr: pr(1) }], { notifier: fakeNotifier({ via: 'mac', error: 'token_revoked' }) })
  const failed = outcome.events.find((event) => event.kind === 'notify_failed')
  assert.deepEqual(JSON.parse(failed.payload), { error: 'token_revoked' })
  assert.equal(outcome.store.summaryMessage(outcome.runId), null)
  assert.equal(outcome.store.lastRun('branch-sync').status, 'ok')
})

test('a run that throws before any target is failed with the error', async () => {
  const store = openStore(':memory:', { now })
  await assert.rejects(runBranchSync(
    { config: {}, store, notifier: fakeNotifier(), trigger: 'manual', watching: new Set() },
    { run: fakeRun().run, now, getBoard: async () => { throw new Error('github down') }, resolveConflict: async () => ({}), watchCi: async () => {} },
  ), /github down/)
  const run = store.lastRun('branch-sync')
  assert.equal(run.status, 'failed')
  assert.equal(run.error, 'github down')
})

test('the real resolveConflict is the default for a conflicting PR', async () => {
  const store = openStore(':memory:', { now })
  const fake = fakeRun()
  await runBranchSync(
    { config: { automations: { checkouts: {}, logsDir: '/tmp' } }, store, notifier: fakeNotifier(), trigger: 'manual' },
    { run: fake.run, now, getBoard: async () => boardOf([{ pr: conflicting() }]), watchCi: async () => {} },
  )
  const item = store.db.prepare('SELECT * FROM run_items').get()
  assert.equal(item.outcome, 'failed')
  assert.match(JSON.parse(item.detail).reason, /no job checkout configured for PerformYard\/PerformYard/)
})

test('the update phase ends after the summary and before the CI watch', async () => {
  const store = openStore(':memory:', { now })
  const order = []
  const notifier = { post: async () => { order.push('summary'); return { via: 'slack', channel: 'D1', ts: '1.1' } } }
  await runBranchSync(
    { config: {}, store, notifier, trigger: 'manual', onUpdatesDone: () => order.push('updates done') },
    { run: fakeRun().run, now, getBoard: async () => boardOf([{ pr: pr(1) }]), watchCi: async () => { order.push('watch') } },
  )
  assert.deepEqual(order, ['summary', 'updates done', 'watch'])
})

test('the update phase ends even when the run throws', async () => {
  const store = openStore(':memory:', { now })
  let ended = 0
  await assert.rejects(runBranchSync(
    { config: {}, store, notifier: fakeNotifier(), trigger: 'manual', onUpdatesDone: () => { ended++ } },
    { run: fakeRun().run, now, getBoard: async () => { throw new Error('github down') }, watchCi: async () => {} },
  ))
  assert.equal(ended, 1)
})

test('watched PRs are in the watching set until their watch ends', async () => {
  const store = openStore(':memory:', { now })
  const watching = new Set()
  let during = null
  await runBranchSync(
    { config: {}, store, notifier: fakeNotifier(), trigger: 'manual', watching },
    { run: fakeRun().run, now, getBoard: async () => boardOf([{ pr: pr(1) }]), watchCi: async () => { during = [...watching] } },
  )
  assert.deepEqual(during, [`${REPO}#1`])
  assert.deepEqual([...watching], [])
})

test('the watching set is cleared when the watch throws', async () => {
  const store = openStore(':memory:', { now })
  const watching = new Set()
  await assert.rejects(runBranchSync(
    { config: {}, store, notifier: fakeNotifier(), trigger: 'manual', watching },
    { run: fakeRun().run, now, getBoard: async () => boardOf([{ pr: pr(1) }]), watchCi: async () => { throw new Error('watch died') } },
  ))
  assert.deepEqual([...watching], [])
})

test('a slot that moved to another branch during the run is not pulled', async () => {
  const outcome = await sync([{ pr: pr(1), slotDir: '/Users/me/Work/PY-1' }], {
    replies: { 'branch --show-current': { stdout: 'py-other\n' } },
  })
  assert.ok(!outcome.fake.ran('pull --ff-only'))
  const behind = outcome.events.find((event) => event.kind === 'slot_left_behind')
  assert.deepEqual(JSON.parse(behind.payload), { slot: 'PY-1', error: 'slot is on py-other now' })
})

test('a slot that became dirty during the run is not pulled', async () => {
  let statusCalls = 0
  const store = openStore(':memory:', { now })
  const outcome = await sync([{ pr: pr(1), slotDir: '/Users/me/Work/PY-1' }], {
    store,
    replies: { 'status --porcelain': { get stdout() { statusCalls++; return statusCalls > 1 ? ' M a.ts\n' : '' } } },
  })
  assert.ok(!outcome.fake.ran('pull --ff-only'))
  assert.ok(outcome.events.some((event) => event.kind === 'slot_left_behind'))
})

test('an update-branch refused for a conflict goes to resolve', async () => {
  const outcome = await sync([{ pr: pr(1) }], {
    replies: { 'update-branch': { code: 1, stderr: 'gh: merge conflict between base and head (HTTP 422)' } },
  })
  assert.deepEqual(outcome.resolved.map((target) => target.prNumber), [1])
  assert.equal(outcome.items[0].outcome, 'conflict_resolved')
})

test('a PR whose branch a plan build is working on is excluded and untouched', async () => {
  const outcome = await sync([{ pr: pr(1) }, { pr: pr(2) }], { busyBranches: () => new Set([`${REPO}#py-1`]) })
  assert.deepEqual(outcome.items.map((item) => item.pr_number), [2])
  assert.ok(!outcome.fake.ran('pulls/1/update-branch'))
  assert.deepEqual(JSON.parse(outcome.events[0].payload).excluded, [{ ticketKey: 'PY-1', prNumber: 1, reason: 'build running' }])
})

test('the branch update gets three minutes before it counts as timed out', async () => {
  const outcome = await sync([{ pr: pr(1) }])
  const update = outcome.fake.calls.find((call) => call.args.join(' ').includes('pulls/1/update-branch'))
  assert.equal(update.timeout, 3 * 60_000)
})
