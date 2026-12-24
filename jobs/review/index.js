import { HUMAN_ASSOCIATIONS } from '../../collect/github.js'
import { threadReply } from '../shared/thread.js'
import { REVIEW_SUBJECTS } from './actions.js'
import { commentButtons, commentCard } from './cards.js'
import { findDue } from './watch.js'

const INTERRUPTED_ROUND = ['queued', 'resolving']
const WAITING_ON_CLICK = new Set(['review-replies', 'review-rerequest'])

export async function latestIssueCommentAt(repo, prNumber, { run, myLogin }) {
  const result = await run('gh', ['api', `repos/${repo}/issues/${prNumber}/comments`, '--paginate', '--jq', '.[] | [.user.login, .user.type, .author_association, .created_at] | @tsv'])
  if (result.code !== 0) return null
  const times = result.stdout.split('\n').filter(Boolean)
    .map((line) => line.split('\t'))
    .filter(([login, type, association]) => login !== myLogin && type !== 'Bot' && HUMAN_ASSOCIATIONS.has(association))
    .map(([, , , createdAt]) => createdAt)
    .sort()
  return times.at(-1) ?? null
}

export function prOnBoard(board, repo, prNumber) {
  for (const item of board?.items ?? []) {
    for (const branch of item.branches ?? []) {
      if (branch.pr?.number === prNumber && (branch.repo ?? item.repo) === repo) return branch.pr
    }
  }
  return null
}

function titleOnBoard(board, ticketKey) {
  return (board?.items ?? []).find((item) => item.key === ticketKey)?.title ?? null
}

export async function runReviewWatch({ config, store, getBoard, resolver, ready, busyBranches, trigger, dry = false }, { run }) {
  const runId = store.startRun({ automation: 'review-watch', trigger })
  try {
    const board = await getBoard()
    const { due, skipped, seeded } = await findDue(board, {
      store, busyBranches: busyBranches(), seed: !store.hasReviewPrs(),
      latestIssueCommentAt: (repo, prNumber) => latestIssueCommentAt(repo, prNumber, { run, myLogin: config.githubLogin }),
    })
    if (!dry) {
      for (const entry of seeded) {
        store.upsertReviewPr({ ...entry, phase: 'waiting-review' })
        store.updateReviewPr(entry.repo, entry.prNumber, { lastHandledAt: entry.activityAt, readyOffered: prOnBoard(board, entry.repo, entry.prNumber)?.lastReviewAt ?? null })
      }
      for (const entry of due) {
        const title = titleOnBoard(board, entry.ticketKey)
        resolver.enqueue(title ? { ...entry, title } : entry)
      }
      for (const row of store.reviewPrsInPhases(['waiting-review'])) {
        const pr = prOnBoard(board, row.repo, row.pr_number)
        if (pr) await ready.offerIfReady(row.repo, row.pr_number, pr)
      }
    }
    store.finishRun(runId, { status: 'ok', summary: { due: due.map(({ repo, prNumber }) => ({ repo, prNumber })), skipped, seeded: seeded.length } })
  } catch (error) {
    store.finishRun(runId, { status: 'failed', error: error.message })
  }
}

export function registerReviewButtons(router, { actions }) {
  router.register(REVIEW_SUBJECTS, (action) => actions.handle(action))
}

async function offer(store, notifier, row, text, { subject, question, buttons }) {
  const decisionId = store.addDecision({ subject, ticketKey: row.ticket_key, question, status: 'pending', options: buttons.map((button) => button.option) })
  const thread = store.reviewThread(row.ticket_key)
  const posted = await notifier.post({ ...threadReply({ text, buttons, decisionId }), threadTs: thread?.ts ?? undefined })
  if (posted?.ts) store.setDecisionMessage(decisionId, { channel: posted.channel, ts: posted.ts })
}

function waitingOnClick(store, row) {
  return store.pendingDecisions(row.ticket_key).some((decision) => {
    if (!WAITING_ON_CLICK.has(decision.subject)) return false
    const subject = JSON.parse(decision.question)
    return subject.repo === row.repo && subject.prNumber === row.pr_number
  })
}

export async function recoverReviews({ store, notifier }) {
  let recovered = 0
  const openSession = { label: 'Open session', option: 'open-session' }
  for (const row of store.reviewPrsInPhases(INTERRUPTED_ROUND)) {
    store.updateReviewPr(row.repo, row.pr_number, { phase: 'failed', error: 'interrupted' })
    await offer(store, notifier, row, `work-dash restarted while #${row.pr_number} was being worked through. Retry starts it again.`, {
      subject: 'review-failed', question: JSON.stringify({ repo: row.repo, prNumber: row.pr_number }),
      buttons: [{ label: 'Retry', option: 'retry', primary: true }, ...(row.session_id ? [openSession] : [])],
    })
    recovered += 1
  }
  for (const row of store.reviewPrsInPhases(['replying'])) {
    if (waitingOnClick(store, row)) continue
    await offer(store, notifier, row, `work-dash restarted while drafting replies for #${row.pr_number}. Retry drafting starts it again.`, {
      subject: 'review-replies', question: JSON.stringify({ repo: row.repo, prNumber: row.pr_number }),
      buttons: [{ label: 'Retry drafting', option: 'redraft', primary: true }, { label: 'Done, don’t post', option: 'done' }, openSession],
    })
    recovered += 1
  }
  for (const decision of store.droppedFixes('review-comment')) {
    const comment = JSON.parse(decision.question)
    const row = store.reviewPr(comment.repo, comment.prNumber)
    store.markDecisionDone(decision.id)
    if (!row) continue
    await offer(store, notifier, row, `work-dash restarted before this fix ran. Fix it again or skip it.\n${commentCard(comment)}`, {
      subject: 'review-comment', question: decision.question, buttons: commentButtons(comment).buttons,
    })
    recovered += 1
  }
  return recovered
}
