import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildTeam } from '../team/build.js'
import { changelogCache } from '../team/changelog-cache.js'

const day = (number) => Date.UTC(2026, 10, number)
const config = {
  inFlightStatusOrder: ['In Progress', 'In Code Review', 'Ready To Test', 'In Testing', 'Ready To Merge'],
  team: {
    name: 'Street Sharks',
    fields: { assignedTeam: 'customfield_10055', storyPoints: 'customfield_10026', productArea: 'customfield_10797', sprint: 'customfield_10020' },
    escapedTypes: ['Bug', 'CSM Reported Bug'], caughtTypes: ['Bug Sub-task'], csmType: 'CSM Reported Bug',
    members: [{ name: 'Ari Roffe', accountId: 'acct-ari', github: 'aroffe-py' }],
    partialExclude: [], skills: [{ name: 'standup-prep' }],
  },
}
const issue = (key, overrides = {}) => ({
  key, summary: key, issuetype: 'Story', status: 'In Progress', statusCategory: 'In Progress',
  assignee: 'Ari Roffe', assigneeAccountId: 'acct-ari', created: day(0), updated: day(3), resolutiondate: null,
  parentKey: null, linkedKeys: [], productArea: 'Meetings', points: 2, team: 'Street Sharks', sprintIds: [1], ...overrides,
})

function stubs({ failKey = null, changelogCalls = { count: 0 } } = {}) {
  return {
    jira: {
      fetchSprints: async () => [{ id: 1, name: 'S1', state: 'active', start: day(1), end: day(15) }],
      fetchPodIssues: async () => [issue('PY-1'), issue('PY-2')],
      fetchChangelog: async (cfg, key) => {
        changelogCalls.count += 1
        if (key === failKey) throw new Error('Jira request failed: 429')
        return []
      },
      fetchCaughtBugs: async () => [],
      fetchResolutions: async () => new Map(),
    },
    github: { fetchTeamPrs: async () => ({ prs: [], errors: [] }) },
  }
}

test('buildTeam names a failed changelog in errors and still builds the rest', async () => {
  const cache = changelogCache(await mkdtemp(join(tmpdir(), 'team-cache-')))
  const data = await buildTeam(config, { ...stubs({ failKey: 'PY-2' }), cache, now: day(10) })
  assert.equal(data.errors.length, 1)
  assert.match(data.errors[0], /PY-2/)
  assert.deepEqual(data.metrics.velocity[0].committedKeys, ['PY-1'])
  assert.equal(data.metrics.workload[0].inFlight, 2)
  assert.deepEqual(data.skills, [{ name: 'standup-prep' }])
})

test('buildTeam reads unchanged changelogs from the cache', async () => {
  const cache = changelogCache(await mkdtemp(join(tmpdir(), 'team-cache-')))
  await buildTeam(config, { ...stubs(), cache, now: day(10) })
  const changelogCalls = { count: 0 }
  await buildTeam(config, { ...stubs({ changelogCalls }), cache, now: day(10) })
  assert.equal(changelogCalls.count, 0)
})

test('openCsm still lists a CSM bug whose history could not be read', async () => {
  const cache = changelogCache(await mkdtemp(join(tmpdir(), 'team-cache-')))
  const stub = stubs({ failKey: 'PY-2' })
  stub.jira.fetchPodIssues = async () => [issue('PY-1'), issue('PY-2', { issuetype: 'CSM Reported Bug', status: 'READY', statusCategory: 'To Do' })]
  const data = await buildTeam(config, { ...stub, cache, now: day(10) })
  assert.deepEqual(data.metrics.openCsm.map((row) => row.key), ['PY-2'])
  assert.equal(data.complete, false)
})

test('a build with every history read is complete', async () => {
  const cache = changelogCache(await mkdtemp(join(tmpdir(), 'team-cache-')))
  const data = await buildTeam(config, { ...stubs(), cache, now: day(10) })
  assert.equal(data.complete, true)
})

test('buildTeam starts the PR fetch without waiting for Jira tickets', async () => {
  const cache = changelogCache(await mkdtemp(join(tmpdir(), 'team-cache-')))
  const stub = stubs()
  let prStarted
  const started = new Promise((resolve) => { prStarted = resolve })
  stub.github.fetchTeamPrs = async () => { prStarted(); return { prs: [], errors: [] } }
  const podIssues = stub.jira.fetchPodIssues
  stub.jira.fetchPodIssues = async (...args) => {
    const timeout = new Promise((resolve, reject) => setTimeout(() => reject(new Error('PR fetch waited on Jira')), 200))
    await Promise.race([started, timeout])
    return podIssues(...args)
  }
  const data = await buildTeam(config, { ...stub, cache, now: day(10) })
  assert.equal(data.complete, true)
})
