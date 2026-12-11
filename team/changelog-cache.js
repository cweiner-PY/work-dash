import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const DEFAULT_CHANGELOG_DIR = join(homedir(), '.cache', 'work-dash', 'team', 'changelogs')

export function changelogCache(dir = DEFAULT_CHANGELOG_DIR) {
  const fileFor = (key) => join(dir, `${key.replaceAll(/[^\w.-]/g, '_')}.json`)
  return {
    async get(key, updated) {
      try {
        const stored = JSON.parse(await readFile(fileFor(key), 'utf8'))
        return stored.updated === updated ? stored.items : null
      } catch {
        return null
      }
    },
    async put(key, updated, items) {
      await mkdir(dir, { recursive: true })
      await writeFile(fileFor(key), JSON.stringify({ updated, items }))
    },
  }
}
