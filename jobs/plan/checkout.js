import { join } from 'node:path'
import { FETCH_TIMEOUT, fetchOrigin, jobCheckout, withCheckoutLock } from '../checkout.js'

const CREATE_TIMEOUT = 10 * 60_000
const BASE_BRANCH = 'master'

export function ticketCheckoutDir(key, config) {
  return join(config.automations.ticketsDir, key)
}

function worktreeSource(repo, config) {
  const checkout = jobCheckout(repo, config)
  return checkout.kind === 'worktree' ? checkout.base : checkout.dir
}

async function exists(dir, run) {
  return (await run('git', ['-C', dir, 'rev-parse', '--git-dir'])).code === 0
}

async function must(run, args, options) {
  const result = await run('git', args, options)
  if (result.code !== 0) throw new Error(`git ${args[2]} failed: ${(result.stderr || result.stdout || `exit ${result.code}`).trim()}`)
  return result
}

export async function ensureTicketCheckout({ key, repo }, config, { run }) {
  const dir = ticketCheckoutDir(key, config)
  if (await exists(dir, run)) return dir
  const source = worktreeSource(repo, config)
  await withCheckoutLock(`fetch:${source}`, async () => {
    const fetched = await fetchOrigin(run, ['-C', source, 'fetch', 'origin', BASE_BRANCH], { timeout: FETCH_TIMEOUT })
    if (fetched.code !== 0) throw new Error(`git fetch failed: ${(fetched.stderr || fetched.stdout || `exit ${fetched.code}`).trim()}`)
    await must(run, ['-C', source, 'worktree', 'add', '--detach', dir, `origin/${BASE_BRANCH}`], { timeout: CREATE_TIMEOUT })
  })
  return dir
}

export async function removeTicketCheckout({ key, repo }, config, { run }) {
  const dir = ticketCheckoutDir(key, config)
  if (!(await exists(dir, run))) return
  await must(run, ['-C', worktreeSource(repo, config), 'worktree', 'remove', '--force', dir])
}
