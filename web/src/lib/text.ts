export function sentenceCase(text: string) {
  return text ? text[0].toUpperCase() + text.slice(1) : text
}

const ACRONYMS = new Set(['QA', 'UI', 'UX', 'PR', 'CSM', 'API'])

export function statusLabel(status: string) {
  const words = status.split(/\s+/).map((word) => (ACRONYMS.has(word) ? word : word.toLowerCase()))
  return sentenceCase(words.join(' '))
}

const REVIEW_LABELS: Record<string, string> = {
  APPROVED: 'Approved',
  REVIEW_REQUIRED: 'Review required',
  CHANGES_REQUESTED: 'Changes requested',
}

export function reviewLabel(decision: string | null) {
  return decision ? REVIEW_LABELS[decision] ?? statusLabel(decision.replaceAll('_', ' ')) : 'No review yet'
}
