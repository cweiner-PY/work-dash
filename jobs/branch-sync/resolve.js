import { join } from 'node:path'
import { run as defaultRun } from '../../util/run.js'
import { ensureJobCheckout, installIfLockChanged, resetJobCheckout } from '../checkout.js'
import { JOB_ALLOWED_TOOLS, spawnSkill } from '../claude.js'

const RESOLVE_TIMEOUT = 30 * 60_000

const output = (result) => (result.stderr || result.stdout || `exit ${result.code}`).trim().slice(0, 300)
const isRejected = (result) => /rejected|non-fast-forward|fetch first/i.test(`${result.stderr}\n${result.stdout}`)

export async function resolveConflict(
  target,
  { config, store, runId, itemId = null, run = defaultRun, runSkill = spawnSkill, dry = false },
) {
  const dir = await ensureJobCheckout(target.repo, config, { run })
  const git = (args) => run('git', args, { cwd: dir })
  const must = async (args) => {
    const result = await git(args)
    if (result.code !== 0) throw new Error(`git ${args[0]} failed: ${output(result)}`)
    return result
  }
  const event = (kind, payload) => store.addEvent(runId, itemId, kind, payload)

  await resetJobCheckout(dir, { run })
  try {
    await must(['fetch', 'origin'])
    await must(['checkout', '--detach', `origin/${target.head}`])
    await installIfLockChanged(dir, { run })
    const baseHead = (await must(['rev-parse', `origin/${target.base}`])).stdout.trim()

    const push = async (outcome, extra = {}) => {
      const command = ['push', 'origin', `HEAD:refs/heads/${target.head}`]
      if (dry) {
        event('would_run', { command: ['git', ...command].join(' ') })
        return { outcome, dry: true, baseHead, ...extra }
      }
      const pushed = await git(command)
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
