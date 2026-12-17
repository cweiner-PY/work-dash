export function slackArea({ db, insert, timestamp }) {
  return {
    addSlackMessage({ runId = null, channel, ts, threadTs = null, kind }) {
      return insert(
        'INSERT INTO slack_messages (run_id, channel, ts, thread_ts, kind, sent_at) VALUES (?, ?, ?, ?, ?, ?)',
        runId, channel, ts, threadTs, kind, timestamp(),
      )
    },

    summaryMessage(runId) {
      const row = db.prepare(
        "SELECT channel, ts FROM slack_messages WHERE run_id = ? AND kind = 'run-summary' ORDER BY id DESC LIMIT 1",
      ).get(runId)
      return row ? { channel: row.channel, ts: row.ts } : null
    },
  }
}
