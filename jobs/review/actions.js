import { dirname, join } from 'node:path'
import { launchScript, q } from '../../actions/open.js'
import { run as defaultRun } from '../../util/run.js'
import { BUILD_ALLOWED_TOOLS, spawnSkill as defaultSpawnSkill } from '../claude.js'
import { withCheckoutLock } from '../checkout.js'
import { fixPrompt, runFix } from '../shared/fix.js'
import { closeThreadReply, threadReply } from '../shared/thread.js'
import { commentButtons } from './cards.js'

export const REVIEW_SUBJECTS = ['review-comment', 'review-failed', 'review-replies', 'review-rerequest', 'ready-to-test']

const prKey = (repo, prNumber) => `${repo}#${prNumber}`
const repoName = (repo) => repo.split('/').at(-1)

export function createReviewActions({ config, store, notifier, resolver, replies, ready }, io = {}) {
  const { run = defaultRun, spawnSkill = defaultSpawnSkill, launch = launchScript, now } = io
  const timeoutMs = (config.automations?.review?.timeoutMinutes ?? 30) * 60_000
  const fixing = new Map()
  const chains = new Map()
  let version = 0

  async function git(dir, args, options = {}) {
    const result = await run('git', ['-C', dir, ...args], options)
    if (result.code !== 0) throw new Error(`git ${args[0]} failed: ${(result.stderr || result.stdout || `exit ${result.code}`).trim()}`)
    return result
  }

  async function say(row, text, { subject = null, question = '', options = [], buttons = [] } = {}) {
    let decisionId = null
    if (buttons.length) decisionId = store.addDecision({ subject, ticketKey: row.ticket_key, question, status: 'pending', options })
    const thread = store.reviewThread(row.ticket_key)
    const posted = await notifier.post({ ...threadReply({ text, buttons, decisionId }), threadTs: thread?.ts ?? undefined })
    if (decisionId && posted?.ts) store.setDecisionMessage(decisionId, { channel: posted.channel, ts: posted.ts })
  }

  function record(repo, prNumber, number, outcome) {
    const row = store.reviewPr(repo, prNumber)
    store.updateReviewPr(repo, prNumber, { outcomes: { ...(row.outcomes ?? {}), [number]: outcome } })
  }

  async function settleIfDone(repo, prNumber) {
    const row = store.reviewPr(repo, prNumber)
    if (!row || row.phase !== 'deciding') return
    if ((fixing.get(prKey(repo, prNumber)) ?? 0) > 0) return
    const outcomes = row.outcomes ?? {}
    if (!(row.comments ?? []).every((comment) => outcomes[comment.n])) return
    store.updateReviewPr(repo, prNumber, { phase: 'replying' })
    await replies.draft(repo, prNumber)
  }

  async function openSession(repo, prNumber) {
    const row = store.reviewPr(repo, prNumber)
    if (!row?.session_id || !row.checkout) return { ephemeral: 'No session to open yet.' }
    const name = `${row.ticket_key}-${prNumber}`
    const naming = { title: `${row.ticket_key} — #${prNumber} · review session`, titleOnly: true }
    const addDir = row.docs_dir ? `--add-dir ${q(dirname(row.docs_dir))} ` : ''
    const script = `#!/bin/bash\nexport CLAUDE_CODE_DISABLE_TERMINAL_TITLE=1\ncd ${q(row.checkout)} || exit 1\nclaude ${addDir}--resume ${q(row.session_id)}\n`
    const launched = await launch({ script, name, naming, config, skill: null, slot: { dir: row.checkout } })
    return launched?.ok === false ? { ephemeral: launched.message } : {}
  }

  async function fixComment(decision, comment) {
    const { repo, prNumber, n: number } = comment
    const row = store.reviewPr(repo, prNumber)
    let failure = null
    try {
      const prompt = fixPrompt({
        what: `review comment #${number}`, branch: row.branch, file: comment.file ?? '',
        details: `${comment.body} Proposal: ${comment.proposal} Precedent: ${comment.precedent}`,
      })
      const spawn = (fixText, extra) => spawnSkill({
        cwd: row.checkout, prompt: fixText, allowedTools: BUILD_ALLOWED_TOOLS, addDirs: config.docsDir ? [config.docsDir] : [],
        timeoutMs, logPath: join(config.automations?.logsDir ?? '', 'review', `${repoName(repo)}-${prNumber}-fix-${number}.jsonl`), ...extra,
      })
      const fixed = await withCheckoutLock(row.checkout, () => runFix({ checkout: row.checkout, branch: row.branch, prompt, resume: row.session_id }, { git, spawn }))
      if (fixed.ok) {
        record(repo, prNumber, number, { kind: 'fixed', commit: fixed.commit })
        await say(row, `#${number} fixed and pushed to ${row.branch}.`)
      } else {
        failure = fixed.error
      }
    } catch (error) {
      failure = error.message
    } finally {
      fixing.set(prKey(repo, prNumber), fixing.get(prKey(repo, prNumber)) - 1)
      store.markDecisionDone(decision.id)
    }
    if (failure) {
      await say(row, `#${number} fix didn't finish: ${failure}`, { subject: 'review-comment', question: decision.question, ...commentButtons(comment) })
    }
    await settleIfDone(repo, prNumber)
  }

  function queueFix(decision, comment) {
    const key = prKey(comment.repo, comment.prNumber)
    fixing.set(key, (fixing.get(key) ?? 0) + 1)
    const next = (chains.get(key) ?? Promise.resolve())
      .then(() => fixComment(decision, comment))
      .catch((error) => console.warn(`review fix ${key}: ${error.message}`))
    chains.set(key, next)
    version += 1
  }

  async function dispatch(option, decision, subject) {
    const { repo, prNumber } = subject
    const skipped = /^skip:(\d+)$/.exec(option)
    if (skipped) {
      record(repo, prNumber, Number(skipped[1]), { kind: 'skipped' })
      await settleIfDone(repo, prNumber)
      return {}
    }
    const replied = /^reply:(\d+)$/.exec(option)
    if (replied) {
      record(repo, prNumber, Number(replied[1]), { kind: 'answer' })
      await settleIfDone(repo, prNumber)
      return {}
    }
    if (/^fix:\d+$/.test(option)) {
      queueFix(decision, subject)
      return {}
    }
    if (option === 'retry') {
      resolver.retry(repo, prNumber)
      return {}
    }
    if (option === 'post-replies') await replies.post(repo, prNumber)
    else if (option === 'post-again') await replies.post(repo, prNumber, { only: subject.only })
    else if (option === 'redraft') await replies.draft(repo, prNumber)
    else if (option === 'ready-to-test') await ready.move(repo, prNumber)
    else if (option === 'rerequest') await replies.rerequest(repo, prNumber, { reviewers: subject.reviewers })
    else if (option === 'done') await replies.settle(repo, prNumber)
    else if (option === 'not-now') {
      if (decision.subject === 'review-rerequest') await replies.settle(repo, prNumber)
    } else return { ephemeral: 'That button isn’t available here.' }
    return {}
  }

  async function handle(action) {
    const { decisionId, option } = action
    const decision = store.decision(decisionId)
    if (!decision) return { ephemeral: 'Already handled.' }
    if (!(decision.options ?? []).includes(option)) return { ephemeral: 'That button isn’t available here.' }
    const subject = JSON.parse(decision.question)
    if (option === 'open-session') {
      if (decision.status !== 'pending') return { ephemeral: 'Already handled.' }
      return openSession(subject.repo, subject.prNumber)
    }
    const answered = store.answerDecision(decisionId, { answer: option, via: 'slack' })
    if (!answered.ok) return { ephemeral: 'Already handled.' }
    await closeThreadReply(action, decision, { notifier, now })
    return dispatch(option, decision, subject)
  }

  async function idle() {
    for (;;) {
      const seen = version
      await Promise.all(chains.values())
      if (seen === version) return
    }
  }

  return { handle, settleIfDone, idle }
}
