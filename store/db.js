import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { artifactsArea } from './artifacts.js'
import { buildStepsArea } from './build-steps.js'
import { decisionsArea } from './decisions.js'
import init from './migrations/001-init.js'
import tickets from './migrations/002-tickets.js'
import ticketBrief from './migrations/003-ticket-brief.js'
import ticketShipDone from './migrations/004-ticket-ship-done.js'
import buildSteps from './migrations/005-build-steps.js'
import decisionDone from './migrations/006-decision-done.js'
import reviewPrs from './migrations/007-review-prs.js'
import readyOnce from './migrations/008-ready-once.js'
import { reviewPrsArea } from './review-prs.js'
import { runsArea } from './runs.js'
import { slackArea } from './slack.js'
import { ticketsArea } from './tickets.js'

const MIGRATIONS = [init, tickets, ticketBrief, ticketShipDone, buildSteps, decisionDone, reviewPrs, readyOnce]

function migrate(db, timestamp) {
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)')
  const applied = new Set(db.prepare('SELECT version FROM schema_migrations').all().map((row) => row.version))
  for (const migration of MIGRATIONS) {
    if (applied.has(migration.version)) continue
    db.exec('BEGIN')
    try {
      migration.up(db)
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(migration.version, timestamp())
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
}

export function openStore(path, { now = () => new Date() } = {}) {
  const timestamp = () => now().toISOString()
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
  const db = new DatabaseSync(path)
  if (path !== ':memory:') db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA foreign_keys = ON')
  migrate(db, timestamp)

  const insert = (sql, ...params) => Number(db.prepare(sql).run(...params).lastInsertRowid)
  const context = { db, insert, timestamp }

  return {
    db,
    ...runsArea(context),
    ...decisionsArea(context),
    ...slackArea(context),
    ...artifactsArea(context),
    ...ticketsArea(context),
    ...buildStepsArea(context),
    ...reviewPrsArea(context),
    close() {
      db.close()
    },
  }
}
