import { authHeader } from '../../collect/jira.js'

const ENGINEERING_NOTES = 'customfield_10132'
const DESIGN = 'customfield_10066'
const FIELDS = ['summary', 'description', 'issuetype', 'status', 'parent', 'subtasks', 'issuelinks', 'comment', ENGINEERING_NOTES, DESIGN]

function inline(nodes = []) {
  return nodes.map((node) => {
    if (node.type === 'hardBreak') return '\n'
    if (node.type === 'mention') return node.attrs?.text ?? ''
    if (node.type === 'emoji') return node.attrs?.text ?? node.attrs?.shortName ?? ''
    if (node.type === 'inlineCard') return node.attrs?.url ?? ''
    if (node.type !== 'text') return inline(node.content)
    let value = node.text ?? ''
    for (const mark of node.marks ?? []) {
      if (mark.type === 'strong') value = `**${value}**`
      else if (mark.type === 'em') value = `_${value}_`
      else if (mark.type === 'code') value = `\`${value}\``
      else if (mark.type === 'link') value = `[${value}](${mark.attrs?.href})`
    }
    return value
  }).join('')
}

function listItems(node, marker) {
  return (node.content ?? []).map((item, index) => {
    const prefix = marker === 'ordered' ? `${index + 1}. ` : '- '
    const body = (item.content ?? []).map(block).filter(Boolean).join('\n')
    return prefix + body.split('\n').join('\n  ')
  }).join('\n')
}

function block(node) {
  switch (node.type) {
    case 'paragraph': return inline(node.content)
    case 'heading': return `${'#'.repeat(node.attrs?.level ?? 2)} ${inline(node.content)}`
    case 'bulletList': return listItems(node, 'bullet')
    case 'orderedList': return listItems(node, 'ordered')
    case 'codeBlock': return `\`\`\`\n${inline(node.content)}\n\`\`\``
    case 'blockquote': return blocks(node.content).split('\n').map((line) => `> ${line}`).join('\n')
    case 'rule': return '---'
    default: return node.content ? (node.content.some((child) => child.type === 'text') ? inline(node.content) : blocks(node.content)) : ''
  }
}

function blocks(nodes = []) {
  return nodes.map(block).filter((text) => text !== '').join('\n\n')
}

export function adfToMarkdown(adf) {
  if (adf == null) return ''
  if (typeof adf === 'string') return adf
  return adf.type === 'doc' ? blocks(adf.content) : block(adf)
}

export function ticketFolderName(key, summary) {
  const words = (summary ?? '').normalize('NFKD').split(/[^A-Za-z0-9]+/).filter(Boolean)
  return `${key}:${words.map((word) => word[0].toUpperCase() + word.slice(1)).join('-')}`
}

const orEmpty = (text) => (text.trim() ? text : '(empty)')
const issueLine = (issue) => `${issue.key} — ${issue.fields?.summary ?? ''}${issue.fields?.status?.name ? ` (${issue.fields.status.name})` : ''}`
const capitalize = (text) => text[0].toUpperCase() + text.slice(1)

function linkLines(links = []) {
  return links.map((link) => {
    if (link.inwardIssue) return `- **${capitalize(link.type.inward)}:** ${issueLine(link.inwardIssue)}`
    if (link.outwardIssue) return `- **${capitalize(link.type.outward)}:** ${issueLine(link.outwardIssue)}`
    return null
  }).filter(Boolean)
}

export function ticketMarkdown(issue) {
  const fields = issue.fields
  const header = [
    `- **Type:** ${fields.issuetype?.name ?? 'unknown'}`,
    `- **Status:** ${fields.status?.name ?? 'unknown'}`,
    ...(fields.parent ? [`- **Parent:** ${fields.parent.key} — ${fields.parent.fields?.summary ?? ''}`] : []),
    ...linkLines(fields.issuelinks),
  ]
  const subtasks = (fields.subtasks ?? []).map((subtask) => `- ${issueLine(subtask)}`)
  const comments = (fields.comment?.comments ?? []).map((comment) =>
    `### ${comment.author?.displayName ?? 'Someone'} · ${String(comment.created ?? '').slice(0, 10)}\n\n${adfToMarkdown(comment.body)}`)
  return [
    `# ${issue.key} — ${fields.summary}`,
    header.join('\n'),
    `## Description\n\n${orEmpty(adfToMarkdown(fields.description))}`,
    `## Engineering Notes\n\n${orEmpty(adfToMarkdown(fields[ENGINEERING_NOTES]))}`,
    `## Design\n\n${orEmpty(adfToMarkdown(fields[DESIGN]))}`,
    `## Subtasks\n\n${subtasks.length ? subtasks.join('\n') : '(none)'}`,
    `## Comments\n\n${comments.length ? comments.join('\n\n') : '(none)'}`,
  ].join('\n\n') + '\n'
}

export async function fetchTicketFile(config, key, { fetch = globalThis.fetch } = {}) {
  const url = `${config.jiraSite}/rest/api/3/issue/${encodeURIComponent(key)}?fields=${FIELDS.join(',')}`
  const response = await fetch(url, { headers: { Authorization: authHeader(config), Accept: 'application/json' } })
  if (!response.ok) throw new Error(`Jira returned ${response.status} for ${key}`)
  return ticketMarkdown(await response.json())
}
