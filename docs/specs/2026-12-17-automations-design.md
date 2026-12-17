# work-dash automations: shared store, Slack bot, branch sync — Design

**Date:** 2026-12-17
**Status:** Design, pending Colt's approval
**Location:** `/Users/cweiner/Work/work-dash`

## Purpose

Colt wants work-dash to do recurring work for him on a schedule, not only show it.
The first job keeps every open PR of his current with its base, so branches never
rot behind master or behind their parent in a stack, and conflicts get resolved
while they are still small. He gets a Slack summary of what happened.

Two more jobs follow, and the foundation is designed for them now:

1. **Branch sync** (built first): four times a weekday, update every open PR with its base, resolving conflicts, pushing, and watching CI.
2. **Code-review resolver**: work through review comments on his PRs automatically.
3. **Plan and approve**: create an implementation plan for a ticket, verify it against alternatives, post a breakdown to Slack, and implement only when Colt approves it (MVP: a link button to a local decision page; later: replying in Slack).

The local store is shared infrastructure for every future automation, not a
history log for branch sync. Other jobs and skills will read and write it.

## Users and use

- Colt, alone, on his Mac. Not shared, not hosted.
- He reads results in Slack. The database is for the automations, not for him to browse.

## Goals

1. A local SQLite store with a schema that serves all three jobs above.
2. A Slack bot (a Slack app with a bot user) with its own DM conversation with Colt, send-only in the MVP.
3. The branch-sync job, end to end, on a schedule.
4. work-dash runs always-on, so the schedule and (later) the bot are always listening.
5. A local decision page that Slack link buttons open, so approvals work without Slack calling back. Designed now, built with job 3, since branch sync asks nothing.

## Non-goals

- Jobs 2 and 3. Their tables are designed here; their behaviour is not built.
- Receiving Slack replies or button clicks. The MVP only sends; approvals go through link buttons to a local page. The Slack app is configured for two-way from day one and the store is shaped for it, but no listener is built (see "Two-way ready" below).
- A UI for the store. No new board tab.
- Running anywhere but this Mac. Cloud schedules cannot reach the checkouts or the server.

## Anti-goals (failure even if it "works")

- Pushing a guess. A conflict that needs a human judgment call must never reach a PR.
- Touching Colt's working checkouts (`PY-1..3`, `Logan`, `Logan2`, `Logan3`) in a way that could lose or disturb his work.
- Fixing CI failures the job did not cause.
- Silence that looks like success. A no-op run still says it ran.

## Decisions made with Colt

| Topic | Decision |
|---|---|
| Schedule | 08:00, 11:00, 14:00, 17:00 |
| Which branches | Every branch with Colt's **open PR, drafts included**. Skip PRs whose Jira ticket is Done. Skip local branches with no PR |
| Base | The PR's `baseRefName`: master, or the parent PR's branch in a stack |
| Push | Yes, push every update |
| CI | Watch CI on every pushed PR. Fix a failure only when it traces to a conflict the job resolved, using `ci-fix`. Report everything else |
| Recording | Conflicts resolved and CI outcomes go in the Slack report **and** the database |
| Store | Shared, for future automations |
| Slack | Colt's own bot, its own DM. Colt can create the app himself, so no admin wait. MVP is send-only with link buttons to a local decision page, built with two-way in mind: app settings, config and the decisions path are ready for it, the listener is not built |
| No-op run | One line: "all current" |
| Where it lives | Inside work-dash, not Xavier and not a new repo |
| Job checkout | Worktrees owned by the job, so the user's slots are never used. `~/Work/PerformYard` is free to host the PY one |
| Branch in use | Skip a branch checked out in one of Colt's slots that is dirty or ahead of origin. Report it as `in use` |
| Approved PRs | Update them like any other. Pushing does not dismiss approvals in this repo |
| Unverifiable resolutions | Push and trust CI. A hand-resolved conflict with no local check (e.g. PY's Python code) is pushed, and the CI watch is its check |

## Approaches considered

**How the server drives Claude for conflicted branches**

1. **Spawn `claude -p` per task** (chosen). The server runs a skill headless in the job's worktree and reads a result back. This reuses Colt's skills as written, matches how work-dash already launches skills, and is how Xavier drives every agent step (`Xavier/packages/adapter-claude-code/src/index.ts`), so the pattern is proven on this machine.
2. Claude Agent SDK in-process. Tighter control, but a new dependency, and the skill logic would be duplicated or hand-loaded. Scales worse to jobs 2 and 3.
3. Cloud scheduled agents. Ruled out: no access to local checkouts or `localhost`.

**Where the automations live**

1. **work-dash** (chosen). It already holds the branch data, is a long-running local server, and its "run a skill" action is the natural target for a future "implement" reply.
2. Xavier. It already has a daemon, cron triggers, worktrees, a SQLite store and human approval gates, and a parked plan→implement workflow. Rejected by Colt: it is a team tool owned by someone else, and these are personal automations.
3. A new repo. Duplicates the branch collection work-dash already does.

**Store**

1. **SQLite via `node:sqlite`** (chosen). One file, no server that can be down at 8am, built into Node (work-dash runs on Node 26), readable by any future skill through the `sqlite3` CLI that ships with macOS. Same choice Xavier made.
2. Postgres. Only pays off with many concurrent writers or other people querying. Neither applies, and it is one more service that has to be running.

**Two-way Slack**

1. **Send-only, built with two-way in mind** (chosen). Create the app with two-way settings now, reserve the app token in config, record where each answer came from, and route every answer through one function. No listener code. Nothing in branch sync asks Colt anything, so a listener would sit idle.
2. Build the Socket Mode listener now with one small use (a "sync now" DM). Proves the connection end to end, but adds a task, reconnect handling and tests for something not needed yet.
3. Leave the original send-only design. Costs a second round of app settings later and possibly reworking how decisions are answered.

## Architecture

```
launchd (KeepAlive)
  └─ work-dash server (node, 127.0.0.1)
       ├─ board collector            (existing)
       ├─ scheduler                  (new: fires jobs, catch-up, overlap lock)
       ├─ jobs/branch-sync           (new)
       │    ├─ gh pr update-branch           clean updates
       │    ├─ claude -p /resolve-conflicts  conflicted updates, in the job worktree
       │    ├─ CI watcher (gh, polling)      every pushed PR
       │    └─ claude -p /ci-fix             only conflict-traced failures
       ├─ store (node:sqlite)        (new: ~/.local/share/automations/automations.db)
       ├─ slack (outbound Web API)   (new; inbound Socket Mode later, app already set up for it)
       └─ decision page              (new: /decide/<id>, opened from Slack link buttons)
```

### Always-on

- A LaunchAgent at `~/Library/LaunchAgents/com.work-dash.server.plist` with `RunAtLoad` and `KeepAlive`, running `bin/work-dash`.
- launchd starts processes with a minimal `PATH`. The plist must set `PATH` to include `node`, `git`, `gh` and `claude`. This is the most likely first-day failure.
- `work-dash doctor` gains checks: LaunchAgent loaded, DB writable, Slack token valid (or the macOS fallback available), job worktrees present, `claude` and `gh` resolvable from the launchd `PATH`.
- Logs: stdout/stderr to `~/.local/share/automations/logs/server.log`.

### Scheduler

- Lives in the server process. A one-minute tick compares the clock with each job's schedule and the `runs` table.
- Weekdays only, local time (US Eastern).
- **Catch-up:** if a slot was missed (the Mac was asleep), run once on wake, unless the next slot is under an hour away. Recorded with `trigger = 'catch-up'`.
- **Overlap:** one running instance per job. A slot that fires while the previous run is still going records a `runs` row with `status = 'skipped'` and reason `overlap`, and sends nothing.
- A manual trigger (`POST /api/jobs/branch-sync/run` and `work-dash run branch-sync`) for testing, recorded with `trigger = 'manual'`.

## The store

**File:** `~/.local/share/automations/automations.db`, WAL mode, `foreign_keys = ON`.
Outside the repo on purpose: it outlives checkouts and is shared by anything that automates.

**Module:** `store/db.js` opens it, runs migrations, and exposes small typed helpers
(`startRun`, `finishRun`, `addItem`, `addEvent`, `addDecision`, …). Nothing else
writes SQL. Future skills read it through `sqlite3`; writes from outside the server
go through a CLI (`work-dash store …`) so the schema has one owner.

**Migrations:** a `schema_migrations(version, applied_at)` table and numbered
migration files in `store/migrations/`. Applied in order at server start.

### Tables

```sql
runs (
  id            INTEGER PRIMARY KEY,
  automation    TEXT NOT NULL,          -- 'branch-sync', 'review-resolver', 'plan'
  trigger       TEXT NOT NULL,          -- 'schedule' | 'catch-up' | 'manual'
  started_at    TEXT NOT NULL,
  finished_at   TEXT,
  status        TEXT NOT NULL,          -- 'running' | 'ok' | 'partial' | 'failed' | 'skipped'
  summary       TEXT,                   -- JSON: the counts the Slack message was built from
  error         TEXT
)

run_items (                             -- one per PR / branch / ticket a run handled
  id            INTEGER PRIMARY KEY,
  run_id        INTEGER NOT NULL REFERENCES runs(id),
  repo          TEXT,                   -- 'PerformYard/PerformYard'
  ticket_key    TEXT,                   -- 'PY-12345'
  pr_number     INTEGER,
  branch        TEXT,
  base_branch   TEXT,
  head_before   TEXT,                   -- sha
  head_after    TEXT,                   -- sha
  outcome       TEXT NOT NULL,          -- per-automation vocabulary, below
  detail        TEXT                    -- JSON
)

events (                                -- what happened, in order
  id            INTEGER PRIMARY KEY,
  run_id        INTEGER NOT NULL REFERENCES runs(id),
  run_item_id   INTEGER REFERENCES run_items(id),
  at            TEXT NOT NULL,
  kind          TEXT NOT NULL,          -- vocabulary below
  payload       TEXT                    -- JSON
)

artifacts (                             -- files an automation produced (job 3: plans)
  id            INTEGER PRIMARY KEY,
  run_id        INTEGER REFERENCES runs(id),
  ticket_key    TEXT,
  kind          TEXT NOT NULL,          -- 'plan' | 'plan-alternative' | 'transcript' | …
  path          TEXT NOT NULL,
  sha256        TEXT,
  supersedes_id INTEGER REFERENCES artifacts(id),
  created_at    TEXT NOT NULL
)

decisions (                             -- questions put to Colt; the bot writes, jobs read
  id            INTEGER PRIMARY KEY,
  run_id        INTEGER REFERENCES runs(id),
  run_item_id   INTEGER REFERENCES run_items(id),
  subject       TEXT NOT NULL,          -- 'implement-plan' | 'conflict-needs-you' | …
  ticket_key    TEXT,
  question      TEXT NOT NULL,
  options       TEXT,                   -- JSON: the buttons offered
  token_hash    TEXT,                   -- sha256 of the one-time link token; null once used
  expires_at    TEXT,
  status        TEXT NOT NULL,          -- 'pending' | 'answered' | 'expired' | 'info'
  answer        TEXT,                   -- JSON
  answered_via  TEXT,                   -- 'page' | 'slack'; null until answered
  slack_channel TEXT,
  slack_ts      TEXT,
  asked_at      TEXT NOT NULL,
  answered_at   TEXT
)

slack_messages (                        -- so later messages can thread under earlier ones
  id            INTEGER PRIMARY KEY,
  run_id        INTEGER REFERENCES runs(id),
  channel       TEXT NOT NULL,
  ts            TEXT NOT NULL,
  thread_ts     TEXT,
  kind          TEXT NOT NULL,          -- 'run-summary' | 'ci-update' | 'decision'
  sent_at       TEXT NOT NULL
)
```

Indexes: `runs(automation, started_at)`, `run_items(repo, branch, head_before)`,
`events(run_item_id)`, `decisions(status)`.

In branch sync, a "needs you" conflict is a `decisions` row with `status = 'info'`.
Nothing waits on Colt's answer yet. Job 3 uses the same table with `pending`.

## Slack

**Bot:** a Slack app named "work-dash" with a bot user, in the PerformYard
workspace, installed for Colt. Colt can create the app himself, so there is no
admin wait.

- **Created two-way ready, used send-only.** Bot scopes `chat:write`, `im:write`, `im:history`. Socket Mode on, with an app-level token (`xapp-…`, `connections:write`). Interactivity on. Event subscription `message.im`. The MVP uses only `chat:write` and `im:write`; the rest is set once now so turning on two-way later needs no app changes or reinstall.
- Tokens live in `config.json` (already gitignored) as `slack.botToken` and `slack.appToken`, plus `slack.userId` (Colt's Slack member id). `appToken` is optional and unread in the MVP. `toSafeJSON` drops both tokens. The bot opens its DM with `conversations.open`.
- **No new dependency.** The server has none today. The MVP is three Web API calls through `fetch` (`conversations.open`, `chat.postMessage`, `chat.update`).
- **Sender is swappable.** One `notify(message)` interface with two senders: the Slack bot, and a fallback of macOS notifications (`util/notify.js`, with `terminal-notifier` so a click opens the decision page). Used when no bot token is configured, or the Slack call fails.

### Link buttons and the decision page

Any message that asks Colt something (job 3's "implement PR-123's plan?", and
later others) carries Block Kit **link buttons** (`url` buttons). Slack just opens
the URL; it never calls back.

- The URL is `http://127.0.0.1:<port>/decide/<decision-id>?t=<token>`. It works only on this Mac, where the server runs. That's accepted: work-dash is a one-machine tool.
- **The link never acts by itself.** Any web page can make the browser load a localhost URL, so a GET that started an implementation could be triggered by a page Colt happens to visit. The link opens a work-dash page showing the decision (for job 3, the plan breakdown and its alternatives). Its buttons POST back with the token, through the same `trusted-request.js` origin check the other actions use.
- **Token:** 32 random bytes per decision, stored only as `token_hash`, single use (cleared when answered), expiring after 7 days. An expired or used link shows the decision's final state instead of buttons.
- After an answer the server edits the Slack message (`chat.update`) to show the outcome, so the DM doesn't keep offering a button that no longer works.

### Two-way ready (listener not built)

The app is already set up for two-way (above). What the MVP does so adding the
listener later is additive, not a rework:

- **One answer path.** Every answer to a decision goes through `store.answerDecision(id, { answer, via })`, which sets `status = 'answered'`, `answer`, `answered_via`, `answered_at`, clears `token_hash`, and refuses a decision that is not `pending` or has expired. Then the server edits the Slack message (`chat.update`). The decision page calls it with `via: 'page'`; the Slack listener will call it with `via: 'slack'`. Whichever answers first wins; the other sees the final state.
- **Decision messages carry the decision id.** Each button's `action_id` is `decision:<id>:<option>`, link buttons included (Slack sends `action_id` for those too once interactivity is on). Switching to real Slack buttons later changes only the block builder, not the decision record.
- **Later, the listener:** `apps.connections.open` with `slack.appToken`, Node's built-in `WebSocket`, ack each envelope within 3 seconds, reconnect on `disconnect`. `block_actions` answer decisions; `message.im` thread replies can be read the same way. Only events from `slack.userId` are acted on. No public URL; the connection is outbound from the Mac.
- Branch sync writes only `info` decisions, which are never answered, so none of this changes branch sync's behaviour.

### Messages

One summary per run, posted when the update phase finishes. CI results arrive as
replies in that summary's thread, because CI can take 30+ minutes.

```
*Branch sync · 11:00* · 7 open PRs
• 4 updated (3 clean, 1 conflict resolved)
• 2 already current
• 1 needs you
• 1 in use (PY-2 has local changes)

*Conflicts resolved*
• PY-12746 #7701 (master) · `apps/web/src/Reviews.tsx`: kept both the new filter and master's renamed prop
*Needs you*
• PY-12811 #7720 · migration prefix collision in `apps/migrations/…`, merge aborted, branch untouched
```

Thread replies, one per PR as CI settles:

```
✅ #7701 CI passed
🔧 #7701 `test-web` failed in Reviews.tsx (from the conflict) · fixed in a1b2c3d, re-running
⚠️ #7698 `lint` failed · not from this update, reported only
```

No-op run: `Branch sync · 14:00 · all 7 current`.

## Branch sync

### 1. Gather

From the board collector in-process (not over HTTP): every branch block that has
Colt's own open PR (`myPrOfBranch`), drafts included. Excluded: items whose Jira
`statusCategory` is `Done`, and branches without a PR.

For each: repo, PR number, `headRefName`, `headRefOid`, `baseRefName`,
`isDraft`, `mergeable` / `mergeStateStatus`, and `behind` (from `Ref.compare`,
the same source the board trusts). An unknown `behind` is fetched once more; if
still unknown, the item is recorded `failed` with the reason.

**Order:** stacks parent-first. Build a graph from `baseRefName → headRefName`
among the gathered PRs and process in topological order. After a parent is
updated, re-read the child's state before deciding, since its comparison changed.

**Dedup:** a branch whose `headRefOid` was already handled with outcome
`needs_you` in an earlier run, and whose base hasn't moved since, is not retried.
It is listed under "still needs you" with the date it was first reported.

### 2. Update

| State | Action | Outcome |
|---|---|---|
| `behind = 0` | nothing | `current` |
| behind, mergeable | `gh pr update-branch <n>` (merge, not rebase) | `updated` |
| behind, conflicting (`DIRTY` / `CONFLICTING`) | resolve in the job worktree (below) | `conflict_resolved` or `needs_you` |
| `mergeable = UNKNOWN` after one retry | skip | `failed` with reason |

**Resolving a conflict in the job worktree:**

- One persistent job worktree per repo, created once and reused:
  - PY: `git -C ~/Work/PerformYard worktree add ~/Work/.auto/PY --detach`
  - Logan: a dedicated clone, `git clone <Logan remote> ~/Work/.auto/Logan`. `~/Work/Logan` is one of Colt's slots, and a worktree off it would share its `.git` (fetches, refs, locks). PY's base clone, `~/Work/PerformYard`, is not a slot. Xavier also hangs its workspaces off it, which is fine: the job only adds one worktree.
  - `node_modules` is installed once per worktree and refreshed only when the lockfile changes.
- The worktree always works **detached**: `git fetch origin && git checkout --detach origin/<head>`, then `git merge origin/<base>`. Git refuses to check out a branch that is already checked out elsewhere, and Colt's slot may have it. Working detached avoids that and keeps his slot untouched.
- If the merge stops with conflicts, spawn the skill:

  ```
  claude -p "/resolve-conflicts --unattended" \
    --output-format stream-json --verbose \
    --permission-mode dontAsk --allowedTools <job allowlist>
  ```

  cwd is the job worktree. Transcript saved to `~/.local/share/automations/logs/<run-id>/<pr>.jsonl` and recorded as an `artifacts` row (`kind = 'transcript'`).
- On success the server pushes: `git push origin HEAD:refs/heads/<head>`. A plain push, never forced. If it's rejected because Colt pushed meanwhile, record `failed: remote moved` and leave it for the next run.
- Before the next item: `git merge --abort` if needed, `git reset --hard`, `git clean -fd`. This worktree is the job's; nothing in it is anyone's work.

**In-use branches are skipped before any update.** During gather, a branch
checked out in one of Colt's slots whose slot is dirty or has commits not on
origin gets outcome `in_use` and is not touched, not even by `gh pr update-branch`.
Pushing under him would get his next push rejected mid-work. It's reported with
the slot name, and a later run picks it up once the slot is clean and level.

**After any update, Colt's slot:** a slot that has the branch checked out (and so
was clean and level at gather) gets `git pull --ff-only` (existing update-branch
behaviour). If the slot changed between gather and pull and the pull fails, record
`slot_left_behind` and say so in the item's detail.

### 3. Unattended mode for the skills

Both skills gain an **Unattended mode** section, triggered by `--unattended`.
Interactive use is unchanged.

`resolve-conflicts --unattended`:
- Never ask. Each case the skill would ask about (migration prefix collision, a side deleted the file, ambiguous intent, local edits blocking) instead runs `git merge --abort` and ends with `needs_you` plus the reason.
- Verify as today (build/type-check only when something was hand-resolved). If no local check covers the resolved files (e.g. PY's Python code), commit anyway and report `verified: "none"`. The server pushes it and the CI watch is its check.
- If a check fails, triage it the way `ci-fix` triages CI:
  - **Traces to the resolution:** fix it and re-run the checks. One attempt. If they pass, commit and end with `conflict_resolved` and `build_fixed: true`.
  - **The base fails the same way** (check by building `origin/<base>` in the same worktree): not ours. Commit the resolution and end with `conflict_resolved` and `base_broken: "<check>"`. The report says the base is broken.
  - **Environment** (missing `.env`, uv env, `node_modules`): abort, end with `needs_you: environment` and the error. A setup problem in the job worktree, not the code.
  - **The fix attempt fails:** abort, end with `needs_you: verification failed`.
- Commit the merge. Do not push: the server pushes, so it controls the ref.
- The last line of output is one machine-readable result:
  `WD_RESULT {"outcome":"conflict_resolved","files":[{"path":"…","how":"…"}],"verified":"build+typecheck"}`
  or `WD_RESULT {"outcome":"needs_you","reason":"…"}`.

`ci-fix --unattended <pr> --only-files <resolved files>`:
- Given one already-failed check (the server watched CI; the skill doesn't).
- Fix only when the failure traces to the listed files or to the resolution's change. Anything else is "report only", even if it looks like this branch's fault.
- No re-runs of flaky jobs in unattended mode. The server reports them.
- Commits the fix; the server pushes. One attempt per run per PR.
- Ends with `WD_RESULT {"outcome":"fixed","commit":"…","check":"…"}` or `{"outcome":"not_ours","check":"…","reason":"…"}`.

### 4. CI watch

The server watches CI itself, not Claude. That's cheaper, and a headless `-p`
session can't hold a background watch.

- For every PR the run pushed (clean or conflict-resolved): poll `gh pr checks <n> --json name,state,bucket,link,workflow` every 2 minutes, up to 60 minutes. Ignore the rollup jobs `ci-fix` already ignores.
- **Pass:** event `ci_passed`, thread reply.
- **Fail on a conflict-resolved PR:** spawn `ci-fix --unattended` with the resolved files. If fixed, push, event `ci_fixed`, and keep watching the new head (still within the 60 minutes). Otherwise `ci_reported`.
- **Fail on a clean-updated PR:** `ci_reported` only. No conflict to trace it to.
- **Timeout:** `ci_timeout`, thread reply.
- A draft PR with no checks configured: `ci_none`, nothing posted.

The run's `status` stays `running` until the CI watch ends. The overlap lock covers the update phase only, so a long CI watch doesn't make the next slot skip; the next slot doesn't touch a PR whose CI this run is still watching.

### Vocabulary

`run_items.outcome` for branch sync: `current`, `updated`, `conflict_resolved`,
`needs_you`, `in_use`, `failed`.

`events.kind`: `gathered`, `update_branch`, `merge_conflict` (files),
`conflict_resolved` (file, how), `verified`, `build_fixed`, `base_broken`, `merge_aborted` (reason), `pushed`
(sha), `push_rejected`, `slot_synced`, `slot_left_behind`, `ci_watch_started`,
`ci_passed`, `ci_failed` (check, class), `ci_fixed` (check, commit),
`ci_reported`, `ci_timeout`, `ci_none`.

### Permissions for spawned sessions

Following Xavier's "pinned" pattern: `--permission-mode dontAsk` and an
explicit allowlist: `Read`, `Edit`, `Write`, `Grep`, `Glob`, `Bash(git *)`
(except `git push`), `Bash(gh pr view *)`, `Bash(gh pr checks *)`,
`Bash(gh run view *)`, `Bash(gh run list *)`, `Bash(npm run *)`, `Bash(npx prettier *)`.
No `git push`: only the server pushes.

Each session gets a hard timeout (30 min for resolve, 20 min for ci-fix).
A timeout aborts the merge and records `needs_you: timed out`.

## Testing

Follow work-dash's existing pattern: `node --test`, with `run` injected so no
real `git`/`gh`/`claude` is called, and `WORK_DASH_DRY=1` for a full dry run.

- Store: migrations apply on an empty file and are idempotent.
- Scheduler: catch-up and overlap rules against a fake clock.
- Gather: Done tickets and PR-less branches excluded; stacks ordered parent-first; a branch in a dirty or ahead slot becomes `in_use`.
- Update: each row of the state table; push rejection; slot sync vs slot left behind.
- Result parsing: `WD_RESULT` lines, plus a missing or garbled line (treated as `failed`).
- Slack: message bodies for a busy run, a no-op run, and CI thread replies.
- Decision page: a valid token answers once; a reused, expired or missing token shows the final state; a cross-origin POST is refused; a GET never changes state.
- One live manual run (`work-dash run branch-sync`) against real PRs before enabling the schedule.

## Build order

1. Store module and migrations.
2. Notifications: the swappable sender, macOS notifications first, the Slack bot once installed.
3. Branch sync: gather and clean updates only.
4. Job worktrees and `resolve-conflicts --unattended`.
5. CI watch and `ci-fix --unattended`.
6. Scheduler and launchd always-on.
7. Doctor checks.

## Left to the builder

- Module layout inside work-dash beyond `store/` and `jobs/`.
- Exact poll intervals and timeouts within the ranges above.
- How the `WD_RESULT` line is extracted from stream-json.

## Open questions

None. The builder check's questions were answered: in-use branches, approved PRs, unverifiable resolutions (Colt), and the Logan clone (design call).
