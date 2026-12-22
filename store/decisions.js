import { fromJson, toJson } from './json.js'

export function decisionsArea({ db, insert, timestamp }) {
  return {
    addDecision({ runId = null, itemId = null, subject, ticketKey = null, question, status, options = null, slackChannel = null, slackTs = null }) {
      return insert(
        `INSERT INTO decisions (run_id, run_item_id, subject, ticket_key, question, options, status, slack_channel, slack_ts, asked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        runId, itemId, subject, ticketKey, question, toJson(options), status, slackChannel, slackTs, timestamp(),
      )
    },

    decision(id) {
      const row = db.prepare('SELECT * FROM decisions WHERE id = ?').get(id)
      return row ? { ...row, options: fromJson(row.options), answer: fromJson(row.answer) } : null
    },

    setDecisionMessage(id, { channel, ts }) {
      db.prepare('UPDATE decisions SET slack_channel = ?, slack_ts = ? WHERE id = ?').run(channel, ts, id)
    },

    answerDecision(id, { answer, via }) {
      const at = timestamp()
      const changed = db.prepare(
        `UPDATE decisions SET status = 'answered', answer = ?, answered_via = ?, answered_at = ?, token_hash = NULL
         WHERE id = ? AND status = 'pending' AND (expires_at IS NULL OR expires_at > ?)`,
      ).run(toJson(answer), via, at, id, at).changes
      const row = db.prepare('SELECT * FROM decisions WHERE id = ?').get(id)
      if (!row) return { ok: false, reason: 'missing' }
      if (changed === 0) {
        const expired = row.status === 'expired' || (row.status === 'pending' && row.expires_at != null)
        return { ok: false, reason: expired ? 'expired' : 'not-pending' }
      }
      return { ok: true, decision: { ...row, options: fromJson(row.options), answer: fromJson(row.answer) } }
    },

    pendingDecisions(ticketKey) {
      return db.prepare("SELECT * FROM decisions WHERE ticket_key = ? AND status = 'pending' ORDER BY id")
        .all(ticketKey).map((row) => ({ ...row, options: fromJson(row.options) }))
    },

    fixAnswered(ticketKey, findingNumber) {
      const row = db.prepare("SELECT * FROM decisions WHERE ticket_key = ? AND subject = 'finding' AND status = 'answered' AND answer = ? ORDER BY id DESC LIMIT 1")
        .get(ticketKey, toJson(`fix:${findingNumber}`))
      return row ? { ...row, options: fromJson(row.options), answer: fromJson(row.answer) } : null
    },

    markDecisionDone(id) {
      db.prepare('UPDATE decisions SET done_at = ? WHERE id = ?').run(timestamp(), id)
    },

    droppedFixes(subject = 'finding') {
      return db.prepare("SELECT * FROM decisions WHERE subject = ? AND status = 'answered' AND answer LIKE '\"fix:%' AND done_at IS NULL ORDER BY id")
        .all(subject).map((row) => ({ ...row, options: fromJson(row.options), answer: fromJson(row.answer) }))
    },

    expireDecisions(ticketKey) {
      return Number(db.prepare("UPDATE decisions SET status = 'expired', token_hash = NULL WHERE ticket_key = ? AND status = 'pending'")
        .run(ticketKey).changes)
    },
  }
}
