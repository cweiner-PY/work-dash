import { authHeader } from '../../collect/jira.js'

const subtaskTypeIds = new Map()

async function jira(config, method, path, body, { fetch, what }) {
  const response = await fetch(`${config.jiraSite}${path}`, {
    method,
    headers: { Authorization: authHeader(config), Accept: 'application/json', 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new Error(`Jira ${response.status} ${what}${detail ? `: ${detail.slice(0, 200)}` : ''}`)
  }
  return response.status === 204 ? null : response.json().catch(() => null)
}

async function subtaskTypeId(config, project, { fetch }) {
  if (subtaskTypeIds.has(project)) return subtaskTypeIds.get(project)
  const meta = await jira(config, 'GET', `/rest/api/3/issue/createmeta/${project}/issuetypes`, null, { fetch, what: `reading ${project} issue types` })
  const types = meta?.issueTypes ?? meta?.values ?? []
  const found = types.find((type) => type.subtask && type.name === 'Sub-task') ?? types.find((type) => type.subtask)
  if (!found) throw new Error(`no subtask issue type in ${project}`)
  subtaskTypeIds.set(project, found.id)
  return found.id
}

export async function createSubtask(config, { parentKey, summary, assigneeAccountId }, { fetch = globalThis.fetch } = {}) {
  const project = parentKey.split('-')[0]
  const typeId = await subtaskTypeId(config, project, { fetch })
  const created = await jira(config, 'POST', '/rest/api/3/issue', {
    fields: { project: { key: project }, parent: { key: parentKey }, summary, issuetype: { id: typeId }, assignee: { accountId: assigneeAccountId } },
  }, { fetch, what: `creating a subtask of ${parentKey}` })
  return created.key
}

export async function transitionTo(config, key, names, { fetch = globalThis.fetch } = {}) {
  const wanted = names.map((name) => name.toLowerCase())
  const { transitions = [] } = await jira(config, 'GET', `/rest/api/3/issue/${key}/transitions`, null, { fetch, what: `reading ${key} transitions` })
  for (const name of wanted) {
    const match = transitions.find((transition) => transition.to?.name?.toLowerCase() === name || transition.name?.toLowerCase() === name)
    if (match) {
      await jira(config, 'POST', `/rest/api/3/issue/${key}/transitions`, { transition: { id: match.id } }, { fetch, what: `moving ${key}` })
      return { ok: true, to: match.to?.name ?? match.name }
    }
  }
  const current = await jira(config, 'GET', `/rest/api/3/issue/${key}?fields=status`, null, { fetch, what: `reading ${key} status` }).catch(() => null)
  const status = current?.fields?.status?.name
  if (status && wanted.includes(status.toLowerCase())) return { ok: true, to: status }
  return { ok: false, available: transitions.map((transition) => transition.to?.name ?? transition.name) }
}

const textNode = (text) => ({ type: 'text', text })
const paragraph = (text) => ({ type: 'paragraph', content: [textNode(text)] })

export function markdownToAdf(markdown) {
  const content = []
  for (const chunk of markdown.trim().split(/\n\s*\n/)) {
    const lines = chunk.split('\n')
    if (lines.every((line) => /^\s*[-*] /.test(line))) {
      content.push({ type: 'bulletList', content: lines.map((line) => ({ type: 'listItem', content: [paragraph(line.replace(/^\s*[-*] /, ''))] })) })
    } else {
      content.push(paragraph(lines.join('\n')))
    }
  }
  return { type: 'doc', version: 1, content }
}

export async function addComment(config, key, markdown, { fetch = globalThis.fetch } = {}) {
  await jira(config, 'POST', `/rest/api/3/issue/${key}/comment`, { body: markdownToAdf(markdown) }, { fetch, what: `commenting on ${key}` })
}

export async function setField(config, key, fieldId, value, { fetch = globalThis.fetch } = {}) {
  await jira(config, 'PUT', `/rest/api/3/issue/${key}`, { fields: { [fieldId]: value } }, { fetch, what: `setting ${fieldId} on ${key}` })
}
