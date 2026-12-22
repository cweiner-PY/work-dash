import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { watchCi } from '../jobs/branch-sync/ci-watch.js'
import { openStore } from '../store/db.js'

const REPO = 'PerformYard/PerformYard'
const target = { repo: REPO, ticketKey: 'PY-1', prNumber: 7701, head: 'py-1', headSha: 'sha1', base: 'master' }

const check = (name, bucket, extra = {}) => ({ name, state: bucket.toUpperCase(), bucket, link: `https://ci/${name}`, workflow: 'CI', ...extra })

const RUN_STATE = {
  pass: ['completed', 'success'], fail: ['completed', 'failure'], pending: ['in_progress', ''],
  skipping: ['completed', 'skipped'], cancel: ['completed', 'cancelled'],
}
const checkRunLine = (entry) => [entry.name, ...RUN_STATE[entry.bucket], entry.link].join('\t')

function fakeRun(pollReplies, extra = {}) {
  const calls = []
  let poll = 0
  const run = async (cmd, args, options = {}) => {
    const line = [cmd, ...args].join(' ')
    calls.push({ line, cwd: options.cwd })
    if (line.startsWith(`gh api repos/${REPO}/pulls/7701 `)) return { code: 0, stdout: 'sha9\n', stderr: '' }
    if (line.startsWith(`gh api repos/${REPO}/commits/sha9/check-runs`)) {
      const checks = pollReplies[Math.min(poll, pollReplies.length - 1)]
      poll++
      return { code: 0, stdout: checks.filter((entry) => !entry.status).map(checkRunLine).join('\n'), stderr: '' }
    }
    if (line.startsWith(`gh api repos/${REPO}/commits/sha9/status`)) {
      const checks = pollReplies[Math.min(poll - 1, pollReplies.length - 1)]
      return { code: 0, stdout: checks.filter((entry) => entry.status).map((entry) => [entry.name, entry.status, entry.link].join('\t')).join('\n'), stderr: '' }
    }
    for (const [pattern, reply] of Object.entries(extra)) {
      if (line.includes(pattern)) return { code: 0, stdout: '', stderr: '', ...reply }
    }
    if (line.includes('rev-parse --short HEAD')) return { code: 0, stdout: 'f1x0001\n', stderr: '' }
    if (line.includes('rev-parse HEAD')) return { code: 0, stdout: 'fix2\n', stderr: '' }
    if (line.includes('rev-parse origin/py-1')) return { code: 0, stdout: 'sha1\n', stderr: '' }
    if (line.includes('hash-object')) return { code: 0, stdout: 'lock\n', stderr: '' }
    return { code: 0, stdout: '', stderr: '' }
  }
  return { run, calls, polls: () => poll }
}

function fakeNotifier() {
  const posts = []
  return { posts, post: async (message) => { posts.push(message); return { via: 'slack', channel: 'D1', ts: `2.${posts.length}` } }, update: async () => ({ ok: true }) }
}

async function watch(pollReplies, { outcome = 'updated', files, skill, extra, humanGateChecks, rollups } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'ci-watch-'))
  let clock = Date.parse('2026-12-17T16:00:00.000Z')
  const now = () => new Date(clock)
  const sleep = async (ms) => { clock += ms }
  const store = openStore(':memory:', { now })
  const runId = store.startRun({ automation: 'branch-sync', trigger: 'manual' })
  store.addSlackMessage({ runId, channel: 'D1', ts: '1.0', kind: 'run-summary' })
  const itemId = store.addItem(runId, { repo: REPO, branch: 'py-1', headBefore: 'sha1', outcome })
  const config = { humanGateChecks, automations: { logsDir: join(root, 'logs'), checkouts: { [REPO]: { kind: 'clone', dir: join(root, 'PY'), rollups } } } }
  const fake = fakeRun(pollReplies, extra)
  const notifier = fakeNotifier()
  const skillCalls = []
  const runSkill = async (options) => {
    skillCalls.push(options)
    return skill ? skill(options) : { code: 0, result: { outcome: 'not_ours', check: 'x', reason: 'unused' } }
  }
  try {
    await watchCi([{ target, itemId, outcome, files }], { store, notifier, runId, run: fake.run, runSkill, now, sleep, config })
    const events = store.db.prepare('SELECT kind, payload FROM events ORDER BY id').all()
      .map((event) => ({ kind: event.kind, payload: JSON.parse(event.payload) }))
    const replies = store.db.prepare("SELECT * FROM slack_messages WHERE kind = 'ci-update'").all()
    return { fake, notifier, skillCalls, events, replies, elapsedMinutes: (clock - Date.parse('2026-12-17T16:00:00.000Z')) / 60_000 }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

const kinds = (events) => events.map((event) => event.kind)

test('all green posts ✅ once', async () => {
  const { notifier, events, replies, fake } = await watch([
    [check('test-web', 'pending'), check('lint', 'pass')],
    [check('test-web', 'pass'), check('lint', 'pass')],
  ])
  assert.deepEqual(notifier.posts, [{ text: '✅ #7701 CI passed', threadTs: '1.0' }])
  assert.deepEqual(kinds(events), ['ci_watch_started', 'ci_passed'])
  assert.equal(replies.length, 1)
  assert.equal(replies[0].thread_ts, '1.0')
  assert.ok(fake.calls.some((call) => call.line.startsWith(`gh api repos/${REPO}/commits/sha9/check-runs --paginate`)))
  assert.ok(!fake.calls.some((call) => call.line.startsWith('gh pr checks')))
})

test('the first poll waits two minutes for checks to register', async () => {
  const { fake, elapsedMinutes } = await watch([[check('lint', 'pass')]])
  assert.equal(fake.polls(), 1)
  assert.equal(elapsedMinutes, 2)
})

test('failure on a clean update is reported, Claude never spawned', async () => {
  const { notifier, skillCalls, events } = await watch([[check('lint', 'fail')]])
  assert.equal(skillCalls.length, 0)
  assert.equal(notifier.posts[0].text, '⚠️ #7701 `lint` failed · not from this update, reported only')
  assert.deepEqual(kinds(events), ['ci_watch_started', 'ci_failed', 'ci_reported'])
  assert.deepEqual(events[1].payload, { check: 'lint', link: 'https://ci/lint' })
})

test('failure on a resolved conflict spawns ci-fix with the resolved files', async () => {
  const { skillCalls } = await watch([[check('test-web', 'fail')]], {
    outcome: 'conflict_resolved', files: [{ file: 'apps/web/src/Reviews.tsx', how: 'kept both' }],
  })
  assert.equal(skillCalls.length, 1)
  assert.match(skillCalls[0].prompt, /^\/ci-fix --unattended 7701 --only-files apps\/web\/src\/Reviews\.tsx/)
  assert.match(skillCalls[0].prompt, /test-web/)
  assert.match(skillCalls[0].prompt, /https:\/\/ci\/test-web/)
  assert.equal(skillCalls[0].timeoutMs, 20 * 60_000)
  assert.ok(!/push/.test(skillCalls[0].allowedTools.join(',')))
})

test('a fix is pushed and the new head is watched', async () => {
  const { notifier, fake, events } = await watch([
    [check('test-web', 'fail')],
    [check('test-web', 'pending')],
    [check('test-web', 'pass')],
  ], {
    outcome: 'conflict_resolved', files: [{ file: 'apps/web/src/Reviews.tsx', how: 'kept both' }],
    skill: async () => ({ code: 0, result: { outcome: 'fixed', commit: 'f1x0001', check: 'test-web' } }),
  })
  assert.ok(fake.calls.some((call) => call.line === 'git push origin HEAD:refs/heads/py-1'))
  const checkout = fake.calls.findIndex((call) => call.line.includes('checkout --detach origin/py-1'))
  assert.ok(checkout >= 0 && checkout < fake.calls.findIndex((call) => call.line.includes('git push')))
  assert.deepEqual(notifier.posts.map((post) => post.text), [
    '🔧 #7701 `test-web` failed in Reviews.tsx (from the conflict) · fixed in f1x0001, re-running',
    '✅ #7701 CI passed',
  ])
  assert.deepEqual(kinds(events), ['ci_watch_started', 'ci_failed', 'pushed', 'ci_fixed', 'ci_passed'])
})

test('second failure after a fix is reported, no second attempt', async () => {
  const { notifier, skillCalls } = await watch([
    [check('test-web', 'fail')],
    [check('test-web', 'fail')],
  ], {
    outcome: 'conflict_resolved', files: [{ file: 'a.ts', how: 'x' }],
    skill: async () => ({ code: 0, result: { outcome: 'fixed', commit: 'f1x0001', check: 'test-web' } }),
  })
  assert.equal(skillCalls.length, 1)
  assert.equal(notifier.posts.at(-1).text, '⚠️ #7701 `test-web` failed · still failing after the fix, reported only')
})

test('ci-fix saying not ours is reported with its reason and nothing is pushed', async () => {
  const { notifier, fake } = await watch([[check('lint', 'fail')]], {
    outcome: 'conflict_resolved', files: [{ file: 'a.ts', how: 'x' }],
    skill: async () => ({ code: 0, result: { outcome: 'not_ours', check: 'lint', reason: 'fails on master too' } }),
  })
  assert.ok(!fake.calls.some((call) => call.line.includes('git push')))
  assert.equal(notifier.posts[0].text, '⚠️ #7701 `lint` failed · fails on master too, reported only')
})

test('a fix whose push is rejected is reported as remote moved', async () => {
  const { notifier } = await watch([[check('test-web', 'fail')]], {
    outcome: 'conflict_resolved', files: [{ file: 'a.ts', how: 'x' }],
    skill: async () => ({ code: 0, result: { outcome: 'fixed', commit: 'f1x0001', check: 'test-web' } }),
    extra: { 'git push': { code: 1, stderr: '! [rejected] (fetch first)' } },
  })
  assert.equal(notifier.posts[0].text, '⚠️ #7701 `test-web` failed · remote moved before the fix was pushed, reported only')
})

test('a ci-fix that throws is reported and the job checkout is still reset', async () => {
  const { fake, notifier } = await watch([[check('test-web', 'fail')]], {
    outcome: 'conflict_resolved', files: [{ file: 'a.ts', how: 'x' }],
    skill: async () => { throw new Error('spawn blew up') },
  })
  assert.equal(notifier.posts[0].text, '⚠️ #7701 `test-web` failed · ci-fix failed: spawn blew up, reported only')
  const checkout = fake.calls.findIndex((call) => call.line.includes('checkout --detach origin/py-1'))
  assert.ok(fake.calls.findLastIndex((call) => call.line === 'git reset --hard') > checkout)
})

test('60 minutes pending is ci_timeout', async () => {
  const { notifier, events, elapsedMinutes } = await watch([[check('test-web', 'pending')]])
  assert.deepEqual(notifier.posts.map((post) => post.text), ['⏱️ #7701 CI still running after 60 minutes · stopped watching'])
  assert.equal(kinds(events).at(-1), 'ci_timeout')
  assert.equal(elapsedMinutes, 60)
})

test('the deploy notification is never waited on', async () => {
  const { notifier } = await watch([[
    check('Test Status', 'pass'), check('Python Test Status', 'pass'), check('Notify Deployment Ready', 'pending'), check('lint', 'pass'),
  ]])
  assert.equal(notifier.posts[0].text, '✅ #7701 CI passed')
})

test('no checks is ci_none with no Slack post', async () => {
  const { notifier, events } = await watch([[]])
  assert.equal(notifier.posts.length, 0)
  assert.deepEqual(kinds(events), ['ci_watch_started', 'ci_none'])
})

test('several PRs are watched side by side', async () => {
  let clock = 0
  const store = openStore(':memory:', { now: () => new Date(clock) })
  const runId = store.startRun({ automation: 'branch-sync', trigger: 'manual' })
  const replies = { 1: [[check('lint', 'pass')]], 2: [[check('lint', 'fail')]] }
  const run = async (cmd, args) => {
    const [, number] = /pulls\/(\d+)$/.exec(args[1]) ?? []
    if (number) return { code: 0, stdout: `head${number}\n`, stderr: '' }
    const [, headNumber] = /commits\/head(\d+)\/check-runs/.exec(args[1]) ?? []
    if (headNumber) return { code: 0, stdout: replies[headNumber][0].map(checkRunLine).join('\n'), stderr: '' }
    return { code: 0, stdout: '', stderr: '' }
  }
  const notifier = fakeNotifier()
  await watchCi([
    { target: { ...target, prNumber: 1 }, itemId: null, outcome: 'updated' },
    { target: { ...target, prNumber: 2 }, itemId: null, outcome: 'updated' },
  ], { store, notifier, runId, run, now: () => new Date(clock), sleep: async (ms) => { clock += ms }, config: {} })
  assert.deepEqual(notifier.posts.map((post) => post.text).sort(), ['✅ #1 CI passed', '⚠️ #2 `lint` failed · not from this update, reported only'].sort())
  assert.equal(notifier.posts[0].threadTs, undefined)
})

test('a failing human-gate check is ignored and the rest of CI decides', async () => {
  const { notifier, events, skillCalls } = await watch([
    [check('QA Code Review', 'fail'), check('test-web', 'pending')],
    [check('QA Code Review', 'fail'), check('test-web', 'pass')],
  ], { outcome: 'conflict_resolved', files: [{ file: 'a.ts' }], humanGateChecks: ['QA Code Review'] })
  assert.deepEqual(notifier.posts, [{ text: '✅ #7701 CI passed', threadTs: '1.0' }])
  assert.deepEqual(kinds(events), ['ci_watch_started', 'ci_passed'])
  assert.equal(skillCalls.length, 0)
})

test('a first poll showing only a human gate keeps watching', async () => {
  const { notifier, events } = await watch([
    [check('QA Code Review', 'fail')],
    [check('QA Code Review', 'fail'), check('test-web', 'pass')],
  ], { humanGateChecks: ['QA Code Review'] })
  assert.deepEqual(notifier.posts.map((post) => post.text), ['✅ #7701 CI passed'])
  assert.deepEqual(kinds(events), ['ci_watch_started', 'ci_passed'])
})

test('a repo’s rollups must report before CI passes', async () => {
  const { notifier, fake } = await watch([
    [check('detect-js-changes', 'pass')],
    [check('detect-js-changes', 'pass'), check('unit-tests', 'pending')],
    [check('detect-js-changes', 'pass'), check('unit-tests', 'pass'), check('Test Status', 'pass')],
  ], { rollups: ['Test Status'] })
  assert.equal(fake.polls(), 3)
  assert.deepEqual(notifier.posts.map((post) => post.text), ['✅ #7701 CI passed'])
})

test('a failing rollup with no failing job is reported under the rollup', async () => {
  const { notifier } = await watch([
    [check('detect-js-changes', 'pass'), check('Test Status', 'fail')],
  ], { rollups: ['Test Status'] })
  assert.deepEqual(notifier.posts.map((post) => post.text), ['⚠️ #7701 `Test Status` failed · not from this update, reported only'])
})

test('a fixed report with no new commit is not pushed', async () => {
  const { notifier, fake } = await watch([[check('test-web', 'fail')]], {
    outcome: 'conflict_resolved', files: [{ file: 'a.ts' }],
    extra: { 'rev-parse HEAD': { stdout: 'sha1\n' } },
    skill: async () => ({ code: 0, result: { outcome: 'fixed', commit: 'f1x0001', check: 'test-web' } }),
  })
  assert.ok(!fake.calls.some((call) => call.line.includes('git push')))
  assert.match(notifier.posts[0].text, /ci-fix reported a fix but made no commit/)
})

test('two ci-fixes in one checkout run one at a time', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ci-lock-'))
  let clock = Date.parse('2026-12-17T16:00:00.000Z')
  const now = () => new Date(clock)
  const store = openStore(':memory:', { now })
  const runId = store.startRun({ automation: 'branch-sync', trigger: 'manual' })
  const config = { automations: { logsDir: join(root, 'logs'), checkouts: { [REPO]: { kind: 'clone', dir: join(root, 'PY') } } } }
  const fake = fakeRun([[check('test-web', 'fail')]])
  let inFlight = 0
  let most = 0
  const runSkill = async () => {
    inFlight++
    most = Math.max(most, inFlight)
    await new Promise((done) => setTimeout(done, 5))
    inFlight--
    return { code: 0, result: { outcome: 'not_ours', check: 'test-web', reason: 'flaky' } }
  }
  const second = { ...target, prNumber: 7702, head: 'py-2' }
  try {
    await watchCi([
      { target, itemId: null, outcome: 'conflict_resolved', files: [{ file: 'a.ts' }] },
      { target: second, itemId: null, outcome: 'conflict_resolved', files: [{ file: 'b.ts' }] },
    ], { store, notifier: fakeNotifier(), runId, run: fake.run, runSkill, now, sleep: async (ms) => { clock += ms }, config })
    assert.equal(most, 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a failing commit status counts as a failed check, like a failing check run', async () => {
  const { notifier } = await watch([[check('lint', 'pass'), { name: 'ci/legacy', status: 'failure', link: 'https://ci/legacy', bucket: 'fail' }]])
  assert.match(notifier.posts[0].text, /ci\/legacy/)
})
