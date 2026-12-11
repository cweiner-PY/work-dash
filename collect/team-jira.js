import { authHeader } from './jira.js'

const PAGE = 100

async function request(config, path, { fetchImpl = fetch, body = null } = {}) {
  const res = await fetchImpl(`${config.jiraSite}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: {
      Authorization: authHeader(config),
      Accept: 'application/json',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  if (!res.ok) {
    let text = await res.text()
    if (config.jiraToken) text = text.replaceAll(config.jiraToken, '[redacted]')
    throw new Error(`Jira request failed: ${res.status} ${text.slice(0, 300)}`)
  }
  return res.json()
}

const toMs = (value) => (value ? Date.parse(value) : null)
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10)
const chunk = (list, size) => Array.from({ length: Math.ceil(list.length / size) }, (_, index) => list.slice(index * size, (index + 1) * size))

export async function searchAll(config, jql, fields, opts = {}) {
  const issues = []
  let nextPageToken
  do {
    const data = await request(config, '/rest/api/3/search/jql', {
      ...opts,
      body: { jql, fields, maxResults: PAGE, ...(nextPageToken ? { nextPageToken } : {}) },
    })
    issues.push(...(data.issues ?? []))
    nextPageToken = data.isLast === false ? data.nextPageToken : null
  } while (nextPageToken)
  return issues
}

export async function fetchSprints(config, opts = {}) {
  const all = []
  let startAt = 0
  for (;;) {
    const data = await request(config, `/rest/agile/1.0/board/${config.team.boardId}/sprint?state=active,closed&startAt=${startAt}&maxResults=50`, opts)
    const values = data.values ?? []
    all.push(...values)
    if (data.isLast !== false || values.length === 0) break
    startAt += values.length
  }
  const sprints = all
    .filter((sprint) => sprint.state === 'active' || sprint.state === 'closed')
    .map((sprint) => ({ id: sprint.id, name: sprint.name, state: sprint.state, start: toMs(sprint.startDate), end: toMs(sprint.completeDate ?? sprint.endDate) }))
    .filter((sprint) => sprint.start != null)
    .sort((left, right) => left.start - right.start)
  const closed = sprints.filter((sprint) => sprint.state === 'closed').slice(-config.team.sprintCount)
  const active = sprints.filter((sprint) => sprint.state === 'active')
  return [...closed, ...active]
}

export async function fetchChangelog(config, key, opts = {}) {
  const history = []
  let startAt = 0
  for (;;) {
    const data = await request(config, `/rest/api/3/issue/${encodeURIComponent(key)}/changelog?startAt=${startAt}&maxResults=${PAGE}`, opts)
    const values = data.values ?? []
    for (const entry of values) {
      for (const item of entry.items ?? []) {
        history.push({
          at: toMs(entry.created), fieldId: item.fieldId ?? item.field,
          from: item.from ?? null, fromString: item.fromString ?? null,
          to: item.to ?? null, toString: item.toString ?? null,
        })
      }
    }
    if (data.isLast !== false || values.length === 0) break
    startAt += values.length
  }
  return history.sort((left, right) => left.at - right.at)
}

function issueFields(team) {
  return [
    'summary', 'status', 'issuetype', 'assignee', 'created', 'updated', 'resolutiondate', 'parent', 'issuelinks',
    team.fields.productArea, team.fields.storyPoints, team.fields.assignedTeam, team.fields.sprint,
  ]
}

export function normalizeTeamIssue(raw, team) {
  const fields = raw.fields ?? {}
  const sprints = fields[team.fields.sprint]
  const points = fields[team.fields.storyPoints]
  return {
    key: raw.key,
    summary: fields.summary ?? null,
    issuetype: fields.issuetype?.name ?? null,
    status: fields.status?.name ?? null,
    statusCategory: fields.status?.statusCategory?.name ?? null,
    assignee: fields.assignee?.displayName ?? null,
    assigneeAccountId: fields.assignee?.accountId ?? null,
    created: toMs(fields.created),
    updated: toMs(fields.updated),
    resolutiondate: toMs(fields.resolutiondate),
    parentKey: fields.parent?.key ?? null,
    linkedKeys: (fields.issuelinks ?? []).map((link) => link.outwardIssue?.key ?? link.inwardIssue?.key).filter(Boolean),
    productArea: fields[team.fields.productArea]?.value ?? null,
    points: typeof points === 'number' ? points : null,
    team: fields[team.fields.assignedTeam]?.value ?? null,
    sprintIds: Array.isArray(sprints) ? sprints.map((sprint) => sprint?.id).filter((id) => id != null) : [],
  }
}

export async function fetchPodIssues(config, windowStart, opts = {}) {
  const { team } = config
  const fieldNumber = team.fields.assignedTeam.replace('customfield_', '')
  const jql = `project = ${config.jiraProject ?? 'PY'} AND cf[${fieldNumber}] = "${team.name}"` +
    ` AND (updated >= "${isoDay(windowStart)}" OR statusCategory != Done)`
  const raws = await searchAll(config, jql, issueFields(team), opts)
  return raws.map((raw) => normalizeTeamIssue(raw, team))
}

export async function fetchCaughtBugs(config, parentKeys, windowStart, opts = {}) {
  const { team } = config
  const types = team.caughtTypes.map((type) => `"${type}"`).join(', ')
  const results = []
  for (const keys of chunk(parentKeys, PAGE)) {
    const jql = `issuetype in (${types}) AND created >= "${isoDay(windowStart)}" AND parent in (${keys.join(',')})`
    const raws = await searchAll(config, jql, issueFields(team), opts)
    results.push(...raws.map((raw) => normalizeTeamIssue(raw, team)))
  }
  return results
}

export async function fetchResolutions(config, keys, opts = {}) {
  const resolutions = new Map()
  for (const group of chunk(keys, PAGE)) {
    const raws = await searchAll(config, `key in (${group.join(',')})`, ['resolutiondate'], opts)
    for (const raw of raws) resolutions.set(raw.key, toMs(raw.fields?.resolutiondate))
  }
  return resolutions
}
