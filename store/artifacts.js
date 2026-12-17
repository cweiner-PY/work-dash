export function artifactsArea({ insert, timestamp }) {
  return {
    addArtifact({ runId = null, ticketKey = null, kind, path, sha256 = null }) {
      return insert(
        'INSERT INTO artifacts (run_id, ticket_key, kind, path, sha256, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        runId, ticketKey, kind, path, sha256, timestamp(),
      )
    },
  }
}
