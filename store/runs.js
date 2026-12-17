import { fromJson, toJson } from './json.js'

function toRun(row) {
  return row ? { ...row, summary: fromJson(row.summary) } : null
}

export function runsArea({ db, insert, timestamp }) {
  return {
    startRun({ automation, trigger }) {
      return insert(
        "INSERT INTO runs (automation, trigger, started_at, status) VALUES (?, ?, ?, 'running')",
        automation, trigger, timestamp(),
      )
    },

    finishRun(runId, { status, summary = null, error = null }) {
      db.prepare('UPDATE runs SET status = ?, summary = ?, error = ?, finished_at = ? WHERE id = ?')
        .run(status, toJson(summary), error, timestamp(), runId)
    },

    addItem(runId, { repo, ticketKey = null, prNumber = null, branch, baseBranch = null, headBefore, headAfter = null, outcome, detail = null }) {
      return insert(
        `INSERT INTO run_items (run_id, repo, ticket_key, pr_number, branch, base_branch, head_before, head_after, outcome, detail)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        runId, repo, ticketKey, prNumber, branch, baseBranch, headBefore, headAfter, outcome, toJson(detail),
      )
    },

    updateItem(itemId, { headAfter, outcome, detail } = {}) {
      const sets = []
      const params = []
      if (headAfter !== undefined) { sets.push('head_after = ?'); params.push(headAfter) }
      if (outcome !== undefined) { sets.push('outcome = ?'); params.push(outcome) }
      if (detail !== undefined) { sets.push('detail = ?'); params.push(toJson(detail)) }
      if (sets.length === 0) return
      db.prepare(`UPDATE run_items SET ${sets.join(', ')} WHERE id = ?`).run(...params, itemId)
    },

    addEvent(runId, itemId, kind, payload = null) {
      insert(
        'INSERT INTO events (run_id, run_item_id, at, kind, payload) VALUES (?, ?, ?, ?, ?)',
        runId, itemId, timestamp(), kind, toJson(payload),
      )
    },

    runningRuns(automation = null) {
      if (automation === null) {
        return db.prepare("SELECT * FROM runs WHERE status = 'running' ORDER BY id").all().map(toRun)
      }
      return db.prepare("SELECT * FROM runs WHERE automation = ? AND status = 'running' ORDER BY id")
        .all(automation).map(toRun)
    },

    lastRun(automation) {
      return toRun(db.prepare('SELECT * FROM runs WHERE automation = ? ORDER BY started_at DESC, id DESC LIMIT 1')
        .get(automation))
    },

    lastOutcome({ repo, branch, headBefore }) {
      const row = db.prepare(
        `SELECT run_items.outcome, run_items.detail, runs.started_at FROM run_items
         JOIN runs ON runs.id = run_items.run_id
         WHERE run_items.repo = ? AND run_items.branch = ? AND run_items.head_before = ?
         ORDER BY runs.started_at DESC, run_items.id DESC LIMIT 1`,
      ).get(repo, branch, headBefore)
      if (!row) return null
      const detail = fromJson(row.detail)
      return { outcome: row.outcome, baseHead: detail?.baseHead ?? null, at: row.started_at, detail }
    },
  }
}
