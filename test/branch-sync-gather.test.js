import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkInUse, gatherTargets } from '../jobs/branch-sync/gather.js'

const REPO = 'PerformYard/PerformYard'

function pr(number, overrides = {}) {
  return {
    number, headRefName: `py-${number}`, headSha: `sha${number}`, baseRefName: 'master',
    isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'BLOCKED',
    baseCompare: { behind: 3, known: true }, ...overrides,
  }
}

function item(key, prs, { statusCategory = 'In Progress', slotDir = null } = {}) {
  return {
    key, repo: REPO, jira: { statusCategory },
    branches: prs.map((entry) => ({
      name: entry?.headRefName ?? 'local-only', repo: REPO, pr: entry,
      slot: slotDir ? { dir: slotDir } : null, detached: false,
    })),
  }
}

test('includes drafts, excludes Done tickets and branches without my PR', () => {
  const board = {
    items: [
      item('PY-1', [pr(1, { isDraft: true })]),
      item('PY-2', [pr(2)], { statusCategory: 'Done' }),
      item('PY-3', [null]),
      item('PY-4', [pr(4, { isMine: false })]),
    ],
  }
  const { targets, excluded } = gatherTargets(board)
  assert.deepEqual(targets.map((target) => target.prNumber), [1])
  assert.equal(targets[0].isDraft, true)
  assert.deepEqual(excluded, [{ ticketKey: 'PY-2', prNumber: 2, reason: 'ticket done' }])
})

test('a target carries the fields the job needs', () => {
  const { targets } = gatherTargets({ items: [item('PY-7', [pr(7)], { slotDir: '/Users/me/Work/PY-1' })] })
  assert.deepEqual(targets[0], {
    repo: REPO, ticketKey: 'PY-7', prNumber: 7, head: 'py-7', headSha: 'sha7', base: 'master',
    isDraft: false, behind: 3, conflicting: false, slotDir: '/Users/me/Work/PY-1',
  })
})

test('orders a stack parent-first', () => {
  const board = {
    items: [
      item('PY-12', [pr(12, { baseRefName: 'py-11' })]),
      item('PY-11', [pr(11)]),
      item('PY-5', [pr(5)]),
    ],
  }
  assert.deepEqual(gatherTargets(board).targets.map((target) => target.prNumber), [5, 11, 12])
})

test('orders a deeper stack whose child has the lowest number', () => {
  const board = {
    items: [
      item('PY-3', [pr(3, { baseRefName: 'py-20' })]),
      item('PY-20', [pr(20, { baseRefName: 'py-30' })]),
      item('PY-30', [pr(30)]),
    ],
  }
  assert.deepEqual(gatherTargets(board).targets.map((target) => target.prNumber), [30, 20, 3])
})

test('a stack whose parent is not mine is ordered by PR number', () => {
  const board = {
    items: [
      item('PY-9', [pr(9, { baseRefName: 'someone-elses' })]),
      item('PY-4', [pr(4)]),
    ],
  }
  assert.deepEqual(gatherTargets(board).targets.map((target) => target.prNumber), [4, 9])
})

test('marks DIRTY or CONFLICTING as conflicting', () => {
  const board = {
    items: [
      item('PY-1', [pr(1, { mergeable: 'CONFLICTING' })]),
      item('PY-2', [pr(2, { mergeStateStatus: 'DIRTY' })]),
      item('PY-3', [pr(3)]),
    ],
  }
  assert.deepEqual(gatherTargets(board).targets.map((target) => target.conflicting), [true, true, false])
})

test('behind unknown stays null', () => {
  const board = { items: [item('PY-1', [pr(1, { baseCompare: { behind: null, known: false } })])] }
  assert.equal(gatherTargets(board).targets[0].behind, null)
})

function fakeRun(replies) {
  const calls = []
  const run = async (cmd, args, options) => {
    calls.push({ cmd, args, cwd: options?.cwd })
    const reply = replies[args[0]] ?? { code: 0, stdout: '' }
    return { stderr: '', ...reply }
  }
  return { run, calls }
}

const slotted = { head: 'py-1', slotDir: '/Users/me/Work/PY-1' }

test('checkInUse: dirty slot is in use with reason local changes', async () => {
  const fake = fakeRun({ status: { code: 0, stdout: ' M apps/web/a.ts\n' } })
  assert.deepEqual(await checkInUse(slotted, { run: fake.run }), { inUse: true, reason: 'local changes' })
  assert.equal(fake.calls[0].cwd, '/Users/me/Work/PY-1')
})

test('checkInUse: ahead of origin is in use with reason unpushed commits', async () => {
  const fake = fakeRun({ 'rev-list': { code: 0, stdout: '2\n' } })
  assert.deepEqual(await checkInUse(slotted, { run: fake.run }), { inUse: true, reason: 'unpushed commits' })
  assert.deepEqual(fake.calls[1].args, ['rev-list', '--count', 'origin/py-1..HEAD'])
})

test('checkInUse: a clean, level slot is not in use', async () => {
  const fake = fakeRun({ 'rev-list': { code: 0, stdout: '0\n' } })
  assert.deepEqual(await checkInUse(slotted, { run: fake.run }), { inUse: false })
})

test('checkInUse: a slot git cannot read is treated as in use', async () => {
  const fake = fakeRun({ status: { code: 128, stdout: '' } })
  assert.deepEqual(await checkInUse(slotted, { run: fake.run }), { inUse: true, reason: 'could not read slot' })
})

test('checkInUse: no slot is not in use and runs nothing', async () => {
  const fake = fakeRun({})
  assert.deepEqual(await checkInUse({ head: 'py-1', slotDir: null }, { run: fake.run }), { inUse: false })
  assert.equal(fake.calls.length, 0)
})

test('branches of a running build are excluded as build running', () => {
  const board = { items: [item('PY-7', [pr(7, { headRefName: 'PY-71-route' }), pr(8)])] }
  const { targets, excluded } = gatherTargets(board, { busyBranches: new Set([`${REPO}#PY-71-route`]) })
  assert.deepEqual(targets.map((target) => target.prNumber), [8])
  assert.deepEqual(excluded, [{ ticketKey: 'PY-7', prNumber: 7, reason: 'build running' }])
})
