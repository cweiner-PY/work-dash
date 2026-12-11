import { teamAt, pointsAt, sprintIdsAt, podSince, doneAt, typeAt, statusAt, sprintOf } from './history.js'

const DAY_MS = 24 * 60 * 60 * 1000
const HOUR_MS = 60 * 60 * 1000

const sumPoints = (rows) => rows.reduce((total, row) => total + (row.points ?? 0), 0)
const increment = (map, key, field = null, ticketKey = null) => {
  const name = key ?? 'Unset'
  if (field) {
    map[name] ??= { escaped: 0, caught: 0, escapedKeys: [], caughtKeys: [] }
    map[name][field] += 1
    map[name][`${field}Keys`].push(ticketKey)
  } else {
    map[name] = (map[name] ?? 0) + 1
  }
}
const sprintRow = (sprint, rest) => ({ sprintId: sprint.id, sprintName: sprint.name, ...rest })
const isEscaped = (issue, team) => team.escapedTypes.includes(issue.issuetype)
const inSprint = (sprint, at) => at != null && sprint.start <= at && at < (sprint.until ?? sprint.end)

function onPodInSprint(issue, team, sprint, at) {
  return issue.created <= at && teamAt(issue, team, at) === team.name && sprintIdsAt(issue, team, at).includes(sprint.id)
}

export function withBuckets(sprints, now) {
  return sprints.map((sprint, index) => {
    const end = sprint.state === 'active' ? Math.max(sprint.end, now) : sprint.end
    const next = sprints[index + 1]
    return { ...sprint, end, until: next ? next.start : end }
  })
}

export function velocity(issues, sprints, team) {
  const pointedTypes = new Set(issues.filter((issue) => issue.points != null).map((issue) => issue.issuetype))
  return sprints.map((sprint) => {
    const committed = []
    const completed = []
    const added = []
    const carryover = []
    const unpointedKeys = []
    const removed = []
    for (const issue of issues) {
      const atStart = onPodInSprint(issue, team, sprint, sprint.start)
      const onPodAtEnd = issue.created <= sprint.end && teamAt(issue, team, sprint.end) === team.name
      const atEnd = onPodInSprint(issue, team, sprint, sprint.end)
      const finished = doneAt(issue)
      const doneInSprint = finished != null && finished > sprint.start && finished <= sprint.end
      const committedHere = atStart && onPodAtEnd
      if (committedHere) {
        committed.push({ key: issue.key, points: pointsAt(issue, team, sprint.start) })
        if (!doneInSprint) (atEnd ? carryover : removed).push({ key: issue.key, points: pointsAt(issue, team, sprint.end) })
      } else if (atEnd) {
        added.push({ key: issue.key, points: pointsAt(issue, team, sprint.end) })
      }
      if (atEnd && doneInSprint) completed.push({ key: issue.key, points: pointsAt(issue, team, finished) })
      if ((committedHere || atEnd) && pointedTypes.has(issue.issuetype) && pointsAt(issue, team, committedHere ? sprint.start : sprint.end) == null) unpointedKeys.push(issue.key)
    }
    return sprintRow(sprint, {
      committedPoints: sumPoints(committed),
      completedPoints: sumPoints(completed),
      addedPoints: sumPoints(added),
      carryoverPoints: sumPoints(carryover),
      removedPoints: sumPoints(removed),
      committedKeys: committed.map((row) => row.key),
      completedKeys: completed.map((row) => row.key),
      addedKeys: added.map((row) => row.key),
      carryoverKeys: carryover.map((row) => row.key),
      removedKeys: removed.map((row) => row.key),
      unpointed: unpointedKeys.length,
      unpointedKeys,
    })
  })
}

export function bounceBacks(caught, sprints) {
  return sprints.map((sprint) => {
    const rows = caught.filter((bug) => inSprint(sprint, bug.created))
    const groups = new Map()
    for (const bug of rows) {
      const group = groups.get(bug.parentKey) ?? { parentKey: bug.parentKey, count: 0, keys: [] }
      group.count += 1
      group.keys.push(bug.key)
      groups.set(bug.parentKey, group)
    }
    return sprintRow(sprint, { count: rows.length, byParent: [...groups.values()].sort((left, right) => right.count - left.count) })
  })
}

export function escapedVsCaught(issues, caught, sprints, team) {
  const areaOf = new Map(issues.map((issue) => [issue.key, issue.productArea]))
  return sprints.map((sprint) => {
    const byProductArea = {}
    const escaped = issues.filter((issue) => isEscaped(issue, team) && inSprint(sprint, podSince(issue, team)))
    const caughtRows = caught.filter((bug) => inSprint(sprint, bug.created))
    for (const issue of escaped) increment(byProductArea, issue.productArea, 'escaped', issue.key)
    for (const bug of caughtRows) increment(byProductArea, areaOf.get(bug.parentKey) ?? bug.productArea, 'caught', bug.key)
    const total = escaped.length + caughtRows.length
    return sprintRow(sprint, {
      escaped: escaped.length,
      caught: caughtRows.length,
      caughtRatio: total ? caughtRows.length / total : null,
      escapedKeys: escaped.map((issue) => issue.key),
      caughtKeys: caughtRows.map((bug) => bug.key),
      byProductArea,
    })
  })
}

export function bugIntake(issues, sprints, team) {
  return sprints.map((sprint) => {
    const byProductArea = {}
    const keysByProductArea = {}
    const byType = {}
    for (const issue of issues) {
      if (!isEscaped(issue, team)) continue
      const landed = podSince(issue, team)
      if (!inSprint(sprint, landed)) continue
      increment(byProductArea, issue.productArea)
      const area = issue.productArea ?? 'Unset'
      keysByProductArea[area] = [...(keysByProductArea[area] ?? []), issue.key]
      increment(byType, typeAt(issue, landed))
    }
    return sprintRow(sprint, { byProductArea, keysByProductArea, byType })
  })
}

export function openEscaped(issues, team, now) {
  return issues
    .filter((issue) => isEscaped(issue, team) && doneAt(issue) == null && issue.statusCategory !== 'Done')
    .map((issue) => ({
      key: issue.key, summary: issue.summary, productArea: issue.productArea, issuetype: issue.issuetype,
      ageDays: Math.floor((now - (podSince(issue, team) ?? issue.created)) / DAY_MS),
    }))
    .sort((left, right) => right.ageDays - left.ageDays)
}

export function percentile(values, fraction) {
  if (!values.length) return null
  const sorted = [...values].sort((left, right) => left - right)
  const rank = Math.max(1, Math.ceil(fraction * sorted.length))
  return Math.round(sorted[rank - 1] * 10) / 10
}

const hoursBetween = (from, to) => (to - from) / HOUR_MS

export function csmTriage(issues, sprints, team, now) {
  const finished = []
  const open = []
  for (const issue of issues) {
    const landed = podSince(issue, team)
    if (landed == null || typeAt(issue, landed) !== team.csmType) continue
    const converted = (issue.history ?? []).find((item) =>
      item.fieldId === 'issuetype' && item.at >= landed && item.fromString === team.csmType && item.toString !== team.csmType)
    const closed = doneAt(issue)
    const ends = [converted?.at, closed].filter((at) => at != null && at >= landed)
    if (ends.length) finished.push({ key: issue.key, end: Math.min(...ends), hours: hoursBetween(landed, Math.min(...ends)) })
    else open.push({ key: issue.key, summary: issue.summary, productArea: issue.productArea, assignee: issue.assignee ?? 'Unassigned', ageHours: Math.floor(hoursBetween(landed, now)) })
  }
  return {
    bySprint: sprints.map((sprint) => {
      const rows = finished.filter((row) => inSprint(sprint, row.end))
      const hours = rows.map((row) => row.hours)
      return sprintRow(sprint, { triaged: rows.length, medianHours: percentile(hours, 0.5), p90Hours: percentile(hours, 0.9), keys: rows.map((row) => row.key) })
    }),
    open: open.sort((left, right) => right.ageHours - left.ageHours),
  }
}

export function repeatBugs(issues, resolutions, sprints, team) {
  return sprints.map((sprint) => {
    const pairs = []
    for (const issue of issues) {
      if (!isEscaped(issue, team) || !inSprint(sprint, podSince(issue, team))) continue
      const linkedKey = (issue.linkedKeys ?? []).find((key) => {
        const resolved = resolutions.get(key)
        return resolved != null && resolved < issue.created
      })
      if (linkedKey) pairs.push({ key: issue.key, linkedKey })
    }
    return sprintRow(sprint, { count: pairs.length, pairs })
  })
}

function statusDurations(issue, team, statusOrder) {
  const start = podSince(issue, team)
  const end = doneAt(issue)
  if (start == null || end == null || end <= start) return {}
  const durations = {}
  let current = statusAt(issue, start)
  let since = start
  const changes = (issue.history ?? []).filter((item) => item.fieldId === 'status' && item.at > start && item.at <= end)
  for (const change of [...changes, { at: end, toString: null }]) {
    if (statusOrder.includes(current)) durations[current] = (durations[current] ?? 0) + hoursBetween(since, change.at)
    current = change.toString
    since = change.at
  }
  return durations
}

export function timeInStatus(issues, sprints, team, statusOrder) {
  return sprints.map((sprint) => {
    const samples = Object.fromEntries(statusOrder.map((status) => [status, []]))
    const keysByStatus = {}
    let count = 0
    for (const issue of issues) {
      if (!inSprint(sprint, doneAt(issue))) continue
      count += 1
      for (const [status, hours] of Object.entries(statusDurations(issue, team, statusOrder))) {
        samples[status].push(hours)
        keysByStatus[status] = [...(keysByStatus[status] ?? []), issue.key]
      }
    }
    const medianHours = Object.fromEntries(statusOrder.map((status) => [status, percentile(samples[status], 0.5)]))
    return sprintRow(sprint, { count, medianHours, keysByStatus })
  })
}

export function backwardMoves(issues, sprints, statusOrder) {
  const moves = []
  for (const issue of issues) {
    for (const item of issue.history ?? []) {
      if (item.fieldId !== 'status') continue
      const from = statusOrder.indexOf(item.fromString)
      const to = statusOrder.indexOf(item.toString)
      if (from >= 0 && to >= 0 && to < from) moves.push({ key: issue.key, from: item.fromString, to: item.toString, at: item.at })
    }
  }
  return sprints.map((sprint) => {
    const rows = moves.filter((move) => sprintOf([sprint], move.at))
    return sprintRow(sprint, { count: rows.length, moves: rows })
  })
}

const nameByLogin = (members) => new Map(members.filter((member) => member.github).map((member) => [member.github, member.name]))

export function prFlow(prs, podKeys, members, sprints) {
  const logins = nameByLogin(members)
  const counted = prs.filter((pr) => (pr.key ? podKeys.has(pr.key) : logins.has(pr.author)))
  return sprints.map((sprint) => {
    const rows = counted.filter((pr) => inSprint(sprint, pr.mergedAt))
    const reviewHours = rows.filter((pr) => pr.firstReviewAt != null).map((pr) => hoursBetween(pr.createdAt, pr.firstReviewAt))
    return sprintRow(sprint, {
      count: rows.length,
      medianHoursToFirstReview: percentile(reviewHours, 0.5),
      medianSize: percentile(rows.map((pr) => pr.size), 0.5),
    })
  })
}

export function workload(issues, members) {
  return members.map((member) => {
    const keys = issues
      .filter((issue) => issue.statusCategory === 'In Progress' && issue.assigneeAccountId === member.accountId)
      .map((issue) => issue.key)
    return { name: member.name, inFlight: keys.length, keys }
  })
}

export function soloAreas(issues, prs, members, sinceMs) {
  const logins = nameByLogin(members)
  const authorsByKey = new Map()
  for (const pr of prs) {
    if (!pr.key) continue
    const authors = authorsByKey.get(pr.key) ?? new Set()
    authors.add(logins.get(pr.author) ?? pr.author)
    authorsByKey.set(pr.key, authors)
  }
  const areas = new Map()
  for (const issue of issues) {
    const finished = doneAt(issue)
    if (finished == null || finished < sinceMs) continue
    const area = areas.get(issue.productArea ?? 'Unset') ?? { people: new Set(), keys: [] }
    if (issue.assignee) area.people.add(issue.assignee)
    for (const author of authorsByKey.get(issue.key) ?? []) area.people.add(author)
    area.keys.push(issue.key)
    areas.set(issue.productArea ?? 'Unset', area)
  }
  return [...areas.entries()]
    .filter(([, area]) => area.people.size === 1)
    .map(([productArea, area]) => ({ productArea, person: [...area.people][0], keys: area.keys }))
}

export { DAY_MS, HOUR_MS, sprintRow, inSprint, isEscaped }
