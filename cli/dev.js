import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { loadConfig, ConfigError } from '../config.js'

const ROOT = join(import.meta.dirname, '..')

let port
try {
  port = loadConfig().port
} catch (error) {
  if (error instanceof ConfigError) { console.error(`\nConfiguration problem:\n\n${error.message}\n`); process.exit(1) }
  throw error
}

async function serverIsUp() {
  try {
    return (await fetch(`http://127.0.0.1:${port}/api/config`)).ok
  } catch {
    return false
  }
}

let child = null
if (await serverIsUp()) {
  console.log(`using the work-dash server already running on port ${port}`)
} else {
  child = spawn(process.execPath, [join(ROOT, 'server.js')], { cwd: ROOT, stdio: 'inherit' })
  child.on('exit', (code) => { if (code) process.exit(code) })
}

process.env.WORK_DASH_PORT = String(port)
const { createServer } = await import('vite')
const vite = await createServer({ configFile: join(ROOT, 'vite.config.ts') })
await vite.listen()
vite.printUrls()

const stop = async () => {
  child?.kill()
  await vite.close()
  process.exit(0)
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
