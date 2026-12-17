import { basename, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { run as defaultRun } from '../../util/run.js'
import { ensureJobCheckout, installIfLockChanged, resetJobCheckout } from '../checkout.js'
import { JOB_ALLOWED_TOOLS, spawnSkill } from '../claude.js'
import { formatCiReply } from './report.js'

export const ROLLUP_CHECKS = new Set(['Test Status', 'Python Test Status', 'Notify Deployment Ready'])

const POLL_MS = 2 * 60_000
const WATCH_MS = 60 * 60_000
const FIX_TIMEOUT = 20 * 60_000

const output = (result) => (result.stderr || result.stdout || `exit ${result.code}`).trim().slice(0, 300)

async function readChecks(target, run, ignored) {
  const result = await run('gh', [
    'pr', 'checks', String(target.prNumber), '--repo', target.repo, '--json', 'name,state,bucket,link,workflow',
  ])
  try {
    return JSON.parse(result.stdout).filter((entry) => !ROLLUP_CHECKS.has(entry.name) && !ignored.has(entry.name))
  } catch {
    return /no checks reported/i.test(`${result.stderr}\n${result.stdout}`) ? [] : null
  }
}

async function tryFix(target, failed, files, context) {
  const { config, store, runId, itemId, run, runSkill } = context
  let dir = null
  try {
    dir = await ensureJobCheckout(target.repo, config, { run })
    const git = async (args) => {
      const result = await run('git', args, { cwd: dir })
      if (result.code !== 0) throw new Error(`git ${args[0]} failed: ${output(result)}`)
      return result
    }
    await resetJobCheckout(dir, { run })
    await git(['fetch', 'origin'])
    await git(['checkout', '--detach', `origin/${target.head}`])
    await installIfLockChanged(dir, { run })

    const paths = files.map((entry) => entry.file).join(' ')
    const prompt = `/ci-fix --unattended ${target.prNumber} --only-files ${paths}\n\nFailed check: ${failed.name}\n${failed.link ?? ''}`.trim()
    const logPath = join(config.automations.logsDir, String(runId), `${target.prNumber}-ci-fix.jsonl`)
    store.addArtifact({ runId, ticketKey: target.ticketKey, kind: 'transcript', path: logPath })
    const spawned = await runSkill({ cwd: dir, prompt, allowedTools: JOB_ALLOWED_TOOLS, timeoutMs: FIX_TIMEOUT, logPath })
    if (spawned.error) return { fixed: false, reason: `ci-fix failed: ${spawned.error}` }
    const result = spawned.result
    if (!result) return { fixed: false, reason: 'ci-fix gave no result' }
    if (result.outcome !== 'fixed') return { fixed: false, reason: result.reason ?? 'not from the conflict' }

    const pushed = await run('git', ['push', 'origin', `HEAD:refs/heads/${target.head}`], { cwd: dir })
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
    const checks = await readChecks(target, run, humanGates)
    if (checks && firstPoll && checks.length === 0) return finish('ci_none')
    firstPoll = false
    const failed = checks?.find((entry) => entry.bucket === 'fail')
    if (failed) {
      event('ci_failed', { check: failed.name, link: failed.link })
      if (outcome !== 'conflict_resolved') return finish('ci_reported', { check: failed.name })
      if (attempted) return finish('ci_reported', { check: failed.name, reason: 'still failing after the fix' })
      attempted = true
      const fix = await tryFix(target, failed, files, { ...context, itemId })
      if (!fix.fixed) return finish('ci_reported', { check: failed.name, reason: fix.reason })
      const file = files.map((entry) => basename(entry.file)).join(', ')
      await finish('ci_fixed', { check: failed.name, commit: fix.commit, file })
    } else if (checks && checks.length > 0 && checks.every((entry) => entry.bucket !== 'pending')) {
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
