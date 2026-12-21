export default {
  version: 5,
  up(db) {
    db.exec(`
      CREATE TABLE build_steps (
        id            INTEGER PRIMARY KEY,
        ticket_key    TEXT NOT NULL,
        position      INTEGER,
        step          TEXT NOT NULL,
        started_at    TEXT NOT NULL,
        finished_at   TEXT NOT NULL,
        ok            INTEGER NOT NULL,
        waited_ms     INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX build_steps_step ON build_steps (step);
    `)
  },
}
