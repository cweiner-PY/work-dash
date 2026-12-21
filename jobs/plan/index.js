import { fetchByKeys as defaultFetchByKeys } from '../../collect/jira.js'
import { createSlackListener } from '../../slack/listener.js'
import { run as defaultRun } from '../../util/run.js'
import { handleAction as defaultHandleAction, reoffer } from './actions.js'
import { briefMessage, findingText } from './brief.js'
import { threadReply } from '../shared/thread.js'
import { removeTicketCheckout } from './checkout.js'
import { watchTickets } from './watch.js'

const STAND_DOWN_TEXT = {
  'started-outside': 'This ticket was started outside work-dash, so work-dash stepped back. Its phase now follows Jira.',
  unassigned: 'Stood down: this ticket is no longer assigned to you.',
  'left-sprint': 'Stood down: this ticket left the active sprint.',
}

async function post(notifier, ticket, text, { buttons = [], decisionId = null } = {}) {
  if (!ticket.slack_ts) return null
  return notifier.post({ ...threadReply({ text, buttons, decisionId }), threadTs: ticket.slack_ts })
}

async function redrawBrief(key, { store, config, notifier }, statusText) {
  const ticket = store.ticket(key)
  const brief = store.ticketBrief(key)
  if (!ticket.slack_ts || !brief) return
  const message = briefMessage({
    ticket: { key, title: ticket.title ?? key }, jiraSite: config.jiraSite, facts: { ...brief.facts, split: store.ticketPrs(key) },
    changes: brief.changes ?? [], openQuestions: brief.openQuestions ?? [], decisionId: null, statusText,
  })
  await notifier.update({ channel: ticket.slack_channel, ts: ticket.slack_ts, ...message })
}

export function defaultStandDown(deps) {
  const { store, notifier, builds = null, config } = deps
  const removeCheckout = deps.removeCheckout ?? ((key) => removeTicketCheckout(store.ticket(key), config, { run: deps.run ?? defaultRun }))
  return async (key, reason) => {
    const ticket = store.ticket(key)
    store.expireDecisions(key)
    if (reason === 'done') {
      if (ticket.phase === 'building') {
        await builds?.stop(key)
        return
      }
      let note = 'checkout removed'
      try {
        await removeCheckout(key)
      } catch (error) {
        note = `the checkout couldn't be removed: ${error.message}`
      }
      store.updateTicket(key, { phase: 'done' })
      await redrawBrief(key, deps, 'Done')
      await post(notifier, ticket, `Done in Jira · ${note}.`)
      return
    }
    store.updateTicket(key, { phase: reason === 'started-outside' ? 'handed-off' : 'stood-down', error: reason })
    await redrawBrief(key, deps, reason === 'started-outside' ? 'Started outside work-dash' : 'Stood down')
    await post(notifier, ticket, STAND_DOWN_TEXT[reason] ?? `Stood down: ${reason}.`)
  }
}

export function defaultComeBack(deps) {
  const { store, notifier } = deps
  return async (key) => {
    store.updateTicket(key, { phase: 'planned', error: null })
    await reoffer(key, 'planned', deps)
    await post(notifier, store.ticket(key), 'This ticket is back in the sprint and assigned to you, so its plan is offered again. Re-plan if it has gone stale.')
  }
}

const RECOVER = {
  planning: { phase: 'failed', subject: 'plan-failed', text: 'work-dash restarted while planning, so the plan didn’t finish.', buttons: [{ label: 'Re-plan', option: 'replan', primary: true }, { label: 'Open session', option: 'open-session' }] },
  building: { phase: 'stopped', subject: 'checkpoint', text: 'work-dash restarted during the build, so it stopped. Continue picks up the unfinished PR.', buttons: [{ label: 'Continue', option: 'continue', primary: true }, { label: 'Open session', option: 'open-session' }] },
}
RECOVER['build-queued'] = { ...RECOVER.building, text: 'work-dash restarted while this build was queued. Continue starts it.' }

const FIXABLE_PHASES = new Set(['ready-to-ship', 'building', 'build-queued', 'stopped', 'waiting'])

async function reofferDroppedFixes({ store, notifier }) {
  let reoffered = 0
  for (const row of store.droppedFixes()) {
    const ticket = store.ticket(row.ticket_key)
    if (!ticket || !FIXABLE_PHASES.has(ticket.phase)) continue
    const number = Number(row.answer.split(':')[1])
    const options = [`fix:${number}`, `skip:${number}`, 'open-session']
    const buttons = [{ label: 'Fix', option: options[0], primary: true }, { label: 'Skip', option: options[1] }, { label: 'Open session', option: 'open-session' }]
    const text = `work-dash restarted before this fix ran. Fix it again or skip it.\n${findingText({ ...JSON.parse(row.question), n: number })}`
    const decisionId = store.addDecision({ subject: 'finding', ticketKey: row.ticket_key, question: row.question, status: 'pending', options })
    const posted = await post(notifier, ticket, text, { buttons, decisionId })
    if (posted?.ts) store.setDecisionMessage(decisionId, { channel: posted.channel, ts: posted.ts })
    store.markDecisionDone(row.id)
    reoffered += 1
  }
  return reoffered
}

export async function recoverTickets({ store, notifier }) {
  const rows = store.ticketsInPhases(Object.keys(RECOVER))
  for (const row of rows) {
    const recovery = RECOVER[row.phase]
    store.expireDecisions(row.key)
    store.updateTicket(row.key, { phase: recovery.phase, error: 'interrupted' })
    const options = recovery.buttons.map((button) => button.option)
    const decisionId = store.addDecision({ subject: recovery.subject, ticketKey: row.key, question: recovery.text, status: 'pending', options })
    const posted = await post(notifier, row, recovery.text, { buttons: recovery.buttons, decisionId })
    if (posted?.ts) store.setDecisionMessage(decisionId, { channel: posted.channel, ts: posted.ts })
  }
  return rows.length + await reofferDroppedFixes({ store, notifier })
}

export async function runPlanWatch(
  { config, store, trigger, getBoard, onQueued, standDown, comeBack },
  { fetchByKeys = defaultFetchByKeys } = {},
) {
  const runId = store.startRun({ automation: 'plan-watch', trigger })
  try {
    const summary = await watchTickets({ config, store, getBoard, fetchByKeys, onQueued, standDown, comeBack })
    store.finishRun(runId, { status: 'ok', summary })
  } catch (error) {
    store.finishRun(runId, { status: 'failed', error: error.message })
  }
}

export function startButtonListener(
  { config, store, notifier, wakePlans, builds = null, dry },
  { createListener = createSlackListener, handleAction = defaultHandleAction } = {},
) {
  if (dry || !config.slack?.appToken || !config.slack?.userId) return { state: () => null, stop: () => {} }
  const listener = createListener({
    appToken: config.slack.appToken,
    userId: config.slack.userId,
    onAction: (action) => handleAction(action, { config, store, notifier, wakePlans, builds }),
  })
  listener.start()
  return { state: () => listener.state(), stop: () => listener.stop() }
}
