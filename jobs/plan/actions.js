import { existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { launchScript, q } from '../../actions/open.js'
import { briefMessage, questionsReply, threadReply } from './brief.js'
import { suggestMode } from './mode.js'
import { shipTicket as defaultShipTicket } from './ship.js'
import { ensureSubtasks, inheritSubtasks } from './subtasks.js'

const REPEATABLE = new Set(['open-session', 'refresh'])
const ALL_BRIEF_OPTIONS = ['open-session', 'refresh', 'approve', 'replan', 'start:hands-off', 'start:checkpoints', 'start:steer']
const MODE_LABELS = { 'hands-off': 'Hands-off', checkpoints: 'Checkpoints', steer: 'Steer' }

function section(markdown, heading) {
  const match = new RegExp(`^## ${heading}\\s*$`, 'm').exec(markdown)
  if (!match) return ''
  const rest = markdown.slice(match.index + match[0].length)
  const end = rest.search(/^(## |---\s*$)/m)
  return end === -1 ? rest : rest.slice(0, end)
}

function plain(text) {
  const bolded = /^\*\*(.+?)\.?\*\*\s*(.*)$/.exec(text.trim())
  if (bolded) return `${bolded[1].replace(/\.$/, '')} — ${bolded[2]}`.trim()
  return text.replaceAll('**', '').trim()
}

export function planFacts(markdown) {
  const steps = (markdown.match(/^### Step /gm) ?? []).length
  const split = []
  for (const line of section(markdown, 'PR split').split('\n')) {
    const match = /^(\d+)\.\s+\*\*(.+?)\*\*/.exec(line)
    if (!match) continue
    const keyed = /^([A-Z][A-Z0-9]*-\d+)\s+—\s+(.+)$/.exec(match[2])
    split.push({ position: Number(match[1]), title: keyed ? keyed[2] : match[2], subtaskKey: keyed ? keyed[1] : null })
  }
  const openQuestions = []
  for (const line of section(markdown, 'Open questions').split('\n')) {
    const match = /^(?:\d+\.|[-*])\s+(.+)$/.exec(line)
    if (match) openQuestions.push(plain(match[1]))
  }
  return { steps, split, openQuestions }
}

function briefOptions(phase) {
  return phase === 'approved' ? ALL_BRIEF_OPTIONS.filter((option) => option !== 'approve') : ALL_BRIEF_OPTIONS
}

export async function reoffer(key, phase, { store, config, notifier }, { withButtons = true } = {}) {
  const ticket = store.ticket(key)
  const brief = store.ticketBrief(key) ?? { facts: { steps: 0 }, changes: [], openQuestions: [], suggestion: null }
  store.expireDecisions(key)
  const decisionId = withButtons
    ? store.addDecision({ subject: 'plan-brief', ticketKey: key, question: 'plan brief', status: 'pending', options: briefOptions(phase), slackChannel: ticket.slack_channel, slackTs: ticket.slack_ts })
    : null
  const message = briefMessage({
    ticket: { key, title: ticket.title ?? key }, jiraSite: config.jiraSite,
    facts: { ...brief.facts, split: store.ticketPrs(key) }, changes: brief.changes ?? [], openQuestions: brief.openQuestions ?? [],
    suggestion: brief.suggestion ?? null, decisionId, phase,
  })
  if (ticket.slack_ts) await notifier.update({ channel: ticket.slack_channel, ts: ticket.slack_ts, ...message })
  return decisionId
}

const reply = (notifier, ticket, text) => notifier.post({ ...threadReply({ text }), threadTs: ticket.slack_ts ?? undefined })

async function approve(key, deps) {
  const { store, notifier } = deps
  const ticket = store.ticket(key)
  const outcome = await ensureSubtasks(key, deps)
  if (!outcome.ok) {
    await reoffer(key, ticket.phase, deps)
    const sofar = outcome.created.length ? ` Created before it failed: ${outcome.created.join(', ')}.` : ''
    await reply(notifier, ticket, `Approve failed: ${outcome.error}.${sofar} Nothing else changed; Approve again to retry.`)
    return {}
  }
  store.updateTicket(key, { phase: 'approved' })
  await reoffer(key, 'approved', deps)
  await reply(notifier, ticket, `Approved · ${subtaskSummary(outcome)}. The ticket stays in To Do until you start it.`)
  return {}
}

export function subtaskSummary({ created, existed, single }) {
  if (single) return 'one PR, no subtasks'
  const plural = created.length === 1 ? 'subtask' : 'subtasks'
  return `${created.length} ${plural} created${created.length ? ` (${created.join(', ')})` : ''}${existed ? `, ${existed} already existed` : ''}`
}

async function openSession(key, { store, config, launch }) {
  const ticket = store.ticket(key)
  if (!ticket.session_id || !ticket.checkout) return { ephemeral: 'No session to open yet.' }
  const naming = { title: `${key} — ${ticket.title ?? ''} · plan session`, titleOnly: true }
  const script = `#!/bin/bash\nexport CLAUDE_CODE_DISABLE_TERMINAL_TITLE=1\ncd ${q(ticket.checkout)} || exit 1\nclaude --resume ${q(ticket.session_id)}\n`
  const launched = await (launch ?? launchScript)({ script, name: key, naming, config, skill: null, slot: { dir: ticket.checkout } })
  return launched?.ok === false ? { ephemeral: launched.message } : {}
}

async function refresh(key, deps) {
  const { store, config, notifier } = deps
  const ticket = store.ticket(key)
  const planPath = join(ticket.docs_dir ?? '', 'plan.md')
  if (!ticket.docs_dir || !existsSync(planPath)) return { ephemeral: 'No plan.md to read.' }
  const facts = planFacts(readFileSync(planPath, 'utf8'))
  const previous = store.ticketBrief(key) ?? {}
  if (facts.split.length) store.setTicketPrs(key, inheritSubtasks(facts.split, store.ticketPrs(key)).planned)
  const merged = { ...previous.facts, steps: facts.steps, openQuestions: facts.openQuestions }
  const suggestion = suggestMode({ ...merged, touches: previous.facts?.touches ?? {} }, { smallSteps: config.automations.plan.smallSteps })
  store.updateTicket(key, {
    openQuestions: facts.openQuestions.length, suggestedMode: suggestion?.mode ?? null,
    brief: { ...previous, facts: merged, openQuestions: facts.openQuestions, suggestion },
  })
  const decision = store.pendingDecisions(key).find((row) => row.subject === 'plan-brief')
  const message = briefMessage({
    ticket: { key, title: ticket.title ?? key }, jiraSite: config.jiraSite, facts: { ...merged, split: store.ticketPrs(key) },
    changes: previous.changes ?? [], openQuestions: facts.openQuestions, suggestion, decisionId: decision?.id ?? null, phase: ticket.phase,
  })
  if (ticket.slack_ts) await notifier.update({ channel: ticket.slack_channel, ts: ticket.slack_ts, ...message })
  await notifier.post({ ...questionsReply(facts.openQuestions), threadTs: ticket.slack_ts ?? undefined })
  return {}
}

async function replan(key, deps) {
  const { store, notifier, wakePlans } = deps
  const ticket = store.ticket(key)
  if (ticket.docs_dir) {
    const stamp = new Date().toISOString().replaceAll(':', '-')
    const target = join(ticket.docs_dir, 'superseded', stamp)
    for (const file of ['plan.md', 'alternatives.md']) {
      const path = join(ticket.docs_dir, file)
      if (!existsSync(path)) continue
      mkdirSync(target, { recursive: true })
      renameSync(path, join(target, file))
    }
  }
  await reoffer(key, ticket.phase, deps, { withButtons: false })
  store.updateTicket(key, { phase: 'queued', error: null })
  await reply(notifier, ticket, 'Re-planning. The old plan is kept in the docs folder under superseded/.')
  wakePlans?.()
  return {}
}

async function startBuild(key, mode, deps) {
  const { store, config, notifier } = deps
  const ticket = store.ticket(key)
  const brief = store.ticketBrief(key) ?? { facts: { steps: 0 } }
  store.expireDecisions(key)
  if (ticket.slack_ts) {
    const message = briefMessage({
      ticket: { key, title: ticket.title ?? key }, jiraSite: config.jiraSite, facts: { ...brief.facts, split: store.ticketPrs(key) },
      changes: brief.changes ?? [], openQuestions: brief.openQuestions ?? [], decisionId: null, phase: 'building', statusText: `Building · ${MODE_LABELS[mode]}`,
    })
    await notifier.update({ channel: ticket.slack_channel, ts: ticket.slack_ts, ...message })
  }
  const started = await deps.builds.start(key, mode)
  if (started?.ok === false) await reoffer(key, ticket.phase, deps)
  return {}
}

function patternHandler(option) {
  const started = /^start:(hands-off|checkpoints|steer)$/.exec(option)
  if (started) return (key, deps) => startBuild(key, started[1], deps)
  if (option === 'continue') return async (key, deps) => { await deps.builds.continue(key); return {} }
  if (option === 'stop') return async (key, deps) => { await deps.builds.stop(key); return {} }
  const fix = /^fix:(\d+)$/.exec(option)
  if (fix) return async (key, deps) => { await deps.builds.fix(key, Number(fix[1])); return {} }
  if (/^skip:\d+$/.test(option)) return async (key, deps) => { await deps.builds.findingAnswered(key); return {} }
  return null
}

async function ship(key, deps) {
  const { store, notifier } = deps
  const ticket = store.ticket(key)
  const outcome = await (deps.shipTicket ?? defaultShipTicket)(key, deps)
  const done = outcome.done.length ? `\nDone: ${outcome.done.join('; ')}.` : ''
  const skipped = outcome.skipped?.length ? `\nSkipped: ${outcome.skipped.join('; ')}.` : ''
  if (outcome.ok) {
    await reply(notifier, ticket, `*Shipped*${done}${skipped}`)
    return {}
  }
  const decisionId = store.addDecision({ subject: 'ship', ticketKey: key, question: 'ship retry', status: 'pending', options: ['ship', 'open-session'] })
  const text = `*Ship it partly failed*\nFailed: ${outcome.failed.join('; ')}.${done}${skipped}\nShip it again runs only what failed.`
  const posted = await notifier.post({
    ...threadReply({ text, decisionId, buttons: [{ label: 'Ship it', option: 'ship', primary: true }, { label: 'Open session', option: 'open-session' }] }),
    threadTs: ticket.slack_ts ?? undefined,
  })
  if (posted?.ts) store.setDecisionMessage(decisionId, { channel: posted.channel, ts: posted.ts })
  return {}
}

async function planAnyway(key, { store, notifier, wakePlans }) {
  const ticket = store.ticket(key)
  store.updateTicket(key, { phase: 'queued', error: null, brief: { ...(store.ticketBrief(key) ?? {}), planAnyway: true } })
  await reply(notifier, ticket, 'Planning it anyway.')
  wakePlans?.()
  return {}
}

const HANDLERS = { approve, replan, 'open-session': openSession, refresh, ship, 'plan-anyway': planAnyway }

function chosenLabel(blocks, actionId, option) {
  for (const block of blocks) {
    const button = (block.elements ?? []).find((element) => element.action_id === actionId)
    if (button) return button.text?.text ?? option
  }
  return option
}

async function closeThreadReply(action, decision, deps) {
  const { channel, messageTs, messageBlocks, messageText, decisionId, option } = action
  if (decision.subject === 'plan-brief' || !channel || !messageTs || !Array.isArray(messageBlocks)) return
  const prefix = `decision:${decisionId}:`
  const label = chosenLabel(messageBlocks, `${prefix}${option}`, option)
  const time = (deps.now?.() ?? new Date()).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
  const kept = messageBlocks.filter((block) => !(block.type === 'actions' && block.elements?.some((element) => element.action_id?.startsWith(prefix))))
  const blocks = [...kept, { type: 'context', elements: [{ type: 'mrkdwn', text: `✓ ${label} · ${time}` }] }]
  try {
    await deps.notifier.update({ channel, ts: messageTs, text: messageText ?? label, blocks })
  } catch (error) {
    console.warn(`could not close decision ${decisionId}'s buttons: ${error.message}`)
  }
}

export async function handleAction(action, deps) {
  const { decisionId, option } = action
  const { store } = deps
  const decision = store.decision(decisionId)
  if (!decision) return { ephemeral: 'Already handled.' }
  if (!(decision.options ?? []).includes(option)) return { ephemeral: 'That button isn’t available here.' }
  const handler = HANDLERS[option] ?? patternHandler(option)
  if (!handler) return { ephemeral: 'That button isn’t available here.' }
  if (REPEATABLE.has(option)) {
    if (decision.status !== 'pending') return { ephemeral: 'Already handled.' }
    return handler(decision.ticket_key, deps)
  }
  const answered = store.answerDecision(decisionId, { answer: option, via: 'slack' })
  if (!answered.ok) return { ephemeral: 'Already handled.' }
  await closeThreadReply(action, decision, deps)
  return handler(decision.ticket_key, deps)
}
