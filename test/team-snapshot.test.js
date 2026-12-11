import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appendSnapshotIfNew, snapshotRecord, hasSnapshotFor } from '../team/snapshot.js'

test('appendSnapshotIfNew writes once per date and never rewrites earlier lines', async () => {
  const file = join(await mkdtemp(join(tmpdir(), 'snap-')), 'metrics', 'snapshots.jsonl')
  assert.equal(await appendSnapshotIfNew(file, { date: '2026-12-08', value: 1 }), true)
  assert.equal(await appendSnapshotIfNew(file, { date: '2026-12-08', value: 2 }), false)
  assert.equal(await appendSnapshotIfNew(file, { date: '2026-12-10', value: 3 }), true)
  const lines = (await readFile(file, 'utf8')).trim().split('\n').map((line) => JSON.parse(line))
  assert.deepEqual(lines.map((line) => [line.date, line.value]), [['2026-12-08', 1], ['2026-12-10', 3]])
  assert.equal(await hasSnapshotFor(file, '2026-12-09'), false)
})

test('snapshotRecord keeps only point-in-time numbers', () => {
  const record = snapshotRecord({ metrics: {
    workload: [{ name: 'Ari Roffe', inFlight: 2, keys: ['PY-1', 'PY-2'] }],
    openCsm: [{ key: 'PY-9', ageHours: 30, summary: 'x' }],
    openEscaped: [{ key: 'PY-7', productArea: 'Meetings' }, { key: 'PY-8', productArea: null }],
  } }, new Date(2026, 11, 8, 9, 0))
  assert.deepEqual(record, {
    date: '2026-12-08',
    inFlightByPerson: { 'Ari Roffe': 2 },
    openCsm: [{ key: 'PY-9', ageHours: 30 }],
    openEscapedByArea: { Meetings: 1, Unset: 1 },
  })
})
