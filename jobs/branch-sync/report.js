const SECTION_LIMIT = 3000
const MORE_RESERVE = 24

const section = (text) => ({ type: 'section', text: { type: 'mrkdwn', text } })
const single = (text) => ({ text, blocks: [section(text)] })
const label = (item) => `${item.ticketKey ? `${item.ticketKey} ` : ''}#${item.prNumber}`
const shortDate = (iso) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })

function countLines(items) {
  const count = (outcome) => items.filter((item) => item.outcome === outcome).length
  const clean = count('updated')
  const resolved = count('conflict_resolved')
  const lines = []
  if (clean && resolved) lines.push(`• ${clean + resolved} updated (${clean} clean, ${resolved} conflict resolved)`)
  else if (resolved) lines.push(`• ${resolved} updated (${resolved} conflict resolved)`)
  else if (clean) lines.push(`• ${clean} updated`)
  if (count('current')) lines.push(`• ${count('current')} already current`)
  if (count('needs_you')) lines.push(`• ${count('needs_you')} needs you`)
  const inUse = items.filter((item) => item.outcome === 'in_use')
  if (inUse.length) {
    const slots = inUse.map((item) => `${item.detail?.slot} has ${item.detail?.reason}`).join(', ')
    lines.push(`• ${inUse.length} in use (${slots})`)
  }
  if (count('failed')) lines.push(`• ${count('failed')} failed`)
  return lines
}

function conflictLine(item) {
  const files = (item.detail?.files ?? []).map((entry) => `\`${entry.file}\`: ${entry.how}`).join('; ')
  return `• ${label(item)} (${item.base})${files ? ` · ${files}` : ''}`
}

const reasonLine = (item) => `• ${label(item)} · ${item.detail?.reason ?? 'no reason recorded'}`

function sections(items) {
  const of = (predicate) => items.filter(predicate)
  return [
    ['*Conflicts resolved*', of((item) => item.outcome === 'conflict_resolved').map(conflictLine)],
    ['*Needs you*', of((item) => item.outcome === 'needs_you' && !item.detail?.stillSince).map(reasonLine)],
    ['*Still needs you*', of((item) => item.outcome === 'needs_you' && item.detail?.stillSince)
      .map((item) => `${reasonLine(item)} · since ${shortDate(item.detail.stillSince)}`)],
    ['*Failed*', of((item) => item.outcome === 'failed').map(reasonLine)],
  ].filter(([, lines]) => lines.length)
}

function collapse(title, lines) {
  const kept = [title]
  let length = title.length
  for (const [index, line] of lines.entries()) {
    if (length + 1 + line.length + MORE_RESERVE > SECTION_LIMIT) {
      kept.push(`…and ${lines.length - index} more`)
      break
    }
    kept.push(line)
    length += 1 + line.length
  }
  return kept.join('\n')
}

export function formatSummary({ time, items }) {
  if (items.length === 0) return single(`Branch sync · ${time} · no open PRs`)
  if (items.every((item) => item.outcome === 'current')) {
    return single(`Branch sync · ${time} · all ${items.length} current`)
  }
  const head = [`*Branch sync · ${time}* · ${items.length} open PRs`, ...countLines(items)].join('\n')
  const bodies = sections(items).map(([title, lines]) => collapse(title, lines))
  return {
    text: bodies.length ? `${head}\n\n${bodies.join('\n')}` : head,
    blocks: [section(head), ...bodies.map(section)],
  }
}

export function formatCiReply(event) {
  const pr = `#${event.prNumber}`
  switch (event.kind) {
    case 'ci_passed':
      return { text: `✅ ${pr} CI passed` }
    case 'ci_fixed':
      return { text: `🔧 ${pr} \`${event.check}\` failed in ${event.file} (from the conflict) · fixed in ${event.commit}, re-running` }
    case 'ci_reported':
      return { text: `⚠️ ${pr} \`${event.check}\` failed · ${event.reason ?? 'not from this update'}, reported only` }
    case 'ci_timeout':
      return { text: `⏱️ ${pr} CI still running after 60 minutes · stopped watching` }
    default:
      return null
  }
}
