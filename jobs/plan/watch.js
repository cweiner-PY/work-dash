import { qualifies, repoForKey, standDownReason } from './gate.js'

const WATCHED_PHASES = [
  'queued', 'planning', 'planned', 'failed', 'approved', 'build-queued', 'building', 'waiting', 'ready-to-ship', 'stopped', 'handed-off', 'shipped', 'not-mine',
]

async function itemsByKey(rows, board, fetchByKeys, config) {
  const found = new Map((board.items ?? []).filter((item) => item.key).map((item) => [item.key, item]))
  const missing = rows.map((row) => row.key).filter((key) => !found.has(key))
  if (missing.length === 0) return found
  try {
    for (const issue of await fetchByKeys(config, missing)) found.set(issue.key, { key: issue.key, title: issue.summary, jira: issue })
  } catch (error) {
    console.warn(`plan-watch: could not fetch ${missing.join(', ')}: ${error.message}`)
  }
  return found
}

export async function watchTickets({ config, store, getBoard, fetchByKeys, onQueued, standDown, comeBack }) {
  const board = await getBoard()
  const me = { myAccountId: config.myAccountId }
  const queued = []
  const returned = []
  for (const item of board.items ?? []) {
    if (!item.key || !qualifies(item, me)) continue
    const existing = store.ticket(item.key)
    if (existing?.phase === 'stood-down' && comeBack) {
      await comeBack(item.key)
      returned.push(item.key)
      continue
    }
    if (existing) continue
    let repo
    try {
      repo = repoForKey(item.key, config)
    } catch (error) {
      console.warn(`plan-watch: ${item.key}: ${error.message}`)
      continue
    }
    store.addTicket({ key: item.key, repo, title: item.title ?? item.jira?.summary ?? null, phase: 'queued' })
    queued.push(item.key)
    onQueued(item.key)
  }

  const stoodDown = []
  if (board.sources?.jira?.ok === false) return { queued, stoodDown, returned }
  const rows = store.ticketsInPhases(WATCHED_PHASES).filter((row) => !queued.includes(row.key) && !returned.includes(row.key))
  const items = await itemsByKey(rows, board, fetchByKeys, config)
  for (const row of rows) {
    const reason = standDownReason(row, items.get(row.key) ?? null, me)
    if (!reason) continue
    await standDown(row.key, reason)
    stoodDown.push(row.key)
  }
  return { queued, stoodDown, returned }
}
