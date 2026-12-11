import { test } from 'node:test'
import assert from 'node:assert/strict'
import { velocity, bounceBacks, escapedVsCaught, bugIntake, openEscaped, csmTriage, repeatBugs, timeInStatus, backwardMoves, prFlow, workload, soloAreas, withBuckets } from '../team/metrics.js'

const team = {
  name: 'Street Sharks',
  fields: { assignedTeam: 'customfield_10055', storyPoints: 'customfield_10026', productArea: 'customfield_10797', sprint: 'customfield_10020' },
  escapedTypes: ['Bug', 'CSM Reported Bug'],
  caughtTypes: ['Bug Sub-task'],
  csmType: 'CSM Reported Bug',
  partialExclude: [],
}
const day = (number) => Date.UTC(2026, 10, number)
const sprints = [
  { id: 1, name: 'S1', start: day(1), end: day(15) },
  { id: 2, name: 'S2', start: day(15), end: day(29) },
]
const issue = (overrides) => ({
  key: 'PY-1', summary: 'x', issuetype: 'Story', status: 'Done', statusCategory: 'Done',
  assigneeAccountId: 'acct', created: day(0), resolutiondate: null, parentKey: null, linkedKeys: [],
  productArea: 'Integrations', points: 3, team: 'Street Sharks', sprintIds: [1], history: [],
  ...overrides,
})
const resolve = (at) => ({ at, fieldId: 'resolution', from: null, fromString: null, to: '1', toString: 'Done' })
const sprintChange = (at, from, to) => ({ at, fieldId: 'customfield_10020', from, fromString: from, to, toString: to })
const teamChange = (at, fromString, toString) => ({ at, fieldId: 'customfield_10055', from: null, fromString, to: null, toString })

test('velocity: committed, completed and carryover', () => {
  const done = issue({ key: 'PY-1', points: 3, history: [resolve(day(5))] })
  const open = issue({ key: 'PY-2', points: 2, status: 'In Progress', statusCategory: 'In Progress', sprintIds: [1, 2], history: [sprintChange(day(15), '1', '1, 2')] })
  const [first] = velocity([done, open], sprints, team)
  assert.equal(first.committedPoints, 5)
  assert.equal(first.completedPoints, 3)
  assert.equal(first.carryoverPoints, 2)
  assert.deepEqual(first.carryoverKeys, ['PY-2'])
})

test('velocity: an issue added mid-sprint counts as added and completed, not committed', () => {
  const added = issue({ key: 'PY-3', points: 5, created: day(4), history: [resolve(day(9))] })
  const [first] = velocity([added], sprints, team)
  assert.equal(first.committedPoints, 0)
  assert.equal(first.addedPoints, 5)
  assert.equal(first.completedPoints, 5)
})

test('velocity: a carryover issue is committed in every sprint it was in at that start', () => {
  const carried = issue({ key: 'PY-4', points: 2, sprintIds: [1, 2], history: [sprintChange(day(14), '1', '1, 2'), resolve(day(20))] })
  const [first, second] = velocity([carried], sprints, team)
  assert.equal(first.committedPoints, 2)
  assert.equal(first.carryoverPoints, 2)
  assert.equal(second.committedPoints, 2)
  assert.equal(second.completedPoints, 2)
})

test('velocity: an issue that leaves the pod mid-sprint is in neither committed nor completed', () => {
  const left = issue({ key: 'PY-5', team: 'Street Sharks', history: [teamChange(day(5), 'Street Sharks', 'Tide Pod'), teamChange(day(20), 'Tide Pod', 'Street Sharks'), resolve(day(10))] })
  const [first] = velocity([left], sprints, team)
  assert.equal(first.committedPoints, 0)
  assert.equal(first.completedPoints, 0)
})

test('velocity: unpointed issues are counted', () => {
  const [first] = velocity([issue({ key: 'PY-6', points: null, status: 'In Progress', statusCategory: 'In Progress' }), issue({ key: 'PY-7', sprintIds: [2] })], sprints, team)
  assert.equal(first.unpointed, 1)
  assert.equal(first.committedPoints, 0)
})

test('bounceBacks groups bug sub-tasks by parent', () => {
  const caught = [
    issue({ key: 'PY-11', issuetype: 'Bug Sub-task', parentKey: 'PY-1', created: day(3) }),
    issue({ key: 'PY-12', issuetype: 'Bug Sub-task', parentKey: 'PY-1', created: day(4) }),
    issue({ key: 'PY-13', issuetype: 'Bug Sub-task', parentKey: 'PY-2', created: day(16) }),
  ]
  const [first, second] = bounceBacks(caught, sprints)
  assert.equal(first.count, 2)
  assert.equal(first.byParent[0].parentKey, 'PY-1')
  assert.equal(first.byParent[0].count, 2)
  assert.equal(second.count, 1)
})

test('escapedVsCaught counts a CSM bug in the sprint it landed on the pod', () => {
  const csm = issue({ key: 'PY-20', issuetype: 'CSM Reported Bug', created: day(3), productArea: 'Meetings', history: [teamChange(day(16), 'Any Team', 'Street Sharks')] })
  const story = issue({ key: 'PY-1', productArea: 'Integrations' })
  const caught = [issue({ key: 'PY-21', issuetype: 'Bug Sub-task', parentKey: 'PY-1', created: day(17), productArea: null })]
  const [first, second] = escapedVsCaught([csm, story], caught, sprints, team)
  assert.equal(first.escaped, 0)
  assert.equal(second.escaped, 1)
  assert.equal(second.caught, 1)
  assert.equal(second.caughtRatio, 0.5)
  assert.deepEqual(second.byProductArea, { Meetings: { escaped: 1, caught: 0, escapedKeys: ['PY-20'], caughtKeys: [] }, Integrations: { escaped: 0, caught: 1, escapedKeys: [], caughtKeys: ['PY-21'] } })
})

test('bugIntake splits by product area and by type as it landed', () => {
  const converted = issue({ key: 'PY-30', issuetype: 'Bug', created: day(2), history: [{ at: day(3), fieldId: 'issuetype', fromString: 'CSM Reported Bug', toString: 'Bug' }] })
  const [first] = bugIntake([converted], sprints, team)
  assert.deepEqual(first.byType, { 'CSM Reported Bug': 1 })
  assert.deepEqual(first.byProductArea, { Integrations: 1 })
})

test('openEscaped lists open escaped bugs oldest first', () => {
  const older = issue({ key: 'PY-40', issuetype: 'Bug', status: 'TO DO', statusCategory: 'To Do', created: day(1) })
  const newer = issue({ key: 'PY-41', issuetype: 'Bug', status: 'TO DO', statusCategory: 'To Do', created: day(10) })
  const closed = issue({ key: 'PY-42', issuetype: 'Bug', history: [resolve(day(4))] })
  const rows = openEscaped([newer, older, closed], team, day(11))
  assert.deepEqual(rows.map((row) => row.key), ['PY-40', 'PY-41'])
  assert.equal(rows[0].ageDays, 10)
})

const statusOrder = ['In Progress', 'In Code Review', 'Ready To Test', 'In Testing', 'Ready To Merge']
const hour = (dayNumber, hours) => day(dayNumber) + hours * 60 * 60 * 1000
const typeChange = (at, fromString, toString) => ({ at, fieldId: 'issuetype', from: null, fromString, to: null, toString })
const statusChange = (at, fromString, toString) => ({ at, fieldId: 'status', from: null, fromString, to: null, toString })

test('csmTriage measures landing to conversion', () => {
  const converted = issue({ key: 'PY-50', issuetype: 'Bug', assignee: 'Ari Roffe', created: hour(2, 0), history: [typeChange(hour(2, 6), 'CSM Reported Bug', 'Bug')] })
  const [first] = csmTriage([converted], sprints, team, day(28)).bySprint
  assert.equal(first.triaged, 1)
  assert.equal(first.medianHours, 6)
})

test('csmTriage ends at Done when a CSM bug is closed without conversion', () => {
  const closed = issue({ key: 'PY-51', issuetype: 'CSM Reported Bug', created: hour(2, 0), history: [resolve(hour(3, 0))] })
  const [first] = csmTriage([closed], sprints, team, day(28)).bySprint
  assert.equal(first.medianHours, 24)
})

test('csmTriage skips bugs converted before they reached the pod, and lists open ones', () => {
  const early = issue({ key: 'PY-52', issuetype: 'Bug', created: hour(2, 0), history: [typeChange(hour(2, 1), 'CSM Reported Bug', 'Bug'), teamChange(hour(3, 0), 'Any Team', 'Street Sharks')] })
  const open = issue({ key: 'PY-53', issuetype: 'CSM Reported Bug', status: 'TO DO', statusCategory: 'To Do', created: hour(20, 0), assignee: null })
  const result = csmTriage([early, open], sprints, team, hour(21, 0))
  assert.equal(result.bySprint.reduce((total, row) => total + row.triaged, 0), 0)
  assert.deepEqual(result.open.map((row) => [row.key, row.ageHours, row.assignee]), [['PY-53', 24, 'Unassigned']])
})

test('repeatBugs counts a bug linked to work finished before it was created', () => {
  const repeat = issue({ key: 'PY-60', issuetype: 'Bug', created: day(5), linkedKeys: ['PY-1'] })
  const fresh = issue({ key: 'PY-61', issuetype: 'Bug', created: day(5), linkedKeys: ['PY-2'] })
  const resolutions = new Map([['PY-1', day(2)], ['PY-2', day(8)]])
  const [first] = repeatBugs([repeat, fresh], resolutions, sprints, team)
  assert.equal(first.count, 1)
  assert.deepEqual(first.pairs, [{ key: 'PY-60', linkedKey: 'PY-1' }])
})

test('timeInStatus takes the median hours per status for issues done in the sprint', () => {
  const worked = issue({ key: 'PY-70', created: day(1), status: 'Done', history: [
    statusChange(hour(2, 0), 'TO DO', 'In Progress'),
    statusChange(hour(3, 0), 'In Progress', 'In Code Review'),
    statusChange(hour(3, 10), 'In Code Review', 'Ready To Test'),
    statusChange(hour(4, 0), 'Ready To Test', 'Done'),
    resolve(hour(4, 0)),
  ] })
  const [first] = timeInStatus([worked], sprints, team, statusOrder)
  assert.equal(first.medianHours['In Code Review'], 10)
  assert.equal(first.medianHours['In Progress'], 24)
})

test('backwardMoves flags moves against the status order only', () => {
  const moved = issue({ key: 'PY-80', history: [
    statusChange(day(3), 'In Progress', 'In Code Review'),
    statusChange(day(4), 'Ready To Merge', 'Ready To Test'),
  ] })
  const [first] = backwardMoves([moved], sprints, statusOrder)
  assert.equal(first.count, 1)
  assert.deepEqual(first.moves[0], { key: 'PY-80', from: 'Ready To Merge', to: 'Ready To Test', at: day(4) })
})

const members = [
  { name: 'James Nguyen', accountId: 'acct-james', github: 'jnguyencd' },
  { name: 'Ari Roffe', accountId: 'acct-ari', github: 'aroffe-py' },
]
const pr = (overrides) => ({ repo: 'O/R', number: 1, author: 'jnguyencd', key: 'PY-1', createdAt: day(2), mergedAt: day(3), size: 40, firstReviewAt: hour(2, 4), ...overrides })

test('prFlow keeps pod PRs and keyless member PRs, drops other pods', () => {
  const prs = [pr({ number: 1 }), pr({ number: 2, key: 'PY-999', author: 'greg-py' }), pr({ number: 3, key: null, author: 'aroffe-py', size: 100, firstReviewAt: hour(2, 10) })]
  const [first] = prFlow(prs, new Set(['PY-1']), members, sprints)
  assert.equal(first.count, 2)
  assert.equal(first.medianHoursToFirstReview, 4)
  assert.equal(first.medianSize, 40)
})

test('workload counts in-flight tickets per member only', () => {
  const rows = workload([
    issue({ key: 'PY-1', statusCategory: 'In Progress', assigneeAccountId: 'acct-james', assignee: 'James Nguyen' }),
    issue({ key: 'PY-2', statusCategory: 'In Progress', assigneeAccountId: 'acct-other', assignee: 'Someone Else' }),
    issue({ key: 'PY-3', statusCategory: 'Done', assigneeAccountId: 'acct-james', assignee: 'James Nguyen' }),
  ], members)
  assert.deepEqual(rows.find((row) => row.name === 'James Nguyen'), { name: 'James Nguyen', inFlight: 1, keys: ['PY-1'] })
  assert.equal(rows.find((row) => row.name === 'Ari Roffe').inFlight, 0)
  assert.equal(rows.some((row) => row.name === 'Someone Else'), false)
})

test('soloAreas flags an area only one person worked in', () => {
  const issues = [
    issue({ key: 'PY-1', productArea: 'Meetings', assignee: 'James Nguyen', history: [resolve(day(5))] }),
    issue({ key: 'PY-2', productArea: 'Integrations', assignee: 'James Nguyen', history: [resolve(day(5))] }),
  ]
  const prs = [pr({ key: 'PY-1', author: 'jnguyencd' }), pr({ key: 'PY-2', author: 'aroffe-py' })]
  const rows = soloAreas(issues, prs, members, day(1))
  assert.deepEqual(rows, [{ productArea: 'Meetings', person: 'James Nguyen', keys: ['PY-1'] }])
})

test('velocity: unpointed ignores issue types that never carry points', () => {
  const rows = velocity([
    issue({ key: 'PY-90', issuetype: 'Story', points: 3 }),
    issue({ key: 'PY-91', issuetype: 'Story', points: null }),
    issue({ key: 'PY-92', issuetype: 'Bug Sub-task', points: null }),
    issue({ key: 'PY-93', issuetype: 'Epic', points: null }),
  ], sprints, team)
  assert.equal(rows[0].unpointed, 1)
})

test('velocity: a ticket pulled out of the sprint mid-way stays committed and shows as removed', () => {
  const pulled = issue({ key: 'PY-95', points: 5, status: 'TO DO', statusCategory: 'To Do', sprintIds: [], history: [sprintChange(day(3), '1', '')] })
  const [first] = velocity([pulled], sprints, team)
  assert.equal(first.committedPoints, 5)
  assert.equal(first.removedPoints, 5)
  assert.deepEqual(first.removedKeys, ['PY-95'])
  assert.equal(first.carryoverPoints, 0)
})

test('withBuckets closes gaps between sprints and stretches an overrunning active sprint', () => {
  const raw = [
    { id: 1, state: 'closed', start: day(1), end: day(14) },
    { id: 2, state: 'active', start: day(15), end: day(20) },
  ]
  const [first, second] = withBuckets(raw, day(25))
  assert.equal(first.until, day(15))
  assert.equal(second.end, day(25))
  assert.equal(second.until, day(25))
})

test('an escaped bug landing between two sprints counts in the earlier one', () => {
  const gapped = withBuckets([
    { id: 1, name: 'S1', state: 'closed', start: day(1), end: day(14) },
    { id: 2, name: 'S2', state: 'active', start: day(15), end: day(29) },
  ], day(20))
  const between = issue({ key: 'PY-96', issuetype: 'Bug', created: day(14) + 60 * 60 * 1000 })
  const [first] = escapedVsCaught([between], [], gapped, team)
  assert.equal(first.escaped, 1)
})

test('metrics carry the ticket keys behind each number', () => {
  const unpointed = issue({ key: 'PY-100', points: null, status: 'In Progress', statusCategory: 'In Progress' })
  const pointed = issue({ key: 'PY-101', sprintIds: [2] })
  assert.deepEqual(velocity([unpointed, pointed], sprints, team)[0].unpointedKeys, ['PY-100'])

  const story = issue({ key: 'PY-1', productArea: 'Meetings' })
  const bug = issue({ key: 'PY-102', issuetype: 'Bug', created: day(3), productArea: 'Meetings' })
  const caughtBug = issue({ key: 'PY-103', issuetype: 'Bug Sub-task', parentKey: 'PY-1', created: day(4) })
  const [first] = escapedVsCaught([story, bug], [caughtBug], sprints, team)
  assert.deepEqual(first.caughtKeys, ['PY-103'])
  assert.deepEqual(first.byProductArea.Meetings, { escaped: 1, caught: 1, escapedKeys: ['PY-102'], caughtKeys: ['PY-103'] })

  assert.deepEqual(bugIntake([bug], sprints, team)[0].keysByProductArea, { Meetings: ['PY-102'] })

  const worked = issue({ key: 'PY-104', created: day(1), history: [statusChange(hour(2, 0), 'TO DO', 'In Code Review'), resolve(hour(3, 0))] })
  assert.deepEqual(timeInStatus([worked], sprints, team, statusOrder)[0].keysByStatus, { 'In Code Review': ['PY-104'] })
})
