import { basename } from 'node:path'
import { run as defaultRun } from '../../util/run.js'
import { watchCi as defaultWatchCi } from './ci-watch.js'
import { checkInUse, gatherTargets } from './gather.js'
import { formatSummary } from './report.js'
import { resolveConflict as defaultResolveConflict } from './resolve.js'

const PUSHED = new Set(['updated', 'conflict_resolved'])
const UPDATE_TIMEOUT = 3 * 60_000

const watchKey = (target) => `${target.repo}#${target.prNumber}`
const headKey = (repo, head) => `${repo}\u0000${head}`
const pad = (number) => String(number).padStart(2, '0')
const clock = (date) => `${pad(date.getHours())}:${pad(date.getMinutes())}`
const failed = (reason) => ({ outcome: 'failed', detail: { reason } })


function refind(board, target) {
  return gatherTargets(board).targets
    .find((candidate) => candidate.repo === target.repo && candidate.prNumber === target.prNumber) ?? null
}

async function currentBaseHead(target, run) {
  const result = await run('gh', ['api', `repos/${target.repo}/git/ref/heads/${target.base}`, '--jq', '.object.sha'])
  return result.code === 0 ? result.stdout.trim() : null
}

async function resolve(target, context) {
  const { config, store, runId, itemId, run, now, dry, resolveConflict } = context
  const { outcome, headAfter, ...rest } = await resolveConflict(target, { config, store, runId, itemId, run, now, dry })
  return { outcome, headAfter, detail: Object.keys(rest).length ? rest : null }
}

async function update(target, context) {
  const { store, runId, itemId, run, dry } = context
  const args = ['api', `repos/${target.repo}/pulls/${target.prNumber}/update-branch`, '-X', 'PUT']
  if (target.headSha) args.push('-f', `expected_head_sha=${target.headSha}`)
  if (dry) {
    store.addEvent(runId, itemId, 'would_run', { command: ['gh', ...args].join(' ') })
    return { outcome: 'updated', detail: { dry: true } }
  }
  const result = await run('gh', args, { timeout: UPDATE_TIMEOUT })
  if (result.code !== 0 && /conflict/i.test(`${result.stderr}\n${result.stdout}`)) {
    store.addEvent(runId, itemId, 'update_conflicted')
    return resolve({ ...target, conflicting: true }, context)
  }
  if (result.code !== 0) return failed((result.stderr || result.stdout).trim().slice(0, 300))
  store.addEvent(runId, itemId, 'update_branch')
  store.addEvent(runId, itemId, 'pushed', { via: 'update-branch' })
  return { outcome: 'updated', detail: null }
}

async function decide(target, context) {
  const { previous, run, getBoard } = context
  if (previous?.outcome === 'needs_you') {
    const baseHead = await currentBaseHead(target, run)
    if (baseHead && baseHead === previous.baseHead) {
      return { outcome: 'needs_you', detail: { ...previous.detail, stillSince: previous.detail?.stillSince ?? previous.at } }
    }
  }
  const use = await checkInUse(target, { run })
  if (use.inUse) return { outcome: 'in_use', detail: { slot: basename(target.slotDir), reason: use.reason } }

  let current = target
  if (!current.conflicting && current.behind === null) {
    current = refind(await getBoard({ force: true }), target)
    if (!current || current.behind === null) return failed('behind unknown')
  }
  if (current.conflicting) return resolve(current, context)
  if (current.behind === 0) return { outcome: 'current', detail: null }
  return update(current, context)
}

async function slotChanged(target, run) {
  const branch = await run('git', ['-C', target.slotDir, 'branch', '--show-current'])
  const current = branch.stdout.trim()
  if (branch.code !== 0 || current !== target.head) return `slot is on ${current || 'a detached HEAD'} now`
  const status = await run('git', ['-C', target.slotDir, 'status', '--porcelain'])
  if (status.code !== 0 || status.stdout.trim()) return 'slot has local changes now'
  return null
}

async function syncSlot(target, result, { store, runId, itemId, run }) {
  if (!target.slotDir) return result
  const slot = basename(target.slotDir)
  const leftBehind = (error) => {
    store.addEvent(runId, itemId, 'slot_left_behind', { slot, error })
    return { ...result, detail: { ...result.detail, slotLeftBehind: true } }
  }
  const changed = await slotChanged(target, run)
  if (changed) return leftBehind(changed)
  const pulled = await run('git', ['-C', target.slotDir, 'pull', '--ff-only'])
  if (pulled.code !== 0) return leftBehind((pulled.stderr || pulled.stdout).trim().slice(0, 300))
  store.addEvent(runId, itemId, 'slot_synced', { slot })
  return result
}

async function handleTarget(target, context) {
  const { store, runId, dry } = context
  const previous = store.lastOutcome({ repo: target.repo, branch: target.head, headBefore: target.headSha })
  const itemId = store.addItem(runId, {
    repo: target.repo, ticketKey: target.ticketKey, prNumber: target.prNumber, branch: target.head,
    baseBranch: target.base, headBefore: target.headSha, outcome: 'failed', detail: { reason: 'interrupted' },
  })
  const itemContext = { ...context, itemId, previous }
  let result
  try {
    result = await decide(target, itemContext)
    if (PUSHED.has(result.outcome) && !dry) result = await syncSlot(target, result, itemContext)
  } catch (error) {
    result = failed(error.message)
  }
  store.updateItem(itemId, { outcome: result.outcome, detail: result.detail ?? null, headAfter: result.headAfter })
  return { itemId, ...result }
}

function summarize(items) {
  const count = (outcome) => items.filter((item) => item.outcome === outcome).length
  return {
    total: items.length,
    current: count('current'),
    updated: count('updated'),
    conflictResolved: count('conflict_resolved'),
    needsYou: count('needs_you'),
    inUse: count('in_use'),
    failed: count('failed'),
  }
}

export async function runBranchSync(
  { config, store, notifier, trigger, watching = new Set(), busyBranches = () => new Set(), onUpdatesDone = () => {} },
  { run = defaultRun, now = () => new Date(), getBoard, resolveConflict = defaultResolveConflict, watchCi = defaultWatchCi, dry = false },
) {
  const runId = store.startRun({ automation: 'branch-sync', trigger })
  let updatesDone = false
  const endUpdates = () => {
    if (updatesDone) return
    updatesDone = true
    onUpdatesDone()
  }
  try {
    let board = await getBoard({ force: true })
    const gathered = gatherTargets(board, { busyBranches: busyBranches() })
    const excluded = [...gathered.excluded]
    const targets = gathered.targets.filter((target) => {
      if (!watching.has(watchKey(target))) return true
      excluded.push({ ticketKey: target.ticketKey, prNumber: target.prNumber, reason: 'ci watch in progress' })
      return false
    })
    store.addEvent(runId, null, 'gathered', { count: targets.length, excluded })

    const context = { config, store, runId, run, now, dry, getBoard, resolveConflict }
    const reported = []
    const watches = []
    const movedHeads = new Set()
    for (const gatheredTarget of targets) {
      let target = gatheredTarget
      if (movedHeads.has(headKey(target.repo, target.base))) {
        board = await getBoard({ force: true })
        target = refind(board, target) ?? target
      }
      const result = await handleTarget(target, context)
      reported.push({
        ticketKey: target.ticketKey, prNumber: target.prNumber, base: target.base,
        outcome: result.outcome, detail: result.detail ?? null,
      })
      if (PUSHED.has(result.outcome) && !dry) {
        movedHeads.add(headKey(target.repo, target.head))
        watches.push({ target, itemId: result.itemId, outcome: result.outcome, files: result.detail?.files })
      }
    }

    const summary = summarize(reported)
    const posted = await notifier.post(formatSummary({ time: clock(now()), items: reported }))
    if (posted.via === 'slack') {
      store.addSlackMessage({ runId, channel: posted.channel, ts: posted.ts, kind: 'run-summary' })
    }
    if (posted.error) store.addEvent(runId, null, 'notify_failed', { error: posted.error })

    endUpdates()
    if (watches.length) {
      const keys = watches.map((watch) => watchKey(watch.target))
      for (const key of keys) watching.add(key)
      try {
        await watchCi(watches, { store, notifier, runId, run, now, config })
      } finally {
        for (const key of keys) watching.delete(key)
      }
    }
    store.finishRun(runId, { status: summary.failed ? 'partial' : 'ok', summary })
    return { runId, summary }
  } catch (error) {
    store.finishRun(runId, { status: 'failed', error: error.message })
    throw error
  } finally {
    endUpdates()
  }
}
