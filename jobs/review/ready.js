import { myPrOfBranch } from '../../actions/slot.js'
import { authHeader } from '../../collect/jira.js'
import { transitionTo } from '../plan/jira-write.js'
import { threadReply } from '../shared/thread.js'

export const LATER_STATUSES = ['ready to test', 'in testing', 'ready to merge', 'done']

const TARGET = ['Ready To Test']
const TICKET_KEY = /^[A-Z][A-Z0-9]*-\d+/
const isLater = (status) => LATER_STATUSES.includes((status ?? '').toLowerCase())
const escapeSlack = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

export async function readIssue(config, key, { fetch = globalThis.fetch } = {}) {
  const response = await fetch(`${config.jiraSite}/rest/api/3/issue/${key}?fields=status,parent,subtasks`, {
    method: 'GET', headers: { Authorization: authHeader(config), Accept: 'application/json' },
  })
  if (!response.ok) throw new Error(`Jira ${response.status} reading ${key}`)
  const { fields = {} } = await response.json()
  return {
    status: fields.status?.name ?? null,
    parentKey: fields.parent?.key ?? null,
    subtasks: (fields.subtasks ?? []).map((subtask) => ({ key: subtask.key, status: subtask.fields?.status?.name ?? null })),
  }
}

export function createReady({ config, store, notifier, prState = null, getBoard = null }, io = {}) {
  const { fetch = globalThis.fetch } = io

  async function say(row, text, { question = '', buttons = [] } = {}) {
    let decisionId = null
    if (buttons.length) decisionId = store.addDecision({ subject: 'ready-to-test', ticketKey: row.ticket_key, question, status: 'pending', options: buttons.map((button) => button.option) })
    const thread = store.reviewThread(row.ticket_key)
    const posted = await notifier.post({ ...threadReply({ text, buttons, decisionId }), threadTs: thread?.ts ?? undefined })
    if (decisionId && posted?.ts) store.setDecisionMessage(decisionId, { channel: posted.channel, ts: posted.ts })
  }

  async function codeSubtasks(parentKey) {
    const keys = new Set(store.reviewPrsForTicket(parentKey).map((row) => row.issue_key))
    for (const pr of store.ticketPrs(parentKey)) if (pr.subtask_key) keys.add(pr.subtask_key)
    const board = getBoard ? await getBoard() : null
    for (const item of board?.items ?? []) {
      if (item.key !== parentKey) continue
      for (const branch of item.branches ?? []) {
        const pr = myPrOfBranch(branch)
        const key = (pr?.headRefName ?? branch.name ?? '').match(TICKET_KEY)?.[0]
        if (pr && key) keys.add(key)
      }
    }
    return keys
  }

  async function isLastCodeSubtask(row) {
    const parent = await readIssue(config, row.ticket_key, { fetch })
    const code = await codeSubtasks(row.ticket_key)
    return parent.subtasks
      .filter((subtask) => subtask.key !== row.issue_key && code.has(subtask.key))
      .every((subtask) => isLater(subtask.status))
  }

  async function label(row) {
    const move = `Move ${row.issue_key} to Ready to Test`
    if (row.issue_key === row.ticket_key) return move
    try {
      return (await isLastCodeSubtask(row)) ? `${move} (and ${row.ticket_key}: last one)` : move
    } catch (error) {
      console.warn(`ready ${row.repo}#${row.pr_number}: ${error.message}`)
      return move
    }
  }

  const jiraLink = (key) => (config.jiraSite ? `<${config.jiraSite}/browse/${key}|${key}>` : key)
  const titled = (key, title) => (title ? `${jiraLink(key)} · ${escapeSlack(title)}` : jiraLink(key))

  async function ticketLine(row) {
    const board = getBoard ? await getBoard().catch(() => null) : null
    const item = (board?.items ?? []).find((entry) => entry.key === row.ticket_key)
    if (row.issue_key === row.ticket_key) {
      return item?.title ? `*${jiraLink(row.issue_key)}* · ${escapeSlack(item.title)}` : `*${jiraLink(row.issue_key)}*`
    }
    const subtask = (item?.subtasks ?? []).find((entry) => entry.key === row.issue_key)
    const own = subtask?.summary ? `*${jiraLink(row.issue_key)}* · ${escapeSlack(subtask.summary)}` : `*${jiraLink(row.issue_key)}*`
    return `${own} (under ${titled(row.ticket_key, item?.title)})`
  }

  async function offerIfReady(repo, prNumber, pr = null) {
    const row = store.reviewPr(repo, prNumber)
    if (!row || row.phase !== 'waiting-review') return
    const state = pr ?? (await prState?.(repo, prNumber))
    if (!state || state.reviewDecision !== 'APPROVED' || (state.openThreads ?? 0) > 0) return
    if (state.lastReviewAt && !(Date.parse(state.lastReviewAt) <= Date.parse(row.last_handled_at ?? ''))) return
    const reviewedAt = state.lastReviewAt ?? row.last_handled_at
    if (row.ready_offered && !(Date.parse(reviewedAt ?? '') > Date.parse(row.ready_offered))) return
    let issue
    try {
      issue = await readIssue(config, row.issue_key, { fetch })
    } catch (error) {
      console.warn(`ready ${repo}#${prNumber}: ${error.message}`)
      return
    }
    if (isLater(issue.status)) {
      store.updateReviewPr(repo, prNumber, { phase: 'ready-to-test' })
      return
    }
    const text = await label(row)
    const prLink = state.url ? `<${state.url}|#${prNumber}>` : `#${prNumber}`
    await say(row, `${await ticketLine(row)}\n${prLink} is approved with nothing open.`, {
      question: JSON.stringify({ repo, prNumber }),
      buttons: [{ label: text, option: 'ready-to-test', primary: true }, { label: 'Not now', option: 'not-now' }],
    })
    store.updateReviewPr(repo, prNumber, { readyOffered: reviewedAt ?? null })
  }

  const unavailable = (key, outcome) => `${key} couldn't move: Ready To Test isn't available (available: ${(outcome.available ?? []).join(', ')})`

  function stillReady(row, state) {
    if (!state || state.reviewDecision !== 'APPROVED' || (state.openThreads ?? 0) > 0) return false
    return !(Date.parse(state.lastReviewAt ?? '') > Date.parse(row.ready_offered ?? row.last_handled_at ?? ''))
  }

  async function move(repo, prNumber) {
    const row = store.reviewPr(repo, prNumber)
    if (prState) {
      let state
      try {
        state = await prState(repo, prNumber, { fresh: true })
      } catch {
        return say(row, `Couldn't check #${prNumber} on GitHub, so ${row.issue_key} stays where it is.`)
      }
      if (!state) return say(row, `Couldn't check #${prNumber} on GitHub, so ${row.issue_key} stays where it is.`)
      if (!stillReady(row, state)) return say(row, `#${prNumber} has new review activity since this was posted, so ${row.issue_key} stays where it is.`)
    }
    let current
    try {
      current = await readIssue(config, row.issue_key, { fetch })
    } catch (error) {
      return say(row, `Couldn't move ${row.issue_key}: ${error.message}`)
    }
    if (isLater(current.status)) {
      store.updateReviewPr(repo, prNumber, { phase: 'ready-to-test' })
      return say(row, `${row.issue_key} is already ${current.status}, so it stays where it is.`)
    }
    const moved = []
    let note = ''
    try {
      const first = await transitionTo(config, row.issue_key, TARGET, { fetch })
      if (!first.ok) return say(row, unavailable(row.issue_key, first))
      moved.push(row.issue_key)
      store.updateReviewPr(repo, prNumber, { phase: 'ready-to-test' })
      if (row.issue_key !== row.ticket_key && (await isLastCodeSubtask(row))) {
        const parent = await transitionTo(config, row.ticket_key, TARGET, { fetch })
        if (parent.ok) moved.push(row.ticket_key)
        else note = ` ${unavailable(row.ticket_key, parent)}`
      }
    } catch (error) {
      if (moved.length === 0) return say(row, `Couldn't move ${row.issue_key}: ${error.message}`)
      note = ` Couldn't check ${row.ticket_key}: ${error.message}`
    }
    await say(row, `Moved ${moved.join(' and ')} to Ready to Test.${note}`)
  }

  return { offerIfReady, move }
}
