export default {
  version: 1,
  up(db) {
    db.exec(`
      CREATE TABLE runs (
        id            INTEGER PRIMARY KEY,
        automation    TEXT NOT NULL,
        trigger       TEXT NOT NULL,
        started_at    TEXT NOT NULL,
        finished_at   TEXT,
        status        TEXT NOT NULL,
        summary       TEXT,
        error         TEXT
      );

      CREATE TABLE run_items (
        id            INTEGER PRIMARY KEY,
        run_id        INTEGER NOT NULL REFERENCES runs(id),
        repo          TEXT,
        ticket_key    TEXT,
        pr_number     INTEGER,
        branch        TEXT,
        base_branch   TEXT,
        head_before   TEXT,
        head_after    TEXT,
        outcome       TEXT NOT NULL,
        detail        TEXT
      );

      CREATE TABLE events (
        id            INTEGER PRIMARY KEY,
        run_id        INTEGER NOT NULL REFERENCES runs(id),
        run_item_id   INTEGER REFERENCES run_items(id),
        at            TEXT NOT NULL,
        kind          TEXT NOT NULL,
        payload       TEXT
      );

      CREATE TABLE artifacts (
        id            INTEGER PRIMARY KEY,
        run_id        INTEGER REFERENCES runs(id),
        ticket_key    TEXT,
        kind          TEXT NOT NULL,
        path          TEXT NOT NULL,
        sha256        TEXT,
        supersedes_id INTEGER REFERENCES artifacts(id),
        created_at    TEXT NOT NULL
      );

      CREATE TABLE decisions (
        id            INTEGER PRIMARY KEY,
        run_id        INTEGER REFERENCES runs(id),
        run_item_id   INTEGER REFERENCES run_items(id),
        subject       TEXT NOT NULL,
        ticket_key    TEXT,
        question      TEXT NOT NULL,
        options       TEXT,
        token_hash    TEXT,
        expires_at    TEXT,
        status        TEXT NOT NULL,
        answer        TEXT,
        answered_via  TEXT,
        slack_channel TEXT,
        slack_ts      TEXT,
        asked_at      TEXT NOT NULL,
        answered_at   TEXT
      );

      CREATE TABLE slack_messages (
        id            INTEGER PRIMARY KEY,
        run_id        INTEGER REFERENCES runs(id),
        channel       TEXT NOT NULL,
        ts            TEXT NOT NULL,
        thread_ts     TEXT,
        kind          TEXT NOT NULL,
        sent_at       TEXT NOT NULL
      );

      CREATE INDEX runs_automation_started ON runs(automation, started_at);
      CREATE INDEX run_items_repo_branch_head ON run_items(repo, branch, head_before);
      CREATE INDEX events_run_item ON events(run_item_id);
      CREATE INDEX decisions_status ON decisions(status);
    `)
  },
}
