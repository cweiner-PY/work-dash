import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { reviewActivity } from '../../collect/github.js'
import { run as defaultRun } from '../../util/run.js'
import { BUILD_ALLOWED_TOOLS, spawnSkill as defaultSpawnSkill } from '../claude.js'
import { withCheckoutLock } from '../checkout.js'
import { threadReply } from '../shared/thread.js'
import { repliesMessage } from './cards.js'

const REPLY_HEADING = /^### Reply to #(\d+) — (\d+)(.*)$/gm
const RE_REQUEST_STATES = new Set(['CHANGES_REQUESTED', 'COMMENTED'])

const repoName = (repo) => repo.split('/').at(-1)
const firstLine = (result) => (result.stderr || result.stdout || `exit ${result.code}`).trim().split('\n')[0]
const counted = (count) => `${count} ${count === 1 ? 'reply' : 'replies'}`

export function parseProposedReplies(markdown) {
  const start = markdown.search(/^## Proposed Replies\s*$/m)
  if (start === -1) return []
  const rest = markdown.slice(start).replace(/^## Proposed Replies\s*$/m, '')
  const end = rest.search(/^## /m)
  const section = end === -1 ? rest : rest.slice(0, end)
  const headings = [...section.matchAll(REPLY_HEADING)]
  return headings.map((heading, index) => {
    const skip = heading[3].includes('*(skip')
    const bodyEnd = index + 1 < headings.length ? headings[index + 1].index : section.length
    const body = section.slice(heading.index + heading[0].length, bodyEnd).replace(/\n-{3,}\s*$/, '').trim()
    return { n: Number(heading[1]), id: Number(heading[2]), skip, body: skip ? '' : body }
  })
}

export function reviewFileOf(docsDir, prNumber) {
  const fallback = join(docsDir, 'code-review.md')
  if (!existsSync(docsDir)) return fallback
  const candidates = readdirSync(docsDir).filter((name) => /^code-review(-pr\d+)?\.md$/.test(name)).sort()
  const header = new RegExp(`PR #${prNumber}\\b`)
  const matching = candidates.find((name) => header.test(readFileSync(join(docsDir, name), 'utf8').split('\n')[0]))
  return matching ? join(docsDir, matching) : fallback
}

function outcomeLine(number, outcome) {
  if (outcome?.kind === 'fixed') return `#${number} fixed in ${outcome.commit}`
  if (outcome?.kind === 'answer') return `#${number} answer as proposed`
  return `#${number} skipped`
}

export function createReplies({ config, store, notifier, ready }, io = {}) {
  const { run = defaultRun, spawnSkill = defaultSpawnSkill } = io
  const timeoutMs = (config.automations?.review?.timeoutMinutes ?? 30) * 60_000

  async function say(row, text, { subject = null, question = '', buttons = [] } = {}) {
    let decisionId = null
    if (buttons.length) decisionId = store.addDecision({ subject, ticketKey: row.ticket_key, question, status: 'pending', options: buttons.map((button) => button.option) })
    const thread = store.reviewThread(row.ticket_key)
    const posted = await notifier.post({ ...threadReply({ text, buttons, decisionId }), threadTs: thread?.ts ?? undefined })
    if (decisionId && posted?.ts) store.setDecisionMessage(decisionId, { channel: posted.channel, ts: posted.ts })
  }

  const prQuestion = (repo, prNumber, extra = {}) => JSON.stringify({ repo, prNumber, ...extra })
  const openSession = { label: 'Open session', option: 'open-session' }
  const done = { label: 'Done, don’t post', option: 'done' }

  function markPosted(repo, prNumber, number) {
    const outcomes = store.reviewPr(repo, prNumber).outcomes ?? {}
    store.updateReviewPr(repo, prNumber, { outcomes: { ...outcomes, [number]: { ...outcomes[number], posted: true } } })
  }

  function isJobPr(row) {
    return store.ticketPrs(row.ticket_key).some((pr) => pr.branch === row.branch)
  }

  async function draft(repo, prNumber) {
    const row = store.reviewPr(repo, prNumber)
    store.updateReviewPr(repo, prNumber, { phase: 'replying' })
    const outcomes = row.outcomes ?? {}
    if (!row.docs_dir) {
      await say(row, `Replies weren't drafted: no docs folder for #${prNumber}`, {
        subject: 'review-replies', question: prQuestion(repo, prNumber), buttons: [{ label: 'Retry drafting', option: 'redraft', primary: true }, done, openSession],
      })
      return
    }
    const prompt = ['/resolve-code-review --unattended --replies', ...(row.comments ?? []).map((comment) => outcomeLine(comment.n, outcomes[comment.n]))].join('\n')
    let error = null
    let result = null
    try {
      const outcome = await withCheckoutLock(row.checkout, () => spawnSkill({
        cwd: row.checkout, prompt, resume: row.session_id, allowedTools: BUILD_ALLOWED_TOOLS, addDirs: config.docsDir ? [config.docsDir] : [],
        timeoutMs, logPath: join(config.automations?.logsDir ?? '', 'review', `${repoName(repo)}-${prNumber}-round${row.round}-replies.jsonl`),
      }))
      result = outcome.result
      if (result?.ok !== true) error = result?.error ?? outcome.error ?? 'no result'
    } catch (thrown) {
      error = thrown.message
    }
    if (error) {
      await say(row, `Replies weren't drafted: ${error}`, {
        subject: 'review-replies', question: prQuestion(repo, prNumber), buttons: [{ label: 'Retry drafting', option: 'redraft', primary: true }, done, openSession],
      })
      return
    }
    const pulledNote = !isJobPr(row) && Object.values(outcomes).some((outcome) => outcome.kind === 'fixed')
    const text = repliesMessage({ replies: result.replies ?? [], pulledNote, branch: row.branch, file: reviewFileOf(row.docs_dir, prNumber) })
    await say(row, text, {
      subject: 'review-replies', question: prQuestion(repo, prNumber), buttons: [{ label: 'Post replies', option: 'post-replies', primary: true }, done, openSession],
    })
  }

  async function post(repo, prNumber, { only = null } = {}) {
    const row = store.reviewPr(repo, prNumber)
    let parsed
    try {
      parsed = parseProposedReplies(readFileSync(reviewFileOf(row.docs_dir, prNumber), 'utf8'))
    } catch (error) {
      await say(row, `Couldn't read the replies: ${error.message}`, {
        subject: 'review-replies', question: prQuestion(repo, prNumber), buttons: [{ label: 'Post replies', option: 'post-replies', primary: true }, done, openSession],
      })
      return
    }
    const comments = new Map((row.comments ?? []).map((comment) => [comment.n, comment]))
    const outcomes = row.outcomes ?? {}
    const current = new Map(parsed.filter((entry) => comments.get(entry.n)?.id === entry.id).map((entry) => [entry.n, entry]))
    const toPost = [...current.values()].filter((entry) => !entry.skip && entry.body && !outcomes[entry.n]?.posted && (!only || only.includes(entry.n)))
    const failed = []
    let count = 0
    for (const entry of toPost) {
      const comment = comments.get(entry.n)
      const endpoint = comment.kind === 'inline' ? `repos/${repo}/pulls/${prNumber}/comments/${comment.id}/replies` : `repos/${repo}/issues/${prNumber}/comments`
      const result = await run('gh', ['api', endpoint, '-X', 'POST', '-f', `body=${entry.body}`])
      if (result.code === 0) {
        count += 1
        markPosted(repo, prNumber, entry.n)
      } else failed.push({ n: entry.n, error: firstLine(result) })
    }
    if (failed.length) {
      const list = failed.map((failure) => `#${failure.n} (${failure.error})`).join(', ')
      await say(row, `Posted ${counted(count)}. Failed: ${list}`, {
        subject: 'review-replies', question: prQuestion(repo, prNumber, { only: failed.map((failure) => failure.n) }),
        buttons: [{ label: 'Post again', option: 'post-again', primary: true }, done, openSession],
      })
      return
    }
    await say(row, toPost.length ? `Posted ${counted(count)}.` : 'No replies to post.')
    await offerRerequest(repo, prNumber)
  }

  async function reviewersToAsk(repo, prNumber) {
    const result = await run('gh', ['api', `repos/${repo}/pulls/${prNumber}/reviews`, '--paginate', '--jq', '.[] | [.user.login, .state, .submitted_at, .author_association] | @tsv'])
    if (result.code !== 0) throw new Error(firstLine(result))
    const reviews = result.stdout.split('\n').filter(Boolean).map((line) => {
      const [login, state, submittedAt, authorAssociation] = line.split('\t')
      return { author: { login }, state, submittedAt, authorAssociation }
    })
    return reviewActivity(reviews, config.githubLogin).reviewers
      .filter((reviewer) => RE_REQUEST_STATES.has(reviewer.state))
      .map((reviewer) => reviewer.login)
  }

  async function offerRerequest(repo, prNumber) {
    const row = store.reviewPr(repo, prNumber)
    let reviewers
    try {
      reviewers = await reviewersToAsk(repo, prNumber)
    } catch (error) {
      await say(row, `Couldn't read who reviewed #${prNumber}: ${error.message}. Re-request by hand if needed.`)
      return settle(repo, prNumber)
    }
    if (reviewers.length === 0) return settle(repo, prNumber)
    await say(row, `Re-request review from ${reviewers.join(', ')}?`, {
      subject: 'review-rerequest', question: prQuestion(repo, prNumber, { reviewers }),
      buttons: [{ label: 'Re-request review', option: 'rerequest', primary: true }, { label: 'Not now', option: 'not-now' }],
    })
  }

  async function rerequest(repo, prNumber, { reviewers = null } = {}) {
    const row = store.reviewPr(repo, prNumber)
    const asked = reviewers ?? await reviewersToAsk(repo, prNumber)
    const result = await run('gh', ['api', `repos/${repo}/pulls/${prNumber}/requested_reviewers`, '-X', 'POST', ...asked.flatMap((login) => ['-f', `reviewers[]=${login}`])])
    if (result.code !== 0) {
      await say(row, `Re-request didn't go through: ${firstLine(result)}`, {
        subject: 'review-rerequest', question: prQuestion(repo, prNumber, { reviewers: asked }),
        buttons: [{ label: 'Re-request review', option: 'rerequest', primary: true }, { label: 'Not now', option: 'not-now' }],
      })
      return
    }
    await say(row, `Re-requested review from ${asked.join(', ')}.`)
    await settle(repo, prNumber)
  }

  async function settle(repo, prNumber) {
    const row = store.reviewPr(repo, prNumber)
    store.updateReviewPr(repo, prNumber, { phase: 'waiting-review', lastHandledAt: row.activity_at })
    await ready?.offerIfReady(repo, prNumber)
  }

  return { draft, post, offerRerequest, rerequest, settle }
}
