import { authHeader } from '../../collect/jira.js'
import { transitionTo } from '../plan/jira-write.js'
import { threadReply } from '../shared/thread.js'

export const LATER_STATUSES = ['ready to test', 'in testing', 'done']

const TARGET = ['Ready To Test']
const isLater = (status) => LATER_STATUSES.includes((status ?? '').toLowerCase())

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

export function createReady({ config, store, notifier, prState = null }, io = {}) {
  const { fetch = globalThis.fetch } = io

  async function say(row, text, { question = '', buttons = [] } = {}) {
    let decisionId = null
    if (buttons.length) decisionId = store.addDecision({ subject: 'ready-to-test', ticketKey: row.ticket_key, question, status: 'pending', options: buttons.map((button) => button.option) })
    const thread = store.reviewThread(row.ticket_key)
    const posted = await notifier.post({ ...threadReply({ text, buttons, decisionId }), threadTs: thread?.ts ?? undefined })
    if (decisionId && posted?.ts) store.setDecisionMessage(decisionId, { channel: posted.channel, ts: posted.ts })
  }

  function codeSubtasks(parentKey) {
    const keys = new Set(store.reviewPrsForTicket(parentKey).map((row) => row.issue_key))
    for (const pr of store.ticketPrs(parentKey)) if (pr.subtask_key) keys.add(pr.subtask_key)
    return keys
  }

  async function isLastCodeSubtask(row) {
    const parent = await readIssue(config, row.ticket_key, { fetch })
    const code = codeSubtasks(row.ticket_key)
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

  async function offerIfReady(repo, prNumber, pr = null) {
    const row = store.reviewPr(repo, prNumber)
    if (!row || row.phase !== 'waiting-review') return
    const state = pr ?? (await prState?.(repo, prNumber))
    if (!state || state.reviewDecision !== 'APPROVED' || (state.openThreads ?? 0) > 0) return
    if (row.ready_offered && row.ready_offered === state.headSha) return
    const text = await label(row)
    await say(row, `#${prNumber} is approved with nothing open.`, {
      question: JSON.stringify({ repo, prNumber }),
      buttons: [{ label: text, option: 'ready-to-test', primary: true }, { label: 'Not now', option: 'not-now' }],
    })
    store.updateReviewPr(repo, prNumber, { readyOffered: state.headSha ?? null })
  }

  const unavailable = (key, outcome) => `${key} couldn't move: Ready To Test isn't available (available: ${(outcome.available ?? []).join(', ')})`

  async function move(repo, prNumber) {
    const row = store.reviewPr(repo, prNumber)
    try {
      const first = await transitionTo(config, row.issue_key, TARGET, { fetch })
      if (!first.ok) return say(row, unavailable(row.issue_key, first))
      const moved = [row.issue_key]
      let note = ''
      if (row.issue_key !== row.ticket_key && (await isLastCodeSubtask(row))) {
        const parent = await transitionTo(config, row.ticket_key, TARGET, { fetch })
        if (parent.ok) moved.push(row.ticket_key)
        else note = ` ${unavailable(row.ticket_key, parent)}`
      }
      await say(row, `Moved ${moved.join(' and ')} to Ready to Test.${note}`)
    } catch (error) {
      await say(row, `Couldn't move ${row.issue_key}: ${error.message}`)
    }
  }

  return { offerIfReady, move }
}
