import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { BUILD_ALLOWED_TOOLS, JOB_ALLOWED_TOOLS, PLAN_ALLOWED_TOOLS, parseResult, parseSessionId, spawnSkill } from '../jobs/claude.js'

const resultLine = (text) => JSON.stringify({ type: 'result', subtype: 'success', result: text })
const assistantLine = (text) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } })

function fakeSpawn({ output = '', exitCode = 0, error = null, hang = false } = {}) {
  const spawned = []
  const spawn = (cmd, args, options) => {
    const child = new EventEmitter()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.killed = false
    child.kill = (signal) => {
      child.killed = signal ?? 'SIGTERM'
      setImmediate(() => child.emit('close', null, child.killed))
      return true
    }
    spawned.push({ cmd, args, options, child })
    setImmediate(() => {
      if (error) {
        child.emit('error', error)
        return
      }
      child.stdout.end(output)
      child.stderr.end()
      if (!hang) setImmediate(() => child.emit('close', exitCode, null))
    })
    return child
  }
  return { spawn, spawned }
}

function withLog(callback) {
  const dir = mkdtempSync(join(tmpdir(), 'job-claude-'))
  return Promise.resolve(callback(join(dir, '42', '7701.jsonl'))).finally(() => rmSync(dir, { recursive: true, force: true }))
}

test('parseResult reads the last WD_RESULT line', () => {
  const stream = [
    assistantLine('WD_RESULT {"outcome":"needs_you","reason":"draft"}'),
    resultLine('Merged.\nWD_RESULT {"outcome":"needs_you","reason":"early"}\nWD_RESULT {"outcome":"conflict_resolved","files":[]}'),
  ].join('\n')
  assert.deepEqual(parseResult(stream), { outcome: 'conflict_resolved', files: [] })
})

test('garbled or missing WD_RESULT is null', () => {
  assert.equal(parseResult(resultLine('WD_RESULT {"outcome":')), null)
  assert.equal(parseResult(resultLine('All done, no result line.')), null)
  assert.equal(parseResult(assistantLine('WD_RESULT {"outcome":"conflict_resolved"}')), null)
  assert.equal(parseResult('not json at all\n'), null)
  assert.equal(parseResult(''), null)
})

test('the spawned args pin dontAsk and allow no git push', () => withLog(async (logPath) => {
  const fake = fakeSpawn({ output: resultLine('WD_RESULT {"outcome":"conflict_resolved","files":[]}') })
  await spawnSkill({ cwd: '/auto/PY', prompt: '/resolve-conflicts origin/master --unattended', timeoutMs: 1000, logPath }, { spawn: fake.spawn })
  const { cmd, args, options } = fake.spawned[0]
  assert.equal(cmd, 'claude')
  assert.deepEqual(args.slice(0, 2), ['-p', '/resolve-conflicts origin/master --unattended'])
  assert.deepEqual(args.slice(args.indexOf('--permission-mode'), args.indexOf('--permission-mode') + 2), ['--permission-mode', 'dontAsk'])
  assert.ok(args.includes('stream-json') && args.includes('--verbose'))
  const tools = args[args.indexOf('--allowedTools') + 1]
  assert.equal(tools, JOB_ALLOWED_TOOLS.join(','))
  assert.ok(!/push/.test(tools))
  assert.equal(options.cwd, '/auto/PY')
}))

test('returns the parsed result and tees the stream to the log', () => withLog(async (logPath) => {
  const output = `${resultLine('WD_RESULT {"outcome":"needs_you","reason":"migration prefix collision"}')}\n`
  const fake = fakeSpawn({ output })
  const spawned = await spawnSkill({ cwd: '/auto/PY', prompt: 'x', timeoutMs: 1000, logPath }, { spawn: fake.spawn })
  assert.deepEqual(spawned, { code: 0, result: { outcome: 'needs_you', reason: 'migration prefix collision' }, sessionId: null })
  assert.equal(readFileSync(logPath, 'utf8'), output)
}))

test('ENOENT reports claude not found on PATH', () => withLog(async (logPath) => {
  const error = Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' })
  const fake = fakeSpawn({ error })
  const spawned = await spawnSkill({ cwd: '/auto/PY', prompt: 'x', timeoutMs: 1000, logPath }, { spawn: fake.spawn })
  assert.deepEqual(spawned, { code: null, result: null, error: 'claude not found on PATH' })
}))

test('timeout kills the child', () => withLog(async (logPath) => {
  const fake = fakeSpawn({ output: assistantLine('working'), hang: true })
  const spawned = await spawnSkill({ cwd: '/auto/PY', prompt: 'x', timeoutMs: 20, logPath }, { spawn: fake.spawn })
  assert.equal(fake.spawned[0].child.killed, 'SIGTERM')
  assert.deepEqual(spawned, { code: null, result: null, sessionId: null, error: 'timed out' })
}))

test('a non-zero exit with no result reports the exit', () => withLog(async (logPath) => {
  const fake = fakeSpawn({ output: '', exitCode: 1 })
  const spawned = await spawnSkill({ cwd: '/auto/PY', prompt: 'x', timeoutMs: 1000, logPath }, { spawn: fake.spawn })
  assert.deepEqual(spawned, { code: 1, result: null, sessionId: null, error: 'claude exited with 1' })
}))

test('a child that ignores SIGTERM is killed with SIGKILL', () => withLog(async (logPath) => {
  const fake = fakeSpawn({ hang: true })
  const signals = []
  const stubborn = (cmd, args, options) => {
    const child = fake.spawn(cmd, args, options)
    child.kill = (signal) => {
      signals.push(signal)
      if (signal === 'SIGKILL') setImmediate(() => child.emit('close', null, signal))
      return true
    }
    return child
  }
  const spawned = await spawnSkill({ cwd: '/auto/PY', prompt: 'x', timeoutMs: 10, killGraceMs: 10, logPath }, { spawn: stubborn })
  assert.deepEqual(signals, ['SIGTERM', 'SIGKILL'])
  assert.equal(spawned.error, 'timed out')
}))

test('the job session is marked so hooks can tell it apart', () => withLog(async (logPath) => {
  const fake = fakeSpawn()
  await spawnSkill({ cwd: '/auto/PY', prompt: 'x', timeoutMs: 1000, logPath }, { spawn: fake.spawn })
  assert.equal(fake.spawned[0].options.env.WORK_DASH_JOB, '1')
  assert.equal(fake.spawned[0].options.env.PATH, process.env.PATH)
}))

const initLine = (sessionId) => JSON.stringify({ type: 'system', subtype: 'init', session_id: sessionId })

test('parseSessionId reads the init message', () => {
  assert.equal(parseSessionId([initLine('abc'), resultLine('WD_RESULT {}')].join('\n')), 'abc')
  assert.equal(parseSessionId(resultLine('WD_RESULT {}')), null)
  assert.equal(parseSessionId('not json\n'), null)
})

test('spawnSkill passes --resume and returns the session id', () => withLog(async (logPath) => {
  const fake = fakeSpawn({ output: [initLine('abc'), resultLine('WD_RESULT {"ok":true}')].join('\n') })
  const spawned = await spawnSkill({ cwd: '/auto/tickets/PY-1', prompt: 'fix finding 1', resume: 'abc', timeoutMs: 1000, logPath }, { spawn: fake.spawn })
  const { args } = fake.spawned[0]
  assert.deepEqual(args.slice(args.indexOf('--resume'), args.indexOf('--resume') + 2), ['--resume', 'abc'])
  assert.equal(spawned.sessionId, 'abc')
  assert.deepEqual(spawned.result, { ok: true })
}))

test('without resume no --resume flag is passed', () => withLog(async (logPath) => {
  const fake = fakeSpawn({ output: resultLine('WD_RESULT {}') })
  await spawnSkill({ cwd: '/auto/PY', prompt: 'x', timeoutMs: 1000, logPath }, { spawn: fake.spawn })
  assert.ok(!fake.spawned[0].args.includes('--resume'))
}))

test('a run that fails still reports its session id', () => withLog(async (logPath) => {
  const fake = fakeSpawn({ output: initLine('abc'), exitCode: 1 })
  const spawned = await spawnSkill({ cwd: '/auto/PY', prompt: 'x', timeoutMs: 1000, logPath }, { spawn: fake.spawn })
  assert.equal(spawned.sessionId, 'abc')
  assert.equal(spawned.error, 'claude exited with 1')
}))

test('plan tools can run skills and read Jira but never write it or push', () => {
  assert.ok(PLAN_ALLOWED_TOOLS.includes('Skill'))
  assert.ok(PLAN_ALLOWED_TOOLS.includes('mcp__plugin_atlassian_atlassian__getJiraIssue'))
  assert.ok(!PLAN_ALLOWED_TOOLS.some((tool) => /push/.test(tool)))
  assert.ok(!PLAN_ALLOWED_TOOLS.some((tool) => /gh api/.test(tool)))
})

test('build tools can push and open PRs but never write Jira', () => {
  assert.ok(BUILD_ALLOWED_TOOLS.includes('Bash(git push:*)'))
  assert.ok(BUILD_ALLOWED_TOOLS.includes('Bash(gh pr create:*)'))
  assert.ok(!BUILD_ALLOWED_TOOLS.some((tool) => /gh pr ready|transitionJiraIssue|editJiraIssue|addCommentToJiraIssue|addOrEditJiraIssueComment|createJiraIssue/.test(tool)))
  for (const tool of PLAN_ALLOWED_TOOLS) assert.ok(BUILD_ALLOWED_TOOLS.includes(tool))
})

test('addDirs pass one --add-dir per directory', () => withLog(async (logPath) => {
  const fake = fakeSpawn({ output: resultLine('WD_RESULT {}') })
  await spawnSkill({ cwd: '/auto/tickets/PY-1', prompt: 'x', addDirs: ['/docs', '/other'], timeoutMs: 1000, logPath }, { spawn: fake.spawn })
  const { args } = fake.spawned[0]
  assert.deepEqual(args.filter((arg, index) => args[index - 1] === '--add-dir'), ['/docs', '/other'])
}))
