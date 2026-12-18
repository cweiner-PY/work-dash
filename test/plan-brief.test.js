import { test } from 'node:test'
import assert from 'node:assert/strict'
import { briefMessage, threadReply } from '../jobs/plan/brief.js'

const fixture = (overrides = {}) => ({
  ticket: { key: 'PY-16001', title: 'Add export button to goals report' },
  facts: { steps: 7, split: [{ position: 1, title: 'A' }, { position: 2, title: 'B' }] },
  changes: ['uses the existing report-export job, not a new Lambda'],
  openQuestions: ['does export respect the report\'s column filters?'],
  suggestion: null,
  decisionId: 42,
  ...overrides,
})

const buttons = (message) => message.blocks.filter((block) => block.type === 'actions').flatMap((block) => block.elements)
const actionIds = (message) => buttons(message).map((button) => button.action_id)
const buttonFor = (message, option) => buttons(message).find((button) => button.action_id === `decision:42:${option}`)
const textOf = (message) => message.blocks.filter((block) => block.type === 'section').map((block) => block.text.text).join('\n')

test('brief header matches the sketch', () => {
  const text = textOf(briefMessage(fixture()))
  assert.match(text, /\*PY-16001\* · Add export button to goals report/)
  assert.match(text, /Planned · 2 PRs \(stacked\) · 7 steps · 1 open question\b/)
  assert.match(text, /Changed: uses the existing report-export job, not a new Lambda/)
  assert.match(text, /Open: does export respect the report's column filters\?/)
})

test('one PR and plural questions read naturally', () => {
  const text = textOf(briefMessage(fixture({ facts: { steps: 3, split: [] }, openQuestions: ['a', 'b'] })))
  assert.match(text, /Planned · 1 PR · 3 steps · 2 open questions/)
})

test('brief: no start buttons with open questions, and +N more past three', () => {
  const message = briefMessage(fixture({ openQuestions: ['a', 'b', 'c', 'd'] }))
  assert.deepEqual(actionIds(message), ['decision:42:open-session', 'decision:42:approve', 'decision:42:replan'])
  assert.match(textOf(message), /\+1 more/)
  assert.doesNotMatch(textOf(message), /Open: d/)
})

test('brief: with no open questions the suggested start is primary', () => {
  const message = briefMessage(fixture({ openQuestions: [], suggestion: { mode: 'checkpoints', reason: 'touches a backend route' } }))
  assert.deepEqual(actionIds(message), [
    'decision:42:open-session', 'decision:42:approve', 'decision:42:replan',
    'decision:42:start:hands-off', 'decision:42:start:checkpoints', 'decision:42:start:steer',
  ])
  assert.equal(buttonFor(message, 'start:checkpoints').style, 'primary')
  assert.equal(buttonFor(message, 'start:hands-off').style, undefined)
  assert.match(textOf(message), /Suggest: Checkpoints \(touches a backend route\)/)
  assert.match(textOf(message), /0 open questions/)
})

test('brief shows one Changed line per scrutiny change and none without changes', () => {
  assert.equal((textOf(briefMessage(fixture({ changes: ['one', 'two'] }))).match(/Changed:/g) ?? []).length, 2)
  assert.doesNotMatch(textOf(briefMessage(fixture({ changes: [] }))), /Changed:/)
})

test('an approved brief drops Approve and says Approved', () => {
  const message = briefMessage(fixture({ phase: 'approved', openQuestions: [], suggestion: { mode: 'hands-off', reason: 'bug fix, 2 steps' } }))
  assert.ok(!actionIds(message).includes('decision:42:approve'))
  assert.match(textOf(message), /^Approved · /m)
})

test('the fallback text names the ticket', () => {
  assert.match(briefMessage(fixture()).text, /PY-16001/)
})

test('threadReply builds a reply with optional buttons', () => {
  const plain = threadReply({ text: 'Approved · 2 subtasks created' })
  assert.equal(plain.text, 'Approved · 2 subtasks created')
  assert.equal(plain.blocks.length, 1)
  const withButtons = threadReply({ text: 'PR 1 of 2 ready', decisionId: 7, buttons: [{ label: 'Continue', option: 'continue', primary: true }, { label: 'Stop', option: 'stop' }] })
  assert.deepEqual(buttons(withButtons).map((button) => [button.action_id, button.text.text, button.style]), [
    ['decision:7:continue', 'Continue', 'primary'], ['decision:7:stop', 'Stop', undefined],
  ])
})

test('button labels', () => {
  const message = briefMessage(fixture({ openQuestions: [], suggestion: { mode: 'hands-off', reason: 'x' } }))
  assert.deepEqual(buttons(message).map((button) => button.text.text), ['Open session', 'Approve', 'Re-plan', 'Hands-off', 'Checkpoints', 'Steer'])
})
