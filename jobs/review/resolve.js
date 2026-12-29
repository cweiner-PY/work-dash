import { join } from 'node:path'
import { run as defaultRun } from '../../util/run.js'
import { BUILD_ALLOWED_TOOLS, spawnSkill as defaultSpawnSkill } from '../claude.js'
import { FETCH_TIMEOUT, fetchOrigin, withCheckoutLock } from '../checkout.js'
import { ensureTicketCheckout } from '../plan/checkout.js'
import { threadReply } from '../shared/thread.js'
import { commentButtons, commentCard, roundHeader } from './cards.js'

const prKey = (repo, prNumber) => `${repo}#${prNumber}`
const repoName = (repo) => repo.split('/').at(-1)

export function createResolver({ config, store, notifier }, io = {}) {
  const { run = defaultRun, spawnSkill = defaultSpawnSkill } = io
  const settings = config.automations?.review ?? {}
  const maxRuns = settings.maxRuns ?? 2
  const timeoutMs = (settings.timeoutMinutes ?? 30) * 60_000
  const running = new Map()
  const waiting = []
  let version = 0

  async function git(dir, args, options = {}) {
    const result = await run('git', ['-C', dir, ...args], options)
    if (result.code !== 0) throw new Error(`git ${args[0]} failed: ${(result.stderr || result.stdout || `exit ${result.code}`).trim()}`)
    return result
  }

  async function thread(due, reviewers) {
    const existing = store.reviewThread(due.ticketKey)
    if (existing) return existing
    const title = due.title ?? store.ticket(due.ticketKey)?.title ?? due.branch
    const from = reviewers.length ? ` from ${reviewers.join(', ')}` : ''
    const posted = await notifier.post(threadReply({ text: `*${due.ticketKey}* · ${title} — review${from} on #${due.prNumber}` }))
    if (!posted?.ts) return null
    store.updateReviewPr(due.repo, due.prNumber, { slackChannel: posted.channel, slackTs: posted.ts })
    return { channel: posted.channel, ts: posted.ts }
  }

  async function reply(target, due, text, { subject = null, question = '', options = [], buttons = [] } = {}) {
    let decisionId = null
    if (buttons.length) decisionId = store.addDecision({ subject, ticketKey: due.ticketKey, question, status: 'pending', options })
    const posted = await notifier.post({ ...threadReply({ text, buttons, decisionId }), threadTs: target?.ts ?? undefined })
    if (decisionId && posted?.ts) store.setDecisionMessage(decisionId, { channel: posted.channel, ts: posted.ts })
  }

  async function resolve(due) {
    const { repo, prNumber, ticketKey, branch } = due
    store.updateReviewPr(repo, prNumber, { phase: 'resolving', error: null })
    let sessionId = null
    try {
      const ticket = store.ticket(ticketKey)
      const checkout = ticket?.checkout ?? await ensureTicketCheckout({ key: ticketKey, repo }, config, { run })
      store.updateReviewPr(repo, prNumber, { checkout })
      const row = store.reviewPr(repo, prNumber)
      const docsDir = ticket?.docs_dir ?? row.docs_dir
      const nextRound = row.round + 1
      const prompt = `/resolve-code-review --unattended --pr ${prNumber}${docsDir ? ` --docs ${docsDir}` : ''}`
      const outcome = await withCheckoutLock(checkout, async () => {
        const status = await git(checkout, ['status', '--porcelain'])
        if (status.stdout.trim()) throw new Error(`${checkout} has uncommitted changes, so it wasn't switched to ${branch}`)
        const fetched = await fetchOrigin(run, ['-C', checkout, 'fetch', 'origin', branch], { timeout: FETCH_TIMEOUT })
        if (fetched.code !== 0) throw new Error(`git fetch failed: ${(fetched.stderr || fetched.stdout || `exit ${fetched.code}`).trim()}`)
        await git(checkout, ['switch', branch])
        await git(checkout, ['merge', '--ff-only', `origin/${branch}`])
        return spawnSkill({
          cwd: checkout, prompt, allowedTools: BUILD_ALLOWED_TOOLS, addDirs: config.docsDir ? [config.docsDir] : [],
          timeoutMs, logPath: join(config.automations?.logsDir ?? '', 'review', `${repoName(repo)}-${prNumber}-round${nextRound}.jsonl`),
        })
      })
      sessionId = outcome.sessionId ?? null
      const result = outcome.result
      if (result?.ok !== true) throw new Error(result?.error ?? outcome.error ?? 'no result')
      const round = result.round ?? nextRound
      const comments = result.comments ?? []
      store.updateReviewPr(repo, prNumber, { sessionId, docsDir: result.docsDir ?? docsDir, round })
      if (comments.length === 0 && due.retried && round > row.round) {
        store.updateReviewPr(repo, prNumber, { phase: 'failed', error: 'round written without cards' })
        await reply(await thread(due, []), due, `Round ${round} on #${prNumber} is in code-review.md but came back with no comments, likely written by an earlier run that didn't finish. Open session to work through it, or Done to close the round.`, {
          subject: 'review-failed', question: JSON.stringify({ repo, prNumber }), options: ['open-session', 'done'],
          buttons: [{ label: 'Open session', option: 'open-session', primary: true }, { label: 'Done', option: 'done' }],
        })
        return
      }
      if (comments.length === 0) {
        store.updateReviewPr(repo, prNumber, { phase: 'waiting-review', lastHandledAt: due.activityAt ?? row.activity_at })
        return
      }
      store.updateReviewPr(repo, prNumber, { comments, outcomes: {}, phase: 'deciding' })
      const reviewers = [...new Set(comments.map((comment) => comment.reviewer).filter(Boolean))]
      const target = await thread(due, reviewers)
      await reply(target, due, roundHeader({ round, prNumber, comments, filtered: result.filtered }))
      for (const comment of comments) {
        const { options, buttons } = commentButtons(comment)
        await reply(target, due, commentCard(comment), {
          subject: 'review-comment', question: JSON.stringify({ repo, prNumber, round, ...comment }), options, buttons,
        })
      }
    } catch (error) {
      store.updateReviewPr(repo, prNumber, { phase: 'failed', error: error.message, ...(sessionId ? { sessionId } : {}) })
      const target = await thread(due, [])
      const buttons = [{ label: 'Retry', option: 'retry', primary: true }, ...(sessionId ? [{ label: 'Open session', option: 'open-session' }] : [])]
      await reply(target, due, `Review on #${prNumber} couldn't be worked through: ${error.message}`, {
        subject: 'review-failed', question: JSON.stringify({ repo, prNumber }), options: buttons.map((button) => button.option), buttons,
      })
    }
  }

  function startWaiting() {
    while (running.size < maxRuns && waiting.length) {
      const due = waiting.shift()
      const key = prKey(due.repo, due.prNumber)
      const task = resolve(due)
        .catch((error) => console.warn(`review ${key}: ${error.message}`))
        .finally(() => {
          running.delete(key)
          startWaiting()
        })
      running.set(key, task)
      version += 1
    }
  }

  function enqueue(due) {
    const key = prKey(due.repo, due.prNumber)
    if (running.has(key) || waiting.some((entry) => prKey(entry.repo, entry.prNumber) === key)) return
    store.upsertReviewPr({ ...due, phase: 'queued' })
    waiting.push(due)
    startWaiting()
  }

  function retry(repo, prNumber) {
    const row = store.reviewPr(repo, prNumber)
    if (!row) return false
    enqueue({ repo, prNumber, ticketKey: row.ticket_key, issueKey: row.issue_key, branch: row.branch, activityAt: row.activity_at, retried: true })
    return true
  }

  async function idle() {
    for (;;) {
      const seen = version
      await Promise.all(running.values())
      if (seen === version && running.size === 0) return
    }
  }

  return { enqueue, retry, idle }
}
