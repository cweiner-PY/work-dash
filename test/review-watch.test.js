import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openStore } from '../store/db.js'
import { findDue, HELD_PHASES } from '../jobs/review/watch.js'

const REPO = 'PerformYard/PerformYard'
const memoryStore = () => openStore(':memory:', { now: () => new Date('2026-12-21T14:00:00.000Z') })

function pr(number, headRefName, overrides = {}) {
  return { number, headRefName, lastReviewAt: null, ...overrides }
}

function item(key, prs, { statusCategory = 'In Progress' } = {}) {
  return {
    key, repo: REPO, jira: { statusCategory },
    branches: prs.map((entry) => ({ name: entry.headRefName, repo: REPO, pr: entry })),
  }
}

const noComments = async () => null

test('HELD_PHASES lists the phases that hold a PR mid-round', () => {
  assert.deepEqual(HELD_PHASES, ['queued', 'resolving', 'deciding', 'replying', 'failed'])
})

test('a PR with a new review is due with its activity time', async () => {
  const board = { items: [item('PY-10', [pr(8392, 'PY-10-fix', { lastReviewAt: '2026-12-21T09:00:00Z' })])] }
  const { due, skipped } = await findDue(board, { store: memoryStore(), busyBranches: new Set(), latestIssueCommentAt: noComments })
  assert.deepEqual(due, [{ repo: REPO, prNumber: 8392, ticketKey: 'PY-10', issueKey: 'PY-10', branch: 'PY-10-fix', activityAt: '2026-12-21T09:00:00.000Z' }])
  assert.deepEqual(skipped, [])
})

test('a PR already handled at its latest activity is not due', async () => {
  const store = memoryStore()
  store.upsertReviewPr({ repo: REPO, prNumber: 8392, ticketKey: 'PY-10', issueKey: 'PY-10', branch: 'PY-10-fix', phase: 'waiting-review' })
  store.updateReviewPr(REPO, 8392, { lastHandledAt: '2026-12-21T09:00:00Z' })
  const board = { items: [item('PY-10', [pr(8392, 'PY-10-fix', { lastReviewAt: '2026-12-21T09:00:00Z' })])] }
  const { due, skipped } = await findDue(board, { store, busyBranches: new Set(), latestIssueCommentAt: noComments })
  assert.deepEqual(due, [])
  assert.deepEqual(skipped, [])
})

test('a lone issue comment newer than the last handled time makes the PR due', async () => {
  const store = memoryStore()
  store.upsertReviewPr({ repo: REPO, prNumber: 8392, ticketKey: 'PY-10', issueKey: 'PY-10', branch: 'PY-10-fix', phase: 'waiting-review' })
  store.updateReviewPr(REPO, 8392, { lastHandledAt: '2026-12-21T09:00:00Z' })
  const board = { items: [item('PY-10', [pr(8392, 'PY-10-fix', { lastReviewAt: '2026-12-21T09:00:00Z' })])] }
  const latestIssueCommentAt = async () => '2026-12-21T11:00:00Z'
  const { due } = await findDue(board, { store, busyBranches: new Set(), latestIssueCommentAt })
  assert.equal(due.length, 1)
  assert.equal(due[0].activityAt, '2026-12-21T11:00:00.000Z')
})

test('a PR mid-round is skipped without reading its issue comments', async () => {
  const store = memoryStore()
  store.upsertReviewPr({ repo: REPO, prNumber: 8392, ticketKey: 'PY-10', issueKey: 'PY-10', branch: 'PY-10-fix', phase: 'deciding' })
  store.upsertReviewPr({ repo: REPO, prNumber: 8393, ticketKey: 'PY-11', issueKey: 'PY-11', branch: 'PY-11-fix', phase: 'failed' })
  const board = {
    items: [
      item('PY-10', [pr(8392, 'PY-10-fix', { lastReviewAt: '2026-12-21T12:00:00Z' })]),
      item('PY-11', [pr(8393, 'PY-11-fix', { lastReviewAt: '2026-12-21T12:00:00Z' })]),
    ],
  }
  const asked = []
  const latestIssueCommentAt = async (repo, prNumber) => { asked.push(prNumber); return null }
  const { due, skipped } = await findDue(board, { store, busyBranches: new Set(), latestIssueCommentAt })
  assert.deepEqual(due, [])
  assert.deepEqual(skipped, [
    { repo: REPO, prNumber: 8392, reason: 'round open' },
    { repo: REPO, prNumber: 8393, reason: 'failed, waiting for Retry' },
  ])
  assert.deepEqual(asked, [])
})

test('a branch with no ticket key is skipped', async () => {
  const board = { items: [item('PY-10', [pr(8392, 'fix-typo', { lastReviewAt: '2026-12-21T09:00:00Z' })])] }
  const { due, skipped } = await findDue(board, { store: memoryStore(), busyBranches: new Set(), latestIssueCommentAt: noComments })
  assert.deepEqual(due, [])
  assert.deepEqual(skipped, [{ repo: REPO, prNumber: 8392, reason: 'no ticket key' }])
})

test('Done tickets and branches with a build running are skipped', async () => {
  const board = {
    items: [
      item('PY-10', [pr(8392, 'PY-10-fix', { lastReviewAt: '2026-12-21T09:00:00Z' })], { statusCategory: 'Done' }),
      item('PY-11', [pr(8393, 'PY-11-fix', { lastReviewAt: '2026-12-21T09:00:00Z' })]),
    ],
  }
  const busyBranches = new Set([`${REPO}#PY-11-fix`])
  const { due, skipped } = await findDue(board, { store: memoryStore(), busyBranches, latestIssueCommentAt: noComments })
  assert.deepEqual(due, [])
  assert.deepEqual(skipped, [
    { repo: REPO, prNumber: 8392, reason: 'ticket done' },
    { repo: REPO, prNumber: 8393, reason: 'build running' },
  ])
})

test('a subtask branch keeps the parent as ticket and the subtask as issue', async () => {
  const board = { items: [item('PY-10', [pr(8392, 'PY-12-x', { lastReviewAt: '2026-12-21T09:00:00Z' })])] }
  const { due } = await findDue(board, { store: memoryStore(), busyBranches: new Set(), latestIssueCommentAt: noComments })
  assert.equal(due[0].ticketKey, 'PY-10')
  assert.equal(due[0].issueKey, 'PY-12')
})

test('a colleague PR on the board is ignored', async () => {
  const board = { items: [item('PY-10', [pr(8392, 'PY-10-fix', { isMine: false, lastReviewAt: '2026-12-21T09:00:00Z' })])] }
  const { due, skipped } = await findDue(board, { store: memoryStore(), busyBranches: new Set(), latestIssueCommentAt: noComments })
  assert.deepEqual(due, [])
  assert.deepEqual(skipped, [])
})

test('times in different ISO formats compare as times, not text', async () => {
  const store = memoryStore()
  store.upsertReviewPr({ repo: REPO, prNumber: 8392, ticketKey: 'PY-10', issueKey: 'PY-10', branch: 'PY-10-fix', phase: 'waiting-review' })
  store.updateReviewPr(REPO, 8392, { lastHandledAt: '2026-12-21T09:00:00.000Z' })
  const board = { items: [item('PY-10', [pr(8392, 'PY-10-fix', { lastReviewAt: '2026-12-21T08:00:00.000Z' })])] }
  const { due } = await findDue(board, { store, busyBranches: new Set(), latestIssueCommentAt: async () => '2026-12-21T09:00:00Z' })
  assert.deepEqual(due, [])
})

test('seeding lists PRs with no row instead of making them due', async () => {
  const store = memoryStore()
  store.upsertReviewPr({ repo: REPO, prNumber: 8393, ticketKey: 'PY-11', issueKey: 'PY-11', branch: 'PY-11-fix', phase: 'waiting-review' })
  const board = {
    items: [
      item('PY-10', [pr(8392, 'PY-10-fix', { lastReviewAt: '2026-12-21T09:00:00Z' })]),
      item('PY-11', [pr(8393, 'PY-11-fix', { lastReviewAt: '2026-12-21T09:00:00Z' })]),
      item('PY-12', [pr(8394, 'PY-12-new')]),
    ],
  }
  const { due, seeded } = await findDue(board, { store, busyBranches: new Set(), latestIssueCommentAt: noComments, seed: true })
  assert.deepEqual(due.map((entry) => entry.prNumber), [8393])
  assert.deepEqual(seeded.map((entry) => [entry.prNumber, entry.activityAt]), [[8392, '2026-12-21T09:00:00.000Z'], [8394, null]])
})
