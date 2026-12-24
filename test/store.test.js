import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore } from '../store/db.js'
import readyOnce from '../store/migrations/008-ready-once.js'

const fixedNow = () => new Date('2026-12-17T14:00:00.000Z')

function memoryStore() {
  return openStore(':memory:', { now: fixedNow })
}


test('migrations create every table', () => {
  const store = memoryStore()
  const names = store.db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all()
    .map((row) => row.name)
  assert.deepEqual(names, [
    'artifacts', 'build_steps', 'decisions', 'events', 'review_prs', 'run_items', 'runs', 'schema_migrations', 'slack_messages', 'ticket_prs', 'tickets',
  ])
  store.close()
})

test('reopening applies no migration twice', () => {
  const dir = mkdtempSync(join(tmpdir(), 'store-'))
  try {
    const path = join(dir, 'nested', 'automations.db')
    openStore(path, { now: fixedNow }).close()
    const store = openStore(path, { now: fixedNow })
    const rows = store.db.prepare('SELECT version FROM schema_migrations').all()
    assert.deepEqual(rows.map((row) => row.version), [1, 2, 3, 4, 5, 6, 7, 8])
    store.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a file store uses WAL and enforces foreign keys', () => {
  const dir = mkdtempSync(join(tmpdir(), 'store-'))
  try {
    const store = openStore(join(dir, 'automations.db'), { now: fixedNow })
    assert.equal(store.db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal')
    assert.equal(store.db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1)
    store.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('migration 008 keys past offers by review time and marks moved PRs', () => {
  const store = memoryStore()
  const repo = 'PerformYard/PerformYard'
  for (const prNumber of [1, 2, 3]) {
    store.upsertReviewPr({ repo, prNumber, ticketKey: 'PY-1', issueKey: 'PY-1', branch: `PY-1-${prNumber}`, phase: 'waiting-review' })
    store.updateReviewPr(repo, prNumber, { lastHandledAt: '2026-12-22T10:00:00Z', readyOffered: 'abc123' })
  }
  store.updateReviewPr(repo, 3, { readyOffered: null })
  const offer = (prNumber, answer) => {
    const id = store.addDecision({ subject: 'ready-to-test', ticketKey: 'PY-1', question: JSON.stringify({ repo, prNumber }), status: 'pending', options: ['ready-to-test', 'not-now'] })
    store.answerDecision(id, { answer, via: 'slack' })
  }
  offer(1, 'ready-to-test')
  offer(2, 'not-now')
  readyOnce.up(store.db)
  assert.deepEqual([1, 2, 3].map((prNumber) => store.reviewPr(repo, prNumber)).map((row) => [row.phase, row.ready_offered]), [
    ['ready-to-test', '2026-12-22T10:00:00Z'],
    ['waiting-review', '2026-12-22T10:00:00Z'],
    ['waiting-review', null],
  ])
  store.close()
})
