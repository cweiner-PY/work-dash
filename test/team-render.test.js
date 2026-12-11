import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sprintLabel, parseKeys, formatHours, formatPercent, sumAcross, topParents, jqlUrl, prSearchUrl, csmFlags } from '../shared/team-format.js'

test('sprintLabel shortens the sprint name', () => {
  assert.equal(sprintLabel('RW2026.8-S2 Ending 2026.12.09'), '8-S2')
  assert.equal(sprintLabel('Other sprint'), 'Other sprint')
})

test('parseKeys splits on commas and spaces and uppercases', () => {
  assert.deepEqual(parseKeys(' py-1, PY-2  PY-3,'), ['PY-1', 'PY-2', 'PY-3'])
})

test('formatHours switches to days past 48 hours', () => {
  assert.equal(formatHours(null), '—')
  assert.equal(formatHours(6.25), '6.3h')
  assert.equal(formatHours(72), '3d')
  assert.equal(formatPercent(0.5), '50%')
})

test('sumAcross totals numbers and nested counts', () => {
  assert.deepEqual(sumAcross([{ by: { A: 1 } }, { by: { A: 2, B: 1 } }], (row) => row.by), { A: 3, B: 1 })
  assert.deepEqual(sumAcross([{ by: { A: { escaped: 1, caught: 0 } } }, { by: { A: { escaped: 1, caught: 2 } } }], (row) => row.by),
    { A: { escaped: 2, caught: 2 } })
})

test('topParents ranks stories by bug sub-tasks across sprints', () => {
  const rows = [{ byParent: [{ parentKey: 'PY-1', count: 2 }] }, { byParent: [{ parentKey: 'PY-1', count: 1 }, { parentKey: 'PY-2', count: 2 }] }]
  assert.deepEqual(topParents(rows), [{ parentKey: 'PY-1', count: 3 }, { parentKey: 'PY-2', count: 2 }])
})

test('jqlUrl opens Jira on exactly the given keys', () => {
  const url = jqlUrl('https://example.atlassian.net', ['PY-1', 'PY-2'])
  assert.equal(url, 'https://example.atlassian.net/issues/?jql=' + encodeURIComponent('key in (PY-1, PY-2) ORDER BY created DESC'))
  assert.equal(jqlUrl('https://example.atlassian.net', []), null)
})

test('sumAcross concatenates key lists', () => {
  const rows = [{ by: { A: { escaped: 1, escapedKeys: ['PY-1'] } } }, { by: { A: { escaped: 1, escapedKeys: ['PY-2'] } } }]
  assert.deepEqual(sumAcross(rows, (row) => row.by), { A: { escaped: 2, escapedKeys: ['PY-1', 'PY-2'] } })
  assert.deepEqual(sumAcross([{ by: { A: ['PY-1'] } }, { by: { A: ['PY-2'] } }], (row) => row.by), { A: ['PY-1', 'PY-2'] })
})

test('prSearchUrl searches merged PRs by the roster in the sprint range', () => {
  const url = prSearchUrl({ repos: ['O/R'], logins: ['ari', 'james'] }, { start: Date.UTC(2026, 10, 1), until: Date.UTC(2026, 10, 15) })
  assert.equal(url, 'https://github.com/search?type=pullrequests&q=' + encodeURIComponent('is:pr is:merged repo:O/R author:ari author:james merged:2026-11-01..2026-11-14'))
})

test('csmFlags flags CSM bugs waiting over 30 days or with no assignee', () => {
  assert.deepEqual(csmFlags({ ageHours: 31 * 24, assignee: 'Ari Roffe' }), ['over 30 days'])
  assert.deepEqual(csmFlags({ ageHours: 2, assignee: 'Unassigned' }), ['no assignee'])
  assert.deepEqual(csmFlags({ ageHours: 40 * 24, assignee: 'Unassigned' }), ['over 30 days', 'no assignee'])
  assert.deepEqual(csmFlags({ ageHours: 30 * 24, assignee: 'Ari Roffe' }), [])
})
