import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fetchTeamPrs } from '../collect/team-github.js'

const config = {
  team: {
    repos: ['PerformYard/PerformYard'],
    members: [{ name: 'James Nguyen', accountId: 'acct-james', github: 'jnguyencd' }, { name: 'No Login', accountId: 'acct-none' }],
  },
}

test('fetchTeamPrs maps key, size and first review by someone other than the author', async () => {
  const calls = []
  const run = async (cmd, args) => {
    calls.push(args)
    return { code: 0, stderr: '', stdout: JSON.stringify([{
      number: 12, title: 'Fix SCIM matching', headRefName: 'PY-123-fix-scim', author: { login: 'jnguyencd' },
      createdAt: '2026-11-02T10:00:00Z', mergedAt: '2026-11-04T10:00:00Z', additions: 30, deletions: 10,
      reviews: [
        { author: { login: 'jnguyencd' }, submittedAt: '2026-11-02T11:00:00Z' },
        { author: { login: 'aroffe-py' }, submittedAt: '2026-11-02T15:00:00Z' },
      ],
    }]) }
  }
  const { prs, errors } = await fetchTeamPrs(config, Date.parse('2026-11-01T00:00:00Z'), { run, now: Date.parse('2026-11-10T00:00:00Z') })
  assert.equal(calls.length, 1)
  assert.ok(calls[0].includes('author:jnguyencd merged:2026-11-01..2026-11-10'))
  assert.deepEqual(errors, [])
  assert.deepEqual(prs[0], {
    repo: 'PerformYard/PerformYard', number: 12, author: 'jnguyencd', key: 'PY-123',
    createdAt: Date.parse('2026-11-02T10:00:00Z'), mergedAt: Date.parse('2026-11-04T10:00:00Z'),
    size: 40, firstReviewAt: Date.parse('2026-11-02T15:00:00Z'),
  })
})

test('fetchTeamPrs reports a gh call that fails twice as an error', async () => {
  const run = async () => ({ code: 1, stderr: 'rate limited', stdout: '' })
  const { prs, errors } = await fetchTeamPrs(config, Date.parse('2026-11-01T00:00:00Z'), { run, now: Date.parse('2026-11-10T00:00:00Z') })
  assert.deepEqual(prs, [])
  assert.match(errors[0], /rate limited/)
})

test('fetchTeamPrs splits the window into 21-day ranges', async () => {
  const calls = []
  const run = async (cmd, args) => { calls.push(args.join(' ')); return { code: 0, stderr: '', stdout: '[]' } }
  await fetchTeamPrs(config, Date.parse('2026-10-01T00:00:00Z'), { run, now: Date.parse('2026-11-10T00:00:00Z') })
  assert.equal(calls.length, 2)
  assert.match(calls[0], /merged:2026-10-01\.\.2026-10-21/)
  assert.match(calls[1], /merged:2026-10-22\.\.2026-11-10/)
})

test('fetchTeamPrs retries a failed gh call once', async () => {
  const calls = []
  const run = async (cmd, args) => {
    calls.push(args)
    if (calls.length === 1) return { code: 1, stderr: 'HTTP 502: 502 Bad Gateway', stdout: '' }
    return { code: 0, stderr: '', stdout: '[]' }
  }
  const { errors } = await fetchTeamPrs(config, Date.parse('2026-11-01T00:00:00Z'), { run, now: Date.parse('2026-11-10T00:00:00Z') })
  assert.equal(calls.length, 2)
  assert.deepEqual(errors, [])
})

function memoryCache() {
  const store = new Map()
  return { store, get: async (id) => store.get(id) ?? null, put: async (id, prs) => { store.set(id, prs) } }
}

test('fetchTeamPrs reads finished ranges from the cache and always refetches the current one', async () => {
  const calls = []
  const run = async (cmd, args) => { calls.push(args.join(' ')); return { code: 0, stderr: '', stdout: '[]' } }
  const cache = memoryCache()
  const window = Date.parse('2026-10-01T00:00:00Z')
  const now = Date.parse('2026-11-10T00:00:00Z')
  await fetchTeamPrs(config, window, { run, now, cache })
  assert.equal(calls.length, 2)
  assert.equal(cache.store.size, 1)
  calls.length = 0
  await fetchTeamPrs(config, window, { run, now, cache })
  assert.equal(calls.length, 1)
  assert.match(calls[0], /merged:2026-10-22\.\.2026-11-10/)
})

test('fetchTeamPrs does not cache a range that failed', async () => {
  const run = async () => ({ code: 1, stderr: 'boom', stdout: '' })
  const cache = memoryCache()
  await fetchTeamPrs(config, Date.parse('2026-10-01T00:00:00Z'), { run, now: Date.parse('2026-11-10T00:00:00Z'), cache })
  assert.equal(cache.store.size, 0)
})
