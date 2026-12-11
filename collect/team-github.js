import { run as defaultRun } from '../util/run.js'
import { extractKey } from '../util/key.js'

const FIELDS = 'number,title,headRefName,author,createdAt,mergedAt,additions,deletions,reviews'
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10)

export function normalizeTeamPr(node, repo) {
  const author = node.author?.login ?? null
  const reviewTimes = (node.reviews ?? [])
    .filter((review) => review.author?.login && review.author.login !== author && review.submittedAt)
    .map((review) => Date.parse(review.submittedAt))
  return {
    repo,
    number: node.number,
    author,
    key: extractKey(node.headRefName) ?? extractKey(node.title),
    createdAt: Date.parse(node.createdAt),
    mergedAt: node.mergedAt ? Date.parse(node.mergedAt) : null,
    size: (node.additions ?? 0) + (node.deletions ?? 0),
    firstReviewAt: reviewTimes.length ? Math.min(...reviewTimes) : null,
  }
}

const DAY_MS = 24 * 60 * 60 * 1000
const RANGE_DAYS = 21
const CONCURRENCY = 6

export function mergedRanges(windowStart, now) {
  const ranges = []
  const last = Date.parse(isoDay(now))
  for (let from = Date.parse(isoDay(windowStart)); from <= last; from += RANGE_DAYS * DAY_MS) {
    const to = Math.min(from + (RANGE_DAYS - 1) * DAY_MS, last)
    ranges.push(`${isoDay(from)}..${isoDay(to)}`)
  }
  return ranges
}

export async function fetchTeamPrs(config, windowStart, { run = defaultRun, now = Date.now(), cache = null } = {}) {
  const prs = []
  const errors = []
  const logins = (config.team.members ?? []).map((member) => member.github).filter(Boolean)
  const ranges = mergedRanges(windowStart, now)
  const today = isoDay(now)
  const queue = config.team.repos.flatMap((repo) => logins.flatMap((login) => ranges.map((range) => ({ repo, login, range }))))
  const list = ({ repo, login, range }) => run('gh', ['pr', 'list', '--repo', repo, '--state', 'merged',
    '--search', `author:${login} merged:${range}`, '--json', FIELDS, '--limit', '200'])
  const worker = async () => {
    while (queue.length) {
      const job = queue.shift()
      const id = `${job.repo}|${job.login}|${job.range}`
      const finished = job.range.split('..')[1] < today
      const cached = finished && cache ? await cache.get(id) : null
      if (cached) {
        prs.push(...cached)
        continue
      }
      let result = await list(job)
      if (result.code !== 0) result = await list(job)
      if (result.code !== 0) {
        errors.push(`gh pr list failed for ${job.login} in ${job.repo} (${job.range}): ${result.stderr.trim() || `exit ${result.code}`}`)
        continue
      }
      try {
        const found = JSON.parse(result.stdout).map((node) => normalizeTeamPr(node, job.repo))
        prs.push(...found)
        if (finished && cache) await cache.put(id, found)
      } catch {
        errors.push(`could not parse merged PRs for ${job.login} in ${job.repo} (${job.range})`)
      }
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker))
  prs.sort((left, right) => left.mergedAt - right.mergedAt)
  return { prs, errors }
}
