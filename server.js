// server.js
import { createServer } from 'node:http'
import { notifyLaneChanges } from './util/notify.js'
import { readFile } from 'node:fs/promises'
import { join, extname, normalize } from 'node:path'
import { loadConfig, ConfigError } from './config.js'
import { buildBoard } from './board.js'
import { registerRoutes } from './routes.js'
import { isTrustedRequest } from './util/trusted-request.js'
import { describePortError } from './util/port-error.js'
import { buildTeam } from './team/build.js'
import { appendSnapshotIfNew, snapshotRecord, hasSnapshotFor, localDate } from './team/snapshot.js'
import { existsSync } from 'node:fs'
import { openStore } from './store/db.js'
import { createNotifier } from './notify/index.js'
import { createJobGate, createJobs, SCHEDULES } from './jobs/index.js'
import { recoverTickets, registerPlanButtons } from './jobs/plan/index.js'
import { recoverReviews, registerReviewButtons } from './jobs/review/index.js'
import { createActionRouter, startButtonListener } from './jobs/shared/listener.js'
import { ticketPhases } from './jobs/plan/phase.js'
import { BUILD_STEPS } from './jobs/plan/build.js'
import { createScheduler, recoverInterrupted } from './jobs/scheduler.js'
import { resetJobCheckout } from './jobs/checkout.js'
import { run } from './util/run.js'

const DIST = join(import.meta.dirname, 'dist')
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.woff': 'font/woff', '.woff2': 'font/woff2' }
const CACHE_MS = 60_000
const TEAM_CACHE_MS = 10 * 60_000
const SNAPSHOT_CHECK_MS = 60 * 60_000
const SNAPSHOT_FIRST_CHECK_MS = 2 * 60_000

let config
try {
  config = loadConfig()
} catch (e) {
  if (e instanceof ConfigError) { console.error(`\nConfiguration problem:\n\n${e.message}\n`); process.exit(1) }
  throw e
}

let cache = { at: 0, board: null }
let githubStale = false
// Deliberately separate from the cache: an action invalidates cache.board, and if the
// notifier read its baseline from there, every action would blind it to whatever entered
// needs-you before the following collection. This survives invalidation.
let lastItems = null

async function board({ force = false } = {}) {
  if (!force && cache.board && Date.now() - cache.at < CACHE_MS) return cache.board
  const forceGithub = force || githubStale
  githubStale = false
  const next = await buildBoard(config, { forceGithub })
  cache = { at: Date.now(), board: next }
  // Fired here because this is the single place a real collection happens, so it runs once
  // per collection however many clients or polls asked for one. Never awaited and never
  // allowed to throw: a notification is the least important thing this process does and
  // must not delay a board response or make a good collection look like a failure.
  const prev = lastItems
  lastItems = next.items
  notifyLaneChanges(prev, next.items, { enabled: config.notifications !== false })
    .catch((e) => console.warn(`notification failed: ${e.message}`))
  return cache.board
}

let teamCache = { at: 0, data: null, pending: null }

async function teamData({ force = false } = {}) {
  if (!force && teamCache.data && Date.now() - teamCache.at < TEAM_CACHE_MS) return teamCache.data
  if (teamCache.pending) return teamCache.pending
  teamCache.pending = (async () => {
    try {
      const data = await buildTeam(config)
      teamCache = { at: Date.now(), data, pending: null }
      if (data.complete) {
        appendSnapshotIfNew(config.team.snapshotFile, snapshotRecord(data))
          .catch((error) => console.warn(`team snapshot failed: ${error.message}`))
      }
      return data
    } finally {
      teamCache.pending = null
    }
  })()
  return teamCache.pending
}

async function ensureTodaySnapshot() {
  if (!config.team) return
  try {
    if (await hasSnapshotFor(config.team.snapshotFile, localDate(new Date()))) return
    await teamData({ force: true })
  } catch (error) {
    const cause = error.cause?.code ?? error.cause?.message
    console.warn(`team snapshot check failed: ${error.message}${cause ? ` (${cause})` : ''}`)
  }
}

const json = (res, code, body) => {
  const text = JSON.stringify(body)
  res.writeHead(code, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text) })
  res.end(text)
}

async function readBody(req) {
  const chunks = []
  for await (const c of req) chunks.push(c)
  if (!chunks.length) return {}
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { return {} }
}

// Action handlers are registered in Task 14; this map keeps server.js from
// growing a branch per endpoint.
const dry = process.env.WORK_DASH_DRY === '1'

async function resetCheckouts() {
  for (const { dir } of Object.values(config.automations.checkouts)) {
    if (!existsSync(dir)) continue
    await resetJobCheckout(dir, { run }).catch((error) => console.warn(`could not reset ${dir}: ${error.message}`))
  }
}

const jobGate = createJobGate(Object.keys(SCHEDULES))
let buttons = null
let automationStore = null

async function startAutomations() {
  try {
    const store = openStore(config.automations.dbPath)
    automationStore = store
    const notifier = createNotifier(config)
    const interrupted = await recoverInterrupted(store, { resetCheckouts, recoverTickets: async () => (await recoverTickets({ store, notifier })) + (await recoverReviews({ store, notifier })) })
    if (interrupted) console.warn(`marked ${interrupted} interrupted run(s) or ticket(s) failed`)
    const jobs = createJobs({ config, store, notifier, getBoard: board, run, now: () => new Date(), dry })
    jobGate.open(jobs)
    const router = createActionRouter({ store })
    registerPlanButtons(router, { config, store, notifier, wakePlans: () => jobs.planQueue.wake(), builds: jobs.builds })
    registerReviewButtons(router, { actions: jobs.review.actions })
    buttons = startButtonListener({ config, router, dry })
    jobs.planQueue.wake()
    createScheduler({
      jobs: jobs.names.map((name) => ({ name, ...SCHEDULES[name], start: (trigger) => jobs.startJob(name, trigger) })),
      store,
    })
  } catch (error) {
    jobGate.fail(error.message)
    console.warn(`automations are off: ${error.message}`)
  }
}

export const routes = new Map()
registerRoutes(routes, { getBoard: () => board(), config, deps: { dry }, jobs: jobGate, automationState: () => ({ listener: buttons?.state() ?? null, tickets: async () => (automationStore ? ticketPhases(automationStore, await board()) : []), steps: () => (automationStore ? Object.fromEntries(BUILD_STEPS.map((step) => [step, automationStore.stepTimes(step)])) : {}) }) })

const server = createServer(async (req, res) => {
  try {
    // Applies to EVERY route, not only the mutating ones: /api/items and /api/config are
    // the whole board plus every docs/slot path, and a DNS-rebinding attacker only needs
    // Host validation defeated to read them. "It binds to 127.0.0.1" defends against
    // neither this nor the CORS-simple-request side-effect problem above.
    if (!isTrustedRequest(req.headers, config.port)) {
      return json(res, 403, { ok: false, message: 'forbidden: untrusted Host or Origin' })
    }

    const url = new URL(req.url, 'http://127.0.0.1')

    if (req.method === 'GET' && url.pathname === '/api/items') return json(res, 200, await board())
    if (req.method === 'POST' && url.pathname === '/api/refresh') return json(res, 200, await board({ force: true }))
    if (req.method === 'GET' && url.pathname === '/api/config') return json(res, 200, config.toSafeJSON())
    if (url.pathname === '/api/team' || url.pathname === '/api/team/refresh') {
      const force = req.method === 'POST' && url.pathname === '/api/team/refresh'
      if (!force && req.method !== 'GET') return json(res, 404, { ok: false, message: 'not found' })
      if (!config.team) return json(res, 400, { ok: false, message: 'No team configured in config.json' })
      return json(res, 200, await teamData({ force }))
    }

    const route = routes.get(`${req.method} ${url.pathname}`)
    if (route) {
      const result = await route(await readBody(req), { config, invalidate: () => { cache.board = null; githubStale = true } })
      return json(res, result.ok ? 200 : 400, result)
    }

    if (req.method === 'GET') {
      const rel = url.pathname === '/' ? 'index.html' : normalize(url.pathname).replace(/^(\.\.[/\\])+/, '').slice(1)
      const file = join(DIST, rel)
      if (!file.startsWith(DIST)) return json(res, 403, { ok: false, message: 'forbidden' })
      const body = await readFile(file).catch((error) => {
        if (error.code === 'ENOENT' && rel === 'index.html') error.uiNotBuilt = true
        throw error
      })
      res.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream' })
      return res.end(body)
    }
    json(res, 404, { ok: false, message: 'not found' })
  } catch (e) {
    if (e.uiNotBuilt) return json(res, 503, { ok: false, message: 'The UI is not built yet. Run `npm run build`, or start with ./bin/work-dash, which builds it.' })
    if (e.code === 'ENOENT') return json(res, 404, { ok: false, message: 'not found' })
    json(res, 500, { ok: false, message: e.message })
  }
})

// A raw Node stack trace here ("Error: listen EADDRINUSE") is exactly the kind of
// confusion this dashboard's own error handling elsewhere tries to avoid — matches the
// tone of the ConfigError handling above.
server.on('error', (e) => {
  const message = describePortError(e, config.port)
  if (message) {
    console.error(message)
    process.exit(1)
  }
  throw e
})

server.listen(config.port, '127.0.0.1', () => {
  const url = `http://127.0.0.1:${config.port}`
  console.log(`work-dash serving on ${url}`)
  setTimeout(ensureTodaySnapshot, SNAPSHOT_FIRST_CHECK_MS).unref()
  setInterval(ensureTodaySnapshot, SNAPSHOT_CHECK_MS).unref()
  startAutomations()
})
