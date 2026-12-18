export default {
  version: 4,
  up(db) {
    db.exec('ALTER TABLE tickets ADD COLUMN ship_done TEXT')
  },
}
