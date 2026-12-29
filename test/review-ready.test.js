import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openStore } from '../store/db.js'
import { createReady, LATER_STATUSES } from '../jobs/review/ready.js'

const REPO = 'PerformYard/PerformYard'
const approved = { reviewDecision: 'APPROVED', openThreads: 0, headSha: 'sha1', lastReviewAt: '2026-12-21T09:00:00.000Z' }

function setup({ issueKey = 'PY-12', branch = 'PY-12-export', statuses = {}, subtasks = [], transitions = {}, phase = 'waiting-review', board = { items: [] }, failRead = [], prState = null } = {}) {
  const store = openStore(':memory:', { now: () => new Date('2026-12-21T14:00:00Z') })
  store.upsertReviewPr({ repo: REPO, prNumber: 8392, ticketKey: 'PY-10', issueKey, branch, phase, activityAt: '2026-12-21T09:00:00Z' })
  store.updateReviewPr(REPO, 8392, { slackChannel: 'D1', slackTs: '5.5', lastHandledAt: '2026-12-21T09:00:00Z' })
  const posted = []
  const moved = []
  const issues = { 'PY-10': { status: 'In Review', subtasks }, ...statuses }
  const fetch = async (url, { method = 'GET', body } = {}) => {
    const path = new URL(url).pathname
    const key = path.split('/')[5]
    const respond = (data) => ({ ok: true, status: 200, json: async () => data, text: async () => '' })
    if (path.endsWith('/transitions') && method === 'POST') {
      moved.push([key, JSON.parse(body).transition.id])
      const target = issues[key] ?? (issues[key] = { status: 'To Do', subtasks: [] })
      target.status = 'Ready To Test'
      for (const parent of Object.values(issues)) for (const subtask of parent.subtasks ?? []) if (subtask.key === key) subtask.status = 'Ready To Test'
      return { ok: true, status: 204, json: async () => null, text: async () => '' }
    }
    if (!path.endsWith('/transitions') && failRead.includes(key)) return { ok: false, status: 500, json: async () => ({}), text: async () => '' }
    if (path.endsWith('/transitions')) return respond({ transitions: transitions[key] ?? [{ id: '31', name: 'Ready To Test', to: { name: 'Ready To Test' } }] })
    const issue = issues[key] ?? { status: 'In Review', subtasks: [] }
    return respond({ key, fields: { status: { name: issue.status }, parent: issue.parent ? { key: issue.parent } : undefined, subtasks: (issue.subtasks ?? []).map((subtask) => ({ key: subtask.key, fields: { status: { name: subtask.status } } })) } })
  }
  const ready = createReady(
    {
      config: { jiraSite: 'https://j.test', jiraEmail: 'me@test', jiraToken: 'token' },
      store,
      notifier: { post: async (message) => { posted.push(message); return { channel: 'D1', ts: `7.${posted.length}` } } },
      getBoard: async () => board,
      prState,
    },
    { fetch },
  )
  return { store, ready, posted, moved }
}

const textOf = (message) => message.blocks.filter((block) => block.type === 'section').map((block) => block.text.text).join('\n')
const optionsOf = (message) => message.blocks.filter((block) => block.type === 'actions').flatMap((block) => block.elements.map((element) => element.action_id.split(':').slice(2).join(':')))
const labelOf = (message) => message.blocks.find((block) => block.type === 'actions').elements[0].text.text

test('LATER_STATUSES are the statuses at or past Ready to Test', () => {
  assert.deepEqual(LATER_STATUSES, ['ready to test', 'in testing', 'ready to merge', 'done'])
})

test('a PR that is not approved, has an open thread, or is mid-round is not offered', async () => {
  const { ready, posted } = setup()
  await ready.offerIfReady(REPO, 8392, { ...approved, reviewDecision: 'REVIEW_REQUIRED' })
  await ready.offerIfReady(REPO, 8392, { ...approved, openThreads: 1 })
  const midRound = setup({ phase: 'deciding' })
  await midRound.ready.offerIfReady(REPO, 8392, approved)
  assert.equal(posted.length, 0)
  assert.equal(midRound.posted.length, 0)
})

test('a PR on the parent itself offers a plain move and moves only the parent', async () => {
  const { ready, posted, moved } = setup({ issueKey: 'PY-10', branch: 'PY-10-export' })
  await ready.offerIfReady(REPO, 8392, approved)
  assert.equal(labelOf(posted[0]), 'Move PY-10 to Ready to Test')
  assert.deepEqual(optionsOf(posted[0]), ['ready-to-test', 'not-now'])
  assert.equal(posted[0].threadTs, '5.5')
  await ready.move(REPO, 8392)
  assert.deepEqual(moved, [['PY-10', '31']])
  assert.equal(textOf(posted.at(-1)), 'Moved PY-10 to Ready to Test.')
})

test('a subtask that is not the last code subtask moves on its own', async () => {
  const { store, ready, posted, moved } = setup({ subtasks: [{ key: 'PY-12', status: 'In Review' }, { key: 'PY-13', status: 'In Progress' }] })
  store.upsertReviewPr({ repo: REPO, prNumber: 8393, ticketKey: 'PY-10', issueKey: 'PY-13', branch: 'PY-13-more', phase: 'deciding' })
  await ready.offerIfReady(REPO, 8392, approved)
  assert.equal(labelOf(posted[0]), 'Move PY-12 to Ready to Test')
  await ready.move(REPO, 8392)
  assert.deepEqual(moved.map(([key]) => key), ['PY-12'])
})

test('the last code subtask also moves the parent, ignoring subtasks with no PR', async () => {
  const { store, ready, posted, moved } = setup({ subtasks: [{ key: 'PY-12', status: 'In Review' }, { key: 'PY-13', status: 'Ready To Test' }, { key: 'PY-14', status: 'To Do' }] })
  store.addTicket({ key: 'PY-10', repo: REPO, title: 'Export', phase: 'shipped' })
  store.setTicketPrs('PY-10', [{ position: 1, title: 'A', subtaskKey: 'PY-12' }, { position: 2, title: 'B', subtaskKey: 'PY-13' }])
  await ready.offerIfReady(REPO, 8392, approved)
  assert.equal(labelOf(posted[0]), 'Move PY-12 to Ready to Test (and PY-10: last one)')
  await ready.move(REPO, 8392)
  assert.deepEqual(moved.map(([key]) => key), ['PY-12', 'PY-10'])
  assert.equal(textOf(posted.at(-1)), 'Moved PY-12 and PY-10 to Ready to Test.')
})

test('an approval is offered once: new commits do not bring it back, a new review does', async () => {
  const { store, ready, posted } = setup({ issueKey: 'PY-10', branch: 'PY-10-export' })
  await ready.offerIfReady(REPO, 8392, approved)
  await ready.offerIfReady(REPO, 8392, { ...approved, headSha: 'merged-master' })
  assert.equal(posted.length, 1)
  assert.equal(store.reviewPr(REPO, 8392).ready_offered, approved.lastReviewAt)
  store.updateReviewPr(REPO, 8392, { lastHandledAt: '2026-12-22T10:00:00Z' })
  await ready.offerIfReady(REPO, 8392, { ...approved, lastReviewAt: '2026-12-22T10:00:00Z' })
  assert.equal(posted.length, 2)
})

test('a moved PR is marked ready-to-test and never offered again', async () => {
  const { store, ready, posted } = setup({ issueKey: 'PY-10', branch: 'PY-10-export' })
  await ready.move(REPO, 8392)
  assert.equal(store.reviewPr(REPO, 8392).phase, 'ready-to-test')
  await ready.offerIfReady(REPO, 8392, { ...approved, lastReviewAt: '2026-12-22T10:00:00Z' })
  assert.equal(posted.length, 1)
})

test('a move Jira refuses keeps the PR waiting for review', async () => {
  const { store, ready } = setup({ issueKey: 'PY-10', branch: 'PY-10-export', transitions: { 'PY-10': [{ id: '41', name: 'Done', to: { name: 'Done' } }] } })
  await ready.move(REPO, 8392)
  assert.equal(store.reviewPr(REPO, 8392).phase, 'waiting-review')
})

test('when the parent cannot move, the subtask still moves and the reply names what is available', async () => {
  const { store, ready, posted, moved } = setup({
    subtasks: [{ key: 'PY-12', status: 'In Review' }],
    transitions: { 'PY-10': [{ id: '11', name: 'In Progress', to: { name: 'In Progress' } }, { id: '41', name: 'Done', to: { name: 'Done' } }] },
  })
  store.addTicket({ key: 'PY-10', repo: REPO, title: 'Export', phase: 'shipped' })
  store.setTicketPrs('PY-10', [{ position: 1, title: 'A', subtaskKey: 'PY-12' }])
  await ready.move(REPO, 8392)
  assert.deepEqual(moved.map(([key]) => key), ['PY-12'])
  assert.equal(textOf(posted.at(-1)), "Moved PY-12 to Ready to Test. PY-10 couldn't move: Ready To Test isn't available (available: In Progress, Done)")
})

test('without a PR passed in, the offer reads it from prState', async () => {
  const store = openStore(':memory:', { now: () => new Date('2026-12-21T14:00:00Z') })
  store.upsertReviewPr({ repo: REPO, prNumber: 8392, ticketKey: 'PY-10', issueKey: 'PY-10', branch: 'PY-10-export', phase: 'waiting-review' })
  store.updateReviewPr(REPO, 8392, { lastHandledAt: '2026-12-21T09:00:00Z' })
  const posted = []
  const ready = createReady({
    config: { jiraSite: 'https://j.test' }, store,
    notifier: { post: async (message) => { posted.push(message); return { channel: 'D1', ts: '7.1' } } },
    prState: async () => approved,
  }, { fetch: async () => ({ ok: true, status: 200, json: async () => ({ fields: { status: { name: 'In Review' }, subtasks: [] } }), text: async () => '' }) })
  await ready.offerIfReady(REPO, 8392)
  assert.equal(posted.length, 1)
})

test('a subtask with an open PR on the board counts as code even before its first review', async () => {
  const board = { items: [{ key: 'PY-10', repo: REPO, branches: [{ name: 'PY-13-more', repo: REPO, pr: { number: 8400, headRefName: 'PY-13-more' } }, { name: 'PY-14-theirs', repo: REPO, pr: { number: 8401, headRefName: 'PY-14-theirs', isMine: false } }] }] }
  const { ready, posted } = setup({ board, subtasks: [{ key: 'PY-12', status: 'In Review' }, { key: 'PY-13', status: 'In Progress' }, { key: 'PY-14', status: 'In Progress' }] })
  await ready.offerIfReady(REPO, 8392, approved)
  assert.equal(labelOf(posted[0]), 'Move PY-12 to Ready to Test')
})

test('an approved PR with review activity newer than the last round is not offered yet', async () => {
  const { ready, posted } = setup({ issueKey: 'PY-10', branch: 'PY-10-export' })
  await ready.offerIfReady(REPO, 8392, { ...approved, lastReviewAt: '2026-12-21T11:00:00Z' })
  assert.equal(posted.length, 0)
  await ready.offerIfReady(REPO, 8392, approved)
  assert.equal(posted.length, 1)
})

test('if the parent cannot be read after the subtask moved, the reply says the subtask moved', async () => {
  const { ready, posted, moved } = setup({ subtasks: [{ key: 'PY-12', status: 'In Review' }], failRead: ['PY-10'] })
  await ready.move(REPO, 8392)
  assert.deepEqual(moved.map(([key]) => key), ['PY-12'])
  assert.equal(textOf(posted.at(-1)), "Moved PY-12 to Ready to Test. Couldn't check PY-10: Jira 500 reading PY-10")
})

const offerTextOf = (message) => message.blocks.find((block) => block.type === 'section').text.text

test('the offer names the ticket with its title and links the ticket and the PR', async () => {
  const board = { items: [{ key: 'PY-10', title: 'Export <beta> & more', repo: REPO, branches: [], subtasks: [] }] }
  const { ready, posted } = setup({ issueKey: 'PY-10', branch: 'PY-10-export', board })
  await ready.offerIfReady(REPO, 8392, { ...approved, url: 'https://github.com/pr/8392' })
  assert.equal(offerTextOf(posted[0]), '*<https://j.test/browse/PY-10|PY-10>* · Export &lt;beta&gt; &amp; more\n<https://github.com/pr/8392|#8392> is approved with nothing open.')
})

test('a subtask offer names the subtask and its parent', async () => {
  const board = { items: [{ key: 'PY-10', title: 'Export', repo: REPO, branches: [], subtasks: [{ key: 'PY-12', summary: 'Add the column' }] }] }
  const { ready, posted } = setup({ board, subtasks: [{ key: 'PY-12', status: 'In Review' }, { key: 'PY-13', status: 'In Progress' }] })
  await ready.offerIfReady(REPO, 8392, { ...approved, url: 'https://github.com/pr/8392' })
  assert.equal(offerTextOf(posted[0]).split('\n')[0], '*<https://j.test/browse/PY-12|PY-12>* · Add the column (under <https://j.test/browse/PY-10|PY-10> · Export)')
})

test('without board details the offer still names the ticket', async () => {
  const { ready, posted } = setup({ issueKey: 'PY-10', branch: 'PY-10-export' })
  await ready.offerIfReady(REPO, 8392, approved)
  assert.equal(offerTextOf(posted[0]), '*<https://j.test/browse/PY-10|PY-10>*\n#8392 is approved with nothing open.')
})

test('a Move clicked while the PR is still approved with nothing new moves the ticket', async () => {
  const fresh = []
  const prState = async (repo, prNumber, options) => { fresh.push(options?.fresh); return approved }
  const { ready, moved } = setup({ issueKey: 'PY-10', branch: 'PY-10-export', prState })
  await ready.offerIfReady(REPO, 8392, approved)
  await ready.move(REPO, 8392)
  assert.deepEqual(moved, [['PY-10', '31']])
  assert.deepEqual(fresh, [true])
})

test('a Move clicked after a newer review moves nothing and says why', async () => {
  let state = approved
  const { store, ready, posted, moved } = setup({ issueKey: 'PY-10', branch: 'PY-10-export', prState: async () => state })
  await ready.offerIfReady(REPO, 8392, approved)
  state = { ...approved, reviewDecision: 'CHANGES_REQUESTED', lastReviewAt: '2026-12-22T10:00:00Z' }
  await ready.move(REPO, 8392)
  assert.deepEqual(moved, [])
  assert.equal(textOf(posted.at(-1)), '#8392 has new review activity since this was posted, so PY-10 stays where it is.')
  assert.equal(store.reviewPr(REPO, 8392).phase, 'waiting-review')
})

test('a Move whose PR cannot be read moves nothing', async () => {
  const { ready, posted, moved } = setup({ issueKey: 'PY-10', branch: 'PY-10-export', prState: async () => { throw new Error('rate limited') } })
  await ready.move(REPO, 8392)
  assert.deepEqual(moved, [])
  assert.equal(textOf(posted.at(-1)), "Couldn't check #8392 on GitHub, so PY-10 stays where it is.")
})

test('a ticket already at Ready to Test or later is not offered, and is marked so', async () => {
  for (const status of ['Ready To Test', 'In Testing', 'READY TO MERGE', 'Done']) {
    const { store, ready, posted } = setup({ issueKey: 'PY-10', branch: 'PY-10-export', statuses: { 'PY-10': { status, subtasks: [] } } })
    await ready.offerIfReady(REPO, 8392, approved)
    assert.equal(posted.length, 0, status)
    assert.equal(store.reviewPr(REPO, 8392).phase, 'ready-to-test', status)
  }
})

test('a subtask already in testing is not offered', async () => {
  const { ready, posted } = setup({ statuses: { 'PY-12': { status: 'In Testing', subtasks: [] } } })
  await ready.offerIfReady(REPO, 8392, approved)
  assert.equal(posted.length, 0)
})

test('when Jira cannot be read the offer waits for the next run', async () => {
  const { store, ready, posted } = setup({ issueKey: 'PY-10', branch: 'PY-10-export', failRead: ['PY-10'] })
  await ready.offerIfReady(REPO, 8392, approved)
  assert.equal(posted.length, 0)
  assert.equal(store.reviewPr(REPO, 8392).ready_offered, null)
})

test('a Move on a ticket that is already past Ready to Test leaves it where it is', async () => {
  const { store, ready, posted, moved } = setup({ issueKey: 'PY-10', branch: 'PY-10-export', statuses: { 'PY-10': { status: 'In Testing', subtasks: [] } } })
  await ready.move(REPO, 8392)
  assert.deepEqual(moved, [])
  assert.equal(textOf(posted.at(-1)), 'PY-10 is already In Testing, so it stays where it is.')
  assert.equal(store.reviewPr(REPO, 8392).phase, 'ready-to-test')
})
