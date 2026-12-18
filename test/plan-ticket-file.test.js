import { test } from 'node:test'
import assert from 'node:assert/strict'
import { adfToMarkdown, fetchTicketFile, ticketFolderName, ticketMarkdown } from '../jobs/plan/ticket-file.js'

const text = (value, marks) => ({ type: 'text', text: value, ...(marks ? { marks } : {}) })
const paragraph = (...content) => ({ type: 'paragraph', content })
const doc = (...content) => ({ type: 'doc', version: 1, content })

test('adfToMarkdown renders paragraphs, headings, lists, marks and code', () => {
  const adf = doc(
    { type: 'heading', attrs: { level: 2 }, content: [text('Acceptance criteria')] },
    paragraph(text('Keep the '), text('old', [{ type: 'strong' }]), text(' Lambdas'), { type: 'hardBreak' }, text('see '), text('docs', [{ type: 'link', attrs: { href: 'https://x.test' } }])),
    { type: 'bulletList', content: [
      { type: 'listItem', content: [paragraph(text('one '), text('flag', [{ type: 'code' }]))] },
      { type: 'listItem', content: [paragraph(text('two'))] },
    ] },
    { type: 'orderedList', content: [{ type: 'listItem', content: [paragraph(text('first'))] }] },
    { type: 'codeBlock', content: [text('npm test')] },
    paragraph({ type: 'mention', attrs: { text: '@Louisa' } }, text(' to confirm')),
  )
  assert.equal(adfToMarkdown(adf), [
    '## Acceptance criteria',
    '',
    'Keep the **old** Lambdas',
    'see [docs](https://x.test)',
    '',
    '- one `flag`',
    '- two',
    '',
    '1. first',
    '',
    '```',
    'npm test',
    '```',
    '',
    '@Louisa to confirm',
  ].join('\n'))
})

test('adfToMarkdown tolerates null, strings and unknown nodes', () => {
  assert.equal(adfToMarkdown(null), '')
  assert.equal(adfToMarkdown('plain'), 'plain')
  assert.equal(adfToMarkdown(doc({ type: 'mysteryNode', content: [text('kept')] })), 'kept')
})

test('ticketFolderName title-cases the summary', () => {
  assert.equal(ticketFolderName('PY-15684', 'HRIS sync fallback switch and next sync in the UI'), 'PY-15684:HRIS-Sync-Fallback-Switch-And-Next-Sync-In-The-UI')
  assert.equal(ticketFolderName('PY-1', 'Fix: the “quote” bug (again)!'), 'PY-1:Fix-The-Quote-Bug-Again')
})

const issue = {
  key: 'PY-15684',
  fields: {
    summary: 'HRIS sync fallback switch',
    issuetype: { name: 'Story' },
    status: { name: 'TO DO' },
    parent: { key: 'PY-15289', fields: { summary: '2027 Integrations' } },
    description: doc(paragraph(text('Keep the old Lambdas.'))),
    customfield_10132: null,
    customfield_10066: doc(paragraph(text('https://figma.com/design/abc'))),
    subtasks: [{ key: 'PY-15707', fields: { summary: 'Old Lambdas honour the claim', status: { name: 'TO DO' } } }],
    issuelinks: [{ type: { inward: 'is blocked by', outward: 'blocks' }, inwardIssue: { key: 'PY-15683', fields: { summary: 'Shadow run', status: { name: 'TO DO' } } } }],
    comment: { comments: [{ author: { displayName: 'Justin' }, created: '2026-12-10T10:00:00.000-0500', body: doc(paragraph(text('Watch the claim TTL.'))) }] },
  },
}

test('ticketMarkdown lays out every section', () => {
  const markdown = ticketMarkdown(issue)
  assert.match(markdown, /^# PY-15684 — HRIS sync fallback switch$/m)
  assert.match(markdown, /- \*\*Type:\*\* Story/)
  assert.match(markdown, /- \*\*Parent:\*\* PY-15289 — 2027 Integrations/)
  assert.match(markdown, /- \*\*Is blocked by:\*\* PY-15683 — Shadow run \(TO DO\)/)
  assert.match(markdown, /## Description\n\nKeep the old Lambdas\./)
  assert.match(markdown, /## Engineering Notes\n\n\(empty\)/)
  assert.match(markdown, /## Design\n\nhttps:\/\/figma\.com\/design\/abc/)
  assert.match(markdown, /## Subtasks\n\n- PY-15707 — Old Lambdas honour the claim \(TO DO\)/)
  assert.match(markdown, /## Comments\n\n### Justin · 2026-12-10\n\nWatch the claim TTL\./)
})

test('fetchTicketFile asks Jira for the ticket with its fields', async () => {
  const calls = []
  const fetch = async (url, init) => { calls.push({ url, init }); return { ok: true, json: async () => issue } }
  const markdown = await fetchTicketFile({ jiraSite: 'https://j.test', jiraEmail: 'a@b.c', jiraToken: 't' }, 'PY-15684', { fetch })
  assert.match(calls[0].url, /^https:\/\/j\.test\/rest\/api\/3\/issue\/PY-15684\?fields=/)
  assert.match(calls[0].url, /customfield_10132/)
  assert.match(calls[0].init.headers.Authorization, /^Basic /)
  assert.match(markdown, /# PY-15684/)
})

test('fetchTicketFile throws on a Jira error', async () => {
  const fetch = async () => ({ ok: false, status: 404, json: async () => ({}) })
  await assert.rejects(fetchTicketFile({ jiraSite: 'https://j.test', jiraEmail: 'a', jiraToken: 't' }, 'PY-1', { fetch }), /Jira returned 404 for PY-1/)
})
