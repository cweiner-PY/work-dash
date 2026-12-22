export default {
  version: 7,
  up(db) {
    db.exec(`
      CREATE TABLE review_prs (
        repo            TEXT NOT NULL,
        pr_number       INTEGER NOT NULL,
        ticket_key      TEXT NOT NULL,
        issue_key       TEXT NOT NULL,
        branch          TEXT NOT NULL,
        checkout        TEXT,
        docs_dir        TEXT,
        session_id      TEXT,
        phase           TEXT NOT NULL,
        round           INTEGER NOT NULL DEFAULT 0,
        activity_at     TEXT,
        last_handled_at TEXT,
        comments        TEXT,
        outcomes        TEXT,
        ready_offered   TEXT,
        slack_channel   TEXT,
        slack_ts        TEXT,
        error           TEXT,
        created_at      TEXT NOT NULL,
        updated_at      TEXT NOT NULL,
        PRIMARY KEY (repo, pr_number)
      );

      CREATE INDEX review_prs_ticket ON review_prs(ticket_key);
      CREATE INDEX review_prs_phase ON review_prs(phase);
    `)
  },
}
