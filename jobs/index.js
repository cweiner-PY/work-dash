import { runBranchSync as defaultRunBranchSync } from './branch-sync/run.js'
import { defaultComeBack, defaultStandDown, runPlanWatch as defaultRunPlanWatch } from './plan/index.js'
import { createBuilds } from './plan/build.js'
import { createPlanQueue, planTicket as defaultPlanTicket } from './plan/plan.js'
import { createReviewActions } from './review/actions.js'
import { prOnBoard, runReviewWatch as defaultRunReviewWatch } from './review/index.js'
import { createReady } from './review/ready.js'
import { createReplies } from './review/replies.js'
import { createResolver } from './review/resolve.js'

export const SCHEDULES = {
  'branch-sync': { hours: [8, 11, 14, 17], days: [1, 2, 3, 4, 5] },
  'plan-watch': { everyMinutes: 15, days: [1, 2, 3, 4, 5] },
  'review-watch': { everyMinutes: 15, days: [1, 2, 3, 4, 5] },
}

export function createJobs({ config, store, notifier, getBoard, run, now, dry = false, runBranchSync = defaultRunBranchSync, runPlanWatch = defaultRunPlanWatch, planTicket = defaultPlanTicket, runReviewWatch = defaultRunReviewWatch }) {
  const planQueue = dry
    ? { wake: () => Promise.resolve(), idle: () => Promise.resolve() }
    : createPlanQueue({ store, planOne: (key) => planTicket(key, { config, store, notifier }, { run }) })
  const onQueued = () => { planQueue.wake() }
  const builds = createBuilds({ config, store, notifier }, { run })
  const resolver = createResolver({ config, store, notifier }, { run })
  const ready = createReady({ config, store, notifier, getBoard, prState: async (repo, prNumber, { fresh = false } = {}) => prOnBoard(await getBoard({ force: fresh }), repo, prNumber) })
  const replies = createReplies({ config, store, notifier, ready }, { run })
  const reviewActions = createReviewActions({ config, store, notifier, resolver, replies, ready }, { run, now })
  const locked = new Set()
  const watching = new Set()
  const runners = {
    'branch-sync': (job) => runBranchSync({ config, store, notifier, watching, busyBranches: () => builds.busyBranches(), ...job }, { run, now, getBoard, dry }),
    'plan-watch': (job) => runPlanWatch({ config, store, getBoard, onQueued, trigger: job.trigger, standDown: defaultStandDown({ config, store, notifier, builds, run }), comeBack: defaultComeBack({ config, store, notifier }) }),
    'review-watch': (job) => runReviewWatch({ config, store, getBoard, resolver, ready, busyBranches: () => builds.busyBranches(), trigger: job.trigger, dry }, { run }),
  }

  function startJob(name, trigger) {
    const runner = runners[name]
    if (!runner) return { ok: false, message: `unknown job: ${name}` }
    if (locked.has(name)) return { ok: false, message: 'already running' }
    locked.add(name)
    const unlock = () => locked.delete(name)
    let finished
    try {
      finished = runner({ trigger, onUpdatesDone: unlock })
    } catch (error) {
      unlock()
      return { ok: false, message: error.message }
    }
    Promise.resolve(finished)
      .catch((error) => console.warn(`${name} run failed: ${error.message}`))
      .finally(unlock)
    return { ok: true, runId: store.lastRun(name)?.id }
  }

  return { names: Object.keys(runners), startJob, planQueue, builds, review: { resolver, actions: reviewActions } }
}

export function createJobGate(names) {
  let jobs = null
  let refusal = 'starting up'
  return {
    names,
    startJob(name, trigger) {
      return jobs ? jobs.startJob(name, trigger) : { ok: false, message: refusal }
    },
    open(ready) {
      jobs = ready
    },
    fail(message) {
      refusal = `automations are off: ${message}`
    },
  }
}
