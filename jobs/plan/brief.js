const QUESTION_LINES = 3
const MODE_LABELS = { 'hands-off': 'Hands-off', checkpoints: 'Checkpoints', steer: 'Steer' }
const START_MODES = ['hands-off', 'checkpoints', 'steer']

const section = (text) => ({ type: 'section', text: { type: 'mrkdwn', text } })
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`

function button(decisionId, { label, option, primary = false }) {
  const element = { type: 'button', text: { type: 'plain_text', text: label }, action_id: `decision:${decisionId}:${option}`, value: option }
  if (primary) element.style = 'primary'
  return element
}

const actions = (decisionId, list) => ({ type: 'actions', elements: list.map((entry) => button(decisionId, entry)) })

function prCount(split) {
  const count = Math.max(split?.length ?? 0, 1)
  return count > 1 ? `${count} PRs (stacked)` : '1 PR'
}

export function briefMessage({ ticket, facts, changes = [], openQuestions = [], suggestion = null, decisionId, phase = 'planned' }) {
  const status = phase === 'approved' ? 'Approved' : 'Planned'
  const lines = [
    `*${ticket.key}* · ${ticket.title}`,
    `${status} · ${prCount(facts.split)} · ${plural(facts.steps, 'step')} · ${plural(openQuestions.length, 'open question')}`,
    ...changes.map((change) => `Changed: ${change}`),
    ...openQuestions.slice(0, QUESTION_LINES).map((question) => `Open: ${question}`),
  ]
  if (openQuestions.length > QUESTION_LINES) lines.push(`+${openQuestions.length - QUESTION_LINES} more`)
  if (suggestion && openQuestions.length === 0) lines.push(`Suggest: ${MODE_LABELS[suggestion.mode]} (${suggestion.reason})`)

  const buttons = [{ label: 'Open session', option: 'open-session' }]
  if (phase !== 'approved') buttons.push({ label: 'Approve', option: 'approve' })
  buttons.push({ label: 'Re-plan', option: 'replan' })
  if (openQuestions.length === 0) {
    for (const mode of START_MODES) buttons.push({ label: MODE_LABELS[mode], option: `start:${mode}`, primary: suggestion?.mode === mode })
  }
  return {
    text: `${ticket.key} · ${ticket.title}: ${status.toLowerCase()}`,
    blocks: [section(lines.join('\n')), actions(decisionId, buttons)],
  }
}

export function threadReply({ text, buttons = [], decisionId = null }) {
  const blocks = [section(text)]
  if (buttons.length) blocks.push(actions(decisionId, buttons))
  return { text, blocks }
}
