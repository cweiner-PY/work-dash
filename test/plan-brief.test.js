import { test } from 'node:test'
import assert from 'node:assert/strict'
import { briefMessage, questionsReply, splitReply, threadReply } from '../jobs/plan/brief.js'

const fixture = (overrides = {}) => ({
  ticket: { key: 'PY-16001', title: 'Add export button to goals report' },
  jiraSite: 'https://performyard.atlassian.net',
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
const sectionText = (message) => message.blocks.filter((block) => block.type === 'section').map((block) => block.text.text).join('\n')
const contextText = (message) => message.blocks.filter((block) => block.type === 'context').flatMap((block) => block.elements.map((element) => element.text)).join('\n')

test('the title line links the key to Jira', () => {
  assert.match(sectionText(briefMessage(fixture())), /^\*<https:\/\/performyard\.atlassian\.net\/browse\/PY-16001\|PY-16001>\* · Add export button to goals report/)
})

test('the status line is small context text', () => {
  const message = briefMessage(fixture())
  assert.equal(contextText(message), 'Planned · 2 PRs (stacked) · 7 steps · 1 open question')
  assert.doesNotMatch(sectionText(message), /Planned ·/)
})

test('one PR and plural questions read naturally', () => {
  assert.equal(contextText(briefMessage(fixture({ facts: { steps: 3, split: [] }, openQuestions: ['a', 'b'] }))), 'Planned · 1 PR · 3 steps · 2 open questions')
})

test('the brief never lists the questions themselves', () => {
  assert.doesNotMatch(sectionText(briefMessage(fixture({ openQuestions: ['secret question'] }))), /secret question|Open:/)
})

test('changes are listed, and absent without changes', () => {
  assert.equal((sectionText(briefMessage(fixture({ changes: ['one', 'two'] }))).match(/Changed:/g) ?? []).length, 2)
  assert.doesNotMatch(sectionText(briefMessage(fixture({ changes: [] }))), /Changed:/)
})

test('no start buttons with open questions', () => {
  assert.deepEqual(actionIds(briefMessage(fixture({ openQuestions: ['a'] }))), ['decision:42:open-session', 'decision:42:refresh', 'decision:42:approve', 'decision:42:replan'])
})

test('with no open questions the suggested start is primary', () => {
  const message = briefMessage(fixture({ openQuestions: [], suggestion: { mode: 'checkpoints', reason: 'touches a backend route' } }))
  assert.deepEqual(actionIds(message), [
    'decision:42:open-session', 'decision:42:refresh', 'decision:42:approve', 'decision:42:replan',
    'decision:42:start:hands-off', 'decision:42:start:checkpoints', 'decision:42:start:steer',
  ])
  assert.equal(buttonFor(message, 'start:checkpoints').style, 'primary')
  assert.equal(buttonFor(message, 'start:hands-off').style, undefined)
  assert.match(sectionText(message), /Suggest: Checkpoints \(touches a backend route\)/)
})

test('an approved brief drops Approve and says Approved', () => {
  const message = briefMessage(fixture({ phase: 'approved', openQuestions: [], suggestion: { mode: 'hands-off', reason: 'bug fix, 2 steps' } }))
  assert.ok(!actionIds(message).includes('decision:42:approve'))
  assert.match(contextText(message), /^Approved · /)
})

test('a brief with no decision has no buttons', () => {
  assert.deepEqual(actionIds(briefMessage(fixture({ decisionId: null }))), [])
})

test('the fallback text names the ticket', () => {
  assert.match(briefMessage(fixture()).text, /PY-16001/)
})

const sectionTexts = (message) => message.blocks.filter((block) => block.type === 'section').map((block) => block.text.text)

test('questionsReply gives each question its own block with a bold numbered topic', () => {
  const reply = questionsReply([
    'Base branch — PY-15684 is blocked by PY-15683. Confirm the base before building.',
    'Next Sync copy and placement: no design task or Figma.',
    '**Copy.** Confirm the label with Louisa.',
    'Should a fallback be sticky across reconnects?',
  ])
  assert.deepEqual(sectionTexts(reply), [
    '*Open questions*',
    '*1. Base branch*\nPY-15684 is blocked by PY-15683. Confirm the base before building.',
    '*2. Next Sync copy and placement*\nno design task or Figma.',
    '*3. Copy*\nConfirm the label with Louisa.',
    '*4.* Should a fallback be sticky across reconnects?',
  ])
  assert.ok(reply.blocks.some((block) => block.type === 'divider'))
})

test('questionsReply with none says so', () => {
  assert.deepEqual(sectionTexts(questionsReply([])), ['*Open questions*\nNone.'])
})

test('questionsReply stays under Slack’s 50-block limit', () => {
  const reply = questionsReply(Array.from({ length: 40 }, (_, index) => `Topic ${index} — detail`))
  assert.ok(reply.blocks.length <= 50)
  assert.match(sectionTexts(reply).at(-1), /more in plan\.md/)
})

test('splitReply lists the PRs with subtask keys, or says one PR', () => {
  assert.equal(sectionText(splitReply([{ position: 1, title: 'A', subtask_key: 'PY-11' }, { position: 2, title: 'B', subtask_key: null }])),
    '*PR split* (stacked)\n1. PY-11 — A\n2. new subtask — B')
  assert.equal(sectionText(splitReply([{ position: 1, title: 'A', subtask_key: null }])), '*PR split*\nOne PR, no subtasks.')
})

test('a very long question is cut to fit one block', () => {
  const reply = questionsReply([`Topic — ${'x'.repeat(4000)}`])
  assert.ok(reply.blocks.every((block) => block.type !== 'section' || block.text.text.length <= 3000))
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
