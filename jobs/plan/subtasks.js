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
