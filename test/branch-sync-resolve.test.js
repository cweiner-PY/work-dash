import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveConflict } from '../jobs/branch-sync/resolve.js'
import { withCheckoutLock } from '../jobs/checkout.js'
import { openStore } from '../store/db.js'

const REPO = 'PerformYard/PerformYard'
const target = { repo: REPO, ticketKey: 'PY-1', prNumber: 7701, head: 'py-1', headSha: 'sha1', base: 'master' }

function fakeRun(replies = {}) {
  const calls = []
  const run = async (cmd, args, options = {}) => {
    const line = [cmd, ...args].join(' ')
    calls.push({ line, cwd: options.cwd, timeout: options.timeout })
    for (const [pattern, reply] of Object.entries(replies)) {
      if (line.includes(pattern)) return { code: 0, stdout: '', stderr: '', ...reply }
    }
    if (line.includes('--verify MERGE_HEAD')) return { code: 1, stdout: '', stderr: '' }
    if (line.includes('rev-parse origin/py-1')) return { code: 0, stdout: 'sha1\n', stderr: '' }
    if (line.includes('rev-parse origin/master')) return { code: 0, stdout: 'base9\n', stderr: '' }
    if (line.includes('rev-parse HEAD')) return { code: 0, stdout: 'new1\n', stderr: '' }
    if (line.includes('hash-object')) return { code: 0, stdout: 'lock\n', stderr: '' }
    return { code: 0, stdout: '', stderr: '' }
  }
  const index = (pattern) => calls.findIndex((call) => call.line.includes(pattern))
  const lastIndex = (pattern) => calls.findLastIndex((call) => call.line.includes(pattern))
  return { run, calls, index, lastIndex }
}

const conflicted = {
  'merge origin/master': { code: 1, stdout: 'CONFLICT (content): Merge conflict in apps/web/src/Reviews.tsx\n' },
  'diff --name-only --diff-filter=U': { stdout: 'apps/web/src/Reviews.tsx\n' },
}

async function resolve({ replies = {}, skill = async () => ({ code: 0, result: null }), dry = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'resolve-'))
  const store = openStore(':memory:', { now: () => new Date('2026-12-17T16:00:00.000Z') })
  const runId = store.startRun({ automation: 'branch-sync', trigger: 'manual' })
  const itemId = store.addItem(runId, { repo: REPO, branch: 'py-1', headBefore: 'sha1', outcome: 'failed' })
  const config = {
    automations: {
      logsDir: join(root, 'logs'),
      checkouts: { [REPO]: { kind: 'worktree', base: '/Users/me/Work/PerformYard', dir: join(root, 'PY') } },
    },
  }
  const fake = fakeRun(replies)
  const skillCalls = []
  const runSkill = async (options) => {
    skillCalls.push(options)
    return skill(options)
  }
  try {
    const result = await resolveConflict(target, { config, store, runId, itemId, run: fake.run, runSkill, dry })
    const events = store.db.prepare('SELECT kind, payload FROM events ORDER BY id').all()
      .map((event) => ({ kind: event.kind, payload: JSON.parse(event.payload) }))
    const decisions = store.db.prepare('SELECT * FROM decisions').all()
    const artifacts = store.db.prepare('SELECT * FROM artifacts').all()
    return { result, fake, skillCalls, events, decisions, artifacts, root, dir: join(root, 'PY') }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

const pushLine = 'git push origin HEAD:refs/heads/py-1'

test('a leftover MERGE_HEAD is reset before checkout', async () => {
  const { fake } = await resolve()
  const checkout = fake.index('checkout --detach origin/py-1')
  assert.ok(fake.index('git merge --abort') < checkout)
  assert.ok(fake.index('git reset --hard') < checkout)
  assert.ok(fake.index('git clean -fd') < checkout)
  assert.ok(fake.index('git fetch origin') < checkout)
  assert.ok(fake.index('git reset --hard') < fake.index('hash-object'))
  assert.equal(fake.calls[fake.index('git fetch origin')].timeout, 5 * 60_000)
})

test('a clean local merge pushes without spawning Claude', async () => {
  const { result, fake, skillCalls } = await resolve()
  assert.equal(skillCalls.length, 0)
  assert.ok(fake.index(pushLine) > fake.index('merge origin/master'))
  assert.deepEqual(result, { outcome: 'updated', headAfter: 'new1', baseHead: 'base9' })
})

test('a resolved conflict pushes HEAD to the head ref, never --force', async () => {
  const { result, fake, skillCalls, events, artifacts, root } = await resolve({
    replies: conflicted,
    skill: async () => ({
      code: 0,
      result: { outcome: 'conflict_resolved', files: [{ path: 'apps/web/src/Reviews.tsx', how: 'kept both' }], verified: 'build+typecheck' },
    }),
  })
  assert.equal(skillCalls[0].prompt, '/resolve-conflicts origin/master --unattended')
  assert.equal(skillCalls[0].timeoutMs, 30 * 60_000)
  assert.equal(skillCalls[0].logPath, join(root, 'logs', '1', '7701.jsonl'))
  assert.ok(fake.calls.some((call) => call.line === pushLine))
  assert.ok(!fake.calls.some((call) => /--force|-f\b|\+HEAD/.test(call.line) && call.line.includes('push')))
  assert.deepEqual(result, {
    outcome: 'conflict_resolved', headAfter: 'new1', baseHead: 'base9', verified: 'build+typecheck',
    files: [{ file: 'apps/web/src/Reviews.tsx', how: 'kept both' }],
  })
  assert.deepEqual(events.map((event) => event.kind), ['merge_conflict', 'conflict_resolved', 'pushed'])
  assert.deepEqual(events[0].payload, { files: ['apps/web/src/Reviews.tsx'] })
  assert.deepEqual(events[2].payload, { sha: 'new1' })
  assert.equal(artifacts[0].kind, 'transcript')
})

test('build_fixed and base_broken are recorded', async () => {
  const { result, events } = await resolve({
    replies: conflicted,
    skill: async () => ({ code: 0, result: { outcome: 'conflict_resolved', files: [], build_fixed: true, base_broken: 'typecheck' } }),
  })
  assert.equal(result.buildFixed, true)
  assert.equal(result.baseBroken, 'typecheck')
  assert.ok(events.some((event) => event.kind === 'build_fixed'))
  assert.deepEqual(events.find((event) => event.kind === 'base_broken').payload, { check: 'typecheck' })
})

test('a rejected push is failed with remote moved', async () => {
  const { result, events } = await resolve({
    replies: { 'git push': { code: 1, stderr: ' ! [rejected]        HEAD -> py-1 (fetch first)\n' } },
  })
  assert.deepEqual(result, { outcome: 'failed', reason: 'remote moved', baseHead: 'base9' })
  assert.ok(events.some((event) => event.kind === 'push_rejected'))
})

test('needs_you from the skill pushes nothing and writes an info decision', async () => {
  const { result, fake, decisions, events } = await resolve({
    replies: conflicted,
    skill: async () => ({ code: 0, result: { outcome: 'needs_you', reason: 'migration prefix collision' } }),
  })
  assert.ok(!fake.calls.some((call) => call.line.includes('git push')))
  assert.deepEqual(result, { outcome: 'needs_you', reason: 'migration prefix collision', baseHead: 'base9' })
  assert.equal(decisions.length, 1)
  assert.equal(decisions[0].status, 'info')
  assert.equal(decisions[0].subject, 'conflict-needs-you')
  assert.equal(decisions[0].question, 'migration prefix collision')
  assert.ok(events.some((event) => event.kind === 'merge_aborted'))
})

test('a timed-out skill is needs_you with timed out', async () => {
  const { result, decisions } = await resolve({ replies: conflicted, skill: async () => ({ code: null, result: null, error: 'timed out' }) })
  assert.deepEqual(result, { outcome: 'needs_you', reason: 'timed out', baseHead: 'base9' })
  assert.equal(decisions.length, 1)
})

test('claude missing from PATH is failed with that reason', async () => {
  const { result } = await resolve({ replies: conflicted, skill: async () => ({ code: null, result: null, error: 'claude not found on PATH' }) })
  assert.deepEqual(result, { outcome: 'failed', reason: 'claude not found on PATH', baseHead: 'base9' })
})

test('null result is failed', async () => {
  const { result, fake } = await resolve({ replies: conflicted, skill: async () => ({ code: 0, result: null }) })
  assert.equal(result.outcome, 'failed')
  assert.equal(result.reason, 'no result from resolve-conflicts')
  assert.ok(!fake.calls.some((call) => call.line.includes('git push')))
})

test('the checkout is reset even when the skill throws', async () => {
  const root = mkdtempSync(join(tmpdir(), 'resolve-'))
  const fake = fakeRun(conflicted)
  const store = openStore(':memory:')
  const runId = store.startRun({ automation: 'branch-sync', trigger: 'manual' })
  const config = { automations: { logsDir: join(root, 'logs'), checkouts: { [REPO]: { kind: 'clone', dir: join(root, 'PY') } } } }
  try {
    await assert.rejects(resolveConflict(target, {
      config, store, runId, itemId: null, run: fake.run, runSkill: async () => { throw new Error('spawn blew up') },
    }), /spawn blew up/)
    assert.ok(fake.lastIndex('git reset --hard') > fake.index('merge origin/master'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('dry run spawns nothing and pushes nothing', async () => {
  const { result, fake, skillCalls, events } = await resolve({ replies: conflicted, dry: true })
  assert.equal(skillCalls.length, 0)
  assert.ok(!fake.calls.some((call) => call.line.includes('git push')))
  assert.equal(result.dry, true)
  assert.ok(events.some((event) => event.kind === 'would_run'))
})

const resolvedSkill = async () => ({ code: 0, result: { outcome: 'conflict_resolved', files: [{ path: 'a.ts', how: 'kept both' }] } })

test('a success report with the merge still open is failed, not pushed', async () => {
  const { result, fake } = await resolve({ replies: { ...conflicted, '--verify MERGE_HEAD': { code: 0, stdout: 'abc\n' } }, skill: resolvedSkill })
  assert.equal(result.outcome, 'failed')
  assert.match(result.reason, /merge left unfinished/)
  assert.ok(!fake.calls.some((call) => call.line.includes('git push')))
})

test('a success report with no new commit is failed, not pushed', async () => {
  const { result, fake } = await resolve({ replies: { ...conflicted, 'rev-parse HEAD': { stdout: 'sha1\n' } }, skill: resolvedSkill })
  assert.equal(result.outcome, 'failed')
  assert.match(result.reason, /no merge commit/)
  assert.ok(!fake.calls.some((call) => call.line.includes('git push')))
})

test('a commit missing either side is failed, not pushed', async () => {
  const { result, fake } = await resolve({
    replies: { ...conflicted, 'merge-base --is-ancestor origin/master HEAD': { code: 1 } }, skill: resolvedSkill,
  })
  assert.equal(result.outcome, 'failed')
  assert.match(result.reason, /missing origin\/master/)
  assert.ok(!fake.calls.some((call) => call.line.includes('git push')))
})

test('a resolve holds the job checkout until it is done', async () => {
  const root = mkdtempSync(join(tmpdir(), 'resolve-lock-'))
  const dir = join(root, 'PY')
  const store = openStore(':memory:')
  const runId = store.startRun({ automation: 'branch-sync', trigger: 'manual' })
  const config = { automations: { logsDir: join(root, 'logs'), checkouts: { [REPO]: { kind: 'clone', dir } } } }
  let release
  let entered
  const inSkill = new Promise((done) => { entered = done })
  const order = []
  const runSkill = async () => {
    entered()
    await new Promise((done) => { release = done })
    order.push('resolve done')
    return resolvedSkill()
  }
  try {
    const running = resolveConflict(target, { config, store, runId, run: fakeRun(conflicted).run, runSkill })
    await inSkill
    const next = withCheckoutLock(dir, async () => { order.push('next holder') })
    await new Promise((done) => setImmediate(done))
    assert.deepEqual(order, [])
    release()
    await Promise.all([running, next])
    assert.deepEqual(order, ['resolve done', 'next holder'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
