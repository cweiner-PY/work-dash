import { test } from 'node:test'
import assert from 'node:assert/strict'
import { run } from '../util/run.js'

test('a command that runs past its limit says it timed out instead of failing silently', async () => {
  const result = await run('sleep', ['5'], { timeout: 1000 })
  assert.notEqual(result.code, 0)
  assert.equal(result.stderr, 'timed out after 1s')
})

test('a command that finishes keeps its own output', async () => {
  const result = await run('echo', ['hi'])
  assert.deepEqual(result, { code: 0, stdout: 'hi\n', stderr: '' })
})
