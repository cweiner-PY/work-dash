import { test } from 'node:test'
import assert from 'node:assert/strict'
import { formatCiReply, formatSummary } from '../jobs/branch-sync/report.js'

const item = (prNumber, outcome, detail = null, overrides = {}) => ({
  ticketKey: `PY-${prNumber}`, prNumber, base: 'master', outcome, detail, ...overrides,
})

const exampleRun = [
  item(7690, 'updated'),
  item(7691, 'updated'),
  item(7692, 'updated'),
  item(7701, 'conflict_resolved', {
    files: [{ file: 'apps/web/src/Reviews.tsx', how: "kept both the new filter and master's renamed prop" }],
  }, { ticketKey: 'PY-12746' }),
  item(7695, 'current'),
  item(7696, 'current'),
  item(7720, 'needs_you', {
    reason: 'migration prefix collision in `apps/migrations/…`, merge aborted, branch untouched',
  }, { ticketKey: 'PY-12811' }),
  item(7730, 'in_use', { slot: 'PY-2', reason: 'local changes' }),
]

test('the spec example run reads line for line', () => {
  const { text } = formatSummary({ time: '11:00', items: exampleRun })
  assert.equal(text, [
    '*Branch sync · 11:00* · 8 open PRs',
    '• 4 updated (3 clean, 1 conflict resolved)',
    '• 2 already current',
    '• 1 needs you',
    '• 1 in use (PY-2 has local changes)',
    '',
    '*Conflicts resolved*',
    "• PY-12746 #7701 (master) · `apps/web/src/Reviews.tsx`: kept both the new filter and master's renamed prop",
    '*Needs you*',
    '• PY-12811 #7720 · migration prefix collision in `apps/migrations/…`, merge aborted, branch untouched',
  ].join('\n'))
})

test('blocks carry the same lines as the text', () => {
  const { text, blocks } = formatSummary({ time: '11:00', items: exampleRun })
  const joined = blocks.map((block) => block.text.text).join('\n')
  assert.equal(joined.replaceAll('\n\n', '\n'), text.replaceAll('\n\n', '\n'))
  for (const block of blocks) {
    assert.equal(block.type, 'section')
    assert.equal(block.text.type, 'mrkdwn')
  }
})

test('no-op run is one line', () => {
  const items = [...Array(7).keys()].map((index) => item(index + 1, 'current'))
  const { text, blocks } = formatSummary({ time: '14:00', items })
  assert.equal(text, 'Branch sync · 14:00 · all 7 current')
  assert.equal(blocks.length, 1)
})

test('a run with no open PRs still says it ran', () => {
  assert.equal(formatSummary({ time: '08:00', items: [] }).text, 'Branch sync · 08:00 · no open PRs')
})

test('updates without a conflict drop the breakdown', () => {
  const { text } = formatSummary({ time: '11:00', items: [item(1, 'updated'), item(2, 'current')] })
  assert.match(text, /^• 1 updated$/m)
})

test('failures and still-needs-you items are listed with their reasons', () => {
  const { text } = formatSummary({
    time: '11:00',
    items: [
      item(1, 'failed', { reason: 'remote moved' }),
      item(2, 'needs_you', { reason: 'migration prefix collision', stillSince: '2026-12-15T13:00:00.000Z' }),
    ],
  })
  assert.match(text, /^• 1 failed$/m)
  assert.match(text, /^• 1 needs you$/m)
  assert.match(text, /\*Failed\*\n• PY-1 #1 · remote moved/)
  assert.match(text, /\*Still needs you\*\n• PY-2 #2 · migration prefix collision · since Dec 15/)
})

test('several in-use slots are each named', () => {
  const { text } = formatSummary({
    time: '11:00',
    items: [
      item(1, 'in_use', { slot: 'PY-2', reason: 'local changes' }),
      item(2, 'in_use', { slot: 'PY-3', reason: 'unpushed commits' }),
    ],
  })
  assert.match(text, /^• 2 in use \(PY-2 has local changes, PY-3 has unpushed commits\)$/m)
})

test("a 40-PR run stays under Slack's 50-block and 3000-char-per-section limits", () => {
  const items = [...Array(40).keys()].map((index) => item(8000 + index, 'conflict_resolved', {
    files: [{ file: `apps/web/src/features/very/deep/path/Component${index}.tsx`, how: 'x'.repeat(120) }],
  }))
  const { text, blocks } = formatSummary({ time: '11:00', items })
  assert.ok(blocks.length <= 50)
  for (const block of blocks) assert.ok(block.text.text.length <= 3000, `${block.text.text.length} chars`)
  assert.match(text, /…and \d+ more/)
})

test('CI replies', () => {
  assert.equal(formatCiReply({ kind: 'ci_passed', prNumber: 7701 }).text, '✅ #7701 CI passed')
  assert.equal(
    formatCiReply({ kind: 'ci_fixed', prNumber: 7701, check: 'test-web', file: 'Reviews.tsx', commit: 'a1b2c3d' }).text,
    '🔧 #7701 `test-web` failed in Reviews.tsx (from the conflict) · fixed in a1b2c3d, re-running',
  )
  assert.equal(
    formatCiReply({ kind: 'ci_reported', prNumber: 7698, check: 'lint' }).text,
    '⚠️ #7698 `lint` failed · not from this update, reported only',
  )
  assert.equal(
    formatCiReply({ kind: 'ci_reported', prNumber: 7701, check: 'test-web', reason: 'could not fix it' }).text,
    '⚠️ #7701 `test-web` failed · could not fix it, reported only',
  )
  assert.equal(formatCiReply({ kind: 'ci_timeout', prNumber: 7701 }).text, '⏱️ #7701 CI still running after 60 minutes · stopped watching')
  assert.equal(formatCiReply({ kind: 'ci_none', prNumber: 7701 }), null)
})
