import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { run as defaultRun } from '../../util/run.js'
import { addComment, markdownToAdf, setField, transitionTo } from './jira-write.js'

const QA_IMPACT = 'customfield_10065'
const ROOT_CAUSE = 'customfield_10058'
const BUG_INTRODUCED = 'customfield_10096'
const BUG_INTRODUCED_OPTIONS = [
  '< 1 Month (Recent)', '1 to 3 Months', '3 to 6 Months', '6 to 12 Months', '12 to 24 Months', '2+ Years (Ancient)', 'Not Specified',
]
const SECTIONS = {
  'testing instructions': 'testingInstructions',
  'qa impact': 'qaImpact',
  'root cause': 'rootCause',
  'bug introduced': 'bugIntroduced',
  'resolution comment': 'resolutionComment',
}

function sections(markdown) {
  const found = {}
  let current = null
  for (const line of markdown.split('\n')) {
    const heading = /^##\s+(.+?)\s*$/.exec(line)
    if (heading) {
      current = heading[1].toLowerCase()
      found[current] = []
      continue
    }
    if (current) found[current].push(line)
  }
  return found
}

export function parseShip(markdown) {
  const parsed = { testingInstructions: null, qaImpact: null, rootCause: null, bugIntroduced: null, resolutionComment: null, skipped: [] }
  for (const [heading, lines] of Object.entries(sections(markdown))) {
    const field = SECTIONS[heading]
    if (!field) continue
    const kept = lines.filter((line) => !/^\s*Note:/i.test(line))
    const text = kept.join('\n').trim()
    const skip = /^Skip:\s*(.*)$/im.exec(text)
    if (skip) {
      parsed.skipped.push(`${heading}: ${skip[1].trim()}`)
      continue
    }
    if (!text) continue
    if (field === 'bugIntroduced') {
      parsed.bugIntroduced = BUG_INTRODUCED_OPTIONS.find((option) => text.startsWith(option)) ?? null
      continue
    }
    parsed[field] = text
  }
  return parsed
}

function shipSteps(key, prs, drafts) {
  const subtasks = prs.map((pr) => pr.subtask_key).filter(Boolean)
  const steps = []
  for (const pr of prs.filter((row) => row.pr_number)) {
    steps.push({ id: `ready:${pr.pr_number}`, label: `mark PR #${pr.pr_number} ready`, kind: 'ready', pr: pr.pr_number })
  }
  for (const target of subtasks.length ? subtasks : [key]) {
    steps.push({ id: `review:${target}`, label: `move ${target} to In Code Review`, kind: 'review', target })
  }
  if (drafts.testingInstructions) steps.push({ id: 'testing', label: 'testing instructions comment', kind: 'comment', text: `*Testing instructions*\n\n${drafts.testingInstructions}` })
  if (drafts.qaImpact) steps.push({ id: 'qa-impact', label: 'QA Impact', kind: 'field', field: QA_IMPACT, value: markdownToAdf(drafts.qaImpact) })
  if (drafts.rootCause) steps.push({ id: 'root-cause', label: 'Root Cause', kind: 'field', field: ROOT_CAUSE, value: markdownToAdf(drafts.rootCause) })
  if (drafts.bugIntroduced) steps.push({ id: 'bug-introduced', label: 'Bug Introduced', kind: 'field', field: BUG_INTRODUCED, value: { value: drafts.bugIntroduced } })
  if (drafts.resolutionComment) steps.push({ id: 'resolution', label: 'resolution comment', kind: 'comment', text: drafts.resolutionComment })
  return steps
}

export function shipActions(key, prs, drafts) {
  const numbers = prs.filter((pr) => pr.pr_number).map((pr) => `#${pr.pr_number}`)
  const subtasks = prs.map((pr) => pr.subtask_key).filter(Boolean)
  const actions = []
  if (numbers.length) actions.push(`mark ${numbers.length === 1 ? 'PR' : 'PRs'} ${numbers.join(', ')} ready for review`)
  actions.push(`move ${(subtasks.length ? subtasks : [key]).join(', ')} to In Code Review`)
  if (drafts.testingInstructions) actions.push(`post the testing instructions as a comment on ${key}`)
  if (drafts.qaImpact) actions.push('write QA Impact')
  if (drafts.rootCause) actions.push('write Root Cause')
  if (drafts.bugIntroduced) actions.push(`set Bug Introduced to ${drafts.bugIntroduced}`)
  if (drafts.resolutionComment) actions.push('post the resolution comment')
  return actions
}

export function readShip(docsDir) {
  return parseShip(readFileSync(join(docsDir, 'ship.md'), 'utf8'))
}

async function runStep(step, key, { config, store, run, jira }) {
  const repo = store.ticket(key).repo
  if (step.kind === 'ready') {
    const result = await run('gh', ['pr', 'ready', String(step.pr), '--repo', repo])
    if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim() || `exit ${result.code}`)
  } else if (step.kind === 'review') {
    const moved = await jira.transitionTo(config, step.target, ['In Code Review', 'In Review'])
    if (!moved.ok) throw new Error(moved.error ?? `no In Code Review transition (available: ${(moved.available ?? []).join(', ')})`)
  } else if (step.kind === 'comment') {
    await jira.addComment(config, key, step.text)
  } else {
    await jira.setField(config, key, step.field, step.value)
  }
}

export async function shipTicket(key, deps) {
  const { store, run = defaultRun, jira = { transitionTo, addComment, setField } } = deps
  const ticket = store.ticket(key)
  let drafts
  try {
    drafts = readShip(ticket.docs_dir)
  } catch (error) {
    return { ok: false, done: [], failed: [`could not read ship.md: ${error.message}`], skipped: [] }
  }
  const finished = new Set(store.ticketShipDone(key))
  const done = []
  const failed = []
  for (const step of shipSteps(key, store.ticketPrs(key), drafts)) {
    if (finished.has(step.id)) continue
    try {
      await runStep(step, key, { ...deps, run, jira })
      finished.add(step.id)
      done.push(step.label)
    } catch (error) {
      failed.push(`${step.label}: ${error.message}`)
    }
  }
  store.updateTicket(key, { shipDone: [...finished], ...(failed.length ? {} : { phase: 'shipped' }) })
  return { ok: failed.length === 0, done, failed, skipped: drafts.skipped }
}
