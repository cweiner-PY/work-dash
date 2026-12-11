export function sprintLabel(name) {
  const match = /RW\d{4}\.(\d+-S\d+)/.exec(name ?? '')
  return match ? match[1] : (name ?? '')
}

export function parseKeys(text) {
  return String(text ?? '').split(/[\s,]+/).map((key) => key.trim().toUpperCase()).filter(Boolean)
}

export function formatHours(hours) {
  if (hours == null) return '—'
  if (hours < 48) return `${Math.round(hours * 10) / 10}h`
  return `${Math.round((hours / 24) * 10) / 10}d`
}

export function formatPercent(ratio) {
  return ratio == null ? '—' : `${Math.round(ratio * 100)}%`
}

const combine = (total, value) => (Array.isArray(value) ? [...(total ?? []), ...value] : (total ?? 0) + value)

export function sumAcross(rows, pick) {
  const totals = {}
  for (const row of rows) {
    for (const [name, value] of Object.entries(pick(row) ?? {})) {
      if (typeof value === 'number' || Array.isArray(value)) totals[name] = combine(totals[name], value)
      else {
        totals[name] ??= {}
        for (const [field, count] of Object.entries(value)) totals[name][field] = combine(totals[name][field], count)
      }
    }
  }
  return totals
}

const CSM_DAYS_LIMIT = 30

export function csmFlags(row) {
  const flags = []
  if (row.ageHours > CSM_DAYS_LIMIT * 24) flags.push(`over ${CSM_DAYS_LIMIT} days`)
  if (!row.assignee || row.assignee === 'Unassigned') flags.push('no assignee')
  return flags
}

export function jqlUrl(jiraSite, keys) {
  if (!keys?.length) return null
  return `${jiraSite}/issues/?jql=${encodeURIComponent(`key in (${keys.join(', ')}) ORDER BY created DESC`)}`
}

const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10)

export function prSearchUrl({ repos, logins }, sprint) {
  const last = (sprint.until ?? sprint.end) - 24 * 60 * 60 * 1000
  const query = ['is:pr is:merged', ...repos.map((repo) => `repo:${repo}`), ...logins.map((login) => `author:${login}`),
    `merged:${isoDay(sprint.start)}..${isoDay(last)}`].join(' ')
  return `https://github.com/search?type=pullrequests&q=${encodeURIComponent(query)}`
}

export function topParents(bounceRows, limit = 5) {
  const counts = new Map()
  for (const row of bounceRows) {
    for (const group of row.byParent) counts.set(group.parentKey, (counts.get(group.parentKey) ?? 0) + group.count)
  }
  return [...counts.entries()].map(([parentKey, count]) => ({ parentKey, count }))
    .sort((left, right) => right.count - left.count).slice(0, limit)
}
