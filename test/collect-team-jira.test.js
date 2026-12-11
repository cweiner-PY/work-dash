import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  searchAll, fetchSprints, fetchChangelog, fetchPodIssues, fetchCaughtBugs, fetchResolutions,
} from '../collect/team-jira.js'

const config = {
  jiraSite: 'https://example.atlassian.net', jiraEmail: 'a@b.com', jiraToken: 'SECRET_TOKEN',
  team: {
    name: 'Street Sharks', boardId: 1, sprintCount: 2,
    fields: { assignedTeam: 'customfield_10055', storyPoints: 'customfield_10026', productArea: 'customfield_10797', sprint: 'customfield_10020' },
    caughtTypes: ['Bug Sub-task'],
  },
}

const respond = (body, status = 200) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) })

function recorder(responses) {
  const calls = []
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, body: init.body ? JSON.parse(init.body) : null })
    return responses.shift()
  }
  return { calls, fetchImpl }
}

test('searchAll follows nextPageToken until isLast', async () => {
  const { calls, fetchImpl } = recorder([
    respond({ issues: [{ key: 'PY-1' }], nextPageToken: 'next', isLast: false }),
    respond({ issues: [{ key: 'PY-2' }], isLast: true }),
  ])
  const issues = await searchAll(config, 'project = PY', ['summary'], { fetchImpl })
  assert.deepEqual(issues.map((issue) => issue.key), ['PY-1', 'PY-2'])
  assert.equal(calls[1].body.nextPageToken, 'next')
})

test('fetchChangelog pages by startAt and returns items oldest first in epoch ms', async () => {
  const { calls, fetchImpl } = recorder([
    respond({ isLast: false, values: [{ created: '2026-11-01T10:00:00.000-0500', items: [{ fieldId: 'status', from: '1', fromString: 'TO DO', to: '3', toString: 'In Progress' }] }] }),
    respond({ isLast: true, values: [{ created: '2026-11-02T10:00:00.000-0500', items: [{ fieldId: 'status', fromString: 'In Progress', toString: 'In Code Review' }] }] }),
  ])
  const history = await fetchChangelog(config, 'PY-1', { fetchImpl })
  assert.match(calls[1].url, /startAt=1/)
  assert.deepEqual(history.map((item) => item.toString), ['In Progress', 'In Code Review'])
  assert.equal(history[0].at, Date.parse('2026-11-01T10:00:00.000-0500'))
})

test('fetchSprints keeps the last sprintCount closed sprints plus the active one, oldest first', async () => {
  const sprint = (id, state, start) => ({ id, name: `S${id}`, state, startDate: start, endDate: start.replace('-01T', '-14T') })
  const { fetchImpl } = recorder([
    respond({ isLast: false, values: [sprint(1, 'closed', '2026-08-01T00:00:00Z'), sprint(2, 'closed', '2026-09-01T00:00:00Z')] }),
    respond({ isLast: true, values: [sprint(3, 'closed', '2026-10-01T00:00:00Z'), sprint(4, 'active', '2026-11-01T00:00:00Z'), sprint(5, 'future', '2026-12-01T00:00:00Z')] }),
  ])
  const sprints = await fetchSprints(config, { fetchImpl })
  assert.deepEqual(sprints.map((entry) => entry.id), [2, 3, 4])
  assert.equal(sprints[2].start, Date.parse('2026-11-01T00:00:00Z'))
  assert.equal(sprints[2].end, Date.parse('2026-11-14T00:00:00Z'))
})

test('fetchPodIssues normalizes the team fields', async () => {
  const { calls, fetchImpl } = recorder([respond({ isLast: true, issues: [{
    key: 'PY-9',
    fields: {
      summary: 'Broken sync', status: { name: 'In Progress', statusCategory: { name: 'In Progress' } },
      issuetype: { name: 'Bug' }, assignee: { displayName: 'Ari Roffe', accountId: 'acct-ari' },
      created: '2026-11-01T10:00:00.000-0500', updated: '2026-11-03T10:00:00.000-0500', resolutiondate: null,
      parent: null, issuelinks: [{ outwardIssue: { key: 'PY-3' } }, { inwardIssue: { key: 'PY-4' } }],
      customfield_10797: { value: 'Integrations' }, customfield_10026: 3,
      customfield_10055: { value: 'Street Sharks' }, customfield_10020: [{ id: 1874 }, { id: 1880 }],
    },
  }] })])
  const [issue] = await fetchPodIssues(config, Date.parse('2026-08-01T00:00:00Z'), { fetchImpl })
  assert.match(calls[0].body.jql, /cf\[10055\] = "Street Sharks"/)
  assert.match(calls[0].body.jql, /updated >= "2026-08-01"/)
  assert.equal(issue.productArea, 'Integrations')
  assert.equal(issue.points, 3)
  assert.equal(issue.team, 'Street Sharks')
  assert.deepEqual(issue.sprintIds, [1874, 1880])
  assert.deepEqual(issue.linkedKeys, ['PY-3', 'PY-4'])
  assert.equal(issue.created, Date.parse('2026-11-01T10:00:00.000-0500'))
  assert.equal(issue.resolutiondate, null)
})

test('fetchCaughtBugs chunks parent keys 100 per query', async () => {
  const { calls, fetchImpl } = recorder([respond({ isLast: true, issues: [] }), respond({ isLast: true, issues: [] })])
  const parents = Array.from({ length: 150 }, (_, index) => `PY-${index + 1}`)
  await fetchCaughtBugs(config, parents, Date.parse('2026-08-01T00:00:00Z'), { fetchImpl })
  assert.equal(calls.length, 2)
  assert.match(calls[0].body.jql, /issuetype in \("Bug Sub-task"\)/)
})

test('fetchResolutions maps keys to resolution time', async () => {
  const { fetchImpl } = recorder([respond({ isLast: true, issues: [
    { key: 'PY-3', fields: { resolutiondate: '2026-10-01T00:00:00.000+0000' } },
    { key: 'PY-4', fields: { resolutiondate: null } },
  ] })])
  const resolutions = await fetchResolutions(config, ['PY-3', 'PY-4'], { fetchImpl })
  assert.equal(resolutions.get('PY-3'), Date.parse('2026-10-01T00:00:00.000+0000'))
  assert.equal(resolutions.get('PY-4'), null)
})

test('a failed request throws without the token', async () => {
  const { fetchImpl } = recorder([respond({ message: 'bad SECRET_TOKEN' }, 500)])
  await assert.rejects(() => searchAll(config, 'x', [], { fetchImpl }),
    (error) => /500/.test(error.message) && !error.message.includes('SECRET_TOKEN'))
})
