import { fromJson, toJson } from './json.js'

const COLUMNS = {
  checkout: 'checkout',
  docsDir: 'docs_dir',
  sessionId: 'session_id',
  phase: 'phase',
  round: 'round',
  activityAt: 'activity_at',
  lastHandledAt: 'last_handled_at',
  comments: 'comments',
  outcomes: 'outcomes',
  readyOffered: 'ready_offered',
  slackChannel: 'slack_channel',
  slackTs: 'slack_ts',
  error: 'error',
}
const JSON_FIELDS = new Set(['comments', 'outcomes'])

const parsed = (row) => (row ? { ...row, comments: fromJson(row.comments), outcomes: fromJson(row.outcomes) } : null)

export function reviewPrsArea({ db, timestamp }) {
  return {
    upsertReviewPr({ repo, prNumber, ticketKey, issueKey, branch, phase, activityAt = null }) {
      const at = timestamp()
      db.prepare(
        `INSERT INTO review_prs (repo, pr_number, ticket_key, issue_key, branch, phase, activity_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (repo, pr_number) DO UPDATE SET
           ticket_key = excluded.ticket_key, issue_key = excluded.issue_key, branch = excluded.branch,
           phase = excluded.phase, activity_at = excluded.activity_at, updated_at = excluded.updated_at`,
      ).run(repo, prNumber, ticketKey, issueKey, branch, phase, activityAt, at, at)
    },

    reviewPr(repo, prNumber) {
      return parsed(db.prepare('SELECT * FROM review_prs WHERE repo = ? AND pr_number = ?').get(repo, prNumber))
    },

    updateReviewPr(repo, prNumber, fields) {
      const sets = []
      const params = []
      for (const [name, value] of Object.entries(fields)) {
        const column = COLUMNS[name]
        if (!column) throw new Error(`unknown review field: ${name}`)
        sets.push(`${column} = ?`)
        params.push(JSON_FIELDS.has(name) ? toJson(value) : value)
      }
      sets.push('updated_at = ?')
      params.push(timestamp())
      db.prepare(`UPDATE review_prs SET ${sets.join(', ')} WHERE repo = ? AND pr_number = ?`).run(...params, repo, prNumber)
    },

    reviewPrsInPhases(phases) {
      if (phases.length === 0) return []
      const marks = phases.map(() => '?').join(', ')
      return db.prepare(`SELECT * FROM review_prs WHERE phase IN (${marks}) ORDER BY created_at, pr_number`).all(...phases).map(parsed)
    },

    hasReviewPrs() {
      return Boolean(db.prepare('SELECT 1 FROM review_prs LIMIT 1').get())
    },

    reviewPrsForTicket(ticketKey) {
      return db.prepare('SELECT * FROM review_prs WHERE ticket_key = ? ORDER BY pr_number').all(ticketKey).map(parsed)
    },

    reviewThread(ticketKey) {
      const ticket = db.prepare('SELECT slack_channel, slack_ts FROM tickets WHERE key = ? AND slack_ts IS NOT NULL').get(ticketKey)
      const row = ticket ?? db.prepare('SELECT slack_channel, slack_ts FROM review_prs WHERE ticket_key = ? AND slack_ts IS NOT NULL ORDER BY created_at LIMIT 1').get(ticketKey)
      return row ? { channel: row.slack_channel, ts: row.slack_ts } : null
    },
  }
}
