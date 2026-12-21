export default {
  version: 6,
  up(db) {
    db.exec('ALTER TABLE decisions ADD COLUMN done_at TEXT')
  },
}
