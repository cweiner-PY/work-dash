import { test } from 'node:test'
import assert from 'node:assert/strict'
import { commentButtons, commentCard, repliesMessage, roundHeader } from '../jobs/review/cards.js'

const issue = { n: 1, id: 11, kind: 'inline', category: 'issue', reviewer: 'pbernius-py', file: 'src/save.ts', line: 12, body: 'This drops the error.', issue: 'Errors are swallowed.', proposal: 'Rethrow after logging.', precedent: 'src/load.ts:30', recommend: 'fix' }
const question = { ...issue, n: 2, id: 12, category: 'question', file: 'file.js', line: 40, body: 'Why this?', recommend: 'answer' }
const nit = { ...issue, n: 3, id: 13, category: 'nit', reviewer: 'jdoe', body: 'Typo.', recommend: 'fix' }

test('roundHeader counts comments by category and names the reviewers', () => {
  const text = roundHeader({ round: 2, prNumber: 8392, comments: [issue, question, nit], filtered: { outdated: 1, replied: 1, bots: 0 } })
  assert.equal(text, 'Round 2 · #8392 · 3 comments from pbernius-py, jdoe (1 issue, 1 question, 1 nit) · 2 skipped (1 outdated, 1 already replied)')
})

test('roundHeader leaves out the skipped part when nothing was filtered', () => {
  const text = roundHeader({ round: 1, prNumber: 8392, comments: [issue], filtered: { outdated: 0, replied: 0, bots: 0 } })
  assert.equal(text, 'Round 1 · #8392 · 1 comment from pbernius-py (1 issue)')
})

test('commentCard shows the number, category, reviewer, file and line, then the quoted body, proposal and precedent', () => {
  const text = commentCard({ ...question, body: 'Why this?\nAnd that?' })
  assert.equal(text, '*#2 · Question · pbernius-py* · `file.js:40`\n> Why this?\n> And that?\n*Proposal:* Rethrow after logging.\n*Precedent:* src/load.ts:30')
})

test('commentCard leaves out the file for a general comment', () => {
  const text = commentCard({ ...issue, kind: 'issue', file: null, line: null })
  assert.ok(text.startsWith('*#1 · Issue · pbernius-py*\n'))
})

test('commentCard clips a long body so the card stays under Slack’s limit', () => {
  const text = commentCard({ ...issue, body: 'x'.repeat(5000) })
  assert.ok(text.length <= 2900)
  assert.ok(text.includes('…'))
  assert.ok(text.endsWith('*Precedent:* src/load.ts:30'))
})

test('commentButtons gives Fix, Skip and Open session for an issue', () => {
  assert.deepEqual(commentButtons(issue).options, ['fix:1', 'skip:1', 'open-session'])
})

test('commentButtons gives Reply, Skip and Open session for a question', () => {
  const { options, buttons } = commentButtons(question)
  assert.deepEqual(options, ['reply:2', 'skip:2', 'open-session'])
  assert.deepEqual(buttons.map((button) => button.label), ['Reply', 'Skip', 'Open session'])
  assert.equal(buttons[0].primary, true)
})

test('a suggestion proposed with no code change gets Reply, not Fix', () => {
  for (const recommend of ['answer', 'skip']) {
    const { options } = commentButtons({ ...issue, n: 4, category: 'suggestion', recommend })
    assert.deepEqual(options, ['reply:4', 'skip:4', 'open-session'])
  }
})

test('commentCard stays under the limit even when the proposal and precedent are huge', () => {
  const text = commentCard({ ...issue, proposal: 'p'.repeat(4000), precedent: 'q'.repeat(2000) })
  assert.ok(text.length <= 2900)
  assert.ok(text.startsWith('*#1 · Issue · pbernius-py*'))
})

test('repliesMessage shrinks the previews so ten long replies still fit', () => {
  const replies = Array.from({ length: 10 }, (slot, index) => ({ n: index + 1, body: 'r'.repeat(900) }))
  const text = repliesMessage({ replies, pulledNote: true, branch: 'PY-20-typo', file: '/docs/PY/PY-20:Typo/code-review.md' })
  assert.ok(text.length <= 2900)
  assert.ok(text.includes('*#10*'))
  assert.ok(text.endsWith('pull PY-20-typo in your checkout before working on it.'))
})
