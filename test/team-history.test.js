import { test } from 'node:test'
import assert from 'node:assert/strict'
import { valueAt, sprintIdsAt, podSince, doneAt, sprintOf, inScope, teamAt, pointsAt } from '../team/history.js'

const team = {
  name: 'Street Sharks',
  fields: { assignedTeam: 'customfield_10055', storyPoints: 'customfield_10026', productArea: 'customfield_10797', sprint: 'customfield_10020' },
  partialExclude: [{ name: 'Marcus Withers', accountId: 'acct-marcus', keepIssueTypes: ['Bug', 'CSM Reported Bug'] }],
}
const day = (number) => Date.UTC(2026, 10, number)
const move = (at, fieldId, fromString, toString, extra = {}) => ({ at, fieldId, from: null, fromString, to: null, toString, ...extra })

test('valueAt returns the old value before a change and the current value after it', () => {
  const issue = { status: 'In Code Review', history: [move(day(5), 'status', 'In Progress', 'In Code Review')] }
  assert.equal(valueAt(issue, 'status', day(4), issue.status), 'In Progress')
  assert.equal(valueAt(issue, 'status', day(6), issue.status), 'In Code Review')
})

test('teamAt and pointsAt read the configured fields', () => {
  const issue = {
    team: 'Street Sharks', points: 3,
    history: [move(day(5), 'customfield_10055', 'Tide Pod', 'Street Sharks'), move(day(6), 'customfield_10026', '1', '3')],
  }
  assert.equal(teamAt(issue, team, day(4)), 'Tide Pod')
  assert.equal(pointsAt(issue, team, day(5)), 1)
  assert.equal(pointsAt(issue, team, day(7)), 3)
})

test('podSince uses the latest arrival on the pod', () => {
  const issue = {
    team: 'Street Sharks', created: day(1),
    history: [
      move(day(2), 'customfield_10055', 'Tide Pod', 'Street Sharks'),
      move(day(3), 'customfield_10055', 'Street Sharks', 'Tide Pod'),
      move(day(4), 'customfield_10055', 'Tide Pod', 'Street Sharks'),
    ],
  }
  assert.equal(podSince(issue, team), day(4))
})

test('podSince is the creation time for an issue created on the pod', () => {
  assert.equal(podSince({ team: 'Street Sharks', created: day(1), history: [] }, team), day(1))
})

test('podSince is null for an issue never on the pod', () => {
  assert.equal(podSince({ team: 'Tide Pod', created: day(1), history: [] }, team), null)
})

test('doneAt is null when a resolution was later cleared', () => {
  const issue = { resolutiondate: null, history: [move(day(2), 'resolution', null, 'Done'), move(day(3), 'resolution', 'Done', null)] }
  assert.equal(doneAt(issue), null)
})

test('doneAt is the latest resolution, falling back to resolutiondate', () => {
  assert.equal(doneAt({ resolutiondate: null, history: [move(day(2), 'resolution', null, 'Done')] }), day(2))
  assert.equal(doneAt({ resolutiondate: day(9), history: [] }), day(9))
})

test('sprintIdsAt parses comma separated sprint ids', () => {
  const issue = { sprintIds: [1874, 1880], history: [move(day(5), 'customfield_10020', 'S1', 'S1, S2', { from: '1874', to: '1874, 1880' })] }
  assert.deepEqual(sprintIdsAt(issue, team, day(4)), [1874])
  assert.deepEqual(sprintIdsAt(issue, team, day(6)), [1874, 1880])
})

test('sprintOf finds the sprint containing a time', () => {
  const sprints = [{ id: 1, start: day(1), end: day(10) }, { id: 2, start: day(10), end: day(20) }]
  assert.equal(sprintOf(sprints, day(10)).id, 2)
  assert.equal(sprintOf(sprints, day(25)), null)
})

test('inScope keeps Marcus bugs, drops his other work, keeps everyone else', () => {
  assert.equal(inScope({ assigneeAccountId: 'acct-marcus', issuetype: 'Bug' }, team), true)
  assert.equal(inScope({ assigneeAccountId: 'acct-marcus', issuetype: 'Story' }, team), false)
  assert.equal(inScope({ assigneeAccountId: 'acct-ari', issuetype: 'Story' }, team), true)
})

test('doneAt uses the move into a Done status when no resolution was ever set', () => {
  const issue = { statusCategory: 'Done', status: 'Done', resolutiondate: null, updated: day(9), history: [move(day(2), 'status', 'TO DO', 'In Progress'), move(day(5), 'status', 'In Progress', 'Done')] }
  assert.equal(doneAt(issue), day(5))
})

test('doneAt stays null for an open issue with no resolution', () => {
  assert.equal(doneAt({ statusCategory: 'In Progress', resolutiondate: null, history: [move(day(2), 'status', 'TO DO', 'In Progress')] }), null)
})
