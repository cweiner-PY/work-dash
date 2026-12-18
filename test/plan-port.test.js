import { test } from 'node:test'
import assert from 'node:assert/strict'
import { waitForPort } from '../jobs/plan/port.js'

const free = async () => ({ code: 1, stdout: '', stderr: '' })
const listening = async () => ({ code: 0, stdout: 'node 123 me 20u IPv4 TCP *:8888 (LISTEN)\n', stderr: '' })

test('a free port is ready at once', async () => {
  const slept = []
  assert.equal(await waitForPort(8888, { run: free, sleep: async (ms) => slept.push(ms), minutes: 30 }), true)
  assert.deepEqual(slept, [])
})

test('a busy port is polled once a minute, then gives up', async () => {
  const slept = []
  assert.equal(await waitForPort(8888, { run: listening, sleep: async (ms) => slept.push(ms), minutes: 3 }), false)
  assert.deepEqual(slept, [60000, 60000, 60000])
})

test('a port that frees up mid-wait is ready', async () => {
  let calls = 0
  const run = async () => (++calls < 3 ? listening() : free())
  assert.equal(await waitForPort(8888, { run, sleep: async () => {}, minutes: 30 }), true)
  assert.equal(calls, 3)
})

test('lsof is asked about listeners on that port', async () => {
  const asked = []
  await waitForPort(8888, { run: async (cmd, args) => { asked.push([cmd, ...args]); return { code: 1, stdout: '', stderr: '' } }, sleep: async () => {}, minutes: 1 })
  assert.deepEqual(asked[0], ['lsof', '-iTCP:8888', '-sTCP:LISTEN'])
})
