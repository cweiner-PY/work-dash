# Plan and Approve (Job 3) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When Colt gets a To Do ticket in the active sprint, work-dash plans it, scrutinizes the plan, briefs him in one Slack thread, and approves, builds and ships it from that thread's buttons.

**Architecture:** A second job beside branch sync inside the work-dash server. A 15-minute watch finds qualifying tickets. Headless `claude -p` runs the skills (`ticket-planner`, `plan-scrutiny`, `ticket-finisher`, `open-pr`, `test-ticket`, `bug-notes`) in a per-ticket job checkout. A new Socket Mode listener turns Slack button clicks into `store.answerDecision` calls, which drive approve, build and ship.

**Tech Stack:** Node 26 ESM, `node:sqlite`, `node:test`, built-in `fetch` and `WebSocket`, Slack Web API + Socket Mode, Jira REST v3, `gh`, `claude -p`. No new dependencies.

**Spec:** `docs/specs/2026-12-17-plan-and-approve-design.md` (builds on `docs/specs/2026-12-17-automations-design.md`)

## Global Constraints

- No new runtime dependencies. Socket Mode uses Node's built-in `WebSocket`.
- Every side effect is injected (`run`, `now`, `fetch`, `sleep`, `spawnSkill`, `WebSocket`) so tests never touch the network, git or Claude.
- No code comments unless Colt approves them. No single-letter variable names, callback params included.
- Planning never writes to Jira. Only Approve (subtasks), a start button (In Progress) and Ship it (ready PRs, In Code Review, comments, fields) do.
- work-dash never closes or deletes a Jira issue.
- Never overwrite an existing `plan.md`: adopt it.
- Never touch `PY-1..3`, `Logan`, `Logan2`, `Logan3`. Ticket work runs in `~/Work/.auto/tickets/<KEY>`.
- PRs open as drafts. Only Ship it marks them ready.
- Every Slack message about a ticket after the brief is a reply in the brief's thread.
- Only events from `config.slack.userId` are acted on.
- Commits: stop before each commit step so Colt reviews; no `Co-Authored-By` trailer; never stage `package.json` or lockfiles.
- Skill files live in `~/Work/claude_code_tools/ColtW/skills/` (symlinked into `~/.claude/skills/`). Show Colt the diff of every skill change before committing there; commit and push only when told.

## Review Focus

1. **A Jira fetch that fails or comes back partial** must never read as "ticket left the sprint" or "unassigned". Standing down happens only on positive evidence (the ticket fetched and its fields say so), never on absence. Test in Task 6.
2. **A click on an old or already-answered message** (double-click, a button from before a re-plan) must do nothing and say "already handled". Test in Task 1 (`answerDecision`) and Task 4 (ephemeral reply).
3. **A planning run that returns no `WD_RESULT`, times out, or crashes** must leave one failure reply with Re-plan, and must not be retried every 15 minutes. Test in Task 7.
4. **A server restart while a plan or build runs** leaves `planning` → failed with Re-plan, `building` → `stopped` with Continue. Test in Task 11.
5. **The listener disconnects while a build waits at a checkpoint.** It reconnects with backoff, and the next click works. Test in Task 4.

---

## File Structure

| File | Responsibility |
|---|---|
| `store/migrations/002-tickets.js` | `tickets`, `ticket_prs` tables; `decisions(ticket_key)` index |
| `store/tickets.js` | tickets and their PR stack |
| `store/decisions.js` (modify) | options, Slack message, `answerDecision`, pending/expire |
| `jobs/scheduler.js` (modify) | interval schedules (`everyMinutes`) |
| `jobs/claude.js` (modify) | session id from stream-json, `resume` option, tool lists per run kind |
| `slack/listener.js` | Socket Mode connection, ack, reconnect, action parsing |
| `jobs/plan/gate.js` | the qualify check, the stand-down check |
| `jobs/plan/checkout.js` | per-ticket worktree create/remove |
| `jobs/plan/mode.js` | suggested mode from size facts |
| `jobs/plan/brief.js` | Block Kit for the brief and thread replies |
| `jobs/plan/plan.js` | adopt-or-plan, scrutiny, artifacts, brief |
| `jobs/plan/watch.js` | the 15-minute pass: enqueue, stand down |
| `jobs/plan/jira-write.js` | create subtask, transition by name, comment, set field |
| `jobs/plan/actions.js` | one handler per button |
| `jobs/plan/build.js` | modes, stacked branches, finishing, findings |
| `jobs/plan/port.js` | wait for 8888 |
| `jobs/plan/ship.js` | Ship it |
| `jobs/plan/phase.js` | reported phase from row + Jira + GitHub |
| `jobs/index.js`, `server.js` (modify) | wire job, listener, recovery |
| `cli/doctor.js` (modify) | listener and app-token checks, ticket checkouts dir |
| skills (`ColtW/skills/…`) | `ticket-planner`, `plan-scrutiny` (new), `ticket-finisher`, `open-pr`, `test-ticket`, `bug-notes` (was `close-bug`) |

---

### Task 1: Store — tickets, PR stack, answerable decisions

**Files:**
- Create: `store/migrations/002-tickets.js`, `store/tickets.js`
- Modify: `store/db.js` (register migration and area), `store/decisions.js`
- Test: `test/store-tickets.test.js`, `test/store-decisions.test.js`

**Interfaces:**
- Produces (on the store object):
  - `addTicket({ key, repo, title, phase }) -> void`; `ticket(key) -> row | null`
  - `updateTicket(key, fields) -> void` (camelCase fields: `docsDir, phase, mode, suggestedMode, checkout, sessionId, sessionBranch, slackChannel, slackTs, openQuestions, error`; always sets `updated_at`)
  - `ticketsInPhases(phases: string[]) -> row[]`
  - `setTicketPrs(key, [{ position, subtaskKey, title }]) -> void` (replaces `pending` rows only); `ticketPrs(key) -> row[]` ordered by position; `updateTicketPr(key, position, fields) -> void` (`branch, prNumber, state, subtaskKey`)
  - `addDecision({ ..., options, slackChannel, slackTs })` (new optional fields); `setDecisionMessage(id, { channel, ts })`
  - `answerDecision(id, { answer, via }) -> { ok: true, decision } | { ok: false, reason: 'not-pending' | 'expired' | 'missing' }`
  - `pendingDecisions(ticketKey) -> row[]`; `expireDecisions(ticketKey) -> number`

- [ ] **Step 1: Write the failing tests**

```js
test('migration 002 adds tickets and ticket_prs', () => {
  const store = openStore(':memory:')
  const tables = store.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((row) => row.name)
  assert.ok(tables.includes('tickets') && tables.includes('ticket_prs'))
})

test('a ticket is added once and updated by field', () => {
  store.addTicket({ key: 'PY-1', repo: 'PerformYard/PerformYard', title: 'Export', phase: 'planning' })
  assert.throws(() => store.addTicket({ key: 'PY-1', repo: 'PerformYard/PerformYard', title: 'Export', phase: 'planning' }))
  store.updateTicket('PY-1', { phase: 'planned', openQuestions: 2, slackTs: '1.2' })
  assert.deepEqual(pick(store.ticket('PY-1'), ['phase', 'open_questions', 'slack_ts']), { phase: 'planned', open_questions: 2, slack_ts: '1.2' })
})

test('setTicketPrs keeps PRs already built', () => {
  store.setTicketPrs('PY-1', [{ position: 1, title: 'A' }, { position: 2, title: 'B' }])
  store.updateTicketPr('PY-1', 1, { state: 'opened', prNumber: 10 })
  store.setTicketPrs('PY-1', [{ position: 1, title: 'A2' }, { position: 2, title: 'B2' }, { position: 3, title: 'C' }])
  assert.deepEqual(store.ticketPrs('PY-1').map((pr) => [pr.position, pr.title, pr.state]),
    [[1, 'A', 'opened'], [2, 'B2', 'pending'], [3, 'C', 'pending']])
})

test('answerDecision answers a pending decision once', () => {
  const id = store.addDecision({ subject: 'plan-brief', ticketKey: 'PY-1', question: 'q', status: 'pending', options: ['approve'] })
  assert.equal(store.answerDecision(id, { answer: 'approve', via: 'slack' }).ok, true)
  assert.deepEqual(store.answerDecision(id, { answer: 'approve', via: 'slack' }), { ok: false, reason: 'not-pending' })
  const row = store.db.prepare('SELECT status, answered_via, token_hash FROM decisions WHERE id = ?').get(id)
  assert.deepEqual({ ...row }, { status: 'answered', answered_via: 'slack', token_hash: null })
})

test('answerDecision refuses an expired decision', () => {
  const id = store.addDecision({ subject: 'plan-brief', ticketKey: 'PY-1', question: 'q', status: 'pending' })
  store.expireDecisions('PY-1')
  assert.deepEqual(store.answerDecision(id, { answer: 'approve', via: 'slack' }), { ok: false, reason: 'expired' })
  assert.deepEqual(store.answerDecision(999, { answer: 'x', via: 'slack' }), { ok: false, reason: 'missing' })
})
```

- [ ] **Step 2: Run to verify they fail**

Run: `node --test test/store-tickets.test.js test/store-decisions.test.js`
Expected: FAIL (`no such table: tickets`, `answerDecision is not a function`)

- [ ] **Step 3: Implement** migration 002 with the spec's `tickets` columns plus `checkout`, `session_branch`, `error TEXT`; `ticket_prs` as in the spec; `CREATE INDEX decisions_ticket ON decisions(ticket_key)`. `tickets.js` follows `runs.js`'s area shape and maps camelCase to snake_case through one field map. `answerDecision` checks status in one `UPDATE … WHERE id = ? AND status = 'pending'` and reads the row only to report why it refused.

- [ ] **Step 4: Run to verify they pass**

Run: `node --test test/store-*.test.js`
Expected: PASS

- [ ] **Step 5: Stop for Colt's review, then commit**

```bash
git add store test/store-tickets.test.js test/store-decisions.test.js
git commit -m "feat(store): tickets, PR stack and answerable decisions"
```

---

### Task 2: Scheduler interval jobs and Claude session ids

**Files:**
- Modify: `jobs/scheduler.js`, `jobs/claude.js`, `jobs/index.js` (`SCHEDULES`)
- Test: `test/scheduler.test.js`, `test/job-claude.test.js`

**Interfaces:**
- Produces:
  - `dueInterval({ now, lastRun, everyMinutes, days }) -> 'schedule' | null`; `createScheduler` uses it for jobs with `everyMinutes`
  - `SCHEDULES['plan-watch'] = { everyMinutes: 15, days: [1, 2, 3, 4, 5] }`
  - `parseSessionId(streamJson) -> string | null` (the `system`/`init` message's `session_id`)
  - `spawnSkill({ ..., resume })` resolves `{ code, result, sessionId, error? }`; `resume` adds `--resume <id>`
  - `PLAN_ALLOWED_TOOLS`, `BUILD_ALLOWED_TOOLS` (see Step 3)

- [ ] **Step 1: Write the failing tests**

```js
test('an interval job is due when the last run is older than the interval, weekdays only', () => {
  const wednesday = new Date(2026, 11, 16, 10, 0)
  assert.equal(dueInterval({ now: wednesday, lastRun: null, everyMinutes: 15, days: [1, 2, 3, 4, 5] }), 'schedule')
  assert.equal(dueInterval({ now: wednesday, lastRun: { started_at: new Date(2026, 11, 16, 9, 50).toISOString() }, everyMinutes: 15, days: [1, 2, 3, 4, 5] }), null)
  assert.equal(dueInterval({ now: new Date(2026, 11, 19, 10, 0), lastRun: null, everyMinutes: 15, days: [1, 2, 3, 4, 5] }), null)
})

test('parseSessionId reads the init message', () => {
  const stream = [JSON.stringify({ type: 'system', subtype: 'init', session_id: 'abc' }), JSON.stringify({ type: 'result', result: 'WD_RESULT {}' })].join('\n')
  assert.equal(parseSessionId(stream), 'abc')
})

test('spawnSkill passes --resume and returns the session id', async () => { /* fake spawn records args; asserts args include ['--resume', 'abc'] and result.sessionId === 'abc' */ })
```

- [ ] **Step 2: Run to verify they fail**

Run: `node --test test/scheduler.test.js test/job-claude.test.js`
Expected: FAIL (`dueInterval is not a function`)

- [ ] **Step 3: Implement.** `PLAN_ALLOWED_TOOLS` = `JOB_ALLOWED_TOOLS` + `Skill`, `Bash(git fetch:*)`, `Bash(git ls-tree:*)`, `Bash(gh pr list:*)`, `Bash(gh api:*)`, and the Atlassian read tools (`mcp__plugin_atlassian_atlassian__getJiraIssue`, `…__searchJiraIssuesUsingJql`). `BUILD_ALLOWED_TOOLS` = `PLAN_ALLOWED_TOOLS` + `Bash(git push:*)`, `Bash(git branch:*)`, `Bash(git switch:*)`, `Bash(gh pr create:*)`, `Bash(gh pr edit:*)`, `Bash(npm test:*)`, `Bash(npx:*)`, `Bash(uv run:*)`, `Bash(lsof:*)`, `mcp__plugin_playwright_playwright__*`. No Jira write tools in either.

- [ ] **Step 4: Run to verify they pass**

Run: `npm test`
Expected: PASS

- [ ] **Step 5: Stop for Colt's review, then commit**

```bash
git add jobs/scheduler.js jobs/claude.js jobs/index.js test/scheduler.test.js test/job-claude.test.js
git commit -m "feat(jobs): interval schedules and Claude session ids"
```

---

### Task 3: `ticket-planner` unattended and the new `plan-scrutiny` skill

**Files (in `~/Work/claude_code_tools/ColtW/skills/`):**
- Modify: `ticket-planner/SKILL.md`
- Create: `plan-scrutiny/SKILL.md`

**Interfaces:**
- Produces: the `WD_RESULT` contracts the job parses.
  - `/ticket-planner <KEY> --unattended` →
    `WD_RESULT {"ok":true,"docsDir":"…","kind":"bug|story|task","steps":7,"workstreams":2,"split":[{"position":1,"title":"…"}],"touches":{"backend":true,"security":false,"migrations":false},"openQuestions":["…"]}`
  - `/ticket-planner <KEY> --unattended --work <position>` → runs that subtask's steps, commits per the plan, `WD_RESULT {"ok":true,"commits":3}` or `{"ok":false,"failedStep":"…","error":"…"}`
  - `/plan-scrutiny <docsDir> --unattended` → `WD_RESULT {"ok":true,"changes":["uses X, not Y"],"openQuestions":["…"],"kind":"…","steps":7,"split":[…],"touches":{…}}` (the size facts are read from the final `plan.md`, so an adopted plan gets them too)

- [ ] **Step 1: Write the `--unattended` section of `ticket-planner`**, in the same shape as `resolve-conflicts`' Unattended Mode: no chat rename, no questions (each becomes an open question), no presentation, finish with the `WD_RESULT` line. If `plan.md` already exists in the docs folder, stop with `{"ok":false,"error":"plan exists"}`.
- [ ] **Step 2: Add the "PR split" section** to the plan template: required when there are 2+ workstreams or more than `smallSteps` steps (the skill reads no config; the threshold is stated as 5 in the skill); one subtask per PR, titled, steps grouped under it, stacked in order. Small bugs: no split.
- [ ] **Step 3: Add the `--work <position>` mode** to "working through the plan": run only that subtask's unchecked steps, commit per the plan's commit sequence, tick the boxes in `plan.md`, stop at the subtask's end.
- [ ] **Step 4: Write `plan-scrutiny/SKILL.md`** from the spec section "The `plan-scrutiny` skill": input, the choices to list, two or three grounded alternatives each with `file:line`, the five weighing criteria, the three-part clear-winner test, rewrite + record vs open question, `alternatives.md` layout, unattended result. Attended use ends by presenting changes and open questions.
- [ ] **Step 5: Verify headless on a real ticket Colt names.** In a scratch worktree of PerformYard at `origin/master`:

Run: `claude -p "/ticket-planner <KEY> --unattended" --output-format stream-json --verbose --permission-mode dontAsk --allowedTools <PLAN_ALLOWED_TOOLS>` then `claude -p "/plan-scrutiny <docsDir> --unattended" …`
Expected: each ends with a `WD_RESULT` line that parses and has every field above; `plan.md` and `alternatives.md` exist in the docs folder; no Jira write happened.

- [ ] **Step 6: Show Colt both diffs, then commit in `claude_code_tools` when told**

---

### Task 4: Slack Socket Mode listener

**Files:**
- Create: `slack/listener.js`
- Modify: `cli/doctor.js`
- Test: `test/slack-listener.test.js`

**Interfaces:**
- Consumes: `slackApi` from `notify/slack.js`
- Produces:
  - `parseAction(envelope) -> { decisionId: number, option: string, userId, channel, messageTs, responseUrl } | null` (`action_id` `decision:<id>:<option>`; `option` may contain `:`, e.g. `start:hands-off`, `fix:2`)
  - `createSlackListener({ appToken, userId, onAction }, { fetch, WebSocket, setTimeout, clearTimeout }) -> { start(), stop(), state() -> { connected, lastConnectedAt, reconnects } }`
  - `onAction(action) -> Promise<{ ephemeral?: string }>`; a returned `ephemeral` is posted to `responseUrl` with `response_type: 'ephemeral'`, `replace_original: false`

- [ ] **Step 1: Write the failing tests**

```js
test('every envelope is acked with its envelope_id before handling', async () => { /* fake socket: send interactive envelope; assert first sent frame is {"envelope_id":"e1"} */ })
test('actions from another user are ignored', async () => { /* onAction never called */ })
test('parseAction splits decision id and option', () => {
  assert.deepEqual(pick(parseAction(envelopeWith('decision:12:start:hands-off')), ['decisionId', 'option']), { decisionId: 12, option: 'start:hands-off' })
  assert.equal(parseAction(envelopeWith('other:1')), null)
})
test('a disconnect envelope or socket close reconnects with backoff', async () => { /* fake setTimeout records delays [1000, 2000, …] capped at 60000; apps.connections.open called again */ })
test('an ephemeral reply goes to response_url', async () => { /* onAction returns { ephemeral: 'Already handled' }; fetch called with response_url */ })
```

- [ ] **Step 2: Run to verify they fail**

Run: `node --test test/slack-listener.test.js`
Expected: FAIL (module not found)

- [ ] **Step 3: Implement.** `apps.connections.open` with `appToken` gives the URL; ack every envelope with `{ envelope_id }` first; handle `type: 'interactive'` with `payload.type === 'block_actions'`; `type: 'disconnect'` and socket `close` reconnect (backoff doubles from 1 s, cap 60 s, reset on `hello`). Doctor: "Slack app token can open a socket" (`apps.connections.open` ok), and the running server's `state()` via `GET /api/automations/state` (new route, same trusted-request check).

- [ ] **Step 4: Run to verify they pass**

Run: `npm test`
Expected: PASS

- [ ] **Step 5: Stop for Colt's review, then commit**

```bash
git add slack cli/doctor.js routes.js test/slack-listener.test.js
git commit -m "feat(slack): Socket Mode listener for button clicks"
```

---

### Task 5: Gate, suggested mode, ticket checkouts

**Files:**
- Create: `jobs/plan/gate.js`, `jobs/plan/mode.js`, `jobs/plan/checkout.js`
- Modify: `collect/jira.js` (export `fetchMyself(config, opts) -> { accountId }`, extracted from `assertAuthenticated`), `config.js` (defaults below)
- Test: `test/plan-gate.test.js`, `test/plan-mode.test.js`, `test/plan-checkout.test.js`

**Interfaces:**
- Produces:
  - `qualifies(item, { myAccountId }) -> boolean`: `item.jira.assigneeAccountId === myAccountId && item.jira.activeSprint && item.jira.statusCategory === 'To Do'`
  - `standDownReason(row, item, { myAccountId }) -> 'started-outside' | 'unassigned' | 'left-sprint' | 'done' | null` (`item` must be present; see Task 6)
  - `repoForKey(key, config) -> string` from `config.automations.plan.repos` (`{ PY: 'PerformYard/PerformYard', Logan: 'PerformYard/Logan' }`)
  - `suggestMode(facts, { smallSteps }) -> { mode: 'hands-off' | 'checkpoints', reason: string } | null`
  - `ticketCheckoutDir(key, config) -> string` (`config.automations.ticketsDir`, default `~/Work/.auto/tickets`)
  - `ensureTicketCheckout({ key, repo }, config, { run }) -> dir` (`git -C <job checkout dir> fetch origin`, then `worktree add <dir> -b wd/<key> origin/master` from the repo's job checkout); `removeTicketCheckout({ key, repo }, config, { run })`
- Config defaults: `automations.plan = { repos: {…}, smallSteps: 5, portWaitMinutes: 30, planTimeoutMinutes: 30, buildTimeoutMinutes: 90 }`

- [ ] **Step 1: Write the failing tests**

```js
test('qualifies: assigned to me, active sprint, To Do', () => {
  const item = { key: 'PY-1', jira: { assigneeAccountId: 'me', activeSprint: 'S1', statusCategory: 'To Do' } }
  assert.equal(qualifies(item, { myAccountId: 'me' }), true)
  assert.equal(qualifies({ ...item, jira: { ...item.jira, activeSprint: null } }, { myAccountId: 'me' }), false)
  assert.equal(qualifies({ ...item, jira: { ...item.jira, statusCategory: 'In Progress' } }, { myAccountId: 'me' }), false)
  assert.equal(qualifies({ ...item, jira: { ...item.jira, assigneeAccountId: 'other' } }, { myAccountId: 'me' }), false)
})

test('suggestMode', () => {
  const base = { kind: 'story', steps: 4, touches: { backend: false, security: false, migrations: false }, openQuestions: [] }
  assert.equal(suggestMode(base, { smallSteps: 5 }).mode, 'hands-off')
  assert.equal(suggestMode({ ...base, kind: 'bug', steps: 9 }, { smallSteps: 5 }).mode, 'hands-off')
  assert.equal(suggestMode({ ...base, steps: 9 }, { smallSteps: 5 }).mode, 'checkpoints')
  assert.equal(suggestMode({ ...base, touches: { ...base.touches, security: true } }, { smallSteps: 5 }).mode, 'checkpoints')
  assert.equal(suggestMode({ ...base, openQuestions: ['q'] }, { smallSteps: 5 }), null)
  assert.match(suggestMode(base, { smallSteps: 5 }).reason, /4 steps/)
})

test('standDownReason', () => {
  const row = { phase: 'approved', mode: null }
  const item = { jira: { assigneeAccountId: 'me', activeSprint: 'S1', statusCategory: 'In Progress' } }
  assert.equal(standDownReason(row, item, { myAccountId: 'me' }), 'started-outside')
  assert.equal(standDownReason({ ...row, phase: 'building' }, item, { myAccountId: 'me' }), null)
})

test('ensureTicketCheckout adds a worktree off the job checkout once', async () => { /* fake run: rev-parse fails first time → worktree add called with ['-b', 'wd/PY-1', 'origin/master']; second call → no add */ })
```

- [ ] **Step 2: Run to verify they fail**

Run: `node --test test/plan-gate.test.js test/plan-mode.test.js test/plan-checkout.test.js`
Expected: FAIL (modules not found)

- [ ] **Step 3: Implement.** A bug is always hands-off when it has no open questions, whatever its size (Colt: "bug fix I see as I don't need to steer"); security or migrations still yield checkpoints for a bug. Reason strings: `"bug fix, 3 steps"`, `"4 steps, frontend only"`, `"touches a backend route"`, `"touches permissions"`, `"has a migration"`, `"9 steps"`. `started-outside` is only for phases `planned`/`approved`.

- [ ] **Step 4: Run to verify they pass**

Run: `npm test`
Expected: PASS

- [ ] **Step 5: Stop for Colt's review, then commit**

```bash
git add jobs/plan collect/jira.js config.js test/plan-gate.test.js test/plan-mode.test.js test/plan-checkout.test.js
git commit -m "feat(plan): ticket gate, suggested mode and ticket checkouts"
```

---

### Task 6: The watch pass and the brief

**Files:**
- Create: `jobs/plan/watch.js`, `jobs/plan/brief.js`
- Modify: `jobs/index.js` (register `plan-watch`)
- Test: `test/plan-watch.test.js`, `test/plan-brief.test.js`

**Interfaces:**
- Consumes: `qualifies`, `standDownReason` (Task 5); store tickets (Task 1)
- Produces:
  - `watchTickets({ config, store, notifier, getBoard, myAccountId, enqueuePlan, standDown }) -> { queued: string[], stoodDown: string[] }`
  - `briefMessage({ ticket, facts, changes, openQuestions, suggestion, decisionId, phase }) -> { text, blocks }`
  - `threadReply({ text, buttons?: [{ label, option, primary? }], decisionId? }) -> { text, blocks }`
  - Button `action_id`s: `decision:<id>:open-session|refresh|approve|replan|start:hands-off|start:checkpoints|start:steer|continue|stop|fix:<n>|skip:<n>|ship`

- [ ] **Step 1: Write the failing tests**

```js
test('a qualifying ticket with no row is queued once', async () => {
  const result = await watchTickets(depsWith({ items: [qualifyingItem('PY-1')] }))
  assert.deepEqual(result.queued, ['PY-1'])
  assert.equal(store.ticket('PY-1').phase, 'queued')
  assert.deepEqual((await watchTickets(depsWith({ items: [qualifyingItem('PY-1')] }))).queued, [])
})

test('a board with errors never stands anything down', async () => {
  store.addTicket({ key: 'PY-2', repo: 'PerformYard/PerformYard', title: 't', phase: 'planned' })
  const result = await watchTickets(depsWith({ items: [], errors: ['jira: 500'] }))
  assert.deepEqual(result.stoodDown, [])
})

test('a ticket missing from a clean board is fetched by key before standing down', async () => { /* fetchByKeys returns it Done → standDown('PY-2', 'done') */ })

test('brief: no start buttons with open questions; suggested start is primary', () => {
  const withQuestions = briefMessage(fixture({ openQuestions: ['a', 'b', 'c', 'd'] }))
  assert.ok(!actionIds(withQuestions).some((id) => id.includes(':start:')))
  assert.match(textOf(withQuestions), /\+1 more/)
  const ready = briefMessage(fixture({ openQuestions: [], suggestion: { mode: 'checkpoints', reason: 'touches a backend route' } }))
  assert.equal(buttonFor(ready, 'start:checkpoints').style, 'primary')
  assert.match(textOf(ready), /Suggest: Checkpoints \(touches a backend route\)/)
})

test('brief shows one Changed line per scrutiny change', () => { /* two changes → two "Changed:" lines; none → no "Changed:" */ })
```

- [ ] **Step 2: Run to verify they fail**

Run: `node --test test/plan-watch.test.js test/plan-brief.test.js`
Expected: FAIL

- [ ] **Step 3: Implement.** Watch reads `getBoard()`; if `board.errors?.length` it only enqueues, never stands down. A row whose ticket is absent from the board is fetched with `fetchByKeys`; a fetch error skips it. The brief's header line follows the spec sketch: `<KEY> · <title>` / `Planned · <N> PRs (stacked) · <steps> steps · <N> open question(s)`. `plan-watch` runs as a job named `plan-watch` through `createJobs`, and the plan queue and build queue are module-level FIFO queues in `jobs/plan/index.js`, each running one item at a time.

- [ ] **Step 4: Run to verify they pass**

Run: `npm test`
Expected: PASS

- [ ] **Step 5: Stop for Colt's review, then commit**

```bash
git add jobs test/plan-watch.test.js test/plan-brief.test.js
git commit -m "feat(plan): watch for qualifying tickets and build the brief"
```

---

### Task 7: Plan a ticket

**Files:**
- Create: `jobs/plan/plan.js`, `jobs/plan/index.js`
- Test: `test/plan-run.test.js`

**Interfaces:**
- Consumes: `ensureTicketCheckout`, `suggestMode`, `briefMessage`, `spawnSkill` (Task 2), store
- Produces: `planTicket(key, { config, store, notifier }, { run, spawnSkill, now, findPlan }) -> { ok, phase }`; `findPlan(key) -> { dir, hasPlan } | null` (from the board's `item.plans`)

- [ ] **Step 1: Write the failing tests**

```js
test('plans, scrutinizes, records artifacts and posts the brief', async () => {
  const result = await planTicket('PY-1', deps({ planner: okPlan(), scrutiny: { ok: true, changes: ['uses X'], openQuestions: [] } }))
  assert.equal(result.phase, 'planned')
  assert.deepEqual(spawned.map((call) => call.prompt), ['/ticket-planner PY-1 --unattended', `/plan-scrutiny ${docsDir} --unattended`])
  assert.deepEqual(store.db.prepare('SELECT kind FROM artifacts').all().map((row) => row.kind), ['plan', 'plan-alternative'])
  assert.equal(store.ticket('PY-1').slack_ts, posted[0].ts)
  assert.equal(store.pendingDecisions('PY-1').length, 1)
})

test('an existing plan.md is adopted: scrutiny only', async () => {
  await planTicket('PY-1', deps({ findPlan: () => ({ dir: docsDir, hasPlan: true }) }))
  assert.deepEqual(spawned.map((call) => call.prompt), [`/plan-scrutiny ${docsDir} --unattended`])
})

test('a planner with no WD_RESULT fails once with Re-plan and is not re-queued', async () => {
  const result = await planTicket('PY-1', deps({ planner: null }))
  assert.equal(result.ok, false)
  assert.equal(store.ticket('PY-1').phase, 'failed')
  assert.ok(actionIds(posted.at(-1)).some((id) => id.endsWith(':replan')))
  assert.deepEqual((await watchTickets(watchDeps())).queued, [])
})

test('the scrutiny session id is stored for Open session', async () => { /* ticket.session_id === scrutiny sessionId */ })
```

- [ ] **Step 2: Run to verify they fail**

Run: `node --test test/plan-run.test.js`
Expected: FAIL

- [ ] **Step 3: Implement.** Phase `queued` → `planning` → `planned` | `failed`. Split rows go to `setTicketPrs`; no split → one row titled with the ticket title. The facts for `suggestMode` and the split come from scrutiny's result (it reads the final `plan.md`, so a rewrite or an adopted plan is covered); open questions are scrutiny's final list. A `runs` row with `automation: 'plan'` wraps it; logs to `<logsDir>/plan/<KEY>-<step>.jsonl`.

- [ ] **Step 4: Run to verify they pass**

Run: `npm test`
Expected: PASS

- [ ] **Step 5: Stop for Colt's review, then commit**

```bash
git add jobs/plan test/plan-run.test.js
git commit -m "feat(plan): plan and scrutinize a ticket, then brief Colt"
```

---

### Task 8: Jira writes and the planning buttons

**Files:**
- Create: `jobs/plan/jira-write.js`, `jobs/plan/actions.js`
- Modify: `server.js` (start the listener with `onAction` → `handleAction`)
- Test: `test/plan-jira-write.test.js`, `test/plan-actions.test.js`

**Interfaces:**
- Consumes: `answerDecision`, `launchScript` and `q` from `actions/open.js`, `planTicket`
- Produces:
  - `createSubtask(config, { parentKey, summary, assigneeAccountId }, { fetch }) -> key` (issue type found by name `Sub-task` from the project's create metadata)
  - `transitionTo(config, key, names: string[], { fetch }) -> { ok, to } | { ok: false, available: string[] }`
  - `addComment(config, key, markdownText, { fetch })`, `setField(config, key, fieldId, value, { fetch })`
  - `handleAction(action, deps) -> { ephemeral? }` dispatching on `option`

- [ ] **Step 1: Write the failing tests**

```js
test('transitionTo picks the first matching name and reports what was available otherwise', async () => { /* transitions [{id:'31',name:'In Progress'}] → POST {transition:{id:'31'}}; names ['In Code Review','In Review'] with none → { ok:false, available:['In Progress'] } */ })

test('approve creates one subtask per split PR, keeps the ticket in To Do, and edits the brief', async () => {
  await handleAction(clickOn('approve'), deps)
  assert.deepEqual(createdSubtasks.map((subtask) => subtask.summary), ['PR 1 title', 'PR 2 title'])
  assert.equal(transitions.length, 0)
  assert.equal(store.ticket('PY-1').phase, 'approved')
  assert.match(lastReply().text, /Approved · 2 subtasks created/)
  assert.equal(updatedMessages.length, 1)
})

test('approve with subtasks already created reuses them by position', async () => { /* ticket_prs.subtask_key set for 1 → only 2 created */ })

test('a click on an answered decision replies Already handled and does nothing', async () => {
  assert.deepEqual(await handleAction(clickOn('approve'), deps), { ephemeral: 'Already handled.' })
})

test('open-session launches claude --resume in the ticket checkout', async () => {
  await handleAction(clickOn('open-session'), deps)
  assert.match(launched[0].script, /cd '.*\/tickets\/PY-1'/)
  assert.match(launched[0].script, /claude --resume 'sess-1'/)
})

test('replan supersedes the plan artifacts and lists unneeded subtasks', async () => { /* old split 3, new split 2 with subtask 3 created → reply names PY-103 to close; artifacts.supersedes_id set */ })

test('a failed Jira write leaves the decision pending and says what failed', async () => { /* createSubtask throws → decision back to pending, reply contains error */ })
```

- [ ] **Step 2: Run to verify they fail**

Run: `node --test test/plan-jira-write.test.js test/plan-actions.test.js`
Expected: FAIL

- [ ] **Step 3: Implement.** Jira calls use `authHeader(config)` and `${config.jiraSite}/rest/api/3/…`. Every button set is one decision; answering it is the first thing each handler does, and on a failed side effect the handler re-opens a fresh pending decision with the same options and edits the message to it. After any handled click, `notifier.update` replaces the message's buttons with the outcome line. `refresh` runs no Claude session; it re-reads the docs folder with a pure parser `planFacts(markdown) -> { steps, split, openQuestions }` (count `- [ ]` steps under `## Steps`, `## PR split` entries, `## Open questions` bullets) and rebuilds the brief.

- [ ] **Step 4: Run to verify they pass**

Run: `npm test`
Expected: PASS

- [ ] **Step 5: Stop for Colt's review, then commit**

```bash
git add jobs/plan server.js test/plan-jira-write.test.js test/plan-actions.test.js
git commit -m "feat(plan): approve, re-plan, open session and refresh from Slack"
```

---

### Task 9: Finishing skills run unattended

**Files (in `~/Work/claude_code_tools/ColtW/skills/`):**
- Modify: `ticket-finisher/SKILL.md`, `open-pr/SKILL.md`, `test-ticket/SKILL.md`

**Interfaces:**
- Produces:
  - `/ticket-finisher --unattended` → `WD_RESULT {"ok":true,"fixed":["…"],"raised":[{"n":1,"finding":"…","analysis":"…","file":"…:12"}],"browser":"done|skipped: <why>"}`
  - `/open-pr --unattended` → draft only, no CI watch: `WD_RESULT {"ok":true,"pr":123,"url":"…","base":"…"}`
  - `/test-ticket <KEY> --unattended` → own-ticket mode, writes `## Testing instructions` and `## QA Impact` to `<docsDir>/ship.md`: `WD_RESULT {"ok":true,"ship":"…/ship.md"}`

- [ ] **Step 1: `ticket-finisher` unattended:** run the checklist; fix check failures in the branch's own code; for each review finding write the fix-or-raise analysis and fix only when all four spec conditions hold (own code, in scope, existing pattern, a failing test first); return the rest as `raised`. Skip Step 14 (Jira). Browser checks: if the caller passes `--no-browser`, skip and say why.
- [ ] **Step 2: `open-pr` unattended:** never `ready`, no go-block, no CI watch, Jira untouched.
- [ ] **Step 3: `test-ticket` unattended:** own-ticket path only; write to `ship.md`, never Jira.
- [ ] **Step 4: Verify headless** on a scratch branch Colt names, each skill with `BUILD_ALLOWED_TOOLS`.
Expected: each ends with a parsing `WD_RESULT`; no PR marked ready; no Jira change (check the ticket's history).
- [ ] **Step 5: Show Colt the three diffs, then commit in `claude_code_tools` when told**

---

### Task 10: Build modes, findings and the port wait

**Files:**
- Create: `jobs/plan/build.js`, `jobs/plan/port.js`
- Modify: `jobs/plan/actions.js` (`start:*`, `continue`, `stop`, `fix:<n>`, `skip:<n>`), `jobs/branch-sync/gather.js` (skip branches of tickets in `building`)
- Test: `test/plan-build.test.js`, `test/plan-port.test.js`, `test/branch-sync-gather.test.js`

**Interfaces:**
- Consumes: `transitionTo`, `createSubtask`, `spawnSkill` with `BUILD_ALLOWED_TOOLS`, `installIfLockChanged`, ticket PR rows
- Produces:
  - `waitForPort(port, { run, sleep, minutes }) -> boolean` (polls `lsof -iTCP:<port> -sTCP:LISTEN` each minute)
  - `startBuild(key, mode, deps) -> void` (queues; one running build at a time)
  - `buildNext(key, deps) -> { state: 'waiting' | 'ready-to-ship' | 'stopped' | 'failed' }`
  - `gatherTargets(board, { busyBranches: Set<string> })` excludes `repo#branch` in the set with reason `build running`

- [ ] **Step 1: Write the failing tests**

```js
test('start moves the ticket and first subtask to In Progress, creating subtasks if needed', async () => {
  await handleAction(clickOn('start:hands-off'), deps)
  assert.deepEqual(transitions, [['PY-1', 'In Progress'], ['PY-101', 'In Progress']])
})

test('subtasks are stacked: PR 2 branches from PR 1', async () => {
  await runToEnd('hands-off')
  assert.deepEqual(branchCreates, [['wd/PY-1-1', 'origin/master'], ['wd/PY-1-2', 'origin/wd/PY-1-1']])
  assert.deepEqual(openPrBases, ['master', 'wd/PY-1-1'])
})

test('checkpoints mode waits after each PR with Continue / Open session / Stop', async () => {
  const outcome = await buildNext('PY-1', depsFor('checkpoints'))
  assert.equal(outcome.state, 'waiting')
  assert.deepEqual(buttonOptions(lastReply()), ['continue', 'open-session', 'stop'])
  assert.match(lastReply().text, /PR 1 of 2 ready/)
})

test('a raised finding gets Fix / Skip and blocks Ship it until answered', async () => { /* finisher raised 1 → reply with fix:1 skip:1; ship button absent; after skip:1 → ship.md summary + ship button */ })

test('a failed step stops the build with the failure and Open session / Stop', async () => { /* --work returns ok:false → state 'failed', reply names failedStep */ })

test('busy port: waits, then skips browser checks and says so', async () => {
  assert.equal(await waitForPort(8888, { run: alwaysListening, sleep: noSleep, minutes: 30 }), false)
  /* build passes --no-browser and replies "browser checks skipped: 8888 busy" */
})

test('steer: creates the branch, moves Jira, opens Terminal, phase handed-off', async () => { /* no --work spawn; launchScript called; phase 'handed-off' */ })

test('branch sync skips branches of a running build', () => { /* busyBranches has PerformYard/PerformYard#wd/PY-1-1 → excluded with 'build running' */ })
```

- [ ] **Step 2: Run to verify they fail**

Run: `node --test test/plan-build.test.js test/plan-port.test.js test/branch-sync-gather.test.js`
Expected: FAIL

- [ ] **Step 3: Implement.** Per subtask: fetch; `git switch -c wd/<KEY>-<n> <base>` where base is `origin/master` for 1, else `origin/<previous branch>` (fetched first); `installIfLockChanged`; `/ticket-planner <KEY> --unattended --work <n>`; `waitForPort` then `/ticket-finisher --unattended` (with `--no-browser` when the port stayed busy); `/open-pr --unattended`; record `branch`, `prNumber`, `state: 'opened'`; store the build session id and branch on the ticket. After the last PR: `/test-ticket <KEY> --unattended`, and `/bug-notes <KEY> --unattended` for bugs (Task 12), then phase `ready-to-ship` with the Ship it summary. `stop` sets a flag checked between steps. `fix:<n>` resumes the build session with "fix finding n" and pushes. Subtasks move to In Progress as each starts. Server wiring passes `busyBranches` from `ticketPrs` of `building` tickets to branch sync.

- [ ] **Step 4: Run to verify they pass**

Run: `npm test`
Expected: PASS

- [ ] **Step 5: Stop for Colt's review, then commit**

```bash
git add jobs test/plan-build.test.js test/plan-port.test.js test/branch-sync-gather.test.js
git commit -m "feat(plan): build in hands-off, checkpoints or steer"
```

---

### Task 11: Ship it, phases, stand-down, recovery, doctor

**Files:**
- Create: `jobs/plan/ship.js`, `jobs/plan/phase.js`
- Modify: `jobs/plan/actions.js` (`ship`), `jobs/plan/watch.js` (stand-down replies, Done cleanup), `jobs/scheduler.js` (`recoverInterrupted` also handles tickets), `cli/doctor.js`, `README.md`, `SETUP.md`
- Test: `test/plan-ship.test.js`, `test/plan-phase.test.js`, `test/scheduler.test.js`, `test/plan-watch.test.js`

**Interfaces:**
- Produces:
  - `shipTicket(key, deps) -> { ok, done: string[], failed: string[] }`
  - `parseShip(markdown) -> { testingInstructions, qaImpact, rootCause?, bugIntroduced?, resolutionComment? }`
  - `derivePhase(row, item) -> string` (spec table)

- [ ] **Step 1: Write the failing tests**

```js
test('ship marks PRs ready, moves subtasks to In Code Review, posts Jira text, in that order', async () => {
  const result = await shipTicket('PY-1', deps)
  assert.deepEqual(calls, [['gh', 'pr', 'ready', '10'], ['gh', 'pr', 'ready', '11'], ['transition', 'PY-101', 'In Code Review'], ['transition', 'PY-102', 'In Code Review'], ['comment', 'PY-1'], ['field', 'PY-1', 'customfield_10065']])
  assert.equal(result.ok, true)
})

test('ship reports a partial failure and keeps going', async () => { /* comment fails → failed: ['testing instructions comment'], rest done */ })

test('derivePhase', () => {
  assert.equal(derivePhase({ phase: 'ready-to-ship' }, itemWith({ statusCategory: 'In Progress', prs: [{ isDraft: false }] })), 'code-review')
  assert.equal(derivePhase({ phase: 'planned' }, itemWith({ statusCategory: 'To Do' })), 'planned')
  assert.equal(derivePhase({ phase: 'building' }, itemWith({ status: 'Ready To Test' })), 'testing')
  assert.equal(derivePhase({ phase: 'building' }, itemWith({ statusCategory: 'Done' })), 'done')
})

test('recovery: planning becomes failed, building becomes stopped, each with a thread reply', async () => { /* … */ })

test('stand-down: started-outside removes start buttons and replies', async () => { /* expireDecisions called, reply "started outside work-dash" */ })

test('done: the ticket checkout is removed', async () => { /* removeTicketCheckout called */ })
```

- [ ] **Step 2: Run to verify they fail**

Run: `node --test test/plan-ship.test.js test/plan-phase.test.js test/scheduler.test.js test/plan-watch.test.js`
Expected: FAIL

- [ ] **Step 3: Implement.** For bugs, ship also writes Root Cause (`customfield_10058`), Bug Introduced (`customfield_10096`) when drafted, and the resolution comment, from `bug-notes`' drafts (Task 12). No bug-specific transition: `bug-notes` never moves status. The Ship it message lists exactly these actions before the button. Doctor adds: ticket checkouts dir writable, `automations.plan.repos` each have a job checkout, listener connected. README: a "Plan and approve" section; SETUP: nothing new to create in Slack (app already two-way), one line on `automations.plan`.

- [ ] **Step 4: Run to verify they pass**

Run: `npm test`
Expected: PASS (whole suite)

- [ ] **Step 5: Stop for Colt's review, then commit**

```bash
git add jobs cli README.md SETUP.md test
git commit -m "feat(plan): ship it, phases, stand-down and recovery"
```

---

### Task 12: `close-bug` → `bug-notes` rework (planned together with Colt)

**Files:** `~/Work/claude_code_tools/ColtW/skills/bug-notes/SKILL.md` (renamed from `close-bug`), references in `open-pr`, `bug-triage` and the ColtW README

**Interfaces:**
- Produces: `/bug-notes <KEY> --unattended --docs <dir>` drafts `## Root cause`, `## Bug introduced`, `## Resolution comment` and `## PR checklist` into `<docsDir>/ship.md`, and ends with `WD_RESULT {"ok":true,"ship":"…/ship.md"}`. Never posts.

- [ ] **Step 1: Stop and plan the rework with Colt.** Ask what he wants `close-bug` to become, then write its scope here as steps before editing. Tasks 10 and 11 consume only the minimum interface above; if Colt's rework changes it, update their `parseShip` and ship order to match.
- [ ] **Step 2: Implement the agreed rework.**
- [ ] **Step 3: Verify headless on a fixed bug Colt names.** Expected: `ship.md` sections written, no Jira change.
- [ ] **Step 4: Show Colt the diff, then commit in `claude_code_tools` when told**

---

## Order and dependencies

Tasks 1 → 2 → 3 → 4 → 5 → 6 → 7 → 8 → 9 → 10 → 12 → 11. Task 3 (skills) must land before Task 7 can be checked against a real ticket; Task 12 before Task 11's bug path. After Task 8, Colt can use planning, approve and open session for real; builds arrive with Task 10.
