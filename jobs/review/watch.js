import { myPrOfBranch } from '../../actions/slot.js'

export const HELD_PHASES = ['queued', 'resolving', 'deciding', 'replying', 'failed']

const TICKET_KEY = /^[A-Z][A-Z0-9]*-\d+/

function latest(...times) {
  const parsed = times.map((time) => Date.parse(time ?? '')).filter(Number.isFinite)
  return parsed.length ? new Date(Math.max(...parsed)).toISOString() : null
}

const isAfter = (time, since) => Date.parse(time) > (Date.parse(since ?? '') || 0)

export async function findDue(board, { store, busyBranches, latestIssueCommentAt, seed = false }) {
  const due = []
  const skipped = []
  const seeded = []
  const seen = new Set()
  for (const item of board.items ?? []) {
    for (const branch of item.branches ?? []) {
      const pr = myPrOfBranch(branch)
      if (!pr) continue
      const repo = branch.repo ?? item.repo
      const name = pr.headRefName ?? branch.name
      const seenKey = `${repo}#${pr.number}`
      if (seen.has(seenKey)) continue
      seen.add(seenKey)
      const skip = (reason) => skipped.push({ repo, prNumber: pr.number, reason })
      const issueKey = name.match(TICKET_KEY)?.[0]
      if (!issueKey) { skip('no ticket key'); continue }
      if (item.jira?.statusCategory === 'Done') { skip('ticket done'); continue }
      if (busyBranches.has(`${repo}#${name}`)) { skip('build running'); continue }
      const row = store.reviewPr(repo, pr.number)
      if (row?.phase === 'failed') { skip('failed, waiting for Retry'); continue }
      if (HELD_PHASES.includes(row?.phase)) { skip('round open'); continue }
      const activityAt = latest(pr.lastReviewAt, await latestIssueCommentAt(repo, pr.number))
      const entry = { repo, prNumber: pr.number, ticketKey: item.key, issueKey, branch: name, activityAt }
      if (seed && !row) seeded.push(entry)
      else if (activityAt && isAfter(activityAt, row?.last_handled_at)) due.push(entry)
    }
  }
  return { due, skipped, seeded }
}
