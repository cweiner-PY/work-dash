import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openStore } from '../store/db.js'

const fixedNow = () => new Date('2026-12-17T14:00:00.000Z')

function memoryStore() {
  return openStore(':memory:', { now: fixedNow })
}

test('an artifact is recorded', () => {
  const store = memoryStore()
  const runId = store.startRun({ automation: 'branch-sync', trigger: 'manual' })
  const artifactId = store.addArtifact({ runId, ticketKey: 'PY-1', kind: 'transcript', path: '/tmp/x.jsonl' })
  const artifact = store.db.prepare('SELECT * FROM artifacts WHERE id = ?').get(artifactId)
  assert.equal(artifact.kind, 'transcript')
  assert.equal(artifact.created_at, '2026-12-17T14:00:00.000Z')
  store.close()
})
