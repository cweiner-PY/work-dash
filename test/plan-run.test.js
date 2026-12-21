import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore } from '../store/db.js'
import { createPlanQueue, planTicket } from '../jobs/plan/plan.js'

const repoPY = 'PerformYard/PerformYard'
const repoLogan = 'PerformYard/Logan'

function setup({ planner, scrutiny, existing = null, ticketError = null, title = 'Add export button' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'plan-run-'))
  const docsDir = join(root, 'docs')
  const config = {
    docsDir,
    repos: { [repoPY]: { docsSubdir: 'PY' }, [repoLogan]: { docsSubdir: 'Logan' } },
    automations: {
      logsDir: join(root, 'logs'),
      ticketsDir: join(root, 'tickets'),
      plan: { smallSteps: 5, planTimeoutMinutes: 30, repos: { PY: repoPY, LOGAN: repoLogan } },
      checkouts: {},
    },
  }
  const store = openStore(':memory:', { now: () => new Date('2026-12-18T15:00:00Z') })
  store.addTicket({ key: 'PY-1', repo: repoPY, title, phase: 'queued' })
  const spawned = []
  const posted = []
  const updated = []
  const checkouts = []
  const folder = existing ?? join(docsDir, 'PY', 'PY-1:Add-Export-Button')
  const plannerResults = Array.isArray(planner) ? [...planner] : [planner]
  const spawnSkill = async (options) => {
    spawned.push(options)
    if (options.prompt.startsWith('/ticket-planner')) {
      const result = plannerResults.length > 1 ? plannerResults.shift() : plannerResults[0]
      if (result?.ok) writeFileSync(join(result.docsDir ?? folder, 'plan.md'), '# plan\n')
      return { code: 0, result, sessionId: 'planner-session' }
    }
    if (scrutiny?.ok) writeFileSync(join(folder, 'alternatives.md'), '# alternatives\n')
    return { code: 0, result: scrutiny, sessionId: 'scrutiny-session', ...(scrutiny ? {} : { error: 'claude exited with 1' }) }
  }
  const notifier = {
    post: async (message) => { posted.push(message); return { via: 'slack', channel: 'D1', ts: `${posted.length}.0` } },
    update: async (message) => { updated.push(message); return { ok: true } },
  }
  const io = {
    run: async () => ({ code: 0, stdout: '', stderr: '' }),
    spawnSkill,
    findPlan: async () => (existing ? { dir: existing, hasPlan: existsSync(join(existing, 'plan.md')) } : null),
    fetchTicket: async () => { if (ticketError) throw new Error(ticketError); return '# PY-1 — ticket\n' },
    ensureCheckout: async ({ key, repo }) => { checkouts.push(repo); return join(root, 'tickets', key) },
  }
  return { root, docsDir, folder, config, store, notifier, io, spawned, posted, updated, checkouts, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

const okPlanner = (folder, overrides = {}) => ({
  ok: true, docsDir: folder, kind: 'story', steps: 4, workstreams: 1, split: [],
  touches: { backend: false, security: false, migrations: false }, openQuestions: ['q from planner'], ...overrides,
})
const okScrutiny = (overrides = {}) => ({
  ok: true, changes: ['uses X, not Y'], openQuestions: [], kind: 'story', steps: 4, workstreams: 1, split: [],
  touches: { backend: false, security: false, migrations: false }, ...overrides,
})

const textOf = (message) => message.blocks.filter((block) => block.type === 'section').map((block) => block.text.text).join('\n')
const actionIds = (message) => message.blocks.filter((block) => block.type === 'actions').flatMap((block) => block.elements.map((element) => element.action_id))

test('plans, scrutinizes, records artifacts and posts the brief', async () => {
  const context = setup({ scrutiny: okScrutiny() })
  context.io.spawnSkill = ((original) => async (options) => {
    if (options.prompt.startsWith('/ticket-planner')) {
      mkdirSync(context.folder, { recursive: true })
      writeFileSync(join(context.folder, 'plan.md'), '# plan\n')
      return { code: 0, result: okPlanner(context.folder), sessionId: 'planner-session' }
    }
    return original(options)
  })(context.io.spawnSkill)
  try {
    const result = await planTicket('PY-1', context, context.io)
    assert.deepEqual(result, { ok: true, phase: 'planned' })
    assert.deepEqual(context.spawned.map((call) => call.prompt), [`/plan-scrutiny ${context.folder} --unattended`])
    const ticket = context.store.ticket('PY-1')
    assert.equal(ticket.phase, 'planned')
    assert.equal(ticket.docs_dir, context.folder)
    assert.equal(ticket.session_id, 'scrutiny-session')
    assert.equal(ticket.slack_ts, '1.0')
    assert.equal(ticket.open_questions, 0)
    assert.equal(ticket.suggested_mode, 'hands-off')
    assert.deepEqual(context.store.db.prepare('SELECT kind FROM artifacts ORDER BY id').all().map((row) => row.kind), ['plan', 'plan-alternative'])
    const pending = context.store.pendingDecisions('PY-1')
    assert.equal(pending.length, 1)
    assert.equal(pending[0].slack_ts, '1.0')
    assert.match(textOf(context.posted[0]), /Changed: uses X, not Y/)
    assert.equal(context.store.lastRun('plan').status, 'ok')
  } finally {
    context.cleanup()
  }
})

test('the planner runs first with plan tools and the docs dir added', async () => {
  const context = setup({ planner: null, scrutiny: okScrutiny() })
  context.io.spawnSkill = async (options) => {
    context.spawned.push(options)
    if (options.prompt.startsWith('/ticket-planner')) {
      writeFileSync(join(context.folder, 'plan.md'), '# plan\n')
      return { code: 0, result: okPlanner(context.folder), sessionId: 'planner-session' }
    }
    writeFileSync(join(context.folder, 'alternatives.md'), '#\n')
    return { code: 0, result: okScrutiny(), sessionId: 'scrutiny-session' }
  }
  try {
    await planTicket('PY-1', context, context.io)
    assert.deepEqual(context.spawned.map((call) => call.prompt), ['/ticket-planner PY-1 --unattended', `/plan-scrutiny ${context.folder} --unattended`])
    assert.deepEqual(context.spawned[0].addDirs, [context.docsDir])
    assert.ok(context.spawned[0].allowedTools.includes('Skill'))
    assert.equal(context.spawned[0].timeoutMs, 30 * 60_000)
    assert.equal(context.spawned[0].cwd, join(context.root, 'tickets', 'PY-1'))
    assert.equal(readFileSync(join(context.folder, 'ticket.md'), 'utf8'), '# PY-1 — ticket\n')
  } finally {
    context.cleanup()
  }
})

test('an existing plan.md is adopted: scrutiny only', async () => {
  const root = mkdtempSync(join(tmpdir(), 'plan-existing-'))
  const existing = join(root, 'PY-1:Mine')
  mkdirSync(existing, { recursive: true })
  writeFileSync(join(existing, 'plan.md'), '# my plan\n')
  const context = setup({ existing, scrutiny: okScrutiny() })
  try {
    await planTicket('PY-1', context, context.io)
    assert.deepEqual(context.spawned.map((call) => call.prompt), [`/plan-scrutiny ${existing} --unattended`])
    assert.equal(readFileSync(join(existing, 'plan.md'), 'utf8'), '# my plan\n')
    assert.equal(context.store.ticket('PY-1').phase, 'planned')
  } finally {
    context.cleanup()
    rmSync(root, { recursive: true, force: true })
  }
})

test('a planner with no WD_RESULT fails once with Re-plan', async () => {
  const context = setup({ planner: null })
  try {
    const result = await planTicket('PY-1', context, context.io)
    assert.equal(result.ok, false)
    const ticket = context.store.ticket('PY-1')
    assert.equal(ticket.phase, 'failed')
    assert.match(ticket.error, /ticket-planner/)
    assert.equal(context.spawned.length, 1)
    assert.ok(actionIds(context.posted.at(-1)).some((id) => id.endsWith(':replan')))
    assert.ok(actionIds(context.posted.at(-1)).some((id) => id.endsWith(':open-session')))
    assert.match(textOf(context.posted.at(-1)), /PY-1.*couldn't be planned/)
    assert.equal(context.store.lastRun('plan').status, 'failed')
  } finally {
    context.cleanup()
  }
})

test('a scrutiny failure fails the ticket the same way', async () => {
  const context = setup({ scrutiny: null })
  context.io.spawnSkill = async (options) => {
    context.spawned.push(options)
    if (options.prompt.startsWith('/ticket-planner')) {
      writeFileSync(join(context.folder, 'plan.md'), '#\n')
      return { code: 0, result: okPlanner(context.folder), sessionId: 'planner-session' }
    }
    return { code: 1, result: null, sessionId: 'scrutiny-session', error: 'timed out' }
  }
  try {
    await planTicket('PY-1', context, context.io)
    assert.equal(context.store.ticket('PY-1').phase, 'failed')
    assert.match(context.store.ticket('PY-1').error, /plan-scrutiny: timed out/)
    assert.equal(context.store.ticket('PY-1').session_id, 'scrutiny-session')
  } finally {
    context.cleanup()
  }
})

test('a Jira fetch failure fails before any Claude run', async () => {
  const context = setup({ ticketError: 'Jira returned 500 for PY-1' })
  try {
    await planTicket('PY-1', context, context.io)
    assert.equal(context.spawned.length, 0)
    assert.match(context.store.ticket('PY-1').error, /Jira returned 500/)
    assert.equal(context.store.ticket('PY-1').phase, 'failed')
  } finally {
    context.cleanup()
  }
})

test('Logan work found by the planner moves to a Logan checkout and plans again', async () => {
  const context = setup({ scrutiny: okScrutiny() })
  const loganFolder = join(context.docsDir, 'Logan', 'PY-1:Add-Export-Button')
  context.io.spawnSkill = async (options) => {
    context.spawned.push(options)
    if (options.prompt.startsWith('/ticket-planner')) {
      if (context.spawned.length === 1) return { code: 0, result: { ok: false, repo: 'Logan', error: 'Logan work' }, sessionId: 's1' }
      writeFileSync(join(loganFolder, 'plan.md'), '#\n')
      return { code: 0, result: okPlanner(loganFolder), sessionId: 's2' }
    }
    writeFileSync(join(loganFolder, 'alternatives.md'), '#\n')
    return { code: 0, result: okScrutiny(), sessionId: 's3' }
  }
  try {
    await planTicket('PY-1', context, context.io)
    assert.deepEqual(context.checkouts, [repoPY, repoLogan])
    assert.equal(context.store.ticket('PY-1').repo, repoLogan)
    assert.equal(context.store.ticket('PY-1').docs_dir, loganFolder)
    assert.ok(existsSync(join(loganFolder, 'ticket.md')))
    assert.ok(!existsSync(context.folder))
    assert.equal(context.store.ticket('PY-1').phase, 'planned')
  } finally {
    context.cleanup()
  }
})

test('Logan is not bounced twice', async () => {
  const context = setup({ planner: { ok: false, repo: 'Logan', error: 'Logan work' } })
  try {
    await planTicket('PY-1', context, context.io)
    assert.equal(context.spawned.length, 2)
    assert.equal(context.store.ticket('PY-1').phase, 'failed')
  } finally {
    context.cleanup()
  }
})

test('the split becomes the PR stack, keeping subtask keys; no split is one PR', async () => {
  const split = [{ position: 1, title: 'A', subtaskKey: 'PY-11' }, { position: 2, title: 'B' }]
  const context = setup({ scrutiny: okScrutiny({ split, steps: 8 }) })
  context.io.spawnSkill = async (options) => {
    context.spawned.push(options)
    if (options.prompt.startsWith('/ticket-planner')) {
      writeFileSync(join(context.folder, 'plan.md'), '#\n')
      return { code: 0, result: okPlanner(context.folder), sessionId: 'p' }
    }
    writeFileSync(join(context.folder, 'alternatives.md'), '#\n')
    return { code: 0, result: okScrutiny({ split, steps: 8 }), sessionId: 's' }
  }
  try {
    await planTicket('PY-1', context, context.io)
    assert.deepEqual(context.store.ticketPrs('PY-1').map((pr) => [pr.position, pr.title, pr.subtask_key]), [[1, 'A', 'PY-11'], [2, 'B', null]])
  } finally {
    context.cleanup()
  }
  const single = setup({ scrutiny: okScrutiny() })
  single.io.spawnSkill = async (options) => {
    if (options.prompt.startsWith('/ticket-planner')) {
      writeFileSync(join(single.folder, 'plan.md'), '#\n')
      return { code: 0, result: okPlanner(single.folder), sessionId: 'p' }
    }
    writeFileSync(join(single.folder, 'alternatives.md'), '#\n')
    return { code: 0, result: okScrutiny(), sessionId: 's' }
  }
  try {
    await planTicket('PY-1', single, single.io)
    assert.deepEqual(single.store.ticketPrs('PY-1').map((pr) => [pr.position, pr.title]), [[1, 'Add export button']])
  } finally {
    single.cleanup()
  }
})

test('touches flags are ORed across planner and scrutiny', async () => {
  const context = setup()
  context.io.spawnSkill = async (options) => {
    if (options.prompt.startsWith('/ticket-planner')) {
      writeFileSync(join(context.folder, 'plan.md'), '#\n')
      return { code: 0, result: okPlanner(context.folder, { touches: { backend: false, security: true, migrations: false } }), sessionId: 'p' }
    }
    writeFileSync(join(context.folder, 'alternatives.md'), '#\n')
    return { code: 0, result: okScrutiny(), sessionId: 's' }
  }
  try {
    await planTicket('PY-1', context, context.io)
    assert.equal(context.store.ticket('PY-1').suggested_mode, 'checkpoints')
  } finally {
    context.cleanup()
  }
})

test('the plan queue plans queued tickets one at a time, oldest first', async () => {
  const store = openStore(':memory:')
  store.addTicket({ key: 'PY-1', repo: repoPY, title: 'a', phase: 'queued' })
  store.addTicket({ key: 'PY-2', repo: repoPY, title: 'b', phase: 'queued' })
  const order = []
  let running = 0
  let most = 0
  const queue = createPlanQueue({
    store,
    planOne: async (key) => {
      running += 1
      most = Math.max(most, running)
      order.push(key)
      await new Promise((done) => setImmediate(done))
      store.updateTicket(key, { phase: 'planned' })
      running -= 1
    },
  })
  queue.wake()
  queue.wake()
  await queue.idle()
  assert.deepEqual(order, ['PY-1', 'PY-2'])
  assert.equal(most, 1)
})

test('a plan that throws does not stop the queue', async () => {
  const store = openStore(':memory:')
  store.addTicket({ key: 'PY-1', repo: repoPY, title: 'a', phase: 'queued' })
  store.addTicket({ key: 'PY-2', repo: repoPY, title: 'b', phase: 'queued' })
  const order = []
  const queue = createPlanQueue({
    store,
    planOne: async (key) => {
      order.push(key)
      if (key === 'PY-1') throw new Error('boom')
      store.updateTicket(key, { phase: 'planned' })
    },
  })
  queue.wake()
  await queue.idle()
  assert.deepEqual(order, ['PY-1', 'PY-2'])
  assert.equal(store.ticket('PY-1').phase, 'failed')
})

function plannedContext(scrutinyOverrides = {}) {
  const context = setup()
  context.config.jiraSite = 'https://j.test'
  context.io.spawnSkill = async (options) => {
    context.spawned.push(options)
    if (options.prompt.startsWith('/ticket-planner')) {
      writeFileSync(join(context.folder, 'plan.md'), '#\n')
      return { code: 0, result: okPlanner(context.folder), sessionId: 'p' }
    }
    writeFileSync(join(context.folder, 'alternatives.md'), '#\n')
    return { code: 0, result: okScrutiny(scrutinyOverrides), sessionId: 's' }
  }
  return context
}

test('the brief is followed by the open questions and the PR split in its thread', async () => {
  const split = [{ position: 1, title: 'A', subtaskKey: 'PY-11' }, { position: 2, title: 'B' }]
  const context = plannedContext({ openQuestions: ['q1', 'q2'], split })
  try {
    await planTicket('PY-1', context, context.io)
    assert.equal(context.posted.length, 3)
    assert.equal(context.posted[0].threadTs, undefined)
    assert.match(JSON.stringify(context.posted[0].blocks), /https:\/\/j\.test\/browse\/PY-1/)
    assert.equal(context.posted[1].threadTs, '1.0')
    assert.match(textOf(context.posted[1]), /\*1\.\* q1[\s\S]*\*2\.\* q2/)
    assert.equal(context.posted[2].threadTs, '1.0')
    assert.match(textOf(context.posted[2]), /1\. PY-11 — A\n2\. new subtask — B/)
  } finally {
    context.cleanup()
  }
})

test('a re-plan edits the original brief and replies in its thread, naming subtasks no longer needed', async () => {
  const context = plannedContext({ split: [{ position: 1, title: 'A', subtaskKey: 'PY-11' }] })
  context.store.updateTicket('PY-1', { slackChannel: 'D1', slackTs: '9.9' })
  context.store.setTicketPrs('PY-1', [{ position: 1, title: 'A', subtaskKey: 'PY-11' }, { position: 2, title: 'Old', subtaskKey: 'PY-12' }])
  try {
    await planTicket('PY-1', context, context.io)
    assert.equal(context.updated.length, 1)
    assert.equal(context.updated[0].ts, '9.9')
    assert.ok(context.posted.every((message) => message.threadTs === '9.9'))
    assert.match(textOf(context.posted[0]), /Re-planned/)
    assert.match(textOf(context.posted[0]), /PY-12/)
    assert.equal(context.store.ticket('PY-1').slack_ts, '9.9')
    assert.equal(context.store.pendingDecisions('PY-1')[0].slack_ts, '9.9')
  } finally {
    context.cleanup()
  }
})

test('the brief inputs are kept on the ticket and a re-plan supersedes the old artifacts', async () => {
  const context = plannedContext({ changes: ['c1'] })
  try {
    await planTicket('PY-1', context, context.io)
    const firstPlan = context.store.lastArtifact('PY-1', 'plan').id
    assert.deepEqual(context.store.ticketBrief('PY-1').changes, ['c1'])
    assert.equal(context.store.ticketBrief('PY-1').facts.steps, 4)
    context.store.updateTicket('PY-1', { phase: 'queued' })
    await planTicket('PY-1', context, context.io)
    assert.equal(context.store.lastArtifact('PY-1', 'plan').supersedes_id, firstPlan)
  } finally {
    context.cleanup()
  }
})

test('a ticket the planner finds is going to another team gets why and Plan anyway, not a plan', async () => {
  const context = setup({ planner: { ok: false, notMine: true, reason: 'notes.md: reassignment is owned by another team; hand off' } })
  try {
    const result = await planTicket('PY-1', context, context.io)
    assert.deepEqual(result, { ok: false, phase: 'not-mine' })
    const ticket = context.store.ticket('PY-1')
    assert.equal(ticket.phase, 'not-mine')
    assert.equal(ticket.error, 'notes.md: reassignment is owned by another team; hand off')
    assert.equal(ticket.session_id, 'planner-session')
    assert.equal(ticket.slack_ts, '1.0')
    assert.equal(context.spawned.length, 1)
    const message = context.posted.at(-1)
    assert.match(textOf(message), /PY-1[\s\S]*Looks like this goes to another team[\s\S]*owned by another team/)
    assert.deepEqual(actionIds(message).map((id) => id.split(':').slice(2).join(':')), ['plan-anyway', 'open-session'])
    assert.equal(context.store.lastRun('plan').status, 'ok')
  } finally {
    context.cleanup()
  }
})

test('plan anyway asks the planner to skip the ownership check', async () => {
  const context = setup({ scrutiny: okScrutiny() })
  context.io.spawnSkill = async (options) => {
    context.spawned.push(options)
    if (options.prompt.startsWith('/ticket-planner')) {
      writeFileSync(join(context.folder, 'plan.md'), '#\n')
      return { code: 0, result: okPlanner(context.folder), sessionId: 's1' }
    }
    writeFileSync(join(context.folder, 'alternatives.md'), '#\n')
    return { code: 0, result: okScrutiny(), sessionId: 's2' }
  }
  context.store.updateTicket('PY-1', { brief: { planAnyway: true } })
  try {
    await planTicket('PY-1', context, context.io)
    assert.equal(context.spawned[0].prompt, '/ticket-planner PY-1 --unattended --plan-anyway')
    assert.equal(context.store.ticket('PY-1').phase, 'planned')
  } finally {
    context.cleanup()
  }
})
