import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createScheduler, dueInterval, dueTrigger, recoverInterrupted } from '../jobs/scheduler.js'
import { SCHEDULES, createJobGate, createJobs } from '../jobs/index.js'
import { openStore } from '../store/db.js'

const HOURS = [8, 11, 14, 17]
const DAYS = [1, 2, 3, 4, 5]
const at = (text) => new Date(`${text}:00`)
const ranAt = (text) => ({ started_at: at(text).toISOString() })
const due = (now, lastRun = null) => dueTrigger({ now: at(now), lastRun, hours: HOURS, days: DAYS })

test('08:00 Monday with no run is schedule', () => {
  assert.equal(due('2026-12-14T08:00'), 'schedule')
})

test('Saturday 08:00 is null', () => {
  assert.equal(due('2026-12-19T08:00'), null)
})

test('woke at 09:30, missed 08:00, next is 11:00 → catch-up', () => {
  assert.equal(due('2026-12-14T09:30', ranAt('2026-12-11T17:00')), 'catch-up')
})

test('woke at 10:30, next slot under an hour away → null', () => {
  assert.equal(due('2026-12-14T10:30', ranAt('2026-12-11T17:00')), null)
})

test('ran at 08:00, now 08:03 → null', () => {
  assert.equal(due('2026-12-14T08:03', ranAt('2026-12-14T08:00')), null)
})

test('08:04 with the last run before the slot is still schedule', () => {
  assert.equal(due('2026-12-14T08:04', ranAt('2026-12-11T17:00')), 'schedule')
})

test('before the first slot of the day with the next one under an hour away is null', () => {
  assert.equal(due('2026-12-15T07:30', ranAt('2026-12-14T14:00')), null)
})

function schedulerWith({ store, now, start }) {
  let ticker = null
  const scheduler = createScheduler({
    jobs: [{ name: 'branch-sync', hours: HOURS, days: DAYS, start }],
    store,
    now: () => now,
    setInterval: (callback, ms) => { ticker = { callback, ms }; return 1 },
  })
  return { scheduler, ticker: () => ticker }
}

test('a due tick starts the job with its trigger', async () => {
  const now = at('2026-12-14T08:01')
  const store = openStore(':memory:', { now: () => now })
  const started = []
  const { scheduler, ticker } = schedulerWith({ store, now, start: async (trigger) => { started.push(trigger); return { ok: true, runId: 1 } } })
  await scheduler.tick()
  assert.deepEqual(started, ['schedule'])
  assert.equal(ticker().ms, 60_000)
})

test('overlap records a skipped run', async () => {
  const now = at('2026-12-14T08:01')
  const store = openStore(':memory:', { now: () => now })
  const { scheduler } = schedulerWith({ store, now, start: async () => ({ ok: false, message: 'already running' }) })
  await scheduler.tick()
  const row = store.lastRun('branch-sync')
  assert.equal(row.trigger, 'schedule')
  assert.equal(row.status, 'skipped')
  assert.equal(row.error, 'overlap')
})

test('a skipped slot is not retried on the next tick', async () => {
  let now = at('2026-12-14T08:01')
  const store = openStore(':memory:', { now: () => now })
  let calls = 0
  const scheduler = createScheduler({
    jobs: [{ name: 'branch-sync', hours: HOURS, days: DAYS, start: async () => { calls++; return { ok: false, message: 'already running' } } }],
    store, now: () => now, setInterval: () => 1,
  })
  await scheduler.tick()
  now = at('2026-12-14T08:02')
  await scheduler.tick()
  assert.equal(calls, 1)
})

test('a job that throws on start does not stop the tick', async () => {
  const now = at('2026-12-14T08:01')
  const store = openStore(':memory:', { now: () => now })
  const { scheduler } = schedulerWith({ store, now, start: async () => { throw new Error('boom') } })
  await assert.doesNotReject(scheduler.tick())
})

test('stop clears the interval', () => {
  const store = openStore(':memory:')
  const cleared = []
  const scheduler = createScheduler({
    jobs: [], store, now: () => new Date(), setInterval: () => 42, clearInterval: (handle) => cleared.push(handle),
  })
  scheduler.stop()
  assert.deepEqual(cleared, [42])
})

test('recoverInterrupted marks a stale running row failed with interrupted', async () => {
  const store = openStore(':memory:')
  const stale = store.startRun({ automation: 'branch-sync', trigger: 'schedule' })
  const done = store.startRun({ automation: 'branch-sync', trigger: 'manual' })
  store.finishRun(done, { status: 'ok' })
  let resets = 0
  const count = await recoverInterrupted(store, { resetCheckouts: async () => { resets++ } })
  assert.equal(count, 1)
  assert.equal(resets, 1)
  const row = store.db.prepare('SELECT status, error FROM runs WHERE id = ?').get(stale)
  assert.deepEqual({ ...row }, { status: 'failed', error: 'interrupted' })
  assert.equal(store.runningRuns('branch-sync').length, 0)
})

test('recoverInterrupted with nothing running resets nothing', async () => {
  const store = openStore(':memory:')
  let resets = 0
  assert.equal(await recoverInterrupted(store, { resetCheckouts: async () => { resets++ } }), 0)
  assert.equal(resets, 0)
})

function deferred() {
  let resolve
  const promise = new Promise((done) => { resolve = done })
  return { promise, resolve }
}

function jobsWith(runBranchSync, store = openStore(':memory:')) {
  return createJobs({ config: {}, store, notifier: {}, getBoard: async () => ({}), dry: false, runBranchSync })
}

test('startJob starts a run and returns its id', async () => {
  const store = openStore(':memory:')
  const finish = deferred()
  const jobs = jobsWith(async (job) => {
    store.startRun({ automation: 'branch-sync', trigger: job.trigger })
    await finish.promise
  }, store)
  const result = jobs.startJob('branch-sync', 'manual')
  assert.equal(result.ok, true)
  assert.equal(result.runId, store.lastRun('branch-sync').id)
  finish.resolve()
})

test('startJob while the update phase runs is already running', async () => {
  const finish = deferred()
  const jobs = jobsWith(async () => { await finish.promise })
  assert.equal(jobs.startJob('branch-sync', 'manual').ok, true)
  assert.deepEqual(jobs.startJob('branch-sync', 'schedule'), { ok: false, message: 'already running' })
  finish.resolve()
})

test('the lock is released when the update phase ends, while the CI watch goes on', async () => {
  const watch = deferred()
  const jobs = jobsWith(async (job) => {
    job.onUpdatesDone()
    await watch.promise
  })
  jobs.startJob('branch-sync', 'manual')
  await Promise.resolve()
  assert.equal(jobs.startJob('branch-sync', 'schedule').ok, true)
  watch.resolve()
})

test('the lock is released when a run throws', async () => {
  const jobs = jobsWith(async () => { throw new Error('board down') })
  jobs.startJob('branch-sync', 'manual')
  await new Promise((done) => setImmediate(done))
  assert.equal(jobs.startJob('branch-sync', 'manual').ok, true)
})

test('every run shares one watching set', async () => {
  const seen = []
  const jobs = jobsWith(async (job) => { seen.push(job.watching); job.onUpdatesDone() })
  jobs.startJob('branch-sync', 'manual')
  await new Promise((done) => setImmediate(done))
  jobs.startJob('branch-sync', 'manual')
  assert.equal(seen.length, 2)
  assert.equal(seen[0], seen[1])
})

test('an unknown job is refused', () => {
  const jobs = jobsWith(async () => {})
  assert.deepEqual(jobs.startJob('nope', 'manual'), { ok: false, message: 'unknown job: nope' })
})

test('job routes answer starting up until recovery is done', () => {
  const gate = createJobGate(['branch-sync'])
  assert.deepEqual(gate.names, ['branch-sync'])
  assert.deepEqual(gate.startJob('branch-sync', 'manual'), { ok: false, message: 'starting up' })
  gate.open({ startJob: (name, trigger) => ({ ok: true, runId: 3, name, trigger }) })
  assert.deepEqual(gate.startJob('branch-sync', 'manual'), { ok: true, runId: 3, name: 'branch-sync', trigger: 'manual' })
})

test('job routes say automations are off when the store failed', () => {
  const gate = createJobGate(['branch-sync'])
  gate.fail('database is locked')
  assert.deepEqual(gate.startJob('branch-sync', 'manual'), { ok: false, message: 'automations are off: database is locked' })
})

const every15 = (now, lastRun = null) => dueInterval({ now: at(now), lastRun, everyMinutes: 15, days: DAYS })

test('an interval job with no run is due on a weekday', () => {
  assert.equal(every15('2026-12-16T10:00'), 'schedule')
})

test('an interval job that ran under the interval ago is not due', () => {
  assert.equal(every15('2026-12-16T10:00', ranAt('2026-12-16T09:50')), null)
})

test('an interval job that ran the interval ago is due', () => {
  assert.equal(every15('2026-12-16T10:00', ranAt('2026-12-16T09:45')), 'schedule')
})

test('an interval job is never due on a weekend', () => {
  assert.equal(every15('2026-12-19T10:00'), null)
})

test('the scheduler starts an interval job when it is due', async () => {
  const now = at('2026-12-16T10:00')
  const store = openStore(':memory:', { now: () => now })
  const started = []
  const scheduler = createScheduler({
    jobs: [{ name: 'plan-watch', everyMinutes: 15, days: DAYS, start: async (trigger) => { started.push(trigger); return { ok: true } } }],
    store,
    now: () => now,
    setInterval: () => 1,
  })
  await scheduler.tick()
  assert.deepEqual(started, ['schedule'])
  store.close()
})

test('plan-watch runs every 15 minutes on weekdays', () => {
  assert.deepEqual(SCHEDULES['plan-watch'], { everyMinutes: 15, days: [1, 2, 3, 4, 5] })
})

test('plan-watch is a job that records its run', async () => {
  const store = openStore(':memory:')
  const watched = []
  const jobs = createJobs({
    config: {}, store, notifier: {}, getBoard: async () => ({}), dry: false,
    runPlanWatch: async ({ store: given, trigger }) => {
      watched.push(trigger)
      const runId = given.startRun({ automation: 'plan-watch', trigger })
      given.finishRun(runId, { status: 'ok' })
    },
  })
  assert.ok(jobs.names.includes('plan-watch'))
  assert.equal(jobs.startJob('plan-watch', 'schedule').ok, true)
  await new Promise((done) => setImmediate(done))
  assert.deepEqual(watched, ['schedule'])
  assert.equal(store.lastRun('plan-watch').status, 'ok')
})

test('a ticket queued by plan-watch is planned through the queue', async () => {
  const store = openStore(':memory:')
  const planned = []
  const jobs = createJobs({
    config: {}, store, notifier: {}, getBoard: async () => ({}), dry: false,
    runPlanWatch: async ({ onQueued }) => {
      store.addTicket({ key: 'PY-1', repo: 'PerformYard/PerformYard', title: 't', phase: 'queued' })
      onQueued('PY-1')
    },
    planTicket: async (key) => { planned.push(key); store.updateTicket(key, { phase: 'planned' }) },
  })
  jobs.startJob('plan-watch', 'schedule')
  await new Promise((done) => setImmediate(done))
  await jobs.planQueue.idle()
  assert.deepEqual(planned, ['PY-1'])
})

test('a dry run never plans', async () => {
  const store = openStore(':memory:')
  store.addTicket({ key: 'PY-1', repo: 'PerformYard/PerformYard', title: 't', phase: 'queued' })
  const planned = []
  const jobs = createJobs({ config: {}, store, notifier: {}, getBoard: async () => ({}), dry: true, planTicket: async (key) => { planned.push(key) } })
  jobs.planQueue.wake()
  await jobs.planQueue.idle()
  assert.deepEqual(planned, [])
})

test('createJobs builds one builder and branch sync sees its busy branches', async () => {
  const store = openStore(':memory:')
  let seen = null
  const jobs = createJobs({
    config: { automations: { plan: {} } }, store, notifier: {}, getBoard: async () => ({}), dry: false,
    runBranchSync: async (job) => { seen = job.busyBranches; job.onUpdatesDone() },
  })
  assert.equal(typeof jobs.builds.start, 'function')
  jobs.startJob('branch-sync', 'manual')
  await new Promise((done) => setImmediate(done))
  assert.equal(typeof seen, 'function')
  assert.ok(seen() instanceof Set)
})

test('recoverInterrupted also recovers tickets and counts them', async () => {
  const store = openStore(':memory:')
  let recovered = 0
  const count = await recoverInterrupted(store, { resetCheckouts: async () => {}, recoverTickets: async () => { recovered++; return 2 } })
  assert.equal(recovered, 1)
  assert.equal(count, 2)
})

test('createJobs gives plan-watch a stand-down that replies in the thread', async () => {
  const store = openStore(':memory:')
  let given = null
  const jobs = createJobs({
    config: { automations: { plan: {} } }, store, notifier: {}, getBoard: async () => ({}), dry: false,
    runPlanWatch: async (job) => { given = job },
  })
  jobs.startJob('plan-watch', 'manual')
  await new Promise((done) => setImmediate(done))
  assert.equal(typeof given.standDown, 'function')
})
