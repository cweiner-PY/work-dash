import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore } from '../store/db.js'
import { parseShip, shipActions, shipTicket } from '../jobs/plan/ship.js'

const REPO = 'PerformYard/PerformYard'

const STORY_SHIP = `## Testing instructions

1. Open the page.
2. Click Export.

## QA Impact

- Exports only.
`

const BUG_SHIP = `${STORY_SHIP}
## Root cause

Money coercion only accepted two decimals.

Note: Jira already has a Root Cause set. Keep it unless this wording is preferred.

## Bug introduced

6 to 12 Months: d8dbcdc987, PY-11927 (#6683), merged 2026-04-28.

## Resolution comment

Skip: a resolution comment was already posted on 2026-12-17.

Fixed in PR #8371.

## PR checklist

PR #8371: Root Cause item ready to check.
`

test('parseShip reads each section and drops Note lines', () => {
  const parsed = parseShip(BUG_SHIP)
  assert.equal(parsed.testingInstructions, '1. Open the page.\n2. Click Export.')
  assert.equal(parsed.qaImpact, '- Exports only.')
  assert.equal(parsed.rootCause, 'Money coercion only accepted two decimals.')
  assert.equal(parsed.bugIntroduced, '6 to 12 Months')
  assert.equal(parsed.resolutionComment, null)
  assert.deepEqual(parsed.skipped, ['resolution comment: a resolution comment was already posted on 2026-12-17.'])
})

test('parseShip leaves out a Bug introduced that is not a Jira option', () => {
  assert.equal(parseShip('## Bug introduced\n\nunknown: history was squashed\n').bugIntroduced, null)
})

test('parseShip of a story has no bug sections', () => {
  const parsed = parseShip(STORY_SHIP)
  assert.equal(parsed.rootCause, null)
  assert.equal(parsed.bugIntroduced, null)
  assert.equal(parsed.resolutionComment, null)
})

function setup({ ship = STORY_SHIP, prs = [{ position: 1, title: 'A', subtaskKey: 'PY-101' }, { position: 2, title: 'B', subtaskKey: 'PY-102' }], failing = [] } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'plan-ship-'))
  const docsDir = join(root, 'PY-1:Export')
  mkdirSync(docsDir, { recursive: true })
  if (ship !== null) writeFileSync(join(docsDir, 'ship.md'), ship)
  const store = openStore(':memory:')
  store.addTicket({ key: 'PY-1', repo: REPO, title: 'Export', phase: 'ready-to-ship' })
  store.updateTicket('PY-1', { docsDir, slackTs: '5.5' })
  store.setTicketPrs('PY-1', prs)
  prs.forEach((pr, index) => store.updateTicketPr('PY-1', pr.position, { prNumber: 10 + index, state: 'opened', branch: `b${index}` }))
  const calls = []
  const fails = (name) => failing.some((pattern) => pattern.test(name))
  const deps = {
    config: { jiraSite: 'https://j.test' },
    store,
    run: async (cmd, args) => {
      calls.push([cmd, ...args.slice(0, 3)])
      return fails(`${cmd} ${args.join(' ')}`) ? { code: 1, stdout: '', stderr: 'boom' } : { code: 0, stdout: '', stderr: '' }
    },
    jira: {
      transitionTo: async (_config, key, names) => { calls.push(['transition', key, names[0]]); return fails(`transition ${key}`) ? { ok: false, available: ['Done'] } : { ok: true } },
      addComment: async (_config, key, text) => { calls.push(['comment', key, text.split('\n')[0]]); if (fails(`comment ${key}`)) throw new Error('Jira 500') },
      setField: async (_config, key, field, value) => { calls.push(['field', key, field, value]); if (fails(`field ${field}`)) throw new Error('Jira 400') },
    },
  }
  return { store, calls, deps, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

test('ship marks PRs ready, moves subtasks to In Code Review, posts Jira text, in that order', async () => {
  const context = setup()
  try {
    const result = await shipTicket('PY-1', context.deps)
    assert.deepEqual(context.calls.map((call) => call.slice(0, 3)), [
      ['gh', 'pr', 'ready'], ['gh', 'pr', 'ready'],
      ['transition', 'PY-101', 'In Code Review'], ['transition', 'PY-102', 'In Code Review'],
      ['comment', 'PY-1', '*Testing instructions*'], ['field', 'PY-1', 'customfield_10065'],
    ])
    assert.equal(context.calls[0][3], '10')
    assert.equal(result.ok, true)
    assert.deepEqual(result.failed, [])
    assert.equal(context.store.ticket('PY-1').phase, 'shipped')
  } finally {
    context.cleanup()
  }
})

test('QA Impact is written as a Jira document', async () => {
  const context = setup()
  try {
    await shipTicket('PY-1', context.deps)
    const [, , , value] = context.calls.find((call) => call[2] === 'customfield_10065')
    assert.equal(value.type, 'doc')
  } finally {
    context.cleanup()
  }
})

test('without subtasks the ticket itself moves to In Code Review', async () => {
  const context = setup({ prs: [{ position: 1, title: 'A' }] })
  try {
    await shipTicket('PY-1', context.deps)
    assert.deepEqual(context.calls.filter((call) => call[0] === 'transition'), [['transition', 'PY-1', 'In Code Review']])
  } finally {
    context.cleanup()
  }
})

test('a bug also writes Root Cause and Bug Introduced, and skips what the draft says to skip', async () => {
  const context = setup({ ship: BUG_SHIP, prs: [{ position: 1, title: 'A' }] })
  try {
    const result = await shipTicket('PY-1', context.deps)
    const fields = context.calls.filter((call) => call[0] === 'field').map((call) => call[2])
    assert.deepEqual(fields, ['customfield_10065', 'customfield_10058', 'customfield_10096'])
    assert.deepEqual(context.calls.find((call) => call[2] === 'customfield_10096')[3], { value: '6 to 12 Months' })
    assert.equal(context.calls.filter((call) => call[0] === 'comment').length, 1)
    assert.deepEqual(result.skipped, ['resolution comment: a resolution comment was already posted on 2026-12-17.'])
  } finally {
    context.cleanup()
  }
})

test('ship reports a partial failure and keeps going', async () => {
  const context = setup({ failing: [/comment PY-1/, /pr ready 11/] })
  try {
    const result = await shipTicket('PY-1', context.deps)
    assert.equal(result.ok, false)
    assert.deepEqual(result.failed, ['mark PR #11 ready: boom', 'testing instructions comment: Jira 500'])
    assert.ok(result.done.includes('QA Impact'))
    assert.equal(context.store.ticket('PY-1').phase, 'ready-to-ship')
  } finally {
    context.cleanup()
  }
})

test('a retry after a partial failure does only what failed', async () => {
  const context = setup({ failing: [/comment PY-1/] })
  try {
    await shipTicket('PY-1', context.deps)
    context.calls.length = 0
    context.deps.jira.addComment = async (_config, key) => { context.calls.push(['comment', key]) }
    const result = await shipTicket('PY-1', context.deps)
    assert.deepEqual(context.calls, [['comment', 'PY-1']])
    assert.equal(result.ok, true)
  } finally {
    context.cleanup()
  }
})

test('no ship.md fails without touching anything', async () => {
  const context = setup({ ship: null })
  try {
    const result = await shipTicket('PY-1', context.deps)
    assert.equal(result.ok, false)
    assert.match(result.failed[0], /ship\.md/)
    assert.deepEqual(context.calls, [])
  } finally {
    context.cleanup()
  }
})

test('shipActions lists exactly what the click will do', () => {
  const prs = [{ pr_number: 10, subtask_key: 'PY-101' }, { pr_number: 11, subtask_key: 'PY-102' }]
  assert.deepEqual(shipActions('PY-1', prs, parseShip(BUG_SHIP)), [
    'mark PRs #10, #11 ready for review',
    'move PY-101, PY-102 to In Code Review',
    'post the testing instructions as a comment on PY-1',
    'write QA Impact',
    'write Root Cause',
    'set Bug Introduced to 6 to 12 Months',
  ])
})
