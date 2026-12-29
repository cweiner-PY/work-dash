import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const INSTALL_TIMEOUT = 15 * 60_000
const CREATE_TIMEOUT = 10 * 60_000
export const FETCH_TIMEOUT = 5 * 60_000
export const PUSH_TIMEOUT = 2 * 60_000

const failure = (result) => (result.stderr || result.stdout || `exit ${result.code}`).trim()

async function must(run, cmd, args, options) {
  const result = await run(cmd, args, options)
  if (result.code !== 0) throw new Error(`${cmd} ${args[0] === '-C' ? args[2] : args[0]} failed: ${failure(result)}`)
  return result
}

const held = new Map()
const REF_LOCKED = /cannot lock ref|unable to update local ref/i

export async function fetchOrigin(run, args, options) {
  const first = await run('git', args, options)
  if (first.code === 0 || !REF_LOCKED.test(`${first.stderr}\n${first.stdout}`)) return first
  return run('git', args, options)
}

export async function withCheckoutLock(dir, work) {
  const previous = held.get(dir) ?? Promise.resolve()
  let release
  const mine = new Promise((done) => { release = done })
  const tail = previous.then(() => mine)
  held.set(dir, tail)
  await previous
  try {
    return await work()
  } finally {
    release()
    if (held.get(dir) === tail) held.delete(dir)
  }
}

const lockShaPath = (dir) => join(dir, 'node_modules', '.wd-lock-sha')

function readLockSha(dir) {
  try {
    return readFileSync(lockShaPath(dir), 'utf8').trim()
  } catch {
    return null
  }
}

export async function installIfLockChanged(dir, { run, lockfile = 'package-lock.json', install = ['npm', 'ci'] }) {
  const hashed = await run('git', ['hash-object', lockfile], { cwd: dir })
  if (hashed.code !== 0) return false
  const lockSha = hashed.stdout.trim()
  if (lockSha === readLockSha(dir)) return false
  const [cmd, ...args] = install
  await must(run, cmd, args, { cwd: dir, timeout: INSTALL_TIMEOUT })
  mkdirSync(dirname(lockShaPath(dir)), { recursive: true })
  writeFileSync(lockShaPath(dir), `${lockSha}\n`)
  return true
}

export function jobCheckout(repo, config) {
  const checkout = config.automations?.checkouts?.[repo]
  if (!checkout) throw new Error(`no job checkout configured for ${repo}`)
  return checkout
}

export async function ensureJobCheckout(repo, config, { run }) {
  const checkout = jobCheckout(repo, config)
  const { dir } = checkout
  const exists = await run('git', ['-C', dir, 'rev-parse', '--git-dir'])
  if (exists.code !== 0) {
    if (checkout.kind === 'worktree') {
      await must(run, 'git', ['-C', checkout.base, 'worktree', 'add', dir, '--detach'], { timeout: CREATE_TIMEOUT })
    } else {
      await must(run, 'git', ['clone', `https://github.com/${repo}.git`, dir], { timeout: CREATE_TIMEOUT })
    }
  }
  return dir
}

export async function resetJobCheckout(dir, { run }) {
  const gitDir = await run('git', ['rev-parse', '--absolute-git-dir'], { cwd: dir })
  if (gitDir.code === 0 && gitDir.stdout.trim()) rmSync(join(gitDir.stdout.trim(), 'index.lock'), { force: true })
  await run('git', ['merge', '--abort'], { cwd: dir })
  await must(run, 'git', ['reset', '--hard'], { cwd: dir })
  await must(run, 'git', ['clean', '-fd'], { cwd: dir })
}
