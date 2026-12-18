export default {
  version: 3,
  up(db) {
    db.exec('ALTER TABLE tickets ADD COLUMN brief TEXT')
  },
}
