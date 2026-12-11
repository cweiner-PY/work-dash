import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'

const ROOT = join(import.meta.dirname, '..')
const SOURCES = ['web', 'shared', 'vite.config.ts', 'tsconfig.json', 'components.json', 'package-lock.json']
export const BUILT_INDEX = join(ROOT, 'dist', 'index.html')

export function isStale(builtAtMs, newestSourceMs) {
  return builtAtMs == null || newestSourceMs > builtAtMs
}

async function newestMtime(path) {
  const info = await stat(path).catch(() => null)
  if (!info) return 0
  if (!info.isDirectory()) return info.mtimeMs
  const entries = await readdir(path)
  const times = await Promise.all(entries.map((entry) => newestMtime(join(path, entry))))
  return Math.max(info.mtimeMs, ...times)
}

export async function uiBuildStatus() {
  const built = await stat(BUILT_INDEX).catch(() => null)
  const times = await Promise.all(SOURCES.map((source) => newestMtime(join(ROOT, source))))
  return { built: Boolean(built), stale: isStale(built?.mtimeMs ?? null, Math.max(...times)) }
}

export async function buildUi() {
  const { build } = await import('vite')
  await build({ configFile: join(ROOT, 'vite.config.ts'), logLevel: 'warn' })
}

export async function ensureUiBuilt({ log = console.log } = {}) {
  if (!(await uiBuildStatus()).stale) return
  log('building the UI…')
  await buildUi()
}
