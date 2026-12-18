const TICK_MS = 60_000
const SCHEDULE_WINDOW_MS = 5 * 60_000
const CATCH_UP_GAP_MS = 60 * 60_000
const SEARCH_DAYS = 8

function slotsAround(now, { hours, days }) {
  const slots = []
  for (let offset = -SEARCH_DAYS; offset <= SEARCH_DAYS; offset++) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset)
    if (!days.includes(day.getDay())) continue
    for (const hour of hours) slots.push(new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour))
  }
  return slots.sort((left, right) => left - right)
}

export function dueTrigger({ now, lastRun, hours, days }) {
  if (!days.includes(now.getDay())) return null
  const slots = slotsAround(now, { hours, days })
  const previous = slots.filter((slot) => slot <= now).at(-1)
  if (!previous) return null
  if (lastRun && new Date(lastRun.started_at) >= previous) return null
  if (now - previous <= SCHEDULE_WINDOW_MS) return 'schedule'
  const next = slots.find((slot) => slot > now)
  if (next && next - now <= CATCH_UP_GAP_MS) return null
  return 'catch-up'
}

export function dueInterval({ now, lastRun, everyMinutes, days }) {
  if (!days.includes(now.getDay())) return null
  if (lastRun && now - new Date(lastRun.started_at) < everyMinutes * 60_000) return null
  return 'schedule'
}

function dueFor(job, now, lastRun) {
  if (job.everyMinutes) return dueInterval({ now, lastRun, everyMinutes: job.everyMinutes, days: job.days })
  return dueTrigger({ now, lastRun, hours: job.hours, days: job.days })
}

export function createScheduler({ jobs, store, now = () => new Date(), setInterval = globalThis.setInterval, clearInterval = globalThis.clearInterval }) {
  async function tickJob(job) {
    const trigger = dueFor(job, now(), store.lastRun(job.name))
    if (!trigger) return
    const result = await job.start(trigger)
    if (result.ok || result.message !== 'already running') return
    const runId = store.startRun({ automation: job.name, trigger })
    store.finishRun(runId, { status: 'skipped', error: 'overlap' })
  }

  async function tick() {
    for (const job of jobs) {
      try {
        await tickJob(job)
      } catch (error) {
        console.warn(`scheduler: ${job.name} failed to start: ${error.message}`)
      }
    }
  }

  const handle = setInterval(tick, TICK_MS)
  handle?.unref?.()
  return {
    tick,
    stop() {
      clearInterval(handle)
    },
  }
}

export async function recoverInterrupted(store, { resetCheckouts, recoverTickets = async () => 0 }) {
  const running = store.runningRuns()
  for (const stale of running) store.finishRun(stale.id, { status: 'failed', error: 'interrupted' })
  if (running.length) await resetCheckouts()
  return running.length + await recoverTickets()
}
