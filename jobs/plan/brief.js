const SECTION_LIMIT = 2900
const MODE_LABELS = { 'hands-off': 'Hands-off', checkpoints: 'Checkpoints', steer: 'Steer' }
const START_MODES = ['hands-off', 'checkpoints', 'steer']

const section = (text) => ({ type: 'section', text: { type: 'mrkdwn', text } })
const context = (text) => ({ type: 'context', elements: [{ type: 'mrkdwn', text }] })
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

function chunkedSections(heading, lines) {
  const blocks = []
  let current = heading
  for (const line of lines) {
    if (current.length + line.length + 1 > SECTION_LIMIT) {
      blocks.push(section(current))
      current = line
    } else {
      current = `${current}\n${line}`
    }
  }
  blocks.push(section(current))
  return blocks
}

export function briefMessage({ ticket, jiraSite, facts, changes = [], openQuestions = [], suggestion = null, decisionId, phase = 'planned', statusText = null }) {
  const status = statusText ?? (phase === 'approved' ? 'Approved' : 'Planned')
  const link = jiraSite ? `<${jiraSite}/browse/${ticket.key}|${ticket.key}>` : ticket.key
  const lines = [`*${link}* · ${ticket.title}`, ...changes.map((change) => `Changed: ${change}`)]
  if (suggestion && openQuestions.length === 0 && !statusText) lines.push(`Suggest: ${MODE_LABELS[suggestion.mode]} (${suggestion.reason})`)

  const blocks = [
    section(lines.join('\n')),
    context(`${status} · ${prCount(facts.split)} · ${plural(facts.steps, 'step')} · ${plural(openQuestions.length, 'open question')}`),
  ]
  if (decisionId != null) {
    const buttons = [{ label: 'Open session', option: 'open-session' }, { label: 'Refresh', option: 'refresh' }]
    if (phase !== 'approved') buttons.push({ label: 'Approve', option: 'approve' })
    buttons.push({ label: 'Re-plan', option: 'replan' })
    if (openQuestions.length === 0) {
      for (const mode of START_MODES) buttons.push({ label: MODE_LABELS[mode], option: `start:${mode}`, primary: suggestion?.mode === mode })
    }
    blocks.push(actions(decisionId, buttons))
  }
  return { text: `${ticket.key} · ${ticket.title}: ${status.toLowerCase()}`, blocks }
}

const MAX_QUESTIONS = 20
const TOPIC_LIMIT = 80

function splitTopic(question) {
  const bolded = /^\*\*(.+?)\.?\*\*\s*(.*)$/s.exec(question)
  if (bolded) return { topic: bolded[1].replace(/\.$/, ''), detail: bolded[2] }
  for (const separator of [' — ', ': ']) {
    const at = question.indexOf(separator)
    if (at > 0 && at <= TOPIC_LIMIT) return { topic: question.slice(0, at), detail: question.slice(at + separator.length) }
  }
  return { topic: null, detail: question }
}

const clip = (text) => (text.length > SECTION_LIMIT ? `${text.slice(0, SECTION_LIMIT - 1)}…` : text)

export function questionsReply(openQuestions) {
  if (openQuestions.length === 0) return { text: 'Open questions: 0', blocks: [section('*Open questions*\nNone.')] }
  const blocks = [section('*Open questions*')]
  openQuestions.slice(0, MAX_QUESTIONS).forEach((question, index) => {
    if (index > 0) blocks.push({ type: 'divider' })
    const { topic, detail } = splitTopic(question)
    blocks.push(section(clip(topic ? `*${index + 1}. ${topic}*\n${detail}` : `*${index + 1}.* ${detail}`)))
  })
  if (openQuestions.length > MAX_QUESTIONS) blocks.push(section(`+${openQuestions.length - MAX_QUESTIONS} more in plan.md`))
  return { text: `Open questions: ${openQuestions.length}`, blocks }
}

export function splitReply(prs) {
  if (prs.length <= 1) return { text: 'PR split: one PR', blocks: [section('*PR split*\nOne PR, no subtasks.')] }
  const lines = prs.map((pr) => `${pr.position}. ${pr.subtask_key ?? 'new subtask'} — ${pr.title}`)
  return { text: `PR split: ${prs.length} PRs`, blocks: chunkedSections('*PR split* (stacked)', lines) }
}

const FINDING_LABELS = [['issue', 'Issue'], ['repro', 'Repro'], ['fix', 'Fix'], ['precedent', 'Precedent'], ['why', 'Why it’s yours']]

export function findingText(finding) {
  const where = finding.file ? `\`${finding.file}\`` : null
  if (!finding.issue) return clip(`*Finding ${finding.n}* (PR ${finding.position}): ${finding.finding ?? ''}\n_${finding.analysis ?? ''}_${where ? ` · ${where}` : ''}`)
  const lines = [[`*Finding ${finding.n}*`, finding.position ? `PR ${finding.position}` : null, finding.priority].filter(Boolean).join(' · ')]
  for (const [field, label] of FINDING_LABELS) {
    if (finding[field]) lines.push(`*${label}:* ${finding[field]}`)
  }
  if (where) lines.push(where)
  return clip(lines.join('\n'))
}

export function threadReply({ text, buttons = [], decisionId = null }) {
  const blocks = [section(text)]
  if (buttons.length) blocks.push(actions(decisionId, buttons))
  return { text, blocks }
}
