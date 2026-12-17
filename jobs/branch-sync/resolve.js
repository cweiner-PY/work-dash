import { join } from 'node:path'
import { run as defaultRun } from '../../util/run.js'
import {
  FETCH_TIMEOUT, PUSH_TIMEOUT, ensureJobCheckout, installIfLockChanged, jobCheckout, resetJobCheckout, withCheckoutLock,
} from '../checkout.js'
import { JOB_ALLOWED_TOOLS, spawnSkill } from '../claude.js'

const RESOLVE_TIMEOUT = 30 * 60_000

const output = (result) => (result.stderr || result.stdout || `exit ${result.code}`).trim().slice(0, 300)
const isRejected = (result) => /rejected|non-fast-forward|fetch first/i.test(`${result.stderr}\n${result.stdout}`)

async function unverifiedMerge(git, { startHead, base }) {
  if ((await git(['rev-parse', '-q', '--verify', 'MERGE_HEAD'])).code === 0) return 'merge left unfinished'
  const head = (await git(['rev-parse', 'HEAD'])).stdout.trim()
  if (!head || head === startHead) return 'no merge commit'
  for (const side of [startHead, `origin/${base}`]) {
    if ((await git(['merge-base', '--is-ancestor', side, 'HEAD'])).code !== 0) return `the commit is missing ${side}`
  }
  return null
}

export async function resolveConflict(target, options) {
  const checkout = jobCheckout(target.repo, options.config)
  return withCheckoutLock(checkout.dir, () => resolveLocked(target, checkout, options))
}

async function resolveLocked(
  target,
  checkout,
  { config, store, runId, itemId = null, run = defaultRun, runSkill = spawnSkill, dry = false },
) {
  const dir = await ensureJobCheckout(target.repo, config, { run })
  const git = (args, options = {}) => run('git', args, { cwd: dir, ...options })
  const must = async (args, options) => {
    const result = await git(args, options)
    if (result.code !== 0) throw new Error(`git ${args[0]} failed: ${output(result)}`)
    return result
  }
  const event = (kind, payload) => store.addEvent(runId, itemId, kind, payload)

  await resetJobCheckout(dir, { run })
  try {
    await must(['fetch', 'origin'], { timeout: FETCH_TIMEOUT })
    await must(['checkout', '--detach', `origin/${target.head}`])
    await installIfLockChanged(dir, { run, lockfile: checkout.lockfile, install: checkout.install })
    const startHead = (await must(['rev-parse', `origin/${target.head}`])).stdout.trim()
    const baseHead = (await must(['rev-parse', `origin/${target.base}`])).stdout.trim()

    const push = async (outcome, extra = {}) => {
      const command = ['push', 'origin', `HEAD:refs/heads/${target.head}`]
      if (dry) {
        event('would_run', { command: ['git', ...command].join(' ') })
        return { outcome, dry: true, baseHead, ...extra }
      }
      const pushed = await git(command, { timeout: PUSH_TIMEOUT })
      if (pushed.code !== 0) {
        if (!isRejected(pushed)) return { outcome: 'failed', reason: `git push failed: ${output(pushed)}`, baseHead }
        event('push_rejected', { error: output(pushed) })
        return { outcome: 'failed', reason: 'remote moved', baseHead }
      }
      const headAfter = (await must(['rev-parse', 'HEAD'])).stdout.trim()
      event('pushed', { sha: headAfter })
      return { outcome, headAfter, baseHead, ...extra }
    }

    const needsYou = (reason) => {
      event('merge_aborted', { reason })
      store.addDecision({ runId, itemId, subject: 'conflict-needs-you', ticketKey: target.ticketKey, question: reason, status: 'info' })
      return { outcome: 'needs_you', reason, baseHead }
    }

    const merged = await git(['merge', `origin/${target.base}`, '--no-edit'])
    if (merged.code === 0) return await push('updated')

    const unmerged = await git(['diff', '--name-only', '--diff-filter=U'])
    const files = unmerged.stdout.split('\n').map((line) => line.trim()).filter(Boolean)
    if (files.length === 0) throw new Error(`git merge failed: ${output(merged)}`)
    event('merge_conflict', { files })

    const prompt = `/resolve-conflicts origin/${target.base} --unattended`
    if (dry) {
      event('would_run', { command: `claude -p "${prompt}"` })
      return { outcome: 'conflict_resolved', dry: true, files: [], baseHead }
    }

    const logPath = join(config.automations.logsDir, String(runId), `${target.prNumber}.jsonl`)
    store.addArtifact({ runId, ticketKey: target.ticketKey, kind: 'transcript', path: logPath })
    const spawned = await runSkill({ cwd: dir, prompt, allowedTools: JOB_ALLOWED_TOOLS, timeoutMs: RESOLVE_TIMEOUT, logPath })
    if (spawned.error === 'timed out') return needsYou('timed out')
    if (spawned.error) return { outcome: 'failed', reason: spawned.error, baseHead }
    const result = spawned.result
    if (!result) return { outcome: 'failed', reason: 'no result from resolve-conflicts', baseHead }
    if (result.outcome === 'needs_you') return needsYou(result.reason ?? 'no reason given')
    if (result.outcome !== 'conflict_resolved') {
      return { outcome: 'failed', reason: `unexpected result: ${result.outcome}`, baseHead }
    }

    const unverified = await unverifiedMerge(git, { startHead, base: target.base })
    if (unverified) return { outcome: 'failed', reason: `resolve-conflicts reported success but ${unverified}`, baseHead }

    const resolved = (result.files ?? []).map((entry) => ({ file: entry.path, how: entry.how }))
    for (const entry of resolved) event('conflict_resolved', entry)
    if (result.build_fixed) event('build_fixed')
    if (result.base_broken) event('base_broken', { check: result.base_broken })
    return await push('conflict_resolved', {
      files: resolved,
      ...(result.verified ? { verified: result.verified } : {}),
      ...(result.build_fixed ? { buildFixed: true } : {}),
      ...(result.base_broken ? { baseBroken: result.base_broken } : {}),
    })
  } finally {
    await resetJobCheckout(dir, { run })
  }
}
