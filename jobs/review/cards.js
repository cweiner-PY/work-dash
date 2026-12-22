import { findingButtons } from '../shared/thread.js'

const CARD_LIMIT = 2900
const CATEGORIES = [
  ['issue', 'Issue', 'issues'],
  ['question', 'Question', 'questions'],
  ['suggestion', 'Suggestion', 'suggestions'],
  ['nit', 'Nit', 'nits'],
]

const counted = (count, singular, plural) => `${count} ${count === 1 ? singular : plural}`

export function roundHeader({ round, prNumber, comments, filtered = {} }) {
  const reviewers = [...new Set(comments.map((comment) => comment.reviewer).filter(Boolean))]
  const byCategory = CATEGORIES
    .map(([category, , plural]) => [comments.filter((comment) => comment.category === category).length, category, plural])
    .filter(([count]) => count > 0)
    .map(([count, category, plural]) => counted(count, category, plural))
  let text = `Round ${round} · #${prNumber} · ${counted(comments.length, 'comment', 'comments')}`
  if (reviewers.length) text += ` from ${reviewers.join(', ')}`
  if (byCategory.length) text += ` (${byCategory.join(', ')})`
  const skippedParts = [
    [filtered.outdated ?? 0, 'outdated'],
    [filtered.replied ?? 0, 'already replied'],
    [filtered.bots ?? 0, 'from bots'],
  ].filter(([count]) => count > 0)
  const skipped = skippedParts.reduce((total, [count]) => total + count, 0)
  if (skipped > 0) text += ` · ${skipped} skipped (${skippedParts.map(([count, label]) => `${count} ${label}`).join(', ')})`
  return text
}

const categoryLabel = (category) => CATEGORIES.find(([name]) => name === category)?.[1] ?? category

const quoted = (body) => body.split('\n').map((line) => `> ${line}`).join('\n')

export function commentCard(comment) {
  const where = comment.file ? ` · \`${comment.file}${comment.line ? `:${comment.line}` : ''}\`` : ''
  const head = `*#${comment.n} · ${categoryLabel(comment.category)} · ${comment.reviewer}*${where}`
  const tail = `*Proposal:* ${comment.proposal ?? ''}\n*Precedent:* ${comment.precedent ?? ''}`
  const body = comment.body ?? ''
  const room = CARD_LIMIT - head.length - tail.length - 2
  let quote = quoted(body)
  if (quote.length > room) quote = `${quoted(body).slice(0, Math.max(room - 1, 0))}…`
  return `${head}\n${quote}\n${tail}`
}

export function commentButtons(comment) {
  if (comment.category !== 'question') return findingButtons(comment.n)
  return {
    options: [`reply:${comment.n}`, `skip:${comment.n}`, 'open-session'],
    buttons: [
      { label: 'Reply', option: `reply:${comment.n}`, primary: true },
      { label: 'Skip', option: `skip:${comment.n}` },
      { label: 'Open session', option: 'open-session' },
    ],
  }
}

const REPLY_PREVIEW = 600

export function repliesMessage({ replies, pulledNote = false, branch, file }) {
  const lines = [`*Proposed replies* · ${replies.length}`]
  for (const entry of replies) {
    const body = entry.body.length > REPLY_PREVIEW ? `${entry.body.slice(0, REPLY_PREVIEW - 1)}…` : entry.body
    lines.push(`*#${entry.n}*\n${quoted(body)}`)
  }
  lines.push(`Drafts are in \`${file}\`. Edit it first to change what gets posted.`)
  if (pulledNote) lines.push(`Fixes were pushed from work-dash's copy; pull ${branch} in your checkout before working on it.`)
  return lines.join('\n')
}
