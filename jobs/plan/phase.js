const BUILD_STATES = new Set(['build-queued', 'building', 'waiting', 'ready-to-ship', 'stopped'])
const STARTED = new Set([...BUILD_STATES, 'handed-off', 'shipped'])

function openPrs(item) {
  return (item.branches ?? []).map((branch) => branch.pr).filter(Boolean)
}

function readyToMerge(prs) {
  return prs.length > 0 && prs.every((pr) => pr.reviewDecision === 'APPROVED' && pr.requiredChecks?.known && pr.requiredChecks.failing.length === 0)
}

export function derivePhase(row, item) {
  const jira = item?.jira
  if (!jira) return row.phase
  if (jira.statusCategory === 'Done') return 'done'
  if (!STARTED.has(row.phase)) return row.phase
  if (/^ready to test$/i.test(jira.status ?? '')) return 'testing'
  const prs = openPrs(item)
  if (readyToMerge(prs)) return 'ready-to-merge'
  if (prs.some((pr) => !pr.isDraft) || /^in (code )?review$/i.test(jira.status ?? '')) return 'code-review'
  if (BUILD_STATES.has(row.phase)) return row.phase
  return 'in-progress'
}

const FINAL = new Set(['done', 'stood-down'])

export function ticketPhases(store, board) {
  const items = new Map((board?.items ?? []).filter((item) => item.key).map((item) => [item.key, item]))
  return store.db.prepare('SELECT key, title, phase FROM tickets ORDER BY created_at, key').all()
    .filter((row) => !FINAL.has(row.phase))
    .map((row) => ({ key: row.key, title: row.title, phase: derivePhase(row, items.get(row.key) ?? null), stored: row.phase }))
}
