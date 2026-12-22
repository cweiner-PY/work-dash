import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore } from '../store/db.js'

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
    assert.deepEqual(rows.map((row) => row.version), [1, 2, 3, 4, 5, 6, 7])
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
