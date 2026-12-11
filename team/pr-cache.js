import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const DEFAULT_PR_DIR = join(homedir(), '.cache', 'work-dash', 'team', 'prs')

export function prCache(dir = DEFAULT_PR_DIR) {
  const fileFor = (id) => join(dir, `${id.replaceAll(/[^\w.-]/g, '_')}.json`)
  return {
    async get(id) {
      try {
        return JSON.parse(await readFile(fileFor(id), 'utf8'))
      } catch {
        return null
      }
    },
    async put(id, prs) {
      await mkdir(dir, { recursive: true })
      await writeFile(fileFor(id), JSON.stringify(prs))
    },
  }
}
