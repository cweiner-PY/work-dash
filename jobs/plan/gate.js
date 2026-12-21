const BEFORE_START = new Set(['planned', 'approved'])

export function qualifies(item, { myAccountId }) {
  const jira = item?.jira
  if (!jira || jira.subtask) return false
  return jira.assigneeAccountId === myAccountId && Boolean(jira.activeSprint) && jira.statusCategory === 'To Do'
}

export function standDownReason(row, item, { myAccountId }) {
  const jira = item?.jira
  if (!jira) return null
  if (jira.statusCategory === 'Done') return 'done'
  if (!BEFORE_START.has(row.phase)) return null
  if (jira.statusCategory !== 'To Do') return 'started-outside'
  if (jira.assigneeAccountId !== myAccountId) return 'unassigned'
  if (!jira.activeSprint && jira.sprintFieldPresent) return 'left-sprint'
  return null
}

export function repoForKey(key, config) {
  const project = key.split('-')[0]
  const repo = config.automations?.plan?.repos?.[project]
  if (!repo) throw new Error(`no repo configured for ${project} in automations.plan.repos`)
  return repo
}
