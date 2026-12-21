import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerRoutes } from '../routes.js'
import { isTrustedRequest } from '../util/trusted-request.js'

function routesWith(startJob) {
  const routes = new Map()
  registerRoutes(routes, { getBoard: async () => ({ items: [] }), config: { repos: {} }, jobs: { names: ['branch-sync'], startJob } })
  return routes
}

const ctx = { invalidate: () => {} }

test('POST /api/jobs/branch-sync/run starts a manual run', async () => {
  const started = []
  const routes = routesWith((name, trigger) => { started.push([name, trigger]); return { ok: true, runId: 7 } })
  const result = await routes.get('POST /api/jobs/branch-sync/run')({}, ctx)
  assert.deepEqual(result, { ok: true, runId: 7 })
  assert.deepEqual(started, [['branch-sync', 'manual']])
})

test('POST while running returns already running', async () => {
  const routes = routesWith(() => ({ ok: false, message: 'already running' }))
  const result = await routes.get('POST /api/jobs/branch-sync/run')({}, ctx)
  assert.deepEqual(result, { ok: false, message: 'already running' })
})

test('no jobs registers no job routes', () => {
  const routes = new Map()
  registerRoutes(routes, { getBoard: async () => ({ items: [] }), config: { repos: {} } })
  assert.equal(routes.has('POST /api/jobs/branch-sync/run'), false)
})

test('the jobs route rejects an untrusted Origin like every other POST', () => {
  assert.equal(isTrustedRequest({ host: '127.0.0.1:4200', origin: 'http://evil.com' }, 4200), false)
  assert.equal(isTrustedRequest({ host: '127.0.0.1:4200' }, 4200), true)
})

test('work-dash run posts to the running server and reports the run id', async () => {
  const { requestJob } = await import('../cli/run-job.js')
  const requests = []
  const fetch = async (url, options) => {
    requests.push({ url, method: options.method })
    return { ok: true, json: async () => ({ ok: true, runId: 12 }) }
  }
  assert.equal(await requestJob('branch-sync', { port: 4200, fetch }), 'branch-sync started (run 12)')
  assert.deepEqual(requests, [{ url: 'http://127.0.0.1:4200/api/jobs/branch-sync/run', method: 'POST' }])
})

test('work-dash run reports the server’s refusal', async () => {
  const { requestJob } = await import('../cli/run-job.js')
  const fetch = async () => ({ ok: false, json: async () => ({ ok: false, message: 'already running' }) })
  await assert.rejects(requestJob('branch-sync', { port: 4200, fetch }), /already running/)
})

test('work-dash run says when the server is not running', async () => {
  const { requestJob } = await import('../cli/run-job.js')
  const fetch = async () => { throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } }) }
  await assert.rejects(requestJob('branch-sync', { port: 4200, fetch }), /not running on port 4200/)
})

test('automations state route reports the listener state', async () => {
  const routes = new Map()
  registerRoutes(routes, { getBoard: async () => ({ items: [] }), config: {}, automationState: () => ({ listener: { connected: true, reconnects: 0 } }) })
  assert.deepEqual(await routes.get('GET /api/automations/state')(), { ok: true, listener: { connected: true, reconnects: 0 }, tickets: [], steps: {} })
})

test('automations state route says off when there is no state', async () => {
  const routes = new Map()
  registerRoutes(routes, { getBoard: async () => ({ items: [] }), config: {} })
  assert.deepEqual(await routes.get('GET /api/automations/state')(), { ok: true, listener: null, tickets: [], steps: {} })
})

test('automations state lists tracked tickets with their derived phase', async () => {
  const routes = new Map()
  const tickets = async () => [{ key: 'PY-1', phase: 'code-review', stored: 'shipped' }]
  registerRoutes(routes, { getBoard: async () => ({ items: [] }), config: {}, automationState: () => ({ listener: null, tickets }) })
  assert.deepEqual((await routes.get('GET /api/automations/state')()).tickets, [{ key: 'PY-1', phase: 'code-review', stored: 'shipped' }])
})

test('automations state includes how long each build step usually takes', async () => {
  const routes = new Map()
  const steps = () => ({ finisher: { count: 3, medianMinutes: 4, maxMinutes: 6 } })
  registerRoutes(routes, { getBoard: async () => ({ items: [] }), config: {}, automationState: () => ({ listener: null, steps }) })
  assert.deepEqual((await routes.get('GET /api/automations/state')()).steps, { finisher: { count: 3, medianMinutes: 4, maxMinutes: 6 } })
})
