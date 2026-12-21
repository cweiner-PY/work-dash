import { slackApi } from '../notify/slack.js'

const FIRST_BACKOFF_MS = 1000
const MAX_BACKOFF_MS = 60_000
const WATCH_EVERY_MS = 30_000
const SLEPT_AFTER_MS = 90_000
const QUIET_LIMIT_MS = 10 * 60_000
const ACTION_PATTERN = /^decision:(\d+):(.+)$/

export function parseAction(envelope) {
  const payload = envelope?.payload
  if (envelope?.type !== 'interactive' || payload?.type !== 'block_actions') return null
  const match = ACTION_PATTERN.exec(payload.actions?.[0]?.action_id ?? '')
  if (!match) return null
  return {
    decisionId: Number(match[1]),
    option: match[2],
    userId: payload.user?.id ?? null,
    channel: payload.channel?.id ?? null,
    messageTs: payload.container?.message_ts ?? payload.message?.ts ?? null,
    responseUrl: payload.response_url ?? null,
    messageText: payload.message?.text ?? null,
    messageBlocks: payload.message?.blocks ?? null,
  }
}

export function createSlackListener(
  { appToken, userId, onAction },
  {
    fetch = globalThis.fetch, WebSocket = globalThis.WebSocket, setTimeout = globalThis.setTimeout, clearTimeout = globalThis.clearTimeout,
    setInterval = globalThis.setInterval, clearInterval = globalThis.clearInterval, now = Date.now,
  } = {},
) {
  let socket = null
  let stopped = false
  let backoff = FIRST_BACKOFF_MS
  let retryTimer = null
  let watchTimer = null
  let lastTick = 0
  let lastHeard = 0
  const status = { connected: false, lastConnectedAt: null, reconnects: 0, lastError: null }

  function scheduleReconnect() {
    if (stopped || retryTimer) return
    const delay = backoff
    backoff = Math.min(backoff * 2, MAX_BACKOFF_MS)
    retryTimer = setTimeout(async () => {
      retryTimer = null
      status.reconnects += 1
      await connect()
    }, delay)
  }

  async function reply(responseUrl, text) {
    if (!responseUrl) return
    await fetch(responseUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ response_type: 'ephemeral', replace_original: false, text }),
    })
  }

  function dropSocket() {
    const old = socket
    socket = null
    status.connected = false
    old?.close?.()
    scheduleReconnect()
  }

  function watch() {
    const current = now()
    const slept = current - lastTick > SLEPT_AFTER_MS
    lastTick = current
    if (!socket) return
    if (slept || current - lastHeard > QUIET_LIMIT_MS) dropSocket()
  }

  async function handle(message) {
    lastHeard = now()
    if (message.envelope_id) socket?.send(JSON.stringify({ envelope_id: message.envelope_id }))
    if (message.type === 'hello') {
      status.connected = true
      status.lastConnectedAt = new Date().toISOString()
      backoff = FIRST_BACKOFF_MS
      return
    }
    if (message.type === 'disconnect') {
      dropSocket()
      return
    }
    const action = parseAction(message)
    if (!action || action.userId !== userId) return
    try {
      const outcome = await onAction(action)
      if (outcome?.ephemeral) await reply(action.responseUrl, outcome.ephemeral)
    } catch (error) {
      console.warn(`slack action ${action.decisionId}:${action.option} failed: ${error.message}`)
      await reply(action.responseUrl, `Something went wrong: ${error.message}`).catch(() => {})
    }
  }

  async function connect() {
    if (stopped) return
    let url
    try {
      url = (await slackApi('apps.connections.open', {}, { token: appToken, fetch })).url
    } catch (error) {
      status.lastError = error.message
      scheduleReconnect()
      return
    }
    let opened
    try {
      opened = new WebSocket(url)
    } catch (error) {
      status.lastError = error.message
      scheduleReconnect()
      return
    }
    socket = opened
    lastHeard = now()
    opened.addEventListener('message', (event) => {
      let message
      try {
        message = JSON.parse(event.data)
      } catch {
        return
      }
      handle(message)
    })
    opened.addEventListener('close', () => {
      if (socket !== opened) return
      socket = null
      status.connected = false
      scheduleReconnect()
    })
    opened.addEventListener('error', () => {})
  }

  return {
    start() {
      if (!watchTimer) {
        lastTick = now()
        watchTimer = setInterval(watch, WATCH_EVERY_MS)
        watchTimer?.unref?.()
      }
      return connect()
    },
    stop() {
      stopped = true
      if (retryTimer) clearTimeout(retryTimer)
      retryTimer = null
      if (watchTimer) clearInterval(watchTimer)
      watchTimer = null
      const old = socket
      socket = null
      status.connected = false
      old?.close?.()
    },
    state: () => ({ ...status }),
  }
}
