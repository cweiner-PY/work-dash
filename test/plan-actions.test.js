import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore } from '../store/db.js'
import { handleAction, planFacts } from '../jobs/plan/actions.js'

const PLAN = `# PY-1 — Export

## PR split

1. **PY-11 — Add the route** — Steps 1–2
2. **Show the button** — Step 3

---

### Step 1: Route
### Step 2: Tests
### Step 3: Button

## Open questions

1. **Base branch.** Start from master or the stack?
   More detail on the next line.
2. **Copy.** Confirm the label with Louisa.
`

test('planFacts reads steps, split and open questions from plan.md', () => {
  assert.deepEqual(planFacts(PLAN), {
    steps: 3,
    split: [{ position: 1, title: 'Add the route', subtaskKey: 'PY-11' }, { position: 2, title: 'Show the button', subtaskKey: null }],
    openQuestions: ['Base branch — Start from master or the stack?', 'Copy — Confirm the label with Louisa.'],
  })
})

test('planFacts with no split or questions', () => {
  assert.deepEqual(planFacts('### Step 1: Only\n'), { steps: 1, split: [], openQuestions: [] })
})

function setup({ prs = [{ position: 1, title: 'A' }, { position: 2, title: 'B' }], phase = 'planned', createFails = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'plan-actions-'))
  const docsDir = join(root, 'PY-1:Export')
  mkdirSync(docsDir, { recursive: true })
  writeFileSync(join(docsDir, 'plan.md'), PLAN)
  writeFileSync(join(docsDir, 'alternatives.md'), '# alternatives\n')
  const store = openStore(':memory:', { now: () => new Date('2026-12-18T16:00:00Z') })
  store.addTicket({ key: 'PY-1', repo: 'PerformYard/PerformYard', title: 'Export', phase })
  store.updateTicket('PY-1', {
    docsDir, checkout: '/auto/tickets/PY-1', sessionId: 'sess-1', slackChannel: 'D1', slackTs: '5.5',
    brief: { facts: { steps: 3, split: prs, touches: { backend: false, security: false, migrations: false } }, changes: [], openQuestions: [], suggestion: { mode: 'hands-off', reason: '3 steps, frontend only' } },
  })
  store.setTicketPrs('PY-1', prs)
  const decisionId = store.addDecision({ subject: 'plan-brief', ticketKey: 'PY-1', question: 'brief', status: 'pending', options: ['open-session', 'refresh', 'approve', 'replan'], slackChannel: 'D1', slackTs: '5.5' })
  const posted = []
  const updated = []
  const created = []
  const launched = []
  const woken = []
  const deps = {
    config: { myAccountId: 'me', jiraSite: 'https://j.test', automations: { plan: { smallSteps: 5 } } },
    store,
    notifier: {
      post: async (message) => { posted.push(message); return { channel: 'D1', ts: `6.${posted.length}` } },
      update: async (message) => { updated.push(message); return { ok: true } },
    },
    jira: {
      createSubtask: async (_config, subtask) => {
        if (createFails && created.length === 1) throw new Error('Jira 400 creating a subtask of PY-1')
        created.push(subtask)
        return `PY-10${created.length}`
      },
    },
    launch: async (options) => { launched.push(options); return { ok: true } },
    wakePlans: () => woken.push(true),
  }
  return { root, docsDir, store, decisionId, deps, posted, updated, created, launched, woken, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

const click = (decisionId, option) => ({ decisionId, option, userId: 'U1', channel: 'D1', messageTs: '5.5' })
const actionIdsOf = (message) => message.blocks.filter((block) => block.type === 'actions').flatMap((block) => block.elements.map((element) => element.action_id))
const textOf = (message) => message.blocks.filter((block) => block.type !== 'actions').map((block) => block.text?.text ?? block.elements?.map((element) => element.text).join(' ')).join('\n')

test('approve creates one subtask per PR without one, keeps the ticket in To Do, and edits the brief', async () => {
  const context = setup()
  try {
    const outcome = await handleAction(click(context.decisionId, 'approve'), context.deps)
    assert.deepEqual(outcome, {})
    assert.deepEqual(context.created.map((subtask) => [subtask.parentKey, subtask.summary, subtask.assigneeAccountId]), [['PY-1', 'A', 'me'], ['PY-1', 'B', 'me']])
    assert.deepEqual(context.store.ticketPrs('PY-1').map((pr) => pr.subtask_key), ['PY-101', 'PY-102'])
    assert.equal(context.store.ticket('PY-1').phase, 'approved')
    assert.match(textOf(context.posted[0]), /Approved · 2 subtasks created \(PY-101, PY-102\)/)
    assert.equal(context.posted[0].threadTs, '5.5')
    assert.equal(context.updated.length, 1)
    assert.equal(context.updated[0].ts, '5.5')
    assert.ok(!actionIdsOf(context.updated[0]).some((id) => id.endsWith(':approve')))
    const pending = context.store.pendingDecisions('PY-1')
    assert.equal(pending.length, 1)
    assert.notEqual(pending[0].id, context.decisionId)
    assert.ok(actionIdsOf(context.updated[0]).every((id) => id.startsWith(`decision:${pending[0].id}:`)))
  } finally {
    context.cleanup()
  }
})

test('approve reuses subtasks that already exist', async () => {
  const context = setup({ prs: [{ position: 1, title: 'A', subtaskKey: 'PY-11' }, { position: 2, title: 'B' }] })
  try {
    await handleAction(click(context.decisionId, 'approve'), context.deps)
    assert.deepEqual(context.created.map((subtask) => subtask.summary), ['B'])
    assert.match(textOf(context.posted[0]), /1 subtask created \(PY-101\), 1 already existed/)
  } finally {
    context.cleanup()
  }
})

test('approve with one PR and no split creates nothing', async () => {
  const context = setup({ prs: [{ position: 1, title: 'Export' }] })
  try {
    await handleAction(click(context.decisionId, 'approve'), context.deps)
    assert.deepEqual(context.created, [])
    assert.match(textOf(context.posted[0]), /Approved · one PR, no subtasks/)
  } finally {
    context.cleanup()
  }
})

test('a failed Jira write keeps what was created, re-offers the buttons and says what failed', async () => {
  const context = setup({ createFails: true })
  try {
    await handleAction(click(context.decisionId, 'approve'), context.deps)
    assert.deepEqual(context.store.ticketPrs('PY-1').map((pr) => pr.subtask_key), ['PY-101', null])
    assert.equal(context.store.ticket('PY-1').phase, 'planned')
    assert.match(textOf(context.posted[0]), /Approve failed.*Jira 400/)
    const pending = context.store.pendingDecisions('PY-1')
    assert.equal(pending.length, 1)
    assert.ok(actionIdsOf(context.updated[0]).includes(`decision:${pending[0].id}:approve`))
  } finally {
    context.cleanup()
  }
})

test('a click on an answered decision replies Already handled and does nothing', async () => {
  const context = setup()
  try {
    await handleAction(click(context.decisionId, 'approve'), context.deps)
    const outcome = await handleAction(click(context.decisionId, 'approve'), context.deps)
    assert.deepEqual(outcome, { ephemeral: 'Already handled.' })
    assert.equal(context.created.length, 2)
  } finally {
    context.cleanup()
  }
})

test('an option the decision did not offer is refused', async () => {
  const context = setup()
  try {
    assert.deepEqual(await handleAction(click(context.decisionId, 'ship'), context.deps), { ephemeral: 'That button isn’t available here.' })
    assert.equal(context.store.pendingDecisions('PY-1').length, 1)
  } finally {
    context.cleanup()
  }
})

test('open-session launches claude --resume in the ticket checkout and keeps the buttons', async () => {
  const context = setup()
  try {
    const outcome = await handleAction(click(context.decisionId, 'open-session'), context.deps)
    assert.deepEqual(outcome, {})
    assert.match(context.launched[0].script, /cd '\/auto\/tickets\/PY-1'/)
    assert.match(context.launched[0].script, /claude --resume 'sess-1'/)
    assert.equal(context.store.pendingDecisions('PY-1')[0].id, context.decisionId)
  } finally {
    context.cleanup()
  }
})

test('open-session with no session says so', async () => {
  const context = setup()
  context.store.updateTicket('PY-1', { sessionId: null })
  try {
    assert.deepEqual(await handleAction(click(context.decisionId, 'open-session'), context.deps), { ephemeral: 'No session to open yet.' })
  } finally {
    context.cleanup()
  }
})

test('open-session that fails to launch says why', async () => {
  const context = setup()
  context.deps.launch = async () => ({ ok: false, message: 'Could not open Terminal: denied' })
  try {
    assert.deepEqual(await handleAction(click(context.decisionId, 'open-session'), context.deps), { ephemeral: 'Could not open Terminal: denied' })
  } finally {
    context.cleanup()
  }
})

test('refresh re-reads plan.md, edits the brief and re-posts the questions', async () => {
  const context = setup()
  try {
    await handleAction(click(context.decisionId, 'refresh'), context.deps)
    assert.equal(context.store.ticket('PY-1').open_questions, 2)
    assert.deepEqual(context.store.ticketBrief('PY-1').openQuestions, ['Base branch — Start from master or the stack?', 'Copy — Confirm the label with Louisa.'])
    assert.match(textOf(context.updated[0]), /2 open questions/)
    assert.ok(!actionIdsOf(context.updated[0]).some((id) => id.includes(':start:')))
    assert.match(textOf(context.posted[0]), /1\. Base branch/)
    assert.equal(context.store.pendingDecisions('PY-1')[0].id, context.decisionId)
  } finally {
    context.cleanup()
  }
})

test('refresh after approve keeps the subtasks already created', async () => {
  const context = setup({ prs: [{ position: 1, title: 'A', subtaskKey: 'PY-11' }, { position: 2, title: 'B', subtaskKey: 'PY-12' }], phase: 'approved' })
  try {
    await handleAction(click(context.decisionId, 'refresh'), context.deps)
    assert.deepEqual(context.store.ticketPrs('PY-1').map((pr) => pr.subtask_key), ['PY-11', 'PY-12'])
  } finally {
    context.cleanup()
  }
})

test('replan moves the plan aside, queues the ticket and wakes the planner', async () => {
  const context = setup()
  try {
    await handleAction(click(context.decisionId, 'replan'), context.deps)
    assert.equal(context.store.ticket('PY-1').phase, 'queued')
    assert.ok(!existsSync(join(context.docsDir, 'plan.md')))
    const superseded = readdirSync(join(context.docsDir, 'superseded'))
    assert.equal(superseded.length, 1)
    assert.deepEqual(readdirSync(join(context.docsDir, 'superseded', superseded[0])).sort(), ['alternatives.md', 'plan.md'])
    assert.equal(context.woken.length, 1)
    assert.match(textOf(context.posted[0]), /Re-planning/)
    assert.deepEqual(actionIdsOf(context.updated[0]), [])
    assert.equal(context.store.pendingDecisions('PY-1').length, 0)
  } finally {
    context.cleanup()
  }
})

function withBuilds(context) {
  const calls = []
  context.deps.builds = {
    start: async (key, mode) => { calls.push(['start', key, mode]); return { ok: true } },
    continue: async (key) => { calls.push(['continue', key]) },
    stop: async (key) => { calls.push(['stop', key]) },
    fix: async (key, n) => { calls.push(['fix', key, n]) },
    findingAnswered: async (key) => { calls.push(['answered', key]) },
  }
  return calls
}

const decisionFor = (context, subject, options) => context.store.addDecision({ subject, ticketKey: 'PY-1', question: '{}', status: 'pending', options })

test('a start button answers the brief, clears its buttons and starts the build in that mode', async () => {
  const context = setup()
  const calls = withBuilds(context)
  context.store.db.prepare("UPDATE decisions SET options = '[\"open-session\",\"start:checkpoints\"]' WHERE id = ?").run(context.decisionId)
  try {
    assert.deepEqual(await handleAction(click(context.decisionId, 'start:checkpoints'), context.deps), {})
    assert.deepEqual(calls, [['start', 'PY-1', 'checkpoints']])
    assert.deepEqual(actionIdsOf(context.updated[0]), [])
    assert.match(textOf(context.updated[0]), /Building · Checkpoints/)
    assert.deepEqual(await handleAction(click(context.decisionId, 'start:checkpoints'), context.deps), { ephemeral: 'Already handled.' })
  } finally {
    context.cleanup()
  }
})

test('a start that fails brings the brief buttons back', async () => {
  const context = setup({ phase: 'approved' })
  const calls = withBuilds(context)
  context.deps.builds.start = async (key, mode) => { calls.push(['start', key, mode]); return { ok: false } }
  context.store.db.prepare("UPDATE decisions SET options = '[\"open-session\",\"start:hands-off\"]' WHERE id = ?").run(context.decisionId)
  try {
    await handleAction(click(context.decisionId, 'start:hands-off'), context.deps)
    assert.ok(actionIdsOf(context.updated.at(-1)).some((id) => id.endsWith(':start:hands-off')))
    assert.equal(context.store.pendingDecisions('PY-1').filter((row) => row.subject === 'plan-brief').length, 1)
  } finally {
    context.cleanup()
  }
})

test('continue and stop go to the build', async () => {
  const context = setup()
  const calls = withBuilds(context)
  try {
    await handleAction(click(decisionFor(context, 'checkpoint', ['continue', 'open-session', 'stop']), 'continue'), context.deps)
    await handleAction(click(decisionFor(context, 'checkpoint', ['continue', 'open-session', 'stop']), 'stop'), context.deps)
    assert.deepEqual(calls, [['continue', 'PY-1'], ['stop', 'PY-1']])
  } finally {
    context.cleanup()
  }
})

test('fix and skip answer the finding; fix runs the fix, skip just checks Ship it', async () => {
  const context = setup()
  const calls = withBuilds(context)
  try {
    await handleAction(click(decisionFor(context, 'finding', ['fix:2', 'skip:2', 'open-session']), 'fix:2'), context.deps)
    await handleAction(click(decisionFor(context, 'finding', ['fix:3', 'skip:3', 'open-session']), 'skip:3'), context.deps)
    assert.deepEqual(calls, [['fix', 'PY-1', 2], ['answered', 'PY-1']])
  } finally {
    context.cleanup()
  }
})

test('open-session on a checkpoint keeps its buttons', async () => {
  const context = setup()
  withBuilds(context)
  try {
    const id = decisionFor(context, 'checkpoint', ['continue', 'open-session', 'stop'])
    await handleAction(click(id, 'open-session'), context.deps)
    assert.equal(context.store.decision(id).status, 'pending')
  } finally {
    context.cleanup()
  }
})

test('ship runs the ship steps and says what was done', async () => {
  const context = setup()
  const shipped = []
  context.deps.shipTicket = async (key) => { shipped.push(key); return { ok: true, done: ['mark PR #10 ready', 'QA Impact'], failed: [], skipped: [] } }
  try {
    const id = decisionFor(context, 'ship', ['ship', 'open-session'])
    assert.deepEqual(await handleAction(click(id, 'ship'), context.deps), {})
    assert.deepEqual(shipped, ['PY-1'])
    assert.equal(context.store.decision(id).status, 'answered')
    assert.match(textOf(context.posted.at(-1)), /Shipped[\s\S]*mark PR #10 ready[\s\S]*QA Impact/)
  } finally {
    context.cleanup()
  }
})

test('a partial ship lists what failed and offers Ship it again for the rest', async () => {
  const context = setup()
  context.deps.shipTicket = async () => ({ ok: false, done: ['QA Impact'], failed: ['testing instructions comment: Jira 500'], skipped: ['resolution comment: already posted'] })
  try {
    await handleAction(click(decisionFor(context, 'ship', ['ship', 'open-session']), 'ship'), context.deps)
    const last = context.posted.at(-1)
    assert.match(textOf(last), /Ship it partly failed[\s\S]*testing instructions comment: Jira 500[\s\S]*Skipped[\s\S]*already posted/)
    assert.deepEqual(actionIdsOf(last).map((actionId) => actionId.split(':').slice(2).join(':')), ['ship', 'open-session'])
    assert.equal(context.store.pendingDecisions('PY-1').at(-1).subject, 'ship')
  } finally {
    context.cleanup()
  }
})

test('open-session names the window after the ticket and asks Claude not to rename it', async () => {
  const context = setup()
  try {
    await handleAction(click(context.decisionId, 'open-session'), context.deps)
    assert.deepEqual(context.launched[0].naming, { title: 'PY-1 — Export · plan session', titleOnly: true })
    assert.match(context.launched[0].script, /export CLAUDE_CODE_DISABLE_TERMINAL_TITLE=1/)
  } finally {
    context.cleanup()
  }
})

test('plan anyway queues the ticket again, remembers the choice and wakes the planner', async () => {
  const context = setup({ phase: 'not-mine' })
  const id = context.store.addDecision({ subject: 'not-mine', ticketKey: 'PY-1', question: 'not mine', status: 'pending', options: ['plan-anyway', 'open-session'] })
  try {
    await handleAction(click(id, 'plan-anyway'), context.deps)
    assert.equal(context.store.ticket('PY-1').phase, 'queued')
    assert.equal(context.store.ticketBrief('PY-1').planAnyway, true)
    assert.equal(context.woken.length, 1)
    assert.match(textOf(context.posted.at(-1)), /Planning it anyway/)
  } finally {
    context.cleanup()
  }
})

function clickOn(decisionId, option, blocks) {
  return { ...click(decisionId, option), channel: 'D1', messageTs: '8.8', messageText: 'Finding 2', messageBlocks: blocks }
}

const findingBlocks = (id) => [
  { type: 'section', text: { type: 'mrkdwn', text: '*Finding 2* · PR 1 · should fix' } },
  { type: 'actions', elements: ['fix:2', 'skip:2', 'open-session'].map((option, index) => ({ type: 'button', action_id: `decision:${id}:${option}`, text: { type: 'plain_text', text: ['Fix', 'Skip', 'Open session'][index] } })) },
]

test('a click that settles a thread reply redraws it without buttons, saying what was chosen', async () => {
  const context = setup()
  withBuilds(context)
  context.deps.now = () => new Date('2026-12-21T17:15:00Z')
  try {
    const id = decisionFor(context, 'finding', ['fix:2', 'skip:2', 'open-session'])
    await handleAction(clickOn(id, 'fix:2', findingBlocks(id)), context.deps)
    const redrawn = context.updated.at(-1)
    assert.equal(redrawn.channel, 'D1')
    assert.equal(redrawn.ts, '8.8')
    assert.equal(redrawn.text, 'Finding 2')
    assert.deepEqual(redrawn.blocks, [
      { type: 'section', text: { type: 'mrkdwn', text: '*Finding 2* · PR 1 · should fix' } },
      { type: 'context', elements: [{ type: 'mrkdwn', text: `✓ Fix · ${new Date('2026-12-21T17:15:00Z').toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}` }] },
    ])
  } finally {
    context.cleanup()
  }
})

test('open session on a thread reply keeps its buttons', async () => {
  const context = setup()
  withBuilds(context)
  try {
    const id = decisionFor(context, 'finding', ['fix:2', 'skip:2', 'open-session'])
    await handleAction(clickOn(id, 'open-session', findingBlocks(id)), context.deps)
    assert.equal(context.updated.length, 0)
  } finally {
    context.cleanup()
  }
})

test('the plan brief is not redrawn this way: its own handlers redraw it', async () => {
  const context = setup()
  withBuilds(context)
  context.store.db.prepare("UPDATE decisions SET options = '[\"open-session\",\"start:checkpoints\"]' WHERE id = ?").run(context.decisionId)
  try {
    await handleAction(clickOn(context.decisionId, 'start:checkpoints', findingBlocks(context.decisionId)), context.deps)
    assert.ok(context.updated.every((message) => !message.blocks.some((block) => block.type === 'context' && /✓/.test(block.elements[0].text))))
  } finally {
    context.cleanup()
  }
})
