import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ensureJobCheckout, resetJobCheckout } from '../jobs/checkout.js'

function fakeRun({ exists = true, lockSha = 'lock1' } = {}) {
  const calls = []
  const run = async (cmd, args, options = {}) => {
    calls.push({ cmd, args, cwd: options.cwd })
    const line = [cmd, ...args].join(' ')
    if (line.includes('rev-parse --git-dir')) return { code: exists ? 0 : 128, stdout: '', stderr: '' }
    if (line.includes('hash-object')) return { code: 0, stdout: `${lockSha}\n`, stderr: '' }
    return { code: 0, stdout: '', stderr: '' }
  }
  const lines = () => calls.map((call) => [call.cmd, ...call.args].join(' '))
  return { run, calls, lines }
}

const shaFile = (dir) => join(dir, 'node_modules', '.wd-lock-sha')

function writeSha(dir, sha) {
  mkdirSync(join(dir, 'node_modules'), { recursive: true })
  writeFileSync(shaFile(dir), `${sha}\n`)
}

function withDir(callback) {
  const dir = mkdtempSync(join(tmpdir(), 'job-checkout-'))
  return Promise.resolve(callback(dir)).finally(() => rmSync(dir, { recursive: true, force: true }))
}

const configFor = (dir) => ({
  automations: {
    checkouts: {
      'PerformYard/PerformYard': { kind: 'worktree', base: '/Users/me/Work/PerformYard', dir },
      'PerformYard/Logan': { kind: 'clone', dir },
    },
  },
})

test('creates the PY worktree off the base clone', () => withDir(async (dir) => {
  const fake = fakeRun({ exists: false })
  const result = await ensureJobCheckout('PerformYard/PerformYard', configFor(dir), { run: fake.run })
  assert.equal(result, dir)
  assert.ok(fake.lines().includes(`git -C /Users/me/Work/PerformYard worktree add ${dir} --detach`))
}))

test('clones Logan', () => withDir(async (dir) => {
  const fake = fakeRun({ exists: false })
  await ensureJobCheckout('PerformYard/Logan', configFor(dir), { run: fake.run })
  assert.ok(fake.lines().includes(`git clone https://github.com/PerformYard/Logan.git ${dir}`))
}))

test('an existing checkout is not created again', () => withDir(async (dir) => {
  const fake = fakeRun({ exists: true })
  await ensureJobCheckout('PerformYard/Logan', configFor(dir), { run: fake.run })
  assert.ok(!fake.lines().some((line) => line.includes('clone') || line.includes('worktree add')))
}))

test('a failed create throws with git’s message', () => withDir(async (dir) => {
  const run = async (cmd, args) => {
    if (args.includes('--git-dir')) return { code: 128, stdout: '', stderr: '' }
    return { code: 128, stdout: '', stderr: 'fatal: not a git repository' }
  }
  await assert.rejects(ensureJobCheckout('PerformYard/PerformYard', configFor(dir), { run }), /not a git repository/)
}))

test('a repo with no job checkout configured throws', async () => {
  await assert.rejects(ensureJobCheckout('Other/Repo', configFor('/x'), { run: fakeRun().run }), /no job checkout configured for Other\/Repo/)
})

test('runs npm ci and records the lock sha when it changed', () => withDir(async (dir) => {
  writeSha(dir, 'old')
  const fake = fakeRun({ lockSha: 'lock2' })
  await ensureJobCheckout('PerformYard/Logan', configFor(dir), { run: fake.run })
  const install = fake.calls.find((call) => call.cmd === 'npm')
  assert.deepEqual(install.args, ['ci'])
  assert.equal(install.cwd, dir)
  assert.equal(readFileSync(shaFile(dir), 'utf8').trim(), 'lock2')
}))

test('skips npm ci when the lock sha is unchanged', () => withDir(async (dir) => {
  writeSha(dir, 'lock1')
  const fake = fakeRun({ lockSha: 'lock1' })
  await ensureJobCheckout('PerformYard/Logan', configFor(dir), { run: fake.run })
  assert.ok(!fake.calls.some((call) => call.cmd === 'npm'))
}))

test('a failed npm ci throws and leaves the old sha', () => withDir(async (dir) => {
  writeSha(dir, 'old')
  const run = async (cmd, args) => {
    if (cmd === 'npm') return { code: 1, stdout: '', stderr: 'npm ERR! network' }
    if (args.includes('hash-object')) return { code: 0, stdout: 'new\n', stderr: '' }
    return { code: 0, stdout: '', stderr: '' }
  }
  await assert.rejects(ensureJobCheckout('PerformYard/Logan', configFor(dir), { run }), /npm ERR! network/)
  assert.equal(readFileSync(shaFile(dir), 'utf8').trim(), 'old')
}))

test('reset aborts the merge, then resets and cleans, ignoring a failed abort', async () => {
  const calls = []
  const run = async (cmd, args, options) => {
    calls.push({ line: [cmd, ...args].join(' '), cwd: options?.cwd })
    return { code: args.includes('--abort') ? 128 : 0, stdout: '', stderr: '' }
  }
  await resetJobCheckout('/auto/PY', { run })
  assert.deepEqual(calls.map((call) => call.line), ['git merge --abort', 'git reset --hard', 'git clean -fd'])
  assert.ok(calls.every((call) => call.cwd === '/auto/PY'))
})

test('a failed reset throws', async () => {
  const run = async (cmd, args) => ({ code: args.includes('reset') ? 1 : 0, stdout: '', stderr: 'index.lock exists' })
  await assert.rejects(resetJobCheckout('/auto/PY', { run }), /index.lock exists/)
})
