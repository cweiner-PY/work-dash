import * as teamJira from '../collect/team-jira.js'
import * as teamGithub from '../collect/team-github.js'
import { changelogCache } from './changelog-cache.js'
import { prCache as defaultPrCache } from './pr-cache.js'
import { inScope } from './history.js'
import {
  velocity, bounceBacks, escapedVsCaught, bugIntake, openEscaped, csmTriage, repeatBugs,
  timeInStatus, backwardMoves, prFlow, workload, soloAreas, withBuckets,
} from './metrics.js'

const CONCURRENCY = 8

async function withHistory(config, issues, { jira, cache, errors }) {
  const queue = [...issues]
  const tracked = []
  const worker = async () => {
    while (queue.length) {
      const issue = queue.shift()
      try {
        let history = await cache.get(issue.key, issue.updated)
        if (!history) {
          history = await jira.fetchChangelog(config, issue.key)
          await cache.put(issue.key, issue.updated, history)
        }
        tracked.push({ ...issue, history })
      } catch (error) {
        errors.push(`history for ${issue.key} could not be read, so it is left out of the trend metrics: ${error.message}`)
      }
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker))
  const order = new Map(issues.map((issue, index) => [issue.key, index]))
  return tracked.sort((left, right) => order.get(left.key) - order.get(right.key))
}

async function attempt(errors, label, fallback, task) {
  try {
    return await task()
  } catch (error) {
    errors.push(`${label}: ${error.message}`)
    return fallback
  }
}

export async function buildTeam(config, { jira = teamJira, github = teamGithub, cache = changelogCache(), prCache = defaultPrCache(), now = Date.now() } = {}) {
  const { team } = config
  const errors = []
  const sprints = withBuckets(await jira.fetchSprints(config), now)
  if (!sprints.length) throw new Error(`No active or closed sprints found on board ${team.boardId}`)
  const windowStart = sprints[0].start

  const prsPending = attempt(errors, 'merged PRs could not be read', { prs: [], errors: [] }, () =>
    github.fetchTeamPrs(config, windowStart, { cache: prCache, now }))

  const current = (await jira.fetchPodIssues(config, windowStart)).filter((issue) => inScope(issue, team))
  const podKeys = new Set(current.map((issue) => issue.key))
  const parentKeys = current.filter((issue) => !team.caughtTypes.includes(issue.issuetype)).map((issue) => issue.key)
  const linkedKeys = [...new Set(current
    .filter((issue) => team.escapedTypes.includes(issue.issuetype))
    .flatMap((issue) => issue.linkedKeys))]

  const [issues, caught, resolutions, prResult] = await Promise.all([
    withHistory(config, current, { jira, cache, errors }),
    attempt(errors, 'bug sub-tasks could not be read', [], () => jira.fetchCaughtBugs(config, parentKeys, windowStart)),
    attempt(errors, 'linked tickets could not be read', new Map(), () => jira.fetchResolutions(config, linkedKeys)),
    prsPending,
  ])
  const complete = issues.length === current.length
  const { prs, errors: prErrors } = prResult
  errors.push(...prErrors)

  const trackedByKey = new Map(issues.map((issue) => [issue.key, issue]))
  const everyIssue = current.map((issue) => trackedByKey.get(issue.key) ?? { ...issue, history: [] })
  const triage = csmTriage(issues, sprints, team, now)
  return {
    generatedAt: now,
    team: team.name,
    notesDir: team.notesDir,
    sprints,
    metrics: {
      velocity: velocity(issues, sprints, team),
      bounceBacks: bounceBacks(caught, sprints),
      escapedVsCaught: escapedVsCaught(issues, caught, sprints, team),
      bugIntake: bugIntake(issues, sprints, team),
      openEscaped: openEscaped(everyIssue, team, now),
      csmTriage: triage.bySprint,
      openCsm: csmTriage(everyIssue, sprints, team, now).open,
      repeatBugs: repeatBugs(issues, resolutions, sprints, team),
      timeInStatus: timeInStatus(issues, sprints, team, config.inFlightStatusOrder),
      backwardMoves: backwardMoves(issues, sprints, config.inFlightStatusOrder),
      prFlow: prFlow(prs, podKeys, team.members, sprints),
      workload: workload(current, team.members),
      soloAreas: soloAreas(issues, prs, team.members, windowStart),
    },
    skills: team.skills,
    github: { repos: team.repos, logins: team.members.map((member) => member.github).filter(Boolean) },
    complete,
    errors,
  }
}
