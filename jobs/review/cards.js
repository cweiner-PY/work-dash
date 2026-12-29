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
const clip = (text, limit) => (text.length > limit ? `${text.slice(0, Math.max(limit - 1, 0))}…` : text)

const PROPOSAL_LIMIT = 1200
const PRECEDENT_LIMIT = 300

export function commentCard(comment) {
  const where = comment.file ? ` · \`${comment.file}${comment.line ? `:${comment.line}` : ''}\`` : ''
  const head = `*#${comment.n} · ${categoryLabel(comment.category)} · ${comment.reviewer}*${where}`
  const tail = `*Proposal:* ${clip(comment.proposal ?? '', PROPOSAL_LIMIT)}\n*Precedent:* ${clip(comment.precedent ?? '', PRECEDENT_LIMIT)}`
  const room = CARD_LIMIT - head.length - tail.length - 2
  return `${head}\n${clip(quoted(comment.body ?? ''), room)}\n${tail}`
}

export function commentButtons(comment) {
  if (comment.category !== 'question' && (comment.recommend ?? 'fix') === 'fix') return findingButtons(comment.n)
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
  const header = `*Proposed replies* · ${replies.length}`
  const footer = [`Drafts are in \`${file}\`. Edit it first to change what gets posted.`]
  if (pulledNote) footer.push(`Fixes were pushed from work-dash's copy; pull ${branch} in your checkout before working on it.`)
  const labels = replies.map((entry) => `*#${entry.n}*\n`)
  const fixed = header.length + footer.join('\n').length + labels.join('').length + replies.length + footer.length + 1
  const preview = Math.min(REPLY_PREVIEW, Math.floor((CARD_LIMIT - fixed) / Math.max(replies.length, 1)))
  const lines = [header, ...replies.map((entry, index) => `${labels[index]}${clip(quoted(entry.body), preview)}`), ...footer]
  return lines.join('\n')
}
