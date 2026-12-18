// cli/doctor.js — verify every precondition and say what to do about each failure.
//
// This exists so SETUP.md can be executed rather than merely followed: an agent (or a
// person) runs this, fixes what it names, and repeats until it is clean. Every check
// reports what to DO, not just that something is wrong.
import { createServer } from 'node:net'
import { readFileSync } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { constants } from 'node:fs'
import { join, dirname } from 'node:path'
import { run } from '../util/run.js'
import { REQUIRED_LOCAL, SHARED_PATH, resolveDocsDir, ConfigError, loadConfig, validateTeam } from '../config.js'
import { evalPredicate } from '../util/predicate.js'
import { checkoutMode, repoRootFor, worktreeRoot } from '../actions/worktree.js'
import { jiraIdentity, githubIdentity } from './whoami.js'
import { uiBuildStatus, buildUi } from './build-ui.js'
import { existsSync } from 'node:fs'
import { openStore } from '../store/db.js'
import { slackApi } from '../notify/slack.js'
import { LABEL, AGENT_TOOLS, pathEnvFor, readAgentPath, whichTool } from './agent.js'

const ROOT = join(import.meta.dirname, '..')

// Pure: turn checks into output and a verdict. `ok  ` / `FAIL` are fixed-width and
// line-leading so the result greps cleanly.
export function report(checks) {
  const lines = checks.map((c) =>
    `${c.ok ? (c.warn ? 'note' : 'ok  ') : 'FAIL'}  ${c.name}${c.detail ? `\n        ${c.detail.replaceAll('\n', '\n        ')}` : ''}`)
  const failed = checks.filter((c) => !c.ok).length
  return {
    lines,
    failed,
    summary: failed
      ? `${failed} of ${checks.length} checks failed — fix the FAIL lines above and run again.`
      : `all ${checks.length} checks passed — run \`work-dash\` and open the port it prints.`,
  }
}

// Pure: 20.11 is the floor because the code uses import.meta.dirname.
export function nodeVersionOk(version) {
  const [maj, min] = String(version).replace(/^v/, '').split('.').map(Number)
  if (!Number.isFinite(maj) || !Number.isFinite(min)) return false
  return (maj === 20 && min >= 19) || (maj === 22 && min >= 12) || maj > 22
}

// config.example.json ships placeholders rather than blanks, so a key can be present and
// still unset in practice. Treating those as missing keeps the first check honest instead
// of deferring the discovery to whichever later check happens to trip over it.
export function isPlaceholder(value) {
  return typeof value === 'string' && /^RUN:|^PASTE_|\/Users\/YOU\//.test(value)
}

const check = (name, ok, detail = null) => ({ name, ok, detail })

async function isDir(p) {
  try { return (await stat(p)).isDirectory() } catch { return false }
}

// Whoever holds the port: work-dash serves its own config on this route, so a response
// carrying a repos map identifies it. Any error at all means "not work-dash".
async function isWorkDash(port, { fetchFn = fetch } = {}) {
  try {
    const res = await fetchFn(`http://127.0.0.1:${port}/api/config`)
    if (!res.ok) return false
    const body = await res.json()
    return Boolean(body && typeof body === 'object' && body.repos)
  } catch { return false }
}

function portFree(port) {
  return new Promise((resolve) => {
    const s = createServer()
    s.once('error', () => resolve(false))
    s.once('listening', () => s.close(() => resolve(true)))
    s.listen(port, '127.0.0.1')
  })
}

export async function teamChecks(team, { isDirFn = isDir } = {}) {
  if (team == null) return []
  const problems = validateTeam(team)
  if (problems.length) return [check('team block is valid', false, problems.join('\n'))]
  const notes = await isDirFn(team.notesDir)
  const snapshotDir = dirname(team.snapshotFile)
  const snapshotReady = await isDirFn(snapshotDir) || await isDirFn(dirname(snapshotDir))
  return [
    check('team block is valid', true),
    check(`team notesDir ${team.notesDir}`, notes, notes ? null : 'not a directory — create it or fix team.notesDir'),
    check(`team snapshot folder ${snapshotDir}`, snapshotReady,
      snapshotReady ? null : 'neither the folder nor its parent exists — create it or fix team.snapshotFile'),
  ]
}

const JOB_TOOLS = ['claude', 'gh', 'git']

function createCommand(repo, checkout) {
  return checkout.kind === 'worktree'
    ? `git -C ${checkout.base} worktree add ${checkout.dir} --detach`
    : `git clone https://github.com/${repo}.git ${checkout.dir}`
}

async function jobCheckoutCheck(repo, checkout, { runFn, isDirFn }) {
  const name = `job checkout ${repo} ${checkout.dir}`
  if (!await isDirFn(checkout.dir)) {
    return check(name, false, `does not exist — branch sync creates it on its first conflict, or create it now:\n  ${createCommand(repo, checkout)}`)
  }
  const remote = await runFn('git', ['-C', checkout.dir, 'remote', 'get-url', 'origin'])
  const url = remote.stdout.trim()
  const matches = remote.code === 0 && url.toLowerCase().includes(repo.toLowerCase())
  return check(name, matches,
    remote.code !== 0 ? `not a git repo (${remote.stderr.trim() || `exit ${remote.code}`})`
      : matches ? null : `origin is ${url}, expected a clone of ${repo}`)
}

async function isWritable(dir) {
  let target = dir
  while (!existsSync(target)) target = dirname(target)
  try {
    await access(target, constants.W_OK)
    return true
  } catch {
    return false
  }
}

async function planChecks(automations, { isWritableFn }) {
  const out = []
  const ticketsDir = automations.ticketsDir
  if (ticketsDir) {
    const writable = await isWritableFn(ticketsDir)
    out.push(check(`ticket checkouts ${ticketsDir}`, writable, writable ? null : `${ticketsDir} is not writable — fix the folder's permissions, or set automations.ticketsDir in config.json`))
  }
  for (const repo of new Set(Object.values(automations.plan?.repos ?? {}))) {
    const has = Boolean(automations.checkouts?.[repo])
    out.push(check(`plan repo ${repo}`, has, has ? null : `no job checkout configured — add ${repo} to automations.checkouts in config.json`))
  }
  return out
}

function databaseCheck(dbPath) {
  try {
    const store = openStore(dbPath)
    try {
      store.db.exec('BEGIN IMMEDIATE')
      store.db.exec('ROLLBACK')
    } finally {
      store.close()
    }
    return check(`automations database ${dbPath}`, true)
  } catch (error) {
    return check(`automations database ${dbPath}`, false, `${error.message}\nFix the folder's permissions, or set automations.dbPath in config.json`)
  }
}

async function slackCheck(slack, { fetchFn }) {
  if (!slack?.botToken) {
    return { name: 'Slack bot token', ok: true, warn: true,
      detail: 'no slack.botToken in config.json — job reports fall back to macOS notifications. See SETUP.md to create the Slack app.' }
  }
  try {
    const json = await slackApi('auth.test', {}, { token: slack.botToken, fetch: fetchFn })
    return check('Slack bot token', true, json.user ? `signed in as ${json.user}` : null)
  } catch (error) {
    return check('Slack bot token', false, `auth.test said ${error.message} — reinstall the Slack app and copy its Bot User OAuth Token`)
  }
}

async function slackAppCheck(slack, { fetchFn }) {
  if (!slack?.botToken) return null
  if (!slack.appToken) {
    return { name: 'Slack app token', ok: true, warn: true,
      detail: 'no slack.appToken in config.json — messages send, but buttons in them do nothing. See SETUP.md (App-Level Token).' }
  }
  try {
    await slackApi('apps.connections.open', {}, { token: slack.appToken, fetch: fetchFn })
    return check('Slack app token', true, 'can open the button-click socket')
  } catch (error) {
    return check('Slack app token', false, `apps.connections.open said ${error.message} — regenerate the App-Level Token with connections:write`)
  }
}

async function listenerCheck(config, { fetchFn }) {
  if (!config.slack?.appToken) return null
  let body
  try {
    const response = await fetchFn(`http://127.0.0.1:${config.port}/api/automations/state`)
    body = await response.json()
  } catch {
    return { name: 'Slack button listener', ok: true, warn: true, detail: 'work-dash is not running, so its listener could not be checked.' }
  }
  const listener = body?.listener
  if (!listener) {
    return { name: 'Slack button listener', ok: true, warn: true, detail: 'the running server has no listener — restart it after setting slack.appToken.' }
  }
  if (listener.connected) return check('Slack button listener', true, `connected (${listener.reconnects ?? 0} reconnects)`)
  return check('Slack button listener', false, `not connected${listener.lastError ? `: ${listener.lastError}` : ''} — check server.log`)
}

async function agentCheck({ runFn, uid }) {
  const printed = await runFn('launchctl', ['print', `gui/${uid}/${LABEL}`])
  if (printed.code === 0) return check('LaunchAgent loaded', true)
  return { name: 'LaunchAgent loaded', ok: true, warn: true,
    detail: 'not installed — scheduled jobs run only while work-dash happens to be running.\nRun: work-dash agent install' }
}

async function toolChecks({ runFn, agentPath, isFileFn, tools }) {
  let path = agentPath
  if (!path) {
    const found = []
    for (const tool of AGENT_TOOLS) {
      const toolPath = await whichTool(tool, { run: runFn })
      if (toolPath) found.push(toolPath)
    }
    path = pathEnvFor(found)
  }
  const dirs = path.split(':').filter(Boolean)
  const out = []
  for (const tool of tools) {
    const ok = dirs.some((dir) => isFileFn(join(dir, tool)))
    if (ok) { out.push(check(`${tool} on the agent's PATH`, true)); continue }
    const shellPath = await whichTool(tool, { run: runFn })
    out.push(check(`${tool} on the agent's PATH`, false, shellPath
      ? `not in ${path}\nAdd ${dirname(shellPath)}: run work-dash agent install again from this shell`
      : `${tool} is not installed or not on this shell's PATH either — install it, then run work-dash agent install`))
  }
  return out
}

export async function automationChecks(config, {
  runFn = run, isDirFn = isDir, isFileFn = existsSync, fetchFn = fetch, agentPath = readAgentPath(), uid = process.getuid(), isWritableFn = isWritable,
} = {}) {
  const out = [await agentCheck({ runFn, uid }), databaseCheck(config.automations.dbPath), await slackCheck(config.slack, { fetchFn })]
  const appCheck = await slackAppCheck(config.slack, { fetchFn })
  if (appCheck) out.push(appCheck)
  const listener = await listenerCheck(config, { fetchFn })
  if (listener) out.push(listener)
  for (const [repo, checkout] of Object.entries(config.automations.checkouts ?? {})) {
    out.push(await jobCheckoutCheck(repo, checkout, { runFn, isDirFn }))
  }
  out.push(...await planChecks(config.automations, { isWritableFn }))
  const installTools = Object.values(config.automations.checkouts ?? {}).map((checkout) => checkout.install?.[0]).filter(Boolean)
  const tools = [...new Set([...JOB_TOOLS, ...installTools])]
  out.push(...await toolChecks({ runFn, agentPath, isFileFn, tools }))
  return out
}

export async function checks({ runFn = run } = {}) {
  const out = []

  out.push(check('node ^20.19 or >= 22.12', nodeVersionOk(process.version), `found ${process.version}`))

  try {
    const { stale } = await uiBuildStatus()
    if (stale) await buildUi()
    out.push(check('UI builds', true, stale ? 'rebuilt dist/ just now' : null))
  } catch (e) {
    out.push(check('UI builds', false, `${e.message}\nRun: npm install, then npm run build to see the full error`))
  }

  // --- config.json --------------------------------------------------------------------
  let raw = null
  try {
    raw = JSON.parse(readFileSync(join(ROOT, 'config.json'), 'utf8'))
    out.push(check('config.json parses', true))
  } catch (e) {
    out.push(check('config.json parses', false,
      `${e.message}\nRun: cp config.example.json config.json   (it is gitignored; never commit it)`))
    return out   // nothing below can be judged without it
  }

  const missing = Object.keys(REQUIRED_LOCAL).filter((k) => raw[k] == null || isPlaceholder(raw[k]))
  out.push(check('config.json has the required keys', missing.length === 0,
    missing.length
      ? `missing or still a placeholder: ${missing.join(', ')}\n` +
        missing.map((k) => `  ${k} — ${REQUIRED_LOCAL[k]}`).join('\n') +
        `\nmyAccountId and githubLogin: run \`work-dash whoami\``
      : null))

  // --- docsDir ------------------------------------------------------------------------
  let shared = null
  try { shared = JSON.parse(readFileSync(SHARED_PATH, 'utf8')) } catch { /* optional */ }
  const docsDir = resolveDocsDir(raw, shared)
  if (!docsDir) {
    out.push(check('docsDir configured', false,
      `Set "docsDir" in config.json to the root of your plans tree, or put it in ${SHARED_PATH}`))
  } else if (isPlaceholder(docsDir)) {
    out.push(check('docsDir configured', false,
      `still the placeholder from config.example.json (${docsDir}) — set it to your plans tree`))
  } else {
    out.push(check('docsDir exists', await isDir(docsDir),
      await isDir(docsDir) ? docsDir : `${docsDir} is not a directory — create it, or point docsDir elsewhere`))
  }

  // --- checkouts ----------------------------------------------------------------------
  // What "correctly configured" means differs by mode, so the checks do too: slots mode
  // needs every listed directory to be a clone; worktree mode needs ONE clone per repo to
  // create worktrees from, and a writable cache root.
  const mode = checkoutMode(raw)
  out.push(check(`checkout mode: ${mode}`, mode === 'slots' || mode === 'worktrees',
    raw.checkoutMode && mode !== raw.checkoutMode
      ? `"${raw.checkoutMode}" is not a mode — falling back to slots. Use "slots" or "worktrees".`
      : null))

  if (mode === 'worktrees') {
    const root = worktreeRoot(raw)
    out.push(check(`worktree root ${root}`, true,
      await isDir(root) ? null : 'does not exist yet — it is created on the first launch'))
    for (const repo of Object.keys(raw.repos ?? {})) {
      const clone = repoRootFor(raw, repo)
      if (!clone) {
        out.push(check(`${repo}: clone to create worktrees from`, false,
          `set repos["${repo}"].root (or one slots entry) to a local clone of ${repo}`))
        continue
      }
      const r = await runFn('git', ['-C', clone, 'remote', 'get-url', 'origin'])
      const url = r.stdout.trim()
      const matches = r.code === 0 && url.toLowerCase().includes(repo.toLowerCase())
      out.push(check(`${repo}: worktree source ${clone}`, matches,
        r.code !== 0 ? `not a git repo (${r.stderr.trim() || `exit ${r.code}`})`
                     : matches ? null : `origin is ${url}, expected a clone of ${repo}`))
    }
  }

  // --- checkout slots -----------------------------------------------------------------
  // A slot pointing somewhere that is not a clone of the repo it is listed under is the
  // failure that would let an action run git in the wrong place, so the remote is checked
  // too, not merely that the directory exists.
  for (const [repo, cfg] of Object.entries(raw.repos ?? {})) {
    const slots = cfg?.slots ?? []
    if (!slots.length) {
      // Only a problem in slots mode; worktree mode needs no pre-cloned pool.
      if (mode === 'slots') {
        out.push(check(`${repo}: slots configured`, false, 'no slots listed — add at least one checkout path'))
      }
      continue
    }
    for (const dir of slots) {
      if (!await isDir(dir)) {
        out.push(check(`slot ${dir}`, false, `not a directory — clone ${repo} there, or remove it from config.json`))
        continue
      }
      const r = await runFn('git', ['remote', 'get-url', 'origin'], { cwd: dir })
      const url = r.stdout.trim()
      const matches = r.code === 0 && url.toLowerCase().includes(repo.toLowerCase())
      out.push(check(`slot ${dir}`, matches,
        r.code !== 0 ? `not a git repo (${r.stderr.trim() || `exit ${r.code}`})`
                     : matches ? null : `origin is ${url}, expected a clone of ${repo}`))
    }
  }

  // --- gh -----------------------------------------------------------------------------
  const auth = await runFn('gh', ['auth', 'status'])
  out.push(check('gh is authenticated', auth.code === 0,
    auth.code === 0 ? null : `${(auth.stderr || auth.stdout).trim().slice(0, 200)}\nRun: gh auth login`))

  const gh = auth.code === 0 ? await githubIdentity({ runFn }) : { ok: false, error: 'skipped, gh not authenticated' }
  out.push(check('githubLogin matches the authenticated gh user', gh.ok && gh.login === raw.githubLogin,
    !gh.ok ? gh.error
      : gh.login === raw.githubLogin ? null
      : `gh says ${gh.login}, config.json says ${raw.githubLogin ?? '(unset)'}`))

  // --- jira ---------------------------------------------------------------------------
  if (!raw.jiraSite || !raw.jiraEmail || !raw.jiraToken) {
    out.push(check('Jira credentials accepted', false, 'jiraSite, jiraEmail and jiraToken must all be set'))
  } else {
    const jira = await jiraIdentity(raw)
    out.push(check('Jira credentials accepted', jira.ok, jira.ok ? `${jira.displayName}` : jira.error))
    // A wrong accountId is the quietest failure of all: Jira answers 200 with an empty
    // issue list, which looks exactly like "you have no assigned work".
    if (jira.ok) {
      out.push(check('myAccountId matches the authenticated Jira user', jira.accountId === raw.myAccountId,
        jira.accountId === raw.myAccountId ? null
          : `Jira says ${jira.accountId}, config.json says ${raw.myAccountId ?? '(unset)'}\n` +
            `A wrong accountId returns HTTP 200 with zero issues — it looks like an empty board, not an error.`))
    }
  }

  // --- skill rules --------------------------------------------------------------------
  // An unparseable rule only warns at runtime, so its skill silently never appears.
  const ctx = { key: 'X-1', repo: 'O/R', slot: null, branch: null, plans: [], jira: null, pr: null }
  const badRules = []
  for (const rule of raw.skills ?? []) {
    try { evalPredicate(rule.when, ctx) } catch (e) { badRules.push(`${rule.name}: ${e.message}`) }
  }
  out.push(check('every skill "when" rule parses', badRules.length === 0, badRules.join('\n') || null))
  out.push(...await teamChecks(raw.team))

  // --- macOS helpers ------------------------------------------------------------------
  const osa = await runFn('osascript', ['-e', 'return 1'])
  out.push(check('osascript available (open, run, notifications)', osa.code === 0,
    osa.code === 0 ? null : 'these actions are macOS-only'))

  const editor = raw.editor ?? 'Cursor'
  const app = await runFn('osascript', ['-e', `id of app "${editor}"`])
  out.push(check(`editor "${editor}" is installed`, app.code === 0,
    app.code === 0 ? null : `macOS cannot resolve "${editor}" — set "editor" in config.json to an installed app`))

  // A NOTE, never a failure: work-dash names its own windows without this, and what it
  // covers is a preference in the user's Terminal rather than a precondition of the tool.
  // Only asked on a machine that has osascript, and only when naming is actually turned on.
  //
  // ShowComponentsWhenTabHasCustomTitle is scoped to tabs that HAVE a custom title, which is
  // exactly work-dash's own — every other Terminal window keeps the title it has today.
  if (osa.code === 0 && (raw.terminalTitle ?? '{key}') !== '') {
    const pref = await runFn('defaults',
      ['read', 'com.apple.Terminal', 'ShowComponentsWhenTabHasCustomTitle'])
    const suppressed = pref.code === 0 && /^\s*(0|false|NO)\s*$/i.test(pref.stdout)
    out.push({
      name: 'Terminal shows only the title work-dash sets',
      ok: true,
      warn: !suppressed,
      detail: suppressed ? null : [
        'Terminal still appends the running process ("claude \u25c2 -zsh") to the title.',
        'Everything else is already suppressed per-window. To drop this last part too —',
        'it applies only to tabs with a custom title, so only work-dash\u2019s windows change:',
        '  defaults write com.apple.Terminal ShowComponentsWhenTabHasCustomTitle -bool false',
        'Then quit and reopen Terminal.',
      ].join('\n'),
    })
  }

  // --- port ---------------------------------------------------------------------------
  // "Already running" is a HEALTHY state, and must not be reported as a failure — an agent
  // working through SETUP.md would otherwise loop on it forever. So an occupied port is
  // probed to find out who has it, rather than assumed to be a problem.
  const port = raw.port ?? 4200
  if (await portFree(port)) {
    out.push(check(`port ${port} is free`, true))
  } else {
    const mine = await isWorkDash(port)
    out.push(check(`port ${port}`, mine,
      mine ? 'work-dash is already running here'
           : 'occupied by something that is not work-dash — stop it, or change "port" in config.json'))
  }

  // Last: prove the real loader agrees with all of the above.
  let loaded = null
  try {
    loaded = loadConfig()
    out.push(check('loadConfig() succeeds', true))
  } catch (e) {
    out.push(check('loadConfig() succeeds', false, e instanceof ConfigError ? e.message : String(e)))
  }
  if (loaded) out.push(...await automationChecks(loaded, { runFn }))

  return out
}

export async function main() {
  const result = report(await checks())
  for (const line of result.lines) console.log(line)
  console.log(`\n${result.summary}`)
  if (result.failed) process.exitCode = 1
}
