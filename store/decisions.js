export function decisionsArea({ insert, timestamp }) {
  return {
    addDecision({ runId = null, itemId = null, subject, ticketKey = null, question, status }) {
      return insert(
        `INSERT INTO decisions (run_id, run_item_id, subject, ticket_key, question, status, asked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        runId, itemId, subject, ticketKey, question, status, timestamp(),
      )
    },
  }
}
