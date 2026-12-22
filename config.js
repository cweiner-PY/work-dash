import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export class ConfigError extends Error {}

const DEFAULTS = {
  port: 4200,
  // The skill a review launch submits. Read from config, never from the request.
  reviewSkill: 'critical-review',
  // 'terminal' (default) or 'warp' — which app the open action launches in. See
  // terminalApp in actions/open.js.
  terminalApp: 'terminal',
  // 'window' (default) or 'tab'. Tab needs an Accessibility grant per machine, so it is
  // opt-in — see terminalMode in actions/open.js.
  terminalMode: 'window',
  // What the launched Terminal window and tab are called. Placeholders: {key} {title}
  // {slot} {repo} {branch} {skill}; "" leaves Terminal to name its own windows. See
  // renderTitle in actions/open.js.
  terminalTitle: '{key} — {title} · {slot}',
  // Whether a named window shows ONLY that name. False keeps the title a program sets with
  // an escape sequence, which is where Claude Code's busy indicator lives — see the segment
  // notes on launchLines in actions/open.js.
  terminalTitleOnly: true,
  // Required checks that are HUMAN gates rather than CI. These stay FAILURE until a person
  // acts, so they must not be read as "you broke something" — see lanes.js. Set to [] at an
  // organisation that has none.
  humanGateChecks: ['QA Code Review'],
  // macOS notification when an item newly enters the needs-you lane. Set false to silence.
  notifications: true,
  // Resolved by `open -a <editor>`, so any installed application name works.
  editor: 'Cursor',
  jiraProject: 'PY',
  inFlightStatusOrder: [
    'In Progress', 'In Code Review', 'Ready To Test', 'In Testing', 'Ready To Merge',
  ],
  skills: [],
  team: null,
  uiReview: {
    field: 'customfield_10057',
    requiredValue: 'UI Review Required',
    completedField: 'customfield_10864',
    completedValues: ['Design Review', 'QA Testing'],
    fromStatus: 'Ready To Test',
  },
  automations: {
    dbPath: '~/.local/share/automations/automations.db',
    logsDir: '~/.local/share/automations/logs',
    ticketsDir: '~/Work/.auto/tickets',
    plan: {
      repos: { PY: 'PerformYard/PerformYard', LOGAN: 'PerformYard/Logan' },
      smallSteps: 5, portWaitMinutes: 30, planTimeoutMinutes: 30, buildTimeoutMinutes: 90,
    },
    checkouts: {
      'PerformYard/PerformYard': {
        kind: 'worktree', base: '~/Work/PerformYard', dir: '~/Work/.auto/PY',
        lockfile: 'package-lock.json', install: ['npm', 'ci'], rollups: ['Test Status', 'Python Test Status'],
      },
      'PerformYard/Logan': {
        kind: 'clone', dir: '~/Work/.auto/Logan',
        lockfile: 'bun.lock', install: ['bun', 'install', '--frozen-lockfile'], rollups: [],
      },
    },
  },
}

const expandHome = (path) => (path.startsWith('~/') ? join(homedir(), path.slice(2)) : path)

function expandCheckouts(checkouts) {
  return Object.fromEntries(Object.entries(checkouts).map(([repo, checkout]) => [
    repo,
    { ...checkout, dir: expandHome(checkout.dir), ...(checkout.base ? { base: expandHome(checkout.base) } : {}) },
  ]))
}

// A generically-named optional file for anyone who keeps one cross-tool config. This used
// to be REQUIRED, at ~/.claude/coltw.config.json — a path named after one person's
// account, which meant nobody else could run this at all. docsDir now belongs in
// config.json; this remains only as a convenience.
export const SHARED_PATH = join(homedir(), '.claude', 'work-dash.config.json')

export const REQUIRED_LOCAL = {
  jiraSite: 'your Jira site URL, e.g. https://performyard.atlassian.net',
  jiraEmail: 'the email your Jira account uses',
  jiraToken: 'a Jira API token — create one at id.atlassian.com under Security > API tokens',
  myAccountId: 'your Jira accountId (visible in any issue JSON under fields.assignee.accountId)',
  repos: 'a map of "Owner/Repo" -> { docsSubdir, slots: [...] }',
}

function readJson(path, { optional = false, hint = null } = {}) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch (e) {
    if (optional && e.code === 'ENOENT') return null
    if (e.code === 'ENOENT') {
      // The first thing anyone sees on a fresh clone, so it says what to DO, not just
      // which file is absent.
      throw new ConfigError(`Missing config file: ${path}${hint ? `\n  ${hint}` : ''}`)
    }
    throw new ConfigError(`Could not parse ${path}: ${e.message}`)
  }
}

// Local config wins, then the optional shared file. Exported so doctor and the tests can
// ask the same question without loading a whole config.
export function resolveDocsDir(localCfg, sharedCfg) {
  return localCfg?.docsDir ?? sharedCfg?.docsDir ?? null
}

const isNonEmptyString = (value) => typeof value === 'string' && value.trim() !== ''
const isStringArray = (value) => Array.isArray(value) && value.every(isNonEmptyString)

export function validateTeam(team) {
  if (team == null || typeof team !== 'object') return ['team must be an object']
  const problems = []
  if (!isNonEmptyString(team.name)) problems.push('team.name must be the Assigned Team value, e.g. "Street Sharks"')
  if (!Number.isInteger(team.boardId)) problems.push('team.boardId must be the Jira board id (an integer)')
  if (!Number.isInteger(team.sprintCount) || team.sprintCount < 1) problems.push('team.sprintCount must be a positive integer')
  for (const key of ['assignedTeam', 'storyPoints', 'productArea', 'sprint']) {
    if (!isNonEmptyString(team.fields?.[key])) problems.push(`team.fields.${key} must be a Jira field id, e.g. customfield_10055`)
  }
  for (const key of ['escapedTypes', 'caughtTypes', 'repos']) {
    if (!isStringArray(team[key])) problems.push(`team.${key} must be a list of names`)
  }
  for (const key of ['csmType', 'notesDir', 'snapshotFile']) {
    if (!isNonEmptyString(team[key])) problems.push(`team.${key} must be set`)
  }
  if (!Array.isArray(team.members) || team.members.length === 0) problems.push('team.members must list at least one person')
  for (const member of team.members ?? []) {
    if (!isNonEmptyString(member?.name) || !isNonEmptyString(member?.accountId)) {
      problems.push(`team.members: every member needs a name and accountId (${member?.name ?? 'unnamed'})`)
    }
  }
  if (team.partialExclude != null && !Array.isArray(team.partialExclude)) problems.push('team.partialExclude must be a list')
  for (const entry of team.partialExclude ?? []) {
    if (!isNonEmptyString(entry?.accountId) || !isStringArray(entry?.keepIssueTypes)) {
      problems.push(`team.partialExclude: every entry needs an accountId and a keepIssueTypes list (${entry?.name ?? 'unnamed'})`)
    }
  }
  if (!Array.isArray(team.skills)) problems.push('team.skills must be a list')
  for (const skill of team.skills ?? []) {
    if (!isNonEmptyString(skill?.name)) problems.push('team.skills: every skill needs a name')
  }
  return problems
}

export function loadConfig({ local, shared } = {}) {
  const localCfg = local ?? readJson(join(import.meta.dirname, 'config.json'), {
    hint: 'Run: cp config.example.json config.json   — then see SETUP.md',
  })
  // `shared !== undefined` rather than `??`: a caller passing null means "there is no
  // shared file", and must not silently fall through to reading the real one off this
  // machine — which would make tests depend on the developer's home directory.
  const sharedCfg = shared !== undefined ? shared : readJson(SHARED_PATH, { optional: true })

  for (const [key, hint] of Object.entries(REQUIRED_LOCAL)) {
    if (localCfg?.[key] == null) {
      throw new ConfigError(
        `config.json is missing "${key}".\n  It should be ${hint}.\n` +
        `  Copy config.example.json to config.json and fill it in.`
      )
    }
  }
  const docsDir = resolveDocsDir(localCfg, sharedCfg)
  if (docsDir == null) {
    throw new ConfigError(
      'No "docsDir" configured.\n' +
      '  It should be the root of your plans/docs tree, e.g. /Users/you/Work/docs.\n' +
      `  Put it in config.json, or in ${SHARED_PATH}.`
    )
  }

  if (localCfg.team != null) {
    const problems = validateTeam(localCfg.team)
    if (problems.length) {
      throw new ConfigError(`config.json "team" block has problems:\n  ${problems.join('\n  ')}`)
    }
  }

  const automations = { ...DEFAULTS.automations, ...localCfg.automations }
  const cfg = {
    ...DEFAULTS,
    ...localCfg,
    docsDir,
    automations: {
      dbPath: expandHome(automations.dbPath),
      logsDir: expandHome(automations.logsDir),
      ticketsDir: expandHome(automations.ticketsDir),
      plan: { ...DEFAULTS.automations.plan, ...localCfg.automations?.plan },
      review: { ...localCfg.automations?.review },
      checkouts: expandCheckouts(automations.checkouts),
    },
  }

  const getSafeConfig = () => {
    const { jiraToken, toJSON, toSafeJSON, ...rest } = cfg
    if (rest.slack) {
      const { botToken, appToken, ...slack } = rest.slack
      rest.slack = slack
    }
    return rest
  }

  cfg.toJSON = getSafeConfig
  cfg.toSafeJSON = getSafeConfig

  return cfg
}
