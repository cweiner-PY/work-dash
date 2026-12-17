import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const INSTALL_TIMEOUT = 15 * 60_000

const failure = (result) => (result.stderr || result.stdout || `exit ${result.code}`).trim()

async function must(run, cmd, args, options) {
  const result = await run(cmd, args, options)
  if (result.code !== 0) throw new Error(`${cmd} ${args[0] === '-C' ? args[2] : args[0]} failed: ${failure(result)}`)
  return result
}

const lockShaPath = (dir) => join(dir, 'node_modules', '.wd-lock-sha')

function readLockSha(dir) {
  try {
    return readFileSync(lockShaPath(dir), 'utf8').trim()
  } catch {
    return null
  }
}

export async function installIfLockChanged(dir, { run }) {
  const hashed = await must(run, 'git', ['hash-object', 'package-lock.json'], { cwd: dir })
  const lockSha = hashed.stdout.trim()
  if (lockSha === readLockSha(dir)) return false
  await must(run, 'npm', ['ci'], { cwd: dir, timeout: INSTALL_TIMEOUT })
  mkdirSync(dirname(lockShaPath(dir)), { recursive: true })
  writeFileSync(lockShaPath(dir), `${lockSha}\n`)
  return true
}

export async function ensureJobCheckout(repo, config, { run }) {
  const checkout = config.automations?.checkouts?.[repo]
  if (!checkout) throw new Error(`no job checkout configured for ${repo}`)
  const { dir } = checkout
  const exists = await run('git', ['-C', dir, 'rev-parse', '--git-dir'])
  if (exists.code !== 0) {
    if (checkout.kind === 'worktree') {
      await must(run, 'git', ['-C', checkout.base, 'worktree', 'add', dir, '--detach'])
    } else {
      await must(run, 'git', ['clone', `https://github.com/${repo}.git`, dir])
    }
  }
  await installIfLockChanged(dir, { run })
  return dir
}

export async function resetJobCheckout(dir, { run }) {
  await run('git', ['merge', '--abort'], { cwd: dir })
  await must(run, 'git', ['reset', '--hard'], { cwd: dir })
  await must(run, 'git', ['clean', '-fd'], { cwd: dir })
}
