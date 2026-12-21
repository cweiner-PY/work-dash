import { createSubtask as defaultCreateSubtask } from './jira-write.js'

export async function ensureSubtasks(key, { store, config, jira }) {
  const createSubtask = jira?.createSubtask ?? defaultCreateSubtask
  const prs = store.ticketPrs(key)
  const created = []
  const existed = prs.filter((pr) => pr.subtask_key).length
  if (prs.length <= 1) return { ok: true, created, existed, single: true }
  for (const pr of prs.filter((row) => !row.subtask_key)) {
    try {
      const subtaskKey = await createSubtask(config, { parentKey: key, summary: pr.title, assigneeAccountId: config.myAccountId })
      store.updateTicketPr(key, pr.position, { subtaskKey })
      created.push(subtaskKey)
    } catch (error) {
      return { ok: false, created, existed, error: error.message }
    }
  }
  return { ok: true, created, existed, single: false }
}

export function inheritSubtasks(planned, previous) {
  const kept = planned.map((entry) => ({ ...entry, subtaskKey: entry.subtaskKey ?? null }))
  const named = new Set(kept.map((entry) => entry.subtaskKey).filter(Boolean))
  for (const entry of kept) {
    const inherited = previous.find((row) => row.position === entry.position)?.subtask_key
    if (!entry.subtaskKey && inherited && !named.has(inherited)) {
      entry.subtaskKey = inherited
      named.add(inherited)
    }
  }
  const unneeded = previous.map((row) => row.subtask_key).filter((subtask) => subtask && !named.has(subtask))
  return { planned: kept, unneeded }
}
