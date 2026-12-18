export function artifactsArea({ db, insert, timestamp }) {
  return {
    addArtifact({ runId = null, ticketKey = null, kind, path, sha256 = null, supersedesId = null }) {
      return insert(
        'INSERT INTO artifacts (run_id, ticket_key, kind, path, sha256, supersedes_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        runId, ticketKey, kind, path, sha256, supersedesId, timestamp(),
      )
    },

    lastArtifact(ticketKey, kind) {
      return db.prepare('SELECT * FROM artifacts WHERE ticket_key = ? AND kind = ? ORDER BY id DESC LIMIT 1').get(ticketKey, kind) ?? null
    },
  }
}
