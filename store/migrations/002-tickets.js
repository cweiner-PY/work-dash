export default {
  version: 2,
  up(db) {
    db.exec(`
      CREATE TABLE tickets (
        key            TEXT PRIMARY KEY,
        repo           TEXT NOT NULL,
        title          TEXT,
        docs_dir       TEXT,
        phase          TEXT NOT NULL,
        mode           TEXT,
        suggested_mode TEXT,
        checkout       TEXT,
        session_id     TEXT,
        session_branch TEXT,
        slack_channel  TEXT,
        slack_ts       TEXT,
        open_questions INTEGER,
        error          TEXT,
        created_at     TEXT NOT NULL,
        updated_at     TEXT NOT NULL
      );

      CREATE TABLE ticket_prs (
        ticket_key     TEXT NOT NULL REFERENCES tickets(key),
        position       INTEGER NOT NULL,
        subtask_key    TEXT,
        title          TEXT NOT NULL,
        branch         TEXT,
        pr_number      INTEGER,
        state          TEXT NOT NULL,
        PRIMARY KEY (ticket_key, position)
      );

      CREATE INDEX tickets_phase ON tickets(phase);
      CREATE INDEX decisions_ticket ON decisions(ticket_key);
    `)
  },
}
