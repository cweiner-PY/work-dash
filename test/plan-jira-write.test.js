import { test } from 'node:test'
import assert from 'node:assert/strict'
import { addComment, createSubtask, markdownToAdf, setField, transitionTo } from '../jobs/plan/jira-write.js'

const config = { jiraSite: 'https://j.test', jiraEmail: 'a@b.c', jiraToken: 't' }

function fakeFetch(routes) {
  const calls = []
  const fetch = async (url, init = {}) => {
    const method = init.method ?? 'GET'
    calls.push({ method, url, body: init.body ? JSON.parse(init.body) : null })
    const handler = routes[`${method} ${url.replace('https://j.test', '')}`]
    if (!handler) return { ok: false, status: 404, json: async () => ({}), text: async () => 'not found' }
    const body = typeof handler === 'function' ? handler() : handler
    return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) }
  }
  return { fetch, calls }
}

test('createSubtask finds the Sub-task type and creates under the parent, assigned', async () => {
  const { fetch, calls } = fakeFetch({
    'GET /rest/api/3/issue/createmeta/PY/issuetypes': { issueTypes: [{ id: '1', name: 'Story', subtask: false }, { id: '5', name: 'Sub-task', subtask: true }, { id: '9', name: 'Bug Sub-task', subtask: true }] },
    'POST /rest/api/3/issue': { key: 'PY-200' },
  })
  const key = await createSubtask(config, { parentKey: 'PY-100', summary: 'Do part one', assigneeAccountId: 'me' }, { fetch })
  assert.equal(key, 'PY-200')
  assert.deepEqual(calls.at(-1).body, { fields: { project: { key: 'PY' }, parent: { key: 'PY-100' }, summary: 'Do part one', issuetype: { id: '5' }, assignee: { accountId: 'me' } } })
})

test('createSubtask fails clearly when Jira refuses', async () => {
  const { fetch } = fakeFetch({ 'GET /rest/api/3/issue/createmeta/PY/issuetypes': { issueTypes: [{ id: '5', name: 'Sub-task', subtask: true }] } })
  await assert.rejects(createSubtask(config, { parentKey: 'PY-100', summary: 's', assigneeAccountId: 'me' }, { fetch }), /Jira 404 creating a subtask of PY-100/)
})

test('transitionTo picks the first matching name, by transition or target status', async () => {
  const { fetch, calls } = fakeFetch({
    'GET /rest/api/3/issue/PY-1/transitions': { transitions: [{ id: '21', name: 'Start', to: { name: 'In Progress' } }, { id: '31', name: 'Review', to: { name: 'In Code Review' } }] },
    'POST /rest/api/3/issue/PY-1/transitions': {},
  })
  assert.deepEqual(await transitionTo(config, 'PY-1', ['In Progress'], { fetch }), { ok: true, to: 'In Progress' })
  assert.deepEqual(calls.at(-1).body, { transition: { id: '21' } })
  assert.deepEqual(await transitionTo(config, 'PY-1', ['In Review', 'In Code Review'], { fetch }), { ok: true, to: 'In Code Review' })
})

test('transitionTo reports what was available when nothing matches', async () => {
  const { fetch } = fakeFetch({ 'GET /rest/api/3/issue/PY-1/transitions': { transitions: [{ id: '21', name: 'Start', to: { name: 'In Progress' } }] } })
  assert.deepEqual(await transitionTo(config, 'PY-1', ['Done'], { fetch }), { ok: false, available: ['In Progress'] })
})

test('transitionTo on a ticket already in the target status is ok without a POST', async () => {
  const { fetch, calls } = fakeFetch({
    'GET /rest/api/3/issue/PY-1/transitions': { transitions: [] },
    'GET /rest/api/3/issue/PY-1?fields=status': { fields: { status: { name: 'In Progress' } } },
  })
  assert.deepEqual(await transitionTo(config, 'PY-1', ['In Progress'], { fetch }), { ok: true, to: 'In Progress' })
  assert.ok(!calls.some((call) => call.method === 'POST'))
})

test('markdownToAdf turns paragraphs and bullet lists into ADF', () => {
  assert.deepEqual(markdownToAdf('First line\n\n- one\n- two'), {
    type: 'doc', version: 1, content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'First line' }] },
      { type: 'bulletList', content: [
        { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'one' }] }] },
        { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'two' }] }] },
      ] },
    ],
  })
})

test('addComment posts ADF and setField puts the field', async () => {
  const { fetch, calls } = fakeFetch({ 'POST /rest/api/3/issue/PY-1/comment': { id: '1' }, 'PUT /rest/api/3/issue/PY-1': {} })
  await addComment(config, 'PY-1', 'Hello', { fetch })
  assert.equal(calls[0].body.body.type, 'doc')
  await setField(config, 'PY-1', 'customfield_10065', 'Areas: x', { fetch })
  assert.deepEqual(calls[1].body, { fields: { customfield_10065: 'Areas: x' } })
})
