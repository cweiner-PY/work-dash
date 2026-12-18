// test/cli.test.js — the pure parts of the setup commands.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resolveDocsDir, loadConfig, ConfigError, SHARED_PATH } from '../config.js'
import { nodeVersionOk, report, isPlaceholder, teamChecks, automationChecks } from '../cli/doctor.js'
import { missingForWhoami, jiraIdentity, githubIdentity } from '../cli/whoami.js'

const base = {
  jiraSite: 'https://x.atlassian.net', jiraEmail: 'a@b.c', jiraToken: 't',
  myAccountId: 'acc', repos: { 'O/R': { slots: ['/w/A'] } },
}

// --- docsDir resolution -----------------------------------------------------------------

test('docsDir comes from config.json first', () => {
  assert.equal(resolveDocsDir({ docsDir: '/local' }, { docsDir: '/shared' }), '/local')
})

test('docsDir falls back to the optional shared file', () => {
  assert.equal(resolveDocsDir({}, { docsDir: '/shared' }), '/shared')
})

test('docsDir is null when neither has it', () => {
  assert.equal(resolveDocsDir({}, null), null)
  assert.equal(resolveDocsDir(null, null), null)
})

test('the shared file is no longer required — config.json alone is enough', () => {
  // This is the change that made the tool shareable at all: docsDir used to be REQUIRED
  // in ~/.claude/coltw.config.json, a path named after one person's account.
  const cfg = loadConfig({ local: { ...base, docsDir: '/docs' }, shared: null })
  assert.equal(cfg.docsDir, '/docs')
})

test('a missing docsDir names both places it can live', () => {
  assert.throws(() => loadConfig({ local: base, shared: null }), (e) => {
    assert.ok(e instanceof ConfigError)
    assert.match(e.message, /docsDir/)
    assert.match(e.message, /config\.json/)
    assert.match(e.message, /work-dash\.config\.json/)
    return true
  })
})

test('passing shared:null means "no shared file", not "go read the real one"', () => {
  // Otherwise every test here would depend on whatever is in the developer's home
  // directory, and would pass or fail differently on a teammate's machine.
  assert.ok(SHARED_PATH.endsWith('work-dash.config.json'))
  assert.throws(() => loadConfig({ local: base, shared: null }), ConfigError)
})

test('cloudId, which nothing ever read, is gone', () => {
  const cfg = loadConfig({ local: { ...base, docsDir: '/docs' }, shared: null })
  assert.ok(!('cloudId' in cfg))
})

// --- doctor -----------------------------------------------------------------------------

test('nodeVersionOk enforces the ^20.19 || >=22.12 floor that Vite needs', () => {
  for (const v of ['v20.19.0', 'v20.19.4', 'v22.12.0', 'v24.1.0', 'v26.14.0', '20.19.0']) {
    assert.equal(nodeVersionOk(v), true, v)
  }
  for (const v of ['v20.11.0', 'v20.18.9', 'v21.7.0', 'v22.3.1', 'v18.19.0', 'v20.0.0', 'v19.9.9']) {
    assert.equal(nodeVersionOk(v), false, v)
  }
  for (const v of ['', 'banana', undefined, null]) {
    assert.equal(nodeVersionOk(v), false, String(v))
  }
})

test('report marks failures, counts them, and tells you to run it again', () => {
  const r = report([
    { name: 'a', ok: true },
    { name: 'b', ok: false, detail: 'do this' },
    { name: 'c', ok: true },
  ])
  assert.equal(r.failed, 1)
  assert.ok(r.lines[0].startsWith('ok  '))
  assert.ok(r.lines[1].startsWith('FAIL'))
  assert.match(r.lines[1], /do this/)
  assert.match(r.summary, /1 of 3 checks failed/)
})

test('report is clean when everything passes, and says what to do next', () => {
  const r = report([{ name: 'a', ok: true }, { name: 'b', ok: true }])
  assert.equal(r.failed, 0)
  assert.match(r.summary, /all 2 checks passed/)
  assert.ok(!r.lines.some((l) => l.startsWith('FAIL')))
})

test('a note is advice, not a failure: it never touches the exit code', () => {
  // The Terminal-title tip is the first of these. work-dash works without it, so reporting
  // it as FAIL would make `doctor` loop forever for an agent working through SETUP.md.
  const r = report([
    { name: 'a', ok: true },
    { name: 'b', ok: true, warn: true, detail: 'you could also do this' },
  ])
  assert.equal(r.failed, 0)
  assert.match(r.summary, /all 2 checks passed/)
  assert.ok(r.lines[1].startsWith('note'))
  // Four characters wide, like ok/FAIL, so the columns still line up.
  assert.equal(r.lines[0].indexOf('a'), r.lines[1].indexOf('b'))
})

test('report indents a multi-line detail so the FAIL lines stay greppable', () => {
  // Leading FAIL/ok is the whole point: an agent scans line starts.
  const r = report([{ name: 'a', ok: false, detail: 'line one\nline two' }])
  const [first, ...rest] = r.lines[0].split('\n')
  assert.ok(first.startsWith('FAIL'))
  for (const l of rest) assert.ok(!/^(ok|FAIL)/.test(l.trimStart()) || l.startsWith('     '), l)
})

// --- whoami -----------------------------------------------------------------------------

test('missingForWhoami names every missing key at once, not one per run', () => {
  assert.deepEqual(missingForWhoami({}), ['jiraSite', 'jiraEmail', 'jiraToken'])
  assert.deepEqual(missingForWhoami({ jiraSite: 's', jiraToken: 't' }), ['jiraEmail'])
  assert.deepEqual(missingForWhoami({ jiraSite: 's', jiraEmail: 'e', jiraToken: 't' }), [])
  assert.deepEqual(missingForWhoami(null), ['jiraSite', 'jiraEmail', 'jiraToken'])
})

test('jiraIdentity returns the accountId on success', async () => {
  const fetchFn = async (url, opts) => {
    assert.equal(url, 'https://x.atlassian.net/rest/api/3/myself')
    assert.match(opts.headers.Authorization, /^Basic /)
    return { ok: true, status: 200, json: async () => ({ accountId: 'abc123', displayName: 'A B', emailAddress: 'a@b.c' }) }
  }
  const r = await jiraIdentity({ jiraSite: 'https://x.atlassian.net', jiraEmail: 'a@b.c', jiraToken: 't' }, { fetchFn })
  assert.deepEqual(r, { ok: true, accountId: 'abc123', displayName: 'A B', email: 'a@b.c' })
})

test('jiraIdentity strips a trailing slash from the site URL', async () => {
  let seen = null
  const fetchFn = async (url) => { seen = url; return { ok: true, status: 200, json: async () => ({}) } }
  await jiraIdentity({ jiraSite: 'https://x.atlassian.net/', jiraEmail: 'a', jiraToken: 't' }, { fetchFn })
  assert.equal(seen, 'https://x.atlassian.net/rest/api/3/myself')
})

test('a 401 explains the Atlassian-vs-work-email trap rather than just failing', async () => {
  // This is the single most common setup mistake, and "HTTP 401" alone does not hint at it.
  const fetchFn = async () => ({ ok: false, status: 401 })
  const r = await jiraIdentity({ jiraSite: 'https://x', jiraEmail: 'work@co.com', jiraToken: 't' }, { fetchFn })
  assert.equal(r.ok, false)
  assert.match(r.error, /work@co\.com/)
  assert.match(r.error, /ATLASSIAN/i)
})

test('other Jira failures are reported with their status', async () => {
  const r = await jiraIdentity({ jiraSite: 'https://x', jiraEmail: 'a', jiraToken: 't' },
    { fetchFn: async () => ({ ok: false, status: 500 }) })
  assert.equal(r.ok, false)
  assert.match(r.error, /500/)
})

test('githubIdentity reads the login from gh', async () => {
  const r = await githubIdentity({ runFn: async (cmd, args) => {
    assert.equal(cmd, 'gh')
    assert.deepEqual(args, ['api', 'user', '--jq', '.login'])
    return { code: 0, stdout: 'someone\n', stderr: '' }
  } })
  assert.deepEqual(r, { ok: true, login: 'someone' })
})

test('githubIdentity points at gh auth login when gh fails', async () => {
  const r = await githubIdentity({ runFn: async () => ({ code: 1, stdout: '', stderr: 'not logged in' }) })
  assert.equal(r.ok, false)
  assert.match(r.error, /gh auth login/)
})

test('githubIdentity treats an empty login as a failure, not as a username', async () => {
  const r = await githubIdentity({ runFn: async () => ({ code: 0, stdout: '  \n', stderr: '' }) })
  assert.equal(r.ok, false)
})


test('isPlaceholder treats the example config\'s stand-ins as unset', () => {
  // A key holding "RUN: work-dash whoami" is present but useless. Reporting the required
  // keys as ok and letting a later check trip over it wastes a round of the fix loop.
  assert.equal(isPlaceholder('RUN: work-dash whoami'), true)
  assert.equal(isPlaceholder('PASTE_TOKEN_FROM_id.atlassian.com'), true)
  assert.equal(isPlaceholder('/Users/YOU/Work/docs'), true)
  // Real values must not be mistaken for placeholders.
  assert.equal(isPlaceholder('deadbeefdeadbeefdeadbeef'), false)
  assert.equal(isPlaceholder('/Users/cweiner/Work/docs'), false)
  assert.equal(isPlaceholder('cweiner-PY'), false)
  assert.equal(isPlaceholder('you@performyard.com'), false, 'a real-looking email is not a placeholder')
  for (const v of [null, undefined, 42, {}, []]) assert.equal(isPlaceholder(v), false, String(v))
})

test('teamChecks reports an invalid team block with its problem', async () => {
  const results = await teamChecks({ name: 'Street Sharks' }, { isDirFn: async () => true })
  const failed = results.find((result) => !result.ok)
  assert.ok(failed)
  assert.match(failed.detail, /boardId/)
})

test('teamChecks is empty when no team is configured', async () => {
  assert.deepEqual(await teamChecks(undefined, { isDirFn: async () => true }), [])
})

const autoConfig = {
  slack: {},
  automations: {
    dbPath: ':memory:',
    ticketsDir: '/w/.auto/tickets',
    plan: { repos: { PY: 'PerformYard/PerformYard', LOGAN: 'PerformYard/Logan' } },
    checkouts: {
      'PerformYard/PerformYard': { kind: 'worktree', base: '/w/PerformYard', dir: '/w/.auto/PY' },
      'PerformYard/Logan': { kind: 'clone', dir: '/w/.auto/Logan', install: ['bun', 'install', '--frozen-lockfile'] },
    },
  },
}

const goodRun = async (cmd, args) => {
  if (cmd === 'git') {
    const dir = args[1]
    return { code: 0, stdout: dir.endsWith('Logan') ? 'git@github.com:PerformYard/Logan.git\n' : 'git@github.com:PerformYard/PerformYard.git\n', stderr: '' }
  }
  if (cmd === 'launchctl') return { code: 0, stdout: 'state = running\n', stderr: '' }
  if (cmd === 'which') return { code: 0, stdout: `/opt/homebrew/bin/${args[0]}\n`, stderr: '' }
  return { code: 0, stdout: '', stderr: '' }
}

const autoDeps = (overrides = {}) => ({
  runFn: goodRun,
  isDirFn: async () => true,
  agentPath: '/opt/homebrew/bin:/usr/bin:/bin',
  isFileFn: (path) => path.startsWith('/opt/homebrew/bin/'),
  fetchFn: async () => { throw new Error('no network in tests') },
  uid: 501,
  isWritableFn: async () => true,
  ...overrides,
})

const named = (results, pattern) => results.find((result) => pattern.test(result.name))

test('automation checks pass on a healthy setup', async () => {
  const results = await automationChecks(autoConfig, autoDeps())
  assert.deepEqual(results.filter((result) => !result.ok).map((result) => result.name), [])
})

test('missing job checkout fails with the create command', async () => {
  const results = await automationChecks(autoConfig, autoDeps({ isDirFn: async (dir) => !dir.includes('.auto') }))
  const py = named(results, /PerformYard\/PerformYard/)
  assert.equal(py.ok, false)
  assert.match(py.detail, /git -C \/w\/PerformYard worktree add \/w\/\.auto\/PY --detach/)
  const logan = named(results, /PerformYard\/Logan/)
  assert.equal(logan.ok, false)
  assert.match(logan.detail, /git clone https:\/\/github\.com\/PerformYard\/Logan\.git \/w\/\.auto\/Logan/)
})

test('a job checkout of the wrong repo fails', async () => {
  const run = async (cmd, args) => (cmd === 'git' ? { code: 0, stdout: 'git@github.com:Other/Thing.git\n', stderr: '' } : goodRun(cmd, args))
  const results = await automationChecks(autoConfig, autoDeps({ runFn: run }))
  assert.match(named(results, /PerformYard\/Logan/).detail, /origin is git@github.com:Other\/Thing.git/)
})

test('no slack token is a note, not a failure', async () => {
  const results = await automationChecks(autoConfig, autoDeps())
  const slack = named(results, /Slack/)
  assert.equal(slack.ok, true)
  assert.equal(slack.warn, true)
  assert.match(slack.detail, /macOS notifications/)
})

test('a rejected slack token fails with Slack’s error', async () => {
  const fetchFn = async () => ({ json: async () => ({ ok: false, error: 'invalid_auth' }) })
  const config = { ...autoConfig, slack: { botToken: 'xoxb-1', userId: 'U1' } }
  const slack = named(await automationChecks(config, autoDeps({ fetchFn })), /Slack/)
  assert.equal(slack.ok, false)
  assert.match(slack.detail, /invalid_auth/)
})

test('an accepted slack token passes', async () => {
  const fetchFn = async () => ({ json: async () => ({ ok: true, user: 'work-dash' }) })
  const config = { ...autoConfig, slack: { botToken: 'xoxb-1', userId: 'U1' } }
  assert.equal(named(await automationChecks(config, autoDeps({ fetchFn })), /Slack/).ok, true)
})

test('claude missing from the agent PATH fails naming the directory to add', async () => {
  const run = async (cmd, args) => (cmd === 'which' && args[0] === 'claude'
    ? { code: 0, stdout: '/Users/me/.local/bin/claude\n', stderr: '' }
    : goodRun(cmd, args))
  const isFileFn = (path) => path.startsWith('/opt/homebrew/bin/') && !path.endsWith('/claude')
  const results = await automationChecks(autoConfig, autoDeps({ runFn: run, isFileFn }))
  const claude = named(results, /claude/)
  assert.equal(claude.ok, false)
  assert.match(claude.detail, /\/Users\/me\/\.local\/bin/)
  assert.match(claude.detail, /work-dash agent install/)
})

test('an agent that is not loaded is a note with the install command', async () => {
  const run = async (cmd, args) => (cmd === 'launchctl' ? { code: 113, stdout: '', stderr: 'Could not find service' } : goodRun(cmd, args))
  const agent = named(await automationChecks(autoConfig, autoDeps({ runFn: run })), /LaunchAgent/)
  assert.equal(agent.ok, true)
  assert.equal(agent.warn, true)
  assert.match(agent.detail, /work-dash agent install/)
})

test('a database that cannot be opened fails with the path', async () => {
  const config = { ...autoConfig, automations: { ...autoConfig.automations, dbPath: '/dev/null/nope/automations.db' } }
  const db = named(await automationChecks(config, autoDeps()), /database/)
  assert.equal(db.ok, false)
  assert.match(db.detail, /\/dev\/null\/nope/)
})

test('a checkout’s install tool missing from the agent PATH fails', async () => {
  const isFileFn = (path) => path.startsWith('/opt/homebrew/bin/') && !path.endsWith('/bun')
  const run = async (cmd, args) => (cmd === 'which' && args[0] === 'bun'
    ? { code: 0, stdout: '/Users/me/.bun/bin/bun\n', stderr: '' }
    : goodRun(cmd, args))
  const bun = named(await automationChecks(autoConfig, autoDeps({ runFn: run, isFileFn })), /^bun/)
  assert.equal(bun.ok, false)
  assert.match(bun.detail, /\/Users\/me\/\.bun\/bin/)
})

test('a Slack app token that opens a socket passes', async () => {
  const fetchFn = async (url) => ({ json: async () => (url.endsWith('apps.connections.open') ? { ok: true, url: 'wss://x' } : { ok: true, user: 'work-dash' }) })
  const config = { ...autoConfig, slack: { botToken: 'xoxb-1', appToken: 'xapp-1', userId: 'U1' } }
  const app = named(await automationChecks(config, autoDeps({ fetchFn })), /Slack app token/)
  assert.equal(app.ok, true)
})

test('a rejected Slack app token fails with Slack’s error', async () => {
  const fetchFn = async (url) => ({ json: async () => (url.endsWith('apps.connections.open') ? { ok: false, error: 'invalid_auth' } : { ok: true }) })
  const config = { ...autoConfig, slack: { botToken: 'xoxb-1', appToken: 'xapp-bad', userId: 'U1' } }
  const app = named(await automationChecks(config, autoDeps({ fetchFn })), /Slack app token/)
  assert.equal(app.ok, false)
  assert.match(app.detail, /invalid_auth/)
})

test('no Slack app token is a note: buttons will not work', async () => {
  const config = { ...autoConfig, slack: { botToken: 'xoxb-1', userId: 'U1' } }
  const fetchFn = async () => ({ json: async () => ({ ok: true }) })
  const app = named(await automationChecks(config, autoDeps({ fetchFn })), /Slack app token/)
  assert.equal(app.ok, true)
  assert.equal(app.warn, true)
  assert.match(app.detail, /buttons/)
})

const withState = (state) => async (url) => {
  if (url.includes('/api/automations/state')) {
    if (state instanceof Error) throw state
    return { json: async () => state }
  }
  return { json: async () => ({ ok: true, url: 'wss://x', user: 'work-dash' }) }
}
const twoWay = { ...autoConfig, port: 4210, slack: { botToken: 'xoxb-1', appToken: 'xapp-1', userId: 'U1' } }

test('a connected listener passes', async () => {
  const state = named(await automationChecks(twoWay, autoDeps({ fetchFn: withState({ ok: true, listener: { connected: true, reconnects: 2 } }) })), /listener/)
  assert.equal(state.ok, true)
})

test('a disconnected listener fails with its last error', async () => {
  const state = named(await automationChecks(twoWay, autoDeps({ fetchFn: withState({ ok: true, listener: { connected: false, lastError: 'invalid_auth' } }) })), /listener/)
  assert.equal(state.ok, false)
  assert.match(state.detail, /invalid_auth/)
})

test('a server that is not running is a note for the listener', async () => {
  const state = named(await automationChecks(twoWay, autoDeps({ fetchFn: withState(new Error('ECONNREFUSED')) })), /listener/)
  assert.equal(state.ok, true)
  assert.equal(state.warn, true)
  assert.match(state.detail, /not running/)
})

test('a server without a listener is a note', async () => {
  const state = named(await automationChecks(twoWay, autoDeps({ fetchFn: withState({ ok: true, listener: null }) })), /listener/)
  assert.equal(state.warn, true)
})

test('the ticket checkouts folder must be writable', async () => {
  const results = await automationChecks(autoConfig, autoDeps({ isWritableFn: async (dir) => dir !== '/w/.auto/tickets' }))
  const tickets = named(results, /ticket checkouts/)
  assert.equal(tickets.ok, false)
  assert.match(tickets.detail, /\/w\/\.auto\/tickets/)
})

test('a plan repo without a job checkout fails', async () => {
  const config = { ...autoConfig, automations: { ...autoConfig.automations, plan: { repos: { PY: 'PerformYard/PerformYard', HR: 'PerformYard/Hris' } } } }
  const results = await automationChecks(config, autoDeps())
  const missing = named(results, /plan repo PerformYard\/Hris/)
  assert.equal(missing.ok, false)
  assert.match(missing.detail, /automations\.checkouts/)
  assert.equal(named(results, /plan repo PerformYard\/PerformYard/).ok, true)
})
