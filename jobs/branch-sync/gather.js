import { myPrOfBranch } from '../../actions/slot.js'

const headKey = (repo, head) => `${repo}\u0000${head}`

function toTarget(item, branch, pr) {
  return {
    repo: branch.repo ?? item.repo,
    ticketKey: item.key,
    prNumber: pr.number,
    head: pr.headRefName,
    headSha: pr.headSha,
    base: pr.baseRefName,
    isDraft: Boolean(pr.isDraft),
    behind: pr.baseCompare?.known ? pr.baseCompare.behind : null,
    conflicting: pr.mergeable === 'CONFLICTING' || pr.mergeStateStatus === 'DIRTY',
    slotDir: branch.slot?.dir ?? null,
  }
}

function parentFirst(targets) {
  const byNumber = [...targets].sort((left, right) => left.prNumber - right.prNumber)
  const byHead = new Map(byNumber.map((target) => [headKey(target.repo, target.head), target]))
  const ordered = []
  const placed = new Set()
  const place = (target, visiting) => {
    if (placed.has(target) || visiting.has(target)) return
    visiting.add(target)
    const parent = byHead.get(headKey(target.repo, target.base))
    if (parent) place(parent, visiting)
    placed.add(target)
    ordered.push(target)
  }
  for (const target of byNumber) place(target, new Set())
  return ordered
}

export function gatherTargets(board, { busyBranches = new Set() } = {}) {
  const targets = []
  const excluded = []
  const seen = new Set()
  for (const item of board.items ?? []) {
    for (const branch of item.branches ?? []) {
      const pr = myPrOfBranch(branch)
      if (!pr) continue
      const target = toTarget(item, branch, pr)
      const key = `${target.repo}#${target.prNumber}`
      if (seen.has(key)) continue
      seen.add(key)
      if (item.jira?.statusCategory === 'Done') {
        excluded.push({ ticketKey: item.key, prNumber: pr.number, reason: 'ticket done' })
        continue
      }
      if (busyBranches.has(`${target.repo}#${target.head}`)) {
        excluded.push({ ticketKey: item.key, prNumber: pr.number, reason: 'build running' })
        continue
      }
      targets.push(target)
    }
  }
  return { targets: parentFirst(targets), excluded }
}

export async function checkInUse(target, { run }) {
  if (!target.slotDir) return { inUse: false }
  const status = await run('git', ['status', '--porcelain'], { cwd: target.slotDir })
  if (status.code !== 0) return { inUse: true, reason: 'could not read slot' }
  if (status.stdout.trim() !== '') return { inUse: true, reason: 'local changes' }
  const ahead = await run('git', ['rev-list', '--count', `origin/${target.head}..HEAD`], { cwd: target.slotDir })
  if (ahead.code !== 0) return { inUse: true, reason: 'could not read slot' }
  if (Number(ahead.stdout.trim()) > 0) return { inUse: true, reason: 'unpushed commits' }
  return { inUse: false }
}
