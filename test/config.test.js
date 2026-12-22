import { test } from 'node:test'
import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { loadConfig, ConfigError, validateTeam } from '../config.js'

const SENTINEL = 'SUPER_SECRET_TOKEN_VALUE_9f3a'
const base = {
  jiraSite: 'https://performyard.atlassian.net',
  jiraEmail: 'a@b.com', jiraToken: SENTINEL, myAccountId: 'acct1',
  repos: { 'O/R': { docsSubdir: 'PY', slots: ['/tmp/s1'] } },
}

test('applies defaults', () => {
  const c = loadConfig({ local: base, shared: { docsDir: '/docs', cloudId: 'cid' } })
  assert.equal(c.port, 4200)
  assert.equal(c.jiraProject, 'PY')
  assert.deepEqual(c.inFlightStatusOrder,
    ['In Progress', 'In Code Review', 'Ready To Test', 'In Testing', 'Ready To Merge'])
  assert.equal(c.docsDir, '/docs')
})

test('local config overrides defaults', () => {
  const c = loadConfig({ local: { ...base, port: 5000 }, shared: { docsDir: '/d', cloudId: 'c' } })
  assert.equal(c.port, 5000)
})

test('missing jiraToken throws a helpful ConfigError', () => {
  const { jiraToken, ...noToken } = base
  assert.throws(
    () => loadConfig({ local: noToken, shared: { docsDir: '/d', cloudId: 'c' } }),
    (e) => e instanceof ConfigError && /jiraToken/.test(e.message) && /id\.atlassian\.com/.test(e.message)
  )
})

test('missing docsDir in shared config throws', () => {
  assert.throws(() => loadConfig({ local: base, shared: {} }),
    (e) => e instanceof ConfigError && /docsDir/.test(e.message))
})

test('never exposes the token via toSafeJSON', () => {
  const c = loadConfig({ local: base, shared: { docsDir: '/d', cloudId: 'c' } })
  const safe = c.toSafeJSON()
  assert.equal(safe.jiraToken, undefined)
  assert.ok(!JSON.stringify(safe).includes(SENTINEL), 'token must not survive serialization')
  // and the rest of the config is still there
  assert.equal(safe.jiraEmail, 'a@b.com')
  assert.equal(safe.port, 4200)
})

test('JSON.stringify does not leak token via toJSON', () => {
  const c = loadConfig({ local: base, shared: { docsDir: '/d', cloudId: 'c' } })
  const serialized = JSON.stringify(c)
  assert.ok(!serialized.includes(SENTINEL), 'token must not survive JSON.stringify')
})

test('serialized config still contains non-secret keys', () => {
  const c = loadConfig({ local: base, shared: { docsDir: '/d', cloudId: 'c' } })
  const serialized = JSON.stringify(c)
  assert.ok(serialized.includes('a@b.com'), 'jiraEmail should be in serialized output')
  assert.ok(serialized.includes('4200'), 'port should be in serialized output')
})

test('jiraToken is still readable directly', () => {
  const c = loadConfig({ local: base, shared: { docsDir: '/d', cloudId: 'c' } })
  assert.equal(c.jiraToken, SENTINEL)
})

test('toJSON and toSafeJSON do not leak as keys in serialized output', () => {
  const c = loadConfig({ local: base, shared: { docsDir: '/d', cloudId: 'c' } })
  const serialized = JSON.stringify(c)
  assert.ok(!serialized.includes('toJSON'), 'toJSON must not appear as a key')
  assert.ok(!serialized.includes('toSafeJSON'), 'toSafeJSON must not appear as a key')
})

const team = {
  name: 'Street Sharks',
  boardId: 1,
  sprintCount: 6,
  fields: { assignedTeam: 'customfield_10055', storyPoints: 'customfield_10026', productArea: 'customfield_10797', sprint: 'customfield_10020' },
  escapedTypes: ['Bug', 'CSM Reported Bug'],
  caughtTypes: ['Bug Sub-task'],
  csmType: 'CSM Reported Bug',
  repos: ['PerformYard/PerformYard'],
  notesDir: '/tmp/notes',
  snapshotFile: '/tmp/notes/metrics/snapshots.jsonl',
  members: [{ name: 'Ari Roffe', accountId: 'acct-ari', github: 'ari' }],
  partialExclude: [{ name: 'Marcus Withers', accountId: 'acct-marcus', keepIssueTypes: ['Bug', 'CSM Reported Bug'] }],
  skills: [{ name: 'standup-prep', args: '--pod "Street Sharks"' }],
}

test('validateTeam accepts a complete team block', () => {
  assert.deepEqual(validateTeam(team), [])
})

test('validateTeam names each problem', () => {
  const { name, ...noName } = team
  assert.match(validateTeam(noName).join('\n'), /name/)
  assert.match(validateTeam({ ...team, boardId: 'one' }).join('\n'), /boardId/)
  assert.match(validateTeam({ ...team, members: [{ name: 'Ari Roffe' }] }).join('\n'), /accountId/)
  assert.match(validateTeam({ ...team, skills: [{ args: 'x' }] }).join('\n'), /skills/)
  assert.match(validateTeam({ ...team, partialExclude: [{ name: 'Marcus', accountId: 'acct' }] }).join('\n'), /keepIssueTypes/)
})

test('no team block yields team null', () => {
  const loaded = loadConfig({ local: base, shared: { docsDir: '/d' } })
  assert.equal(loaded.team, null)
})

test('an invalid team block throws a ConfigError naming the problem', () => {
  assert.throws(() => loadConfig({ local: { ...base, team: { ...team, boardId: 'one' } }, shared: { docsDir: '/d' } }),
    (error) => error instanceof ConfigError && /boardId/.test(error.message))
})

test('automations paths default under ~/.local/share/automations, expanded', () => {
  const loaded = loadConfig({ local: base, shared: { docsDir: '/d' } })
  assert.equal(loaded.automations.dbPath, join(homedir(), '.local/share/automations/automations.db'))
  assert.equal(loaded.automations.logsDir, join(homedir(), '.local/share/automations/logs'))
})

test('a partial automations block keeps the other default and expands ~', () => {
  const loaded = loadConfig({ local: { ...base, automations: { dbPath: '~/x/a.db' } }, shared: { docsDir: '/d' } })
  assert.equal(loaded.automations.dbPath, join(homedir(), 'x/a.db'))
  assert.equal(loaded.automations.logsDir, join(homedir(), '.local/share/automations/logs'))
})

test('job checkouts default per repo, with ~ expanded', () => {
  const loaded = loadConfig({ local: base, shared: { docsDir: '/d' } })
  assert.deepEqual(loaded.automations.checkouts['PerformYard/PerformYard'], {
    kind: 'worktree', base: join(homedir(), 'Work/PerformYard'), dir: join(homedir(), 'Work/.auto/PY'),
    lockfile: 'package-lock.json', install: ['npm', 'ci'], rollups: ['Test Status', 'Python Test Status'],
  })
  assert.deepEqual(loaded.automations.checkouts['PerformYard/Logan'], {
    kind: 'clone', dir: join(homedir(), 'Work/.auto/Logan'),
    lockfile: 'bun.lock', install: ['bun', 'install', '--frozen-lockfile'], rollups: [],
  })
})

test('plan automation defaults', () => {
  const c = loadConfig({ local: base, shared: { docsDir: '/docs', cloudId: 'cid' } })
  assert.deepEqual(c.automations.plan, {
    repos: { PY: 'PerformYard/PerformYard', LOGAN: 'PerformYard/Logan' },
    smallSteps: 5, portWaitMinutes: 30, planTimeoutMinutes: 30, buildTimeoutMinutes: 90,
  })
  assert.equal(c.automations.ticketsDir, join(homedir(), 'Work/.auto/tickets'))
})

test('plan automation settings can be overridden one at a time', () => {
  const c = loadConfig({ local: { ...base, automations: { plan: { smallSteps: 8 }, ticketsDir: '~/t' } }, shared: { docsDir: '/docs', cloudId: 'cid' } })
  assert.equal(c.automations.plan.smallSteps, 8)
  assert.equal(c.automations.plan.portWaitMinutes, 30)
  assert.equal(c.automations.ticketsDir, join(homedir(), 't'))
})

test('an automations.review block reaches the loaded config', () => {
  const loaded = loadConfig({ local: { ...base, automations: { review: { maxRuns: 1, timeoutMinutes: 20 } } }, shared: { docsDir: '/d' } })
  assert.deepEqual(loaded.automations.review, { maxRuns: 1, timeoutMinutes: 20 })
  assert.deepEqual(loadConfig({ local: base, shared: { docsDir: '/d' } }).automations.review, {})
})
