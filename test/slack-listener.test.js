import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSlackListener, parseAction } from '../slack/listener.js'

function envelopeWith(actionId, { userId = 'U1', envelopeId = 'e1' } = {}) {
  return {
    envelope_id: envelopeId,
    type: 'interactive',
    payload: {
      type: 'block_actions',
      user: { id: userId },
      channel: { id: 'D1' },
      container: { message_ts: '1.1' },
      response_url: 'https://hooks.slack.com/actions/1',
      message: { ts: '1.1', text: 'Finding 1', blocks: [{ type: 'section', text: { type: 'mrkdwn', text: 'Finding 1' } }] },
      actions: [{ action_id: actionId }],
    },
  }
}

class FakeSocket {
  static made = []
  constructor(url) {
    this.url = url
    this.sent = []
    this.listeners = {}
    FakeSocket.made.push(this)
  }
  addEventListener(type, listener) {
    (this.listeners[type] ??= []).push(listener)
  }
  send(text) {
    this.sent.push(JSON.parse(text))
  }
  close() {
    this.emit('close', {})
  }
  emit(type, event) {
    for (const listener of this.listeners[type] ?? []) listener(event)
  }
  receive(message) {
    this.emit('message', { data: JSON.stringify(message) })
  }
}

function harness({ onAction = async () => ({}), userId = 'U1' } = {}) {
  FakeSocket.made = []
  const timers = []
  const fetched = []
  const fetch = async (url, init) => {
    fetched.push({ url, body: JSON.parse(init.body ?? '{}'), headers: init.headers })
    if (url.endsWith('apps.connections.open')) return { json: async () => ({ ok: true, url: `wss://socket/${fetched.length}` }) }
    return { json: async () => ({ ok: true }) }
  }
  const listener = createSlackListener(
    { appToken: 'xapp-1', userId, onAction },
    { fetch, WebSocket: FakeSocket, setTimeout: (callback, ms) => { timers.push({ callback, ms }); return timers.length }, clearTimeout: () => {} },
  )
  return { listener, timers, fetched, sockets: () => FakeSocket.made }
}

const settle = () => new Promise((resolve) => setImmediate(resolve))

test('parseAction splits decision id and option', () => {
  const action = parseAction(envelopeWith('decision:12:start:hands-off'))
  assert.deepEqual(action, {
    decisionId: 12, option: 'start:hands-off', userId: 'U1', channel: 'D1', messageTs: '1.1',
    responseUrl: 'https://hooks.slack.com/actions/1',
    messageText: 'Finding 1', messageBlocks: [{ type: 'section', text: { type: 'mrkdwn', text: 'Finding 1' } }],
  })
  assert.equal(parseAction(envelopeWith('other:1')), null)
  assert.equal(parseAction(envelopeWith('decision:x:approve')), null)
  assert.equal(parseAction({ envelope_id: 'e2', type: 'hello' }), null)
})

test('start opens a socket with the app token', async () => {
  const { listener, fetched, sockets } = harness()
  await listener.start()
  assert.equal(fetched[0].url, 'https://slack.com/api/apps.connections.open')
  assert.equal(fetched[0].headers.Authorization, 'Bearer xapp-1')
  assert.equal(sockets()[0].url, 'wss://socket/1')
})

test('every envelope is acked with its envelope_id before handling', async () => {
  const order = []
  const { listener, sockets } = harness({ onAction: async () => { order.push('handled'); return {} } })
  await listener.start()
  const socket = sockets()[0]
  const send = socket.send.bind(socket)
  socket.send = (text) => { order.push('ack'); send(text) }
  socket.receive(envelopeWith('decision:1:approve'))
  await settle()
  assert.deepEqual(socket.sent, [{ envelope_id: 'e1' }])
  assert.deepEqual(order, ['ack', 'handled'])
})

test('actions from another user are acked but ignored', async () => {
  const handled = []
  const { listener, sockets } = harness({ onAction: async (action) => { handled.push(action); return {} } })
  await listener.start()
  sockets()[0].receive(envelopeWith('decision:1:approve', { userId: 'U2' }))
  await settle()
  assert.deepEqual(sockets()[0].sent, [{ envelope_id: 'e1' }])
  assert.deepEqual(handled, [])
})

test('an ephemeral reply goes to response_url', async () => {
  const { listener, sockets, fetched } = harness({ onAction: async () => ({ ephemeral: 'Already handled.' }) })
  await listener.start()
  sockets()[0].receive(envelopeWith('decision:1:approve'))
  await settle()
  const reply = fetched.find((call) => call.url === 'https://hooks.slack.com/actions/1')
  assert.deepEqual(reply.body, { response_type: 'ephemeral', replace_original: false, text: 'Already handled.' })
})

test('a handler that throws does not break the listener', async () => {
  const { listener, sockets } = harness({ onAction: async () => { throw new Error('boom') } })
  await listener.start()
  sockets()[0].receive(envelopeWith('decision:1:approve'))
  await settle()
  sockets()[0].receive(envelopeWith('decision:2:approve', { envelopeId: 'e2' }))
  await settle()
  assert.deepEqual(sockets()[0].sent, [{ envelope_id: 'e1' }, { envelope_id: 'e2' }])
})

test('a disconnect envelope reconnects', async () => {
  const { listener, sockets, timers } = harness()
  await listener.start()
  sockets()[0].receive({ type: 'hello' })
  sockets()[0].receive({ type: 'disconnect', reason: 'refresh_requested' })
  await settle()
  assert.equal(timers.length, 1)
  await timers[0].callback()
  assert.equal(sockets().length, 2)
  assert.equal(listener.state().reconnects, 1)
})

test('socket closes back off, doubling from 1s and capped at 60s, reset on hello', async () => {
  const { listener, sockets, timers } = harness()
  await listener.start()
  for (let attempt = 0; attempt < 8; attempt++) {
    sockets().at(-1).emit('close', {})
    await timers.at(-1).callback()
  }
  assert.deepEqual(timers.map((timer) => timer.ms), [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000])
  sockets().at(-1).receive({ type: 'hello' })
  sockets().at(-1).emit('close', {})
  assert.equal(timers.at(-1).ms, 1000)
})

test('state reports connected after hello and not after close', async () => {
  const { listener, sockets } = harness()
  await listener.start()
  assert.equal(listener.state().connected, false)
  sockets()[0].receive({ type: 'hello' })
  assert.equal(listener.state().connected, true)
  assert.ok(listener.state().lastConnectedAt)
  sockets()[0].emit('close', {})
  assert.equal(listener.state().connected, false)
})

test('stop closes the socket and does not reconnect', async () => {
  const { listener, sockets, timers } = harness()
  await listener.start()
  listener.stop()
  assert.equal(timers.length, 0)
  assert.equal(sockets().length, 1)
})

test('a failed connections.open retries with backoff', async () => {
  FakeSocket.made = []
  const timers = []
  const fetch = async () => ({ json: async () => ({ ok: false, error: 'invalid_auth' }) })
  const listener = createSlackListener(
    { appToken: 'xapp-bad', userId: 'U1', onAction: async () => ({}) },
    { fetch, WebSocket: FakeSocket, setTimeout: (callback, ms) => { timers.push({ callback, ms }); return 1 }, clearTimeout: () => {} },
  )
  await listener.start()
  assert.equal(FakeSocket.made.length, 0)
  assert.deepEqual(timers.map((timer) => timer.ms), [1000])
  assert.equal(listener.state().lastError, 'invalid_auth')
})

test('a handler that throws tells the user privately', async () => {
  const { listener, sockets, fetched } = harness({ onAction: async () => { throw new Error('boom') } })
  await listener.start()
  sockets()[0].receive(envelopeWith('decision:1:open-session'))
  await settle()
  const reply = fetched.find((call) => call.url === 'https://hooks.slack.com/actions/1')
  assert.equal(reply.body.text, 'Something went wrong: boom')
})

function clockHarness() {
  FakeSocket.made = []
  const timers = []
  const intervals = []
  const clock = { now: 0 }
  const fetch = async (url) => ({ json: async () => ({ ok: true, url: `wss://socket/${url}` }) })
  const listener = createSlackListener(
    { appToken: 'xapp-1', userId: 'U1', onAction: async () => ({}) },
    {
      fetch, WebSocket: FakeSocket, now: () => clock.now,
      setTimeout: (callback, ms) => { timers.push({ callback, ms }); return timers.length }, clearTimeout: () => {},
      setInterval: (callback, ms) => { intervals.push({ callback, ms }); return intervals.length }, clearInterval: () => {},
    },
  )
  const tick = (ms) => {
    clock.now += ms
    for (const interval of intervals) interval.callback()
  }
  return { listener, timers, intervals, tick, sockets: () => FakeSocket.made }
}

test('waking from sleep drops the old socket and reconnects', async () => {
  const { listener, timers, tick, sockets } = clockHarness()
  await listener.start()
  sockets()[0].receive({ type: 'hello' })
  tick(30_000)
  assert.equal(timers.length, 0)
  tick(5 * 60_000)
  assert.equal(listener.state().connected, false)
  assert.equal(timers.length, 1)
  await timers[0].callback()
  assert.equal(sockets().length, 2)
})

test('a socket quiet for ten minutes is replaced', async () => {
  const { listener, timers, tick, sockets } = clockHarness()
  await listener.start()
  sockets()[0].receive({ type: 'hello' })
  for (let minute = 0; minute < 19; minute++) tick(30_000)
  assert.equal(timers.length, 0)
  tick(30_000)
  tick(30_000)
  assert.equal(timers.length, 1)
  await timers[0].callback()
  assert.equal(sockets().length, 2)
})

test('a WebSocket that throws on open retries with backoff', async () => {
  const timers = []
  const fetch = async () => ({ json: async () => ({ ok: true, url: 'wss://socket/1' }) })
  const listener = createSlackListener(
    { appToken: 'xapp-1', userId: 'U1', onAction: async () => ({}) },
    { fetch, WebSocket: class { constructor() { throw new Error('bad url') } }, setTimeout: (callback, ms) => { timers.push({ callback, ms }); return 1 }, clearTimeout: () => {} },
  )
  await listener.start()
  assert.deepEqual(timers.map((timer) => timer.ms), [1000])
  assert.equal(listener.state().lastError, 'bad url')
})
