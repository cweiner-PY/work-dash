import { spawn as nodeSpawn } from 'node:child_process'
import { createWriteStream, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

export const JOB_ALLOWED_TOOLS = [
  'Read', 'Edit', 'Write', 'Grep', 'Glob',
  'Bash(git add:*)', 'Bash(git commit:*)', 'Bash(git merge:*)', 'Bash(git status:*)', 'Bash(git diff:*)',
  'Bash(git log:*)', 'Bash(git checkout:*)', 'Bash(git show:*)', 'Bash(git rev-parse:*)',
  'Bash(gh pr view:*)', 'Bash(gh pr checks:*)', 'Bash(gh run view:*)', 'Bash(gh run list:*)',
  'Bash(npm run:*)', 'Bash(npx prettier:*)',
]

export const PLAN_ALLOWED_TOOLS = [
  ...JOB_ALLOWED_TOOLS,
  'Skill',
  'Bash(git fetch:*)', 'Bash(git ls-tree:*)', 'Bash(git ls-remote:*)', 'Bash(git grep:*)', 'Bash(gh pr list:*)', 'Bash(gh api:*)',
  'mcp__plugin_atlassian_atlassian__getJiraIssue', 'mcp__plugin_atlassian_atlassian__searchJiraIssuesUsingJql',
]

export const BUILD_ALLOWED_TOOLS = [
  ...PLAN_ALLOWED_TOOLS,
  'Bash(git push:*)', 'Bash(git branch:*)', 'Bash(git switch:*)',
  'Bash(gh pr create:*)', 'Bash(gh pr edit:*)',
  'Bash(npm test:*)', 'Bash(npx:*)', 'Bash(uv run:*)', 'Bash(lsof:*)',
  'mcp__plugin_playwright_playwright',
]

const RESULT_PREFIX = 'WD_RESULT '

function finalResultText(streamJson) {
  let text = null
  for (const line of streamJson.split('\n')) {
    if (!line.trim()) continue
    try {
      const message = JSON.parse(line)
      if (message.type === 'result' && typeof message.result === 'string') text = message.result
    } catch {
      continue
    }
  }
  return text
}

export function parseSessionId(streamJson) {
  for (const line of streamJson.split('\n')) {
    if (!line.trim()) continue
    try {
      const message = JSON.parse(line)
      if (message.type === 'system' && message.subtype === 'init' && typeof message.session_id === 'string') return message.session_id
    } catch {
      continue
    }
  }
  return null
}

export function parseResult(streamJson) {
  const text = finalResultText(streamJson)
  if (text == null) return null
  const line = text.split('\n').map((entry) => entry.trim()).filter((entry) => entry.startsWith(RESULT_PREFIX)).at(-1)
  if (!line) return null
  try {
    return JSON.parse(line.slice(RESULT_PREFIX.length))
  } catch {
    return null
  }
}

export function spawnSkill({ cwd, prompt, allowedTools = JOB_ALLOWED_TOOLS, resume = null, addDirs = [], timeoutMs, killGraceMs = 10_000, logPath }, { spawn = nodeSpawn } = {}) {
  mkdirSync(dirname(logPath), { recursive: true })
  const log = createWriteStream(logPath)
  const args = [
    '-p', prompt,
    '--output-format', 'stream-json', '--verbose',
    '--permission-mode', 'dontAsk',
    '--allowedTools', allowedTools.join(','),
  ]
  if (resume) args.push('--resume', resume)
  for (const dir of addDirs) args.push('--add-dir', dir)
  return new Promise((resolve) => {
    let output = ''
    let settled = false
    let timedOut = false
    let escalation = null
    const finish = (value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      clearTimeout(escalation)
      log.end(() => resolve(value))
    }
    const child = spawn('claude', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, WORK_DASH_JOB: '1' } })
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGTERM')
      escalation = setTimeout(() => child.kill('SIGKILL'), killGraceMs)
    }, timeoutMs)
    child.stdout.on('data', (chunk) => {
      output += chunk
      log.write(chunk)
    })
    child.stderr.on('data', () => {})
    child.on('error', (error) => {
      finish({ code: null, result: null, error: error.code === 'ENOENT' ? 'claude not found on PATH' : error.message })
    })
    child.on('close', (code) => {
      const sessionId = parseSessionId(output)
      if (timedOut) return finish({ code: null, result: null, sessionId, error: 'timed out' })
      const result = parseResult(output)
      if (result == null && code !== 0) return finish({ code, result: null, sessionId, error: `claude exited with ${code}` })
      finish({ code, result, sessionId })
    })
  })
}
