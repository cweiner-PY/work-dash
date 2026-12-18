const POLL_MS = 60_000

async function isFree(port, run) {
  const result = await run('lsof', [`-iTCP:${port}`, '-sTCP:LISTEN'])
  return result.code !== 0 || !result.stdout.trim()
}

export async function waitForPort(port, { run, sleep, minutes }) {
  if (await isFree(port, run)) return true
  for (let waited = 0; waited < minutes; waited++) {
    await sleep(POLL_MS)
    if (await isFree(port, run)) return true
  }
  return false
}
