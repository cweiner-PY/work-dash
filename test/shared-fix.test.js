import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixPrompt, runFix } from '../jobs/shared/fix.js'

test('fixPrompt names the fix and branch and asks for the result line', () => {
  const prompt = fixPrompt({ what: 'raised finding 3', branch: 'PY-1-x', file: 'a.js', details: 'Missing check.' })
  assert.ok(prompt.startsWith('Fix raised finding 3 on branch PY-1-x (a.js): Missing check.'))
  assert.ok(prompt.endsWith('WD_RESULT {"ok":false,"error":"<one line>"} if you couldn\'t fix it.'))
})

function recorder(outcome) {
  const calls = []
  return {
    calls,
    io: {
      git: async (dir, args) => { calls.push(['git', dir, args]) },
      spawn: async (prompt, extra) => { calls.push(['spawn', prompt, extra]); return outcome },
    },
  }
}

const job = { checkout: '/co', branch: 'PY-1-x', prompt: 'do it', resume: 'session-1' }

test('runFix switches to the branch, brings it up to date, resumes the session and returns the commit', async () => {
  const { calls, io } = recorder({ result: { ok: true, commit: 'abc' } })
  assert.deepEqual(await runFix(job, io), { ok: true, commit: 'abc' })
  assert.deepEqual(calls, [
    ['git', '/co', ['fetch', 'origin', 'PY-1-x']],
    ['git', '/co', ['switch', 'PY-1-x']],
    ['git', '/co', ['merge', '--ff-only', 'origin/PY-1-x']],
    ['spawn', 'do it', { resume: 'session-1' }],
  ])
})

test('runFix stops before the fix when the branch cannot fast-forward', async () => {
  const { calls, io } = recorder({ result: { ok: true, commit: 'abc' } })
  const git = io.git
  io.git = async (dir, args) => { if (args.includes('--ff-only')) throw new Error('git merge failed: Not possible to fast-forward'); return git(dir, args) }
  assert.deepEqual(await runFix(job, io), { ok: false, error: 'git merge failed: Not possible to fast-forward' })
  assert.ok(!calls.some(([kind]) => kind === 'spawn'))
})

test('runFix reports the reason a fix did not finish', async () => {
  assert.deepEqual(await runFix(job, recorder({}).io), { ok: false, error: 'no result' })
  assert.deepEqual(await runFix(job, recorder({ error: 'timed out' }).io), { ok: false, error: 'timed out' })
  assert.deepEqual(await runFix(job, recorder({ result: { ok: false, error: 'tests fail' } }).io), { ok: false, error: 'tests fail' })
})

test('runFix returns a failed branch switch without running the fix', async () => {
  const { calls, io } = recorder({ result: { ok: true, commit: 'abc' } })
  io.git = async () => { throw new Error('git switch failed: x') }
  assert.deepEqual(await runFix(job, io), { ok: false, error: 'git switch failed: x' })
  assert.deepEqual(calls, [])
})
