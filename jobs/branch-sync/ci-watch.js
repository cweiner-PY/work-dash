import { basename, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { run as defaultRun } from '../../util/run.js'
import {
  FETCH_TIMEOUT, PUSH_TIMEOUT, ensureJobCheckout, installIfLockChanged, jobCheckout, resetJobCheckout, withCheckoutLock,
} from '../checkout.js'
import { JOB_ALLOWED_TOOLS, spawnSkill } from '../claude.js'
import { formatCiReply } from './report.js'

const NEVER_WAITED = new Set(['Notify Deployment Ready'])

const POLL_MS = 2 * 60_000
const WATCH_MS = 60 * 60_000
const FIX_TIMEOUT = 20 * 60_000

const output = (result) => (result.stderr || result.stdout || `exit ${result.code}`).trim().slice(0, 300)

const RUN_BUCKETS = { success: 'pass', skipped: 'skipping', neutral: 'skipping', cancelled: 'cancel' }
const STATUS_BUCKETS = { success: 'pass', pending: 'pending', failure: 'fail', error: 'fail' }

const tsvLines = (stdout) => stdout.split('\n').filter(Boolean).map((line) => line.split('\t'))

function checkRunBucket(status, conclusion) {
  if (status !== 'completed') return 'pending'
  return RUN_BUCKETS[conclusion] ?? 'fail'
}

async function readChecks(target, run) {
  const head = await run('gh', ['api', `repos/${target.repo}/pulls/${target.prNumber}`, '--jq', '.head.sha'])
  const sha = head.code === 0 ? head.stdout.trim() : ''
  if (!sha) return null
  const runs = await run('gh', ['api', `repos/${target.repo}/commits/${sha}/check-runs`, '--paginate', '--jq', '.check_runs[] | [.name, .status, (.conclusion // ""), (.html_url // "")] | @tsv'])
  const statuses = await run('gh', ['api', `repos/${target.repo}/commits/${sha}/status`, '--jq', '.statuses[] | [.context, .state, (.target_url // "")] | @tsv'])
  if (runs.code !== 0 || statuses.code !== 0) return null
  return [
    ...tsvLines(runs.stdout).map(([name, status, conclusion, link]) => ({ name, bucket: checkRunBucket(status, conclusion), link: link || null })),
    ...tsvLines(statuses.stdout).map(([name, state, link]) => ({ name, bucket: STATUS_BUCKETS[state] ?? 'pending', link: link || null })),
  ]
}

function tryFix(target, failed, files, context) {
  const checkout = jobCheckout(target.repo, context.config)
  return withCheckoutLock(checkout.dir, () => tryFixLocked(target, failed, files, checkout, context))
}

async function tryFixLocked(target, failed, files, checkout, context) {
  const { config, store, runId, itemId, run, runSkill } = context
  let dir = null
  try {
    dir = await ensureJobCheckout(target.repo, config, { run })
    const git = async (args, options = {}) => {
      const result = await run('git', args, { cwd: dir, ...options })
      if (result.code !== 0) throw new Error(`git ${args[0]} failed: ${output(result)}`)
      return result
    }
    await resetJobCheckout(dir, { run })
    await git(['fetch', 'origin'], { timeout: FETCH_TIMEOUT })
    await git(['checkout', '--detach', `origin/${target.head}`])
    await installIfLockChanged(dir, { run, lockfile: checkout.lockfile, install: checkout.install })
    const startHead = (await git(['rev-parse', `origin/${target.head}`])).stdout.trim()

    const paths = files.map((entry) => entry.file).join(' ')
    const prompt = `/ci-fix --unattended ${target.prNumber} --only-files ${paths}\n\nFailed check: ${failed.name}\n${failed.link ?? ''}`.trim()
    const logPath = join(config.automations.logsDir, String(runId), `${target.prNumber}-ci-fix.jsonl`)
    store.addArtifact({ runId, ticketKey: target.ticketKey, kind: 'transcript', path: logPath })
    const spawned = await runSkill({ cwd: dir, prompt, allowedTools: JOB_ALLOWED_TOOLS, timeoutMs: FIX_TIMEOUT, logPath })
    if (spawned.error) return { fixed: false, reason: `ci-fix failed: ${spawned.error}` }
    const result = spawned.result
    if (!result) return { fixed: false, reason: 'ci-fix gave no result' }
    if (result.outcome !== 'fixed') return { fixed: false, reason: result.reason ?? 'not from the conflict' }
    const head = (await git(['rev-parse', 'HEAD'])).stdout.trim()
    const descends = await run('git', ['merge-base', '--is-ancestor', startHead, 'HEAD'], { cwd: dir })
    if (head === startHead || descends.code !== 0) return { fixed: false, reason: 'ci-fix reported a fix but made no commit on the branch' }

    const pushed = await run('git', ['push', 'origin', `HEAD:refs/heads/${target.head}`], { cwd: dir, timeout: PUSH_TIMEOUT })
    if (pushed.code !== 0) {
      store.addEvent(runId, itemId, 'push_rejected', { error: output(pushed) })
      return { fixed: false, reason: 'remote moved before the fix was pushed' }
    }
    const commit = result.commit ?? (await git(['rev-parse', '--short', 'HEAD'])).stdout.trim()
    store.addEvent(runId, itemId, 'pushed', { sha: commit })
    return { fixed: true, commit }
  } catch (error) {
    return { fixed: false, reason: `ci-fix failed: ${error.message}` }
  } finally {
    if (dir) await resetJobCheckout(dir, { run }).catch(() => {})
  }
}

async function watchOne({ target, itemId, outcome, files = [] }, context) {
  const { store, notifier, runId, run, now, sleep, config } = context
  const humanGates = new Set(config?.humanGateChecks ?? [])
  const rollups = config?.automations?.checkouts?.[target.repo]?.rollups ?? []
  const event = (kind, payload) => store.addEvent(runId, itemId, kind, payload)
  const reply = async (payload) => {
    const message = formatCiReply({ prNumber: target.prNumber, ...payload })
    if (!message) return
    const summary = store.summaryMessage(runId)
    const posted = await notifier.post(summary ? { text: message.text, threadTs: summary.ts } : { text: message.text })
    if (posted.via === 'slack') {
      store.addSlackMessage({ runId, channel: posted.channel, ts: posted.ts, threadTs: summary?.ts ?? null, kind: 'ci-update' })
    }
  }
  const finish = async (kind, payload = {}) => {
    event(kind, Object.keys(payload).length ? payload : null)
    await reply({ kind, ...payload })
  }

  event('ci_watch_started', { prNumber: target.prNumber })
  const deadline = now().getTime() + WATCH_MS
  let firstPoll = true
  let attempted = false
  for (;;) {
    await sleep(POLL_MS)
    const reported = await readChecks(target, run)
    if (reported && firstPoll && reported.length === 0) return finish('ci_none')
    firstPoll = false
    const checks = reported?.filter((entry) => !humanGates.has(entry.name) && !NEVER_WAITED.has(entry.name)) ?? null
    const jobs = checks?.filter((entry) => !rollups.includes(entry.name)) ?? null
    const failed = jobs?.find((entry) => entry.bucket === 'fail') ?? checks?.find((entry) => entry.bucket === 'fail')
    const rollupsDone = rollups.every((name) => checks?.some((entry) => entry.name === name && entry.bucket !== 'pending'))
    if (failed) {
      event('ci_failed', { check: failed.name, link: failed.link })
      if (outcome !== 'conflict_resolved') return finish('ci_reported', { check: failed.name })
      if (attempted) return finish('ci_reported', { check: failed.name, reason: 'still failing after the fix' })
      attempted = true
      const fix = await tryFix(target, failed, files, { ...context, itemId })
      if (!fix.fixed) return finish('ci_reported', { check: failed.name, reason: fix.reason })
      const file = files.map((entry) => basename(entry.file)).join(', ')
      await finish('ci_fixed', { check: failed.name, commit: fix.commit, file })
    } else if (jobs && jobs.length > 0 && rollupsDone && checks.every((entry) => entry.bucket !== 'pending')) {
      return finish('ci_passed')
    }
    if (now().getTime() >= deadline) return finish('ci_timeout')
  }
}

export async function watchCi(
  watches,
  { store, notifier, runId, run = defaultRun, runSkill = spawnSkill, now = () => new Date(), sleep = delay, config },
) {
  const context = { store, notifier, runId, run, runSkill, now, sleep, config }
  await Promise.all(watches.map((watch) => watchOne(watch, context).catch((error) => {
    store.addEvent(runId, watch.itemId, 'ci_reported', { reason: `watch failed: ${error.message}` })
  })))
}
