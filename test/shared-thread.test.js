import { test } from 'node:test'
import assert from 'node:assert/strict'
import { closeThreadReply, findingButtons, threadReply } from '../jobs/shared/thread.js'

const buttons = (message) => message.blocks.find((block) => block.type === 'actions')?.elements ?? []

test('threadReply builds a reply with optional buttons', () => {
  const plain = threadReply({ text: 'Approved · 2 subtasks created' })
  assert.equal(plain.text, 'Approved · 2 subtasks created')
  assert.equal(plain.blocks.length, 1)
  const withButtons = threadReply({ text: 'PR 1 of 2 ready', decisionId: 7, buttons: [{ label: 'Continue', option: 'continue', primary: true }, { label: 'Stop', option: 'stop' }] })
  assert.deepEqual(buttons(withButtons).map((button) => [button.action_id, button.text.text, button.style]), [
    ['decision:7:continue', 'Continue', 'primary'], ['decision:7:stop', 'Stop', undefined],
  ])
})

test('findingButtons gives the Fix, Skip and Open session options and buttons for a finding', () => {
  assert.deepEqual(findingButtons(2), {
    options: ['fix:2', 'skip:2', 'open-session'],
    buttons: [{ label: 'Fix', option: 'fix:2', primary: true }, { label: 'Skip', option: 'skip:2' }, { label: 'Open session', option: 'open-session' }],
  })
})

function clicked(option, notifier, extra = {}) {
  const message = threadReply({ text: 'Finding 1', decisionId: 5, ...findingButtons(1) })
  const action = { decisionId: 5, option, channel: 'D1', messageTs: '8.8', messageText: message.text, messageBlocks: message.blocks }
  const deps = { notifier, now: () => new Date('2026-12-21T17:15:00Z'), ...extra }
  return { action, deps, message }
}

test('closeThreadReply drops the clicked buttons and says what was chosen', async () => {
  const updated = []
  const { action, deps, message } = clicked('skip:1', { update: async (args) => { updated.push(args) } })
  await closeThreadReply(action, { subject: 'finding' }, deps)
  const time = new Date('2026-12-21T17:15:00Z').toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
  assert.deepEqual(updated, [{
    channel: 'D1', ts: '8.8', text: 'Finding 1',
    blocks: [message.blocks[0], { type: 'context', elements: [{ type: 'mrkdwn', text: `✓ Skip · ${time}` }] }],
  }])
})

test('closeThreadReply leaves a kept subject alone', async () => {
  const updated = []
  const { action, deps } = clicked('approve', { update: async (args) => { updated.push(args) } }, { keep: ['plan-brief'] })
  await closeThreadReply(action, { subject: 'plan-brief' }, deps)
  assert.deepEqual(updated, [])
})

test('closeThreadReply does not throw when Slack refuses the update', async () => {
  const { action, deps } = clicked('fix:1', { update: async () => { throw new Error('ratelimited') } })
  await assert.doesNotReject(closeThreadReply(action, { subject: 'finding' }, deps))
})
