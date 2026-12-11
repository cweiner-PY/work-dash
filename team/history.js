const changesTo = (issue, fieldId) => (issue.history ?? []).filter((item) => item.fieldId === fieldId)

function firstChangeAfter(issue, fieldId, at) {
  return changesTo(issue, fieldId).find((item) => item.at > at) ?? null
}

export function valueAt(issue, fieldId, at, currentValue) {
  const next = firstChangeAfter(issue, fieldId, at)
  return next ? next.fromString : currentValue
}

export const statusAt = (issue, at) => valueAt(issue, 'status', at, issue.status)
export const typeAt = (issue, at) => valueAt(issue, 'issuetype', at, issue.issuetype)
export const teamAt = (issue, team, at) => valueAt(issue, team.fields.assignedTeam, at, issue.team)

export function pointsAt(issue, team, at) {
  const value = valueAt(issue, team.fields.storyPoints, at, issue.points == null ? null : String(issue.points))
  if (value == null || value === '') return null
  const points = Number(value)
  return Number.isFinite(points) ? points : null
}

const parseIds = (value) => String(value ?? '').split(',').map((part) => part.trim()).filter(Boolean).map(Number).filter(Number.isFinite)

export function sprintIdsAt(issue, team, at) {
  const next = firstChangeAfter(issue, team.fields.sprint, at)
  return next ? parseIds(next.from) : [...(issue.sprintIds ?? [])]
}

export function podSince(issue, team) {
  const arrivals = changesTo(issue, team.fields.assignedTeam).filter((item) => item.toString === team.name)
  if (arrivals.length) return arrivals[arrivals.length - 1].at
  return issue.team === team.name ? issue.created : null
}

function closedWithoutResolution(issue) {
  if (issue.statusCategory !== 'Done') return null
  const moves = changesTo(issue, 'status')
  return moves.length ? moves[moves.length - 1].at : (issue.updated ?? null)
}

export function doneAt(issue) {
  const changes = changesTo(issue, 'resolution')
  if (!changes.length) return issue.resolutiondate ?? closedWithoutResolution(issue)
  const last = changes[changes.length - 1]
  return last.toString ? last.at : closedWithoutResolution(issue)
}

export function sprintOf(sprints, at) {
  if (at == null) return null
  return sprints.find((sprint) => sprint.start <= at && at < (sprint.until ?? sprint.end)) ?? null
}

export function inScope(issue, team) {
  const rule = (team.partialExclude ?? []).find((entry) => entry.accountId === issue.assigneeAccountId)
  return !rule || rule.keepIssueTypes.includes(issue.issuetype)
}
