import { myPrOfBranch } from '../../actions/slot.js'

export const HELD_PHASES = ['queued', 'resolving', 'deciding', 'replying', 'failed']

const TICKET_KEY = /^[A-Z][A-Z0-9]*-\d+/

const later = (left, right) => (left && right ? (left > right ? left : right) : (left ?? right))

export async function findDue(board, { store, busyBranches, latestIssueCommentAt }) {
  const due = []
  const skipped = []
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
      const activityAt = later(pr.lastReviewAt ?? null, await latestIssueCommentAt(repo, pr.number))
      if (activityAt && activityAt > (row?.last_handled_at ?? '')) {
        due.push({ repo, prNumber: pr.number, ticketKey: item.key, issueKey, branch: name, activityAt })
      }
    }
  }
  return { due, skipped }
}
