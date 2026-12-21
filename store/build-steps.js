const RECENT = 20
const minutes = (ms) => Math.round(ms / 6000) / 10

export function buildStepsArea({ db, insert }) {
  return {
    addBuildStep({ ticketKey, position = null, step, startedAt, finishedAt, ok, waitedMs = 0 }) {
      return insert(
        'INSERT INTO build_steps (ticket_key, position, step, started_at, finished_at, ok, waited_ms) VALUES (?, ?, ?, ?, ?, ?, ?)',
        ticketKey, position, step, startedAt, finishedAt, ok ? 1 : 0, Math.round(waitedMs),
      )
    },

    stepTimes(step) {
      const durations = db.prepare('SELECT started_at, finished_at FROM build_steps WHERE step = ? AND ok = 1 ORDER BY id DESC LIMIT ?')
        .all(step, RECENT)
        .map((row) => Date.parse(row.finished_at) - Date.parse(row.started_at))
        .sort((left, right) => left - right)
      if (durations.length === 0) return null
      const middle = Math.floor(durations.length / 2)
      const median = durations.length % 2 ? durations[middle] : (durations[middle - 1] + durations[middle]) / 2
      return { count: durations.length, medianMinutes: minutes(median), maxMinutes: minutes(durations.at(-1)) }
    },
  }
}
