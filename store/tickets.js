import { fromJson, toJson } from './json.js'

const TICKET_COLUMNS = {
  docsDir: 'docs_dir',
  phase: 'phase',
  mode: 'mode',
  suggestedMode: 'suggested_mode',
  checkout: 'checkout',
  sessionId: 'session_id',
  sessionBranch: 'session_branch',
  slackChannel: 'slack_channel',
  slackTs: 'slack_ts',
  openQuestions: 'open_questions',
  error: 'error',
  title: 'title',
  repo: 'repo',
  brief: 'brief',
  shipDone: 'ship_done',
}

const PR_COLUMNS = {
  branch: 'branch',
  prNumber: 'pr_number',
  state: 'state',
  subtaskKey: 'subtask_key',
  title: 'title',
}

function assignments(fields, columns, kind) {
  const sets = []
  const params = []
  for (const [name, value] of Object.entries(fields)) {
    const column = columns[name]
    if (!column) throw new Error(`unknown ${kind} field: ${name}`)
    sets.push(`${column} = ?`)
    params.push(name === 'brief' || name === 'shipDone' ? toJson(value) : value)
  }
  return { sets, params }
}

export function ticketsArea({ db, timestamp }) {
  return {
    addTicket({ key, repo, title = null, phase }) {
      const at = timestamp()
      db.prepare('INSERT INTO tickets (key, repo, title, phase, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(key, repo, title, phase, at, at)
    },

    ticket(key) {
      return db.prepare('SELECT * FROM tickets WHERE key = ?').get(key) ?? null
    },

    updateTicket(key, fields) {
      const { sets, params } = assignments(fields, TICKET_COLUMNS, 'ticket')
      sets.push('updated_at = ?')
      params.push(timestamp())
      db.prepare(`UPDATE tickets SET ${sets.join(', ')} WHERE key = ?`).run(...params, key)
    },

    ticketShipDone(key) {
      const row = db.prepare('SELECT ship_done FROM tickets WHERE key = ?').get(key)
      return fromJson(row?.ship_done) ?? []
    },

    ticketBrief(key) {
      const row = db.prepare('SELECT brief FROM tickets WHERE key = ?').get(key)
      return row ? fromJson(row.brief) : null
    },

    ticketsInPhases(phases) {
      if (phases.length === 0) return []
      const marks = phases.map(() => '?').join(', ')
      return db.prepare(`SELECT * FROM tickets WHERE phase IN (${marks}) ORDER BY created_at, key`).all(...phases)
    },

    setTicketPrs(key, prs) {
      const built = new Set(
        db.prepare("SELECT position FROM ticket_prs WHERE ticket_key = ? AND state != 'pending'").all(key)
          .map((row) => row.position),
      )
      db.exec('BEGIN')
      try {
        db.prepare("DELETE FROM ticket_prs WHERE ticket_key = ? AND state = 'pending'").run(key)
        const insert = db.prepare(
          "INSERT INTO ticket_prs (ticket_key, position, subtask_key, title, state) VALUES (?, ?, ?, ?, 'pending')",
        )
        for (const { position, subtaskKey = null, title } of prs) {
          if (!built.has(position)) insert.run(key, position, subtaskKey, title)
        }
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    },

    ticketPrs(key) {
      return db.prepare('SELECT * FROM ticket_prs WHERE ticket_key = ? ORDER BY position').all(key)
    },

    updateTicketPr(key, position, fields) {
      const { sets, params } = assignments(fields, PR_COLUMNS, 'ticket PR')
      if (sets.length === 0) return
      db.prepare(`UPDATE ticket_prs SET ${sets.join(', ')} WHERE ticket_key = ? AND position = ?`)
        .run(...params, key, position)
    },
  }
}
