import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { collectPlans } from '../../collect/plans.js'
import { run as defaultRun } from '../../util/run.js'
import { PLAN_ALLOWED_TOOLS, spawnSkill as defaultSpawnSkill } from '../claude.js'
import { briefMessage, questionsReply, splitReply } from './brief.js'
import { threadReply } from '../shared/thread.js'
import { ensureTicketCheckout } from './checkout.js'
import { suggestMode } from './mode.js'
import { inheritSubtasks } from './subtasks.js'
import { fetchTicketFile, ticketFolderName } from './ticket-file.js'

const LOGAN_REPO = 'PerformYard/Logan'
const BRIEF_OPTIONS = ['open-session', 'refresh', 'approve', 'replan', 'start:hands-off', 'start:checkpoints', 'start:steer']

async function defaultFindPlan(key, config) {
  const { plans } = await collectPlans(config)
  const matches = plans.filter((plan) => plan.key === key)
  const withPlan = matches.find((plan) => plan.files.includes('plan.md'))
  const chosen = withPlan ?? matches[0]
  return chosen ? { dir: chosen.dir, hasPlan: Boolean(withPlan) } : null
}

function sha256Of(path) {
  return existsSync(path) ? createHash('sha256').update(readFileSync(path)).digest('hex') : null
}

function docsFolderFor(config, repo, key, title) {
  const subdir = config.repos?.[repo]?.docsSubdir ?? 'PY'
  return join(config.docsDir, subdir, ticketFolderName(key, title))
}

function orTouches(...results) {
  const flags = {}
  for (const name of ['backend', 'security', 'migrations']) flags[name] = results.some((result) => Boolean(result?.touches?.[name]))
  return flags
}

function skillError(name, spawned) {
  const result = spawned?.result
  if (result && result.ok === true) return null
  return `${name}: ${result?.error ?? spawned?.error ?? 'no result'}`
}

async function postInThread(notifier, store, key, message) {
  const ticket = store.ticket(key)
  return notifier.post({ ...message, threadTs: ticket?.slack_ts ?? undefined })
}

async function fail(key, error, { store, notifier, runId, sessionId }) {
  const updates = { phase: 'failed', error }
  if (sessionId) updates.sessionId = sessionId
  store.updateTicket(key, updates)
  const options = sessionId ? ['open-session', 'replan'] : ['replan']
  const decisionId = store.addDecision({ runId, subject: 'plan-failed', ticketKey: key, question: error, status: 'pending', options })
  const buttons = [
    ...(sessionId ? [{ label: 'Open session', option: 'open-session' }] : []),
    { label: 'Re-plan', option: 'replan' },
  ]
  const ticket = store.ticket(key)
  const posted = await postInThread(notifier, store, key, threadReply({ text: `*${key}* · ${ticket.title ?? ''} couldn't be planned: ${error}`, buttons, decisionId }))
  if (posted?.ts) store.setDecisionMessage(decisionId, { channel: posted.channel, ts: posted.ts })
  store.finishRun(runId, { status: 'failed', error })
  return { ok: false, phase: 'failed' }
}

async function notMine(key, reason, { store, notifier, runId, sessionId }) {
  store.updateTicket(key, { phase: 'not-mine', error: reason, ...(sessionId ? { sessionId } : {}) })
  const options = sessionId ? ['plan-anyway', 'open-session'] : ['plan-anyway']
  const decisionId = store.addDecision({ runId, subject: 'not-mine', ticketKey: key, question: reason, status: 'pending', options })
  const buttons = [
    { label: 'Plan anyway', option: 'plan-anyway', primary: true },
    ...(sessionId ? [{ label: 'Open session', option: 'open-session' }] : []),
  ]
  const ticket = store.ticket(key)
  const text = `*${key}* · ${ticket.title ?? ''}\nLooks like this goes to another team: ${reason}\nNothing was planned. Plan anyway if it's yours.`
  const posted = await postInThread(notifier, store, key, threadReply({ text, buttons, decisionId }))
  if (posted?.ts) {
    store.setDecisionMessage(decisionId, { channel: posted.channel, ts: posted.ts })
    if (!ticket.slack_ts) store.updateTicket(key, { slackChannel: posted.channel, slackTs: posted.ts })
  }
  store.finishRun(runId, { status: 'ok', summary: { key, notMine: reason } })
  return { ok: false, phase: 'not-mine' }
}

function prepareDocs({ config, key, repo, title, existing, previousDir, ticketFile }) {
  const target = existing?.dir ?? docsFolderFor(config, repo, key, title)
  if (previousDir && previousDir !== target && existsSync(previousDir) && !existsSync(join(previousDir, 'plan.md')) && !existsSync(target)) {
    mkdirSync(join(target, '..'), { recursive: true })
    renameSync(previousDir, target)
  }
  mkdirSync(target, { recursive: true })
  writeFileSync(join(target, 'ticket.md'), ticketFile)
  return target
}

export async function planTicket(key, { config, store, notifier }, io = {}) {
  const {
    run = defaultRun,
    spawnSkill = defaultSpawnSkill,
    findPlan = (ticketKey) => defaultFindPlan(ticketKey, config),
    fetchTicket = (ticketKey) => fetchTicketFile(config, ticketKey),
    ensureCheckout = (ticket) => ensureTicketCheckout(ticket, config, { run }),
  } = io
  const runId = store.startRun({ automation: 'plan', trigger: 'queue' })
  const planAnyway = store.ticketBrief(key)?.planAnyway === true
  store.updateTicket(key, { phase: 'planning', error: null })
  const context = { store, notifier, runId, sessionId: null }
  const timeoutMs = (config.automations.plan.planTimeoutMinutes ?? 30) * 60_000
  const logPath = (step) => join(config.automations.logsDir, 'plan', `${key}-${step}.jsonl`)

  let ticketFile
  try {
    ticketFile = await fetchTicket(key)
  } catch (error) {
    return fail(key, `ticket: ${error.message}`, context)
  }

  let repo = store.ticket(key).repo
  const title = store.ticket(key).title ?? key
  let docsDir = null
  let checkout = null
  let planner = null
  let moved = false
  for (;;) {
    try {
      checkout = await ensureCheckout({ key, repo })
    } catch (error) {
      return fail(key, `checkout: ${error.message}`, context)
    }
    const existing = await findPlan(key)
    docsDir = prepareDocs({ config, key, repo, title, existing, previousDir: docsDir, ticketFile })
    store.updateTicket(key, { checkout, docsDir })
    if (existing?.hasPlan) break
    const spawned = await spawnSkill({
      cwd: checkout, prompt: `/ticket-planner ${key} --unattended${planAnyway ? ' --plan-anyway' : ''}`, allowedTools: PLAN_ALLOWED_TOOLS,
      addDirs: [config.docsDir], timeoutMs, logPath: logPath('planner'),
    })
    context.sessionId = spawned.sessionId ?? context.sessionId
    if (spawned.result?.repo === 'Logan' && repo !== LOGAN_REPO && !moved) {
      moved = true
      repo = LOGAN_REPO
      store.updateTicket(key, { repo })
      continue
    }
    if (spawned.result?.notMine) return notMine(key, spawned.result.reason ?? 'the ticket says so', context)
    const error = skillError('ticket-planner', spawned)
    if (error) return fail(key, error, context)
    planner = spawned.result
    if (planner.docsDir) docsDir = planner.docsDir
    break
  }

  const scrutinized = await spawnSkill({
    cwd: checkout, prompt: `/plan-scrutiny ${docsDir} --unattended`, allowedTools: PLAN_ALLOWED_TOOLS,
    addDirs: [config.docsDir], timeoutMs, logPath: logPath('scrutiny'),
  })
  context.sessionId = scrutinized.sessionId ?? context.sessionId
  const scrutinyError = skillError('plan-scrutiny', scrutinized)
  if (scrutinyError) return fail(key, scrutinyError, context)
  const scrutiny = scrutinized.result

  const facts = {
    kind: scrutiny.kind ?? planner?.kind,
    steps: scrutiny.steps ?? planner?.steps ?? 0,
    split: scrutiny.split ?? planner?.split ?? [],
    touches: orTouches(planner, scrutiny),
    openQuestions: scrutiny.openQuestions ?? [],
  }
  for (const [kind, file] of [['plan', 'plan.md'], ['plan-alternative', 'alternatives.md']]) {
    const path = join(docsDir, file)
    store.addArtifact({ runId, ticketKey: key, kind, path, sha256: sha256Of(path), supersedesId: store.lastArtifact(key, kind)?.id ?? null })
  }
  const { planned, unneeded } = inheritSubtasks(
    facts.split.length ? facts.split.map((entry) => ({ position: entry.position, title: entry.title, subtaskKey: entry.subtaskKey })) : [{ position: 1, title }],
    store.ticketPrs(key),
  )
  store.setTicketPrs(key, planned)

  const suggestion = suggestMode(facts, { smallSteps: config.automations.plan.smallSteps })
  const decisionId = store.addDecision({ runId, subject: 'plan-brief', ticketKey: key, question: 'plan brief', status: 'pending', options: BRIEF_OPTIONS })
  const message = briefMessage({
    ticket: { key, title }, jiraSite: config.jiraSite, facts, changes: scrutiny.changes ?? [], openQuestions: facts.openQuestions, suggestion, decisionId,
  })
  const existing = store.ticket(key)
  let thread
  if (existing.slack_ts) {
    thread = { channel: existing.slack_channel, ts: existing.slack_ts }
    await notifier.update({ ...thread, ...message })
    const extra = unneeded.length ? ` Subtasks no longer in the plan (close them if you agree): ${unneeded.join(', ')}.` : ''
    await notifier.post({ ...threadReply({ text: `Re-planned.${extra}` }), threadTs: thread.ts })
  } else {
    const posted = await notifier.post(message)
    thread = posted?.ts ? { channel: posted.channel, ts: posted.ts } : null
    if (thread) store.addSlackMessage({ runId, channel: thread.channel, ts: thread.ts, kind: 'plan-brief' })
  }
  if (thread) {
    store.setDecisionMessage(decisionId, thread)
    await notifier.post({ ...questionsReply(facts.openQuestions), threadTs: thread.ts })
    await notifier.post({ ...splitReply(store.ticketPrs(key)), threadTs: thread.ts })
  }
  store.updateTicket(key, {
    phase: 'planned', docsDir, sessionId: context.sessionId, openQuestions: facts.openQuestions.length,
    suggestedMode: suggestion?.mode ?? null, slackChannel: thread?.channel ?? null, slackTs: thread?.ts ?? null,
    brief: { facts, changes: scrutiny.changes ?? [], openQuestions: facts.openQuestions, suggestion, ...(planAnyway ? { planAnyway } : {}) },
  })
  store.finishRun(runId, { status: 'ok', summary: { key, steps: facts.steps, openQuestions: facts.openQuestions.length, changes: scrutiny.changes ?? [] } })
  return { ok: true, phase: 'planned' }
}

export function createPlanQueue({ store, planOne }) {
  let draining = null

  async function drain() {
    for (;;) {
      const next = store.ticketsInPhases(['queued'])[0]
      if (!next) return
      try {
        await planOne(next.key)
      } catch (error) {
        console.warn(`plan ${next.key} failed: ${error.message}`)
      }
      if (store.ticket(next.key)?.phase === 'queued' || store.ticket(next.key)?.phase === 'planning') {
        store.updateTicket(next.key, { phase: 'failed', error: 'planning stopped unexpectedly' })
      }
    }
  }

  return {
    wake() {
      draining ??= drain().finally(() => { draining = null })
      return draining
    },
    idle() {
      return draining ?? Promise.resolve()
    },
  }
}
