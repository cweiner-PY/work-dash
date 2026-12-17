import { loadConfig } from '../config.js'

export async function requestJob(name, { port, fetch = globalThis.fetch }) {
  let response
  try {
    response = await fetch(`http://127.0.0.1:${port}/api/jobs/${encodeURIComponent(name)}/run`, { method: 'POST' })
  } catch (error) {
    if (error.cause?.code === 'ECONNREFUSED') throw new Error(`work-dash is not running on port ${port}. Start it with ./bin/work-dash first.`)
    throw error
  }
  const body = await response.json().catch(() => ({}))
  if (!response.ok || !body.ok) throw new Error(body.message ?? `the server answered ${response.status}`)
  return `${name} started (run ${body.runId})`
}

export async function main(name) {
  if (!name) {
    process.stderr.write('Usage: work-dash run <job>\n')
    process.exitCode = 1
    return
  }
  try {
    process.stdout.write(`${await requestJob(name, { port: loadConfig().port })}\n`)
  } catch (error) {
    process.stderr.write(`${error.message}\n`)
    process.exitCode = 1
  }
}
