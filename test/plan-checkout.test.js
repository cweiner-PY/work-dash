import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ensureTicketCheckout, removeTicketCheckout, ticketCheckoutDir } from '../jobs/plan/checkout.js'

const config = {
  automations: {
    ticketsDir: '/w/.auto/tickets',
    checkouts: {
      'PerformYard/PerformYard': { kind: 'worktree', base: '/w/PerformYard', dir: '/w/.auto/PY' },
      'PerformYard/Logan': { kind: 'clone', dir: '/w/.auto/Logan' },
    },
  },
}

function fakeRun({ exists = false, fail = null } = {}) {
  const calls = []
  const run = async (cmd, args, options) => {
    calls.push([cmd, ...args])
    if (args.includes('rev-parse')) return { code: exists ? 0 : 128, stdout: exists ? '.git\n' : '', stderr: '' }
    if (fail && args.includes(fail)) return { code: 1, stdout: '', stderr: `${fail} broke` }
    return { code: 0, stdout: '', stderr: '' }
  }
  return { run, calls }
}

test('ticketCheckoutDir is under ticketsDir', () => {
  assert.equal(ticketCheckoutDir('PY-1', config), '/w/.auto/tickets/PY-1')
})

test('a PY ticket checkout is a detached worktree of the PY job base at fresh master', async () => {
  const { run, calls } = fakeRun()
  const dir = await ensureTicketCheckout({ key: 'PY-1', repo: 'PerformYard/PerformYard' }, config, { run })
  assert.equal(dir, '/w/.auto/tickets/PY-1')
  assert.deepEqual(calls.slice(1), [
    ['git', '-C', '/w/PerformYard', 'fetch', 'origin', 'master'],
    ['git', '-C', '/w/PerformYard', 'worktree', 'add', '--detach', '/w/.auto/tickets/PY-1', 'origin/master'],
  ])
})

test('a Logan ticket checkout is a worktree of the Logan job clone', async () => {
  const { run, calls } = fakeRun()
  await ensureTicketCheckout({ key: 'LOGAN-2', repo: 'PerformYard/Logan' }, config, { run })
  assert.deepEqual(calls.at(-1), ['git', '-C', '/w/.auto/Logan', 'worktree', 'add', '--detach', '/w/.auto/tickets/LOGAN-2', 'origin/master'])
})

test('an existing ticket checkout is reused', async () => {
  const { run, calls } = fakeRun({ exists: true })
  await ensureTicketCheckout({ key: 'PY-1', repo: 'PerformYard/PerformYard' }, config, { run })
  assert.equal(calls.length, 1)
})

test('a failed worktree add throws with git’s message', async () => {
  const { run } = fakeRun({ fail: 'worktree' })
  await assert.rejects(ensureTicketCheckout({ key: 'PY-1', repo: 'PerformYard/PerformYard' }, config, { run }), /worktree broke/)
})

test('removeTicketCheckout removes the worktree from its source', async () => {
  const { run, calls } = fakeRun({ exists: true })
  await removeTicketCheckout({ key: 'PY-1', repo: 'PerformYard/PerformYard' }, config, { run })
  assert.deepEqual(calls.at(-1), ['git', '-C', '/w/PerformYard', 'worktree', 'remove', '--force', '/w/.auto/tickets/PY-1'])
})

test('removing a checkout that is gone does nothing', async () => {
  const { run, calls } = fakeRun({ exists: false })
  await removeTicketCheckout({ key: 'PY-1', repo: 'PerformYard/PerformYard' }, config, { run })
  assert.equal(calls.length, 1)
})
