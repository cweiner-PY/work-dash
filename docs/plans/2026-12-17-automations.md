# Automations Phase 1 (store, notifications, branch sync) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** work-dash runs always-on and, four times a weekday, brings every open PR of Colt's up to date with its base, resolving conflicts and watching CI, recording everything in a shared SQLite store and reporting to a Slack DM.

**Architecture:** New `store/` (node:sqlite, migrations), `notify/` (swappable Slack bot / macOS sender), and `jobs/` (scheduler, Claude spawner, job worktrees, and `jobs/branch-sync/`: gather → update → resolve → CI watch → report) modules inside the existing server process. Branch data comes from `buildBoard(config)` in-process. Conflicts are resolved by spawning `claude -p` with unattended modes of the `resolve-conflicts` and `ci-fix` skills in a job-owned checkout; only the server pushes.

**Tech Stack:** Node ≥ 22.13 ESM (runs on 26), `node:sqlite`, `node:test`, `gh` CLI, `git`, `claude` CLI, Slack Web API over `fetch`, launchd.

**Spec:** `docs/specs/2026-12-17-automations-design.md`

## Global Constraints

- No new runtime dependencies. Slack goes over `fetch`; SQLite is `node:sqlite`.
- `package.json` `engines.node` becomes `>=22.13.0` (node:sqlite unflagged). This is the one intentional `package.json` change; stage no lockfile.
- No code comments unless Colt approves them. Leave existing comments untouched.
- No single-letter variable names, including callback params.
- No commits unless Colt says so. Where a task says "Commit", stop and report instead until told. No `Co-Authored-By` trailer.
- Every external process goes through an injected `run` (shape of `util/run.js`: `run(cmd, args, { cwd, timeout }) → { code, stdout, stderr }`), every clock through an injected `now()`, every HTTP call through an injected `fetch`. Tests never call real `git`, `gh`, `claude` or Slack.
- `WORK_DASH_DRY=1` makes every job log what it would run and change nothing remote.
- Never push with force. Only the server pushes: `git push origin HEAD:refs/heads/<head>`.
- Never touch Colt's slots except `git pull --ff-only` on a clean, level slot after its branch was updated.
- Schedule: weekdays (Mon–Fri), local time, 08:00, 11:00, 14:00, 17:00.
- DB: `~/.local/share/automations/automations.db`. Logs: `~/.local/share/automations/logs/`.
- Job checkouts: PY worktree `~/Work/.auto/PY` off `~/Work/PerformYard`; Logan dedicated clone `~/Work/.auto/Logan`.
- Slack copy, exactly: no-op run `Branch sync · <HH:MM> · all <N> current`; summary header `*Branch sync · <HH:MM>* · <N> open PRs`.

## Review Focus

1. The server restarts (or the Mac sleeps) in the middle of a run: the `runs` row stays `running` forever and the overlap lock blocks every later slot. Expected: on start, any `running` row is marked `failed` with error `interrupted`, and the job worktrees are reset. Test in Task 8.
2. A crashed run leaves a job worktree mid-merge (`MERGE_HEAD` present, conflict markers). Expected: the next resolve resets it (`merge --abort`, `reset --hard`, `clean -fd`) before checking anything out. Test in Task 5.
3. Colt pushes to the branch between gather and the job's push. Expected: plain push is rejected, item `failed` with reason `remote moved`, nothing forced. Test in Task 5.
4. `claude` or `gh` missing from launchd's `PATH` (spawn `ENOENT`). Expected: the item is `failed` with reason `claude not found on PATH`, the run finishes, doctor names the fix. Test in Task 5.
5. The Slack token is revoked or Slack is down. Expected: the summary falls back to a macOS notification, the run still finishes `ok`, and an event `notify_failed` records why. Test in Task 2.

---

### Task 1: Shared store

**Files:**
- Create: `store/db.js`, `store/migrations/001-init.js`
- Modify: `config.js` (DEFAULTS `automations.dbPath`, `automations.logsDir`), `config.example.json`, `package.json` (`engines.node` only)
- Test: `test/store.test.js`

**Interfaces:**
- Produces:
  - `openStore(path: string) → Store` (creates parent dir, WAL, `foreign_keys = ON`, runs pending migrations). `':memory:'` allowed for tests.
  - `Store.startRun({ automation, trigger }) → runId: number` (status `running`, `started_at` now)
  - `Store.finishRun(runId, { status, summary?, error? }) → void` (`summary` object stored as JSON)
  - `Store.addItem(runId, { repo, ticketKey, prNumber, branch, baseBranch, headBefore, headAfter?, outcome, detail? }) → itemId`
  - `Store.updateItem(itemId, { headAfter?, outcome?, detail? }) → void`
  - `Store.addEvent(runId, itemId | null, kind, payload?) → void`
  - `Store.addArtifact({ runId, ticketKey?, kind, path, sha256? }) → id`
  - `Store.addDecision({ runId, itemId, subject, ticketKey, question, status }) → id`
  - `Store.addSlackMessage({ runId, channel, ts, threadTs?, kind }) → id`; `Store.summaryMessage(runId) → { channel, ts } | null`
  - `Store.runningRuns(automation) → Run[]`; `Store.lastRun(automation) → Run | null` (by `started_at`)
  - `Store.lastOutcome({ repo, branch, headBefore }) → { outcome, baseHead, at } | null` (dedup lookup; `baseHead` read from `detail.baseHead`)
  - `Store.close()`
  - Every time column is an ISO string from an injectable `now` (`openStore(path, { now })`).

- [ ] **Step 1: Write the failing tests** in `test/store.test.js`:
  - `migrations create every table`: `sqlite_master` lists `schema_migrations, runs, run_items, events, artifacts, decisions, slack_messages`.
  - `reopening applies no migration twice`: open a temp file twice; `schema_migrations` has exactly one row with version `1`.
  - `a run round-trips`: `startRun` then `finishRun(id, { status: 'ok', summary: { updated: 2 } })`; `lastRun('branch-sync')` returns `status: 'ok'` and `summary.updated === 2`.
  - `foreign keys are enforced`: `addEvent(999, null, 'x')` throws.
  - `lastOutcome finds the latest item for a head`: two items for the same `{repo, branch, headBefore}`, later one `needs_you` with `detail.baseHead: 'abc'`; returns `{ outcome: 'needs_you', baseHead: 'abc' }`.
  - `decisions has token_hash, expires_at and answered_via columns` (designed for job 3 and two-way Slack; nothing in this plan writes `answered_via`).
- [ ] **Step 2: Run** `node --test test/store.test.js`. Expected: FAIL, cannot find `store/db.js`.
- [ ] **Step 3: Implement** `store/migrations/001-init.js` exporting `{ version: 1, up(db) }` with the spec's six tables and four indexes, verbatim column names; and `store/db.js` as above. Migrations are loaded from an ordered array in `db.js`, not by reading the directory.
- [ ] **Step 4: Add config defaults** `automations: { dbPath: '~/.local/share/automations/automations.db', logsDir: '~/.local/share/automations/logs' }` with `~` expanded in `loadConfig`; set `engines.node` to `>=22.13.0`.
- [ ] **Step 5: Run** `node --test`. Expected: all pass.
- [ ] **Step 6: Commit** `store/ config.js config.example.json package.json test/store.test.js` — `feat(store): a shared SQLite store for automations`.

---

### Task 2: Notifications (Slack bot with macOS fallback)

**Files:**
- Create: `notify/slack.js`, `notify/mac.js`, `notify/index.js`
- Modify: `config.js` (optional `slack: { botToken, appToken?, userId }`; `appToken` is accepted and never read in this plan; `toSafeJSON` drops `slack.botToken` and `slack.appToken`), `config.example.json` (both tokens as placeholders)
- Test: `test/notify-sender.test.js`

**Interfaces:**
- Consumes: `util/notify.js` `displayNotification` (for the fallback).
- Produces:
  - `createNotifier(config, { fetch, run }) → Notifier`
  - `Notifier.post({ text, blocks?, threadTs? }) → { via: 'slack' | 'mac', channel?, ts?, error? }`
  - `Notifier.update({ channel, ts, text, blocks? }) → { ok }` (no-op `{ ok: false }` for `mac`)
  - `notify/slack.js`: `slackApi(method, body, { token, fetch }) → json` (throws on `ok: false` with Slack's `error` string); DM channel from `conversations.open` with `users: slack.userId`, cached per notifier.
  - `notify/mac.js`: `macNotify({ title, message, url? }, { run })`: uses `terminal-notifier -title -message -open <url>` when `which terminal-notifier` succeeds, else `displayNotification`.

- [ ] **Step 1: Write the failing tests:**
  - `posts to the DM opened for the configured user`: fake `fetch` records calls; first `conversations.open` with `users: 'U123'`, then `chat.postMessage` with that channel; returns `{ via: 'slack', channel: 'D1', ts: '1.2' }`.
  - `threads a reply`: `post({ text, threadTs: '1.2' })` sends `thread_ts: '1.2'`.
  - `opens the DM once per notifier` across two posts.
  - `no bot token falls back to mac`: config without `slack`; `run` sees `osascript` (or `terminal-notifier`); returns `via: 'mac'`.
  - `a revoked token falls back to mac and reports why` (Review Focus 5): fetch returns `{ ok: false, error: 'token_revoked' }`; result `via: 'mac'`, `error: 'token_revoked'`.
  - `toSafeJSON never includes either Slack token`: config with `botToken: 'xoxb-1'` and `appToken: 'xapp-1'`; the JSON contains neither string.
- [ ] **Step 2: Run** `node --test test/notify-sender.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement** the three modules. `Authorization: Bearer <botToken>`, `Content-Type: application/json; charset=utf-8`. Mac fallback title `work-dash`, message is `text` with Slack markup stripped of `*`.
- [ ] **Step 4: Run** `node --test`. Expected: all pass.
- [ ] **Step 5: Commit** — `feat(notify): Slack bot sender with a macOS fallback`.

---

### Task 3: Gather the branches to sync

**Files:**
- Create: `jobs/branch-sync/gather.js`
- Test: `test/branch-sync-gather.test.js`

**Interfaces:**
- Consumes: board shape from `buildBoard(config)`: `items[].{ key, repo, jira.statusCategory, branches[].{ name, repo, pr, slot, detached } }`, `pr.{ number, headRefName, headSha, baseRefName, isDraft, mergeable, mergeStateStatus, baseCompare.{ behind, known } }`; `myPrOfBranch` from `actions/slot.js`.
- Produces:
  - `type Target = { repo, ticketKey, prNumber, head, headSha, base, isDraft, behind: number | null, conflicting: boolean, slotDir: string | null }`
  - `gatherTargets(board) → { targets: Target[], excluded: { ticketKey, prNumber, reason }[] }` — only branches with `myPrOfBranch`; excludes `jira.statusCategory === 'Done'` (reason `ticket done`); ordered parent-first (a target whose `base` is another target's `head` comes after it; otherwise PR-number order). `conflicting` is `mergeable === 'CONFLICTING' || mergeStateStatus === 'DIRTY'`.
  - `checkInUse(target, { run }) → { inUse: boolean, reason?: string }` — only when `slotDir`: `git status --porcelain` non-empty → `local changes`; `git rev-list --count origin/<head>..HEAD` > 0 → `unpushed commits`.

- [ ] **Step 1: Write the failing tests:**
  - `includes drafts, excludes Done tickets and branches without my PR`.
  - `orders a stack parent-first` (PR #12 based on #11's head, #11 on master; input order reversed; output `[11, 12]`).
  - `a stack whose parent is not mine is ordered by PR number`.
  - `marks DIRTY or CONFLICTING as conflicting`.
  - `behind unknown stays null` (never `0`).
  - `checkInUse: dirty slot is in use with reason local changes`; `ahead of origin is in use with reason unpushed commits`; `no slot is not in use and runs nothing`.
- [ ] **Step 2: Run** `node --test test/branch-sync-gather.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `node --test`. Expected: all pass.
- [ ] **Step 5: Commit** — `feat(branch-sync): gather my open PRs, parent-first`.

---

### Task 4: The run, clean updates and the Slack summary

**Files:**
- Create: `jobs/branch-sync/run.js`, `jobs/branch-sync/report.js`
- Test: `test/branch-sync-run.test.js`, `test/branch-sync-report.test.js`

**Interfaces:**
- Consumes: Task 1 `Store`, Task 2 `Notifier`, Task 3 `gatherTargets`, `checkInUse`.
- Produces:
  - `runBranchSync({ config, store, notifier, trigger, watching }, { run, now, getBoard, resolveConflict, watchCi, dry }) → { runId, summary }`
    - `watching: Set<string>` of `"<repo>#<pr>"` still under an earlier run's CI watch; those targets are excluded with reason `ci watch in progress` and not touched.
    - `getBoard({ force: true })` before gathering, and again before each stack child (its comparison changed).
    - Per target, in order: dedup via `store.lastOutcome` (a `needs_you` at the same `headSha` whose `baseHead` equals the current base head → outcome `needs_you`, `detail.stillSince`); `checkInUse` → `in_use`; `behind === 0 && !conflicting` → `current`; `behind === null` → refresh once, still null → `failed`/`behind unknown`; not conflicting → `gh pr update-branch <n> --repo <repo>` → `updated` (event `update_branch`, `pushed`); conflicting → `resolveConflict(target, ctx)` (Task 5; until then injected).
    - After an update, slot sync: `git -C <slotDir> pull --ff-only` → event `slot_synced`, or `slot_left_behind`.
    - After all targets: `notifier.post(formatSummary(...))`, `store.addSlackMessage(kind 'run-summary')`, then `watchCi` for every pushed PR (Task 7; until then injected no-op), then `finishRun` with `status` `ok` (no `failed` items), `partial` (some), `failed` (threw).
    - `summary` = `{ total, current, updated, conflictResolved, needsYou, inUse, failed }`.
  - `formatSummary({ time: 'HH:MM', items }) → { text, blocks }` and `formatCiReply(event) → { text }` — exact copy from the spec's Messages section; `in_use` lines read `• <n> in use (<slot> has <reason>)`.

- [ ] **Step 1: Write the failing report tests** with the spec's example run (7 PRs: 3 clean, 1 conflict resolved, 2 current, 1 needs you, plus 1 in use) asserting the exact text lines; `no-op run is one line`: `Branch sync · 14:00 · all 7 current`; `CI replies`: `✅ #7701 CI passed`, `🔧 #7701 \`test-web\` failed in Reviews.tsx (from the conflict) · fixed in a1b2c3d, re-running`, `⚠️ #7698 \`lint\` failed · not from this update, reported only`; `a 40-PR run stays under Slack's 50-block and 3000-char-per-section limits` (lines collapse to `…and N more`).
- [ ] **Step 2: Write the failing run tests** (fake `run`, in-memory store, fake notifier): `current PR runs no gh`; `behind and mergeable calls gh pr update-branch and records updated`; `in-use slot is skipped and touches nothing`; `a needs_you head with an unmoved base is not retried`; `the same head after the base moved is retried`; `slot is ff-pulled after an update`; `dry run calls no gh and no git that writes`; `an exception in one target marks it failed and the run continues`; `a PR still under an earlier run's CI watch is excluded and untouched`.
- [ ] **Step 3: Run** both test files. Expected: FAIL.
- [ ] **Step 4: Implement** `report.js`, then `run.js`.
- [ ] **Step 5: Run** `node --test`. Expected: all pass.
- [ ] **Step 6: Commit** — `feat(branch-sync): clean updates and the run summary`.

---

### Task 5: Job checkouts, the Claude spawner, and conflict resolution

**Files:**
- Create: `jobs/checkout.js`, `jobs/claude.js`, `jobs/branch-sync/resolve.js`
- Modify: `config.js` (DEFAULTS `automations.checkouts`: `{ "PerformYard/PerformYard": { kind: 'worktree', base: '~/Work/PerformYard', dir: '~/Work/.auto/PY' }, "PerformYard/Logan": { kind: 'clone', dir: '~/Work/.auto/Logan' } }`), `jobs/branch-sync/run.js` (default `resolveConflict`)
- Test: `test/job-checkout.test.js`, `test/job-claude.test.js`, `test/branch-sync-resolve.test.js`

**Interfaces:**
- Produces:
  - `ensureJobCheckout(repo, config, { run }) → dir` — creates it if missing (`git -C <base> worktree add <dir> --detach`, or `git clone https://github.com/<repo>.git <dir>`), then `npm ci` only when `package-lock.json`'s sha differs from `<dir>/.wd-lock-sha`.
  - `resetJobCheckout(dir, { run })` — `git merge --abort` (ignore failure), `git reset --hard`, `git clean -fd`.
  - `spawnSkill({ cwd, prompt, allowedTools, timeoutMs, logPath }, { spawn }) → { code, result: object | null, error?: string }` — runs `claude -p <prompt> --output-format stream-json --verbose --permission-mode dontAsk --allowedTools <list>`, tees stdout to `logPath`, kills at `timeoutMs`. `ENOENT` → `error: 'claude not found on PATH'`.
  - `parseResult(streamJson: string) → object | null` — the last `WD_RESULT {json}` line inside the final `result` message's text.
  - `JOB_ALLOWED_TOOLS` — `Read, Edit, Write, Grep, Glob, Bash(git add:*), Bash(git commit:*), Bash(git merge:*), Bash(git status:*), Bash(git diff:*), Bash(git log:*), Bash(git checkout:*), Bash(git show:*), Bash(git rev-parse:*), Bash(gh pr view:*), Bash(gh pr checks:*), Bash(gh run view:*), Bash(gh run list:*), Bash(npm run:*), Bash(npx prettier:*)`. No `git push`.
  - `resolveConflict(target, { config, store, runId, itemId, run, spawn, now, dry }) → { outcome: 'conflict_resolved' | 'needs_you' | 'failed', headAfter?, files?, reason?, buildFixed?, baseBroken? }` — `ensureJobCheckout` → `resetJobCheckout` → `git fetch origin` → `git checkout --detach origin/<head>` → `git merge origin/<base>`; clean merge → push; conflicts → `spawnSkill` with prompt `/resolve-conflicts origin/<base> --unattended`, timeout 30 min, log `<logsDir>/<runId>/<pr>.jsonl` (recorded as artifact `transcript`); `conflict_resolved` → `git push origin HEAD:refs/heads/<head>`; rejected push → `failed`/`remote moved`; timeout → `needs_you`/`timed out`; always `resetJobCheckout` at the end. Records `merge_conflict`, `conflict_resolved` (per file), `build_fixed`, `base_broken`, `merge_aborted`, `pushed`, `push_rejected` events, and a `decisions` row (`subject 'conflict-needs-you'`, `status 'info'`) for `needs_you`. Stores `detail.baseHead` (sha of `origin/<base>`) for dedup.

- [ ] **Step 1: Write the failing tests:**
  - checkout: `creates the PY worktree off the base clone`; `clones Logan`; `skips npm ci when the lock sha is unchanged`.
  - claude: `parseResult reads the last WD_RESULT line`; `garbled or missing WD_RESULT is null`; `ENOENT reports claude not found on PATH` (Review Focus 4); `timeout kills the child`; the spawned args contain `--permission-mode dontAsk` and no `git push` tool.
  - resolve: `a leftover MERGE_HEAD is reset before checkout` (Review Focus 2: `merge --abort` and `reset --hard` precede `checkout --detach`); `a clean local merge pushes without spawning Claude`; `a resolved conflict pushes HEAD to the head ref, never --force`; `a rejected push is failed with remote moved` (Review Focus 3); `needs_you from the skill pushes nothing and writes an info decision`; `null result is failed`; `the checkout is reset even when the skill throws`.
- [ ] **Step 2: Run** the three test files. Expected: FAIL.
- [ ] **Step 3: Implement** the three modules and wire `resolveConflict` as `runBranchSync`'s default.
- [ ] **Step 4: Run** `node --test`. Expected: all pass.
- [ ] **Step 5: Commit** — `feat(branch-sync): resolve conflicts in a job checkout and push`.

---

### Task 6: Unattended modes for the skills

**Files (outside this repo, not committed here):**
- Modify: `~/.claude/skills/resolve-conflicts/SKILL.md`, `~/.claude/skills/ci-fix/SKILL.md`
- Create: `test-support/conflict-fixture.sh` (builds a throwaway repo under the scratchpad with a TS conflict, a migration-prefix collision, and a deleted-file conflict)

**Interfaces:**
- Produces the `WD_RESULT` contract Task 5 and Task 7 parse:
  - resolve: `{"outcome":"conflict_resolved","files":[{"path","how"}],"verified":"build+typecheck"|"none","build_fixed"?:true,"base_broken"?:"<check>"}` or `{"outcome":"needs_you","reason":"..."}`
  - ci-fix: `{"outcome":"fixed","commit":"<sha>","check":"<name>"}` or `{"outcome":"not_ours","check":"<name>","reason":"..."}`

- [ ] **Step 1: Add an "Unattended mode" section to `resolve-conflicts`**, triggered by `--unattended`, with exactly the spec's rules: never ask; every ask-case (migration prefix collision, deleted file, ambiguous intent, blocking local edits) → `git merge --abort` + `needs_you`; verification triage (traces to the resolution → one fix attempt; base fails the same way → commit, `base_broken`; environment → abort, `needs_you: environment`; fix fails → abort, `needs_you: verification failed`; no local check covers the files → commit, `verified: "none"`); commit, never push; last line is `WD_RESULT`.
- [ ] **Step 2: Add an "Unattended mode" section to `ci-fix`**, triggered by `--unattended <pr> --only-files <paths>`: one already-failed check given in the prompt; fix only when it traces to the listed files or the resolution; no re-runs; commit, never push; one attempt; last line is `WD_RESULT`.
- [ ] **Step 3: Verify against the fixture**: `bash test-support/conflict-fixture.sh <dir>`, then in each case run `claude -p "/resolve-conflicts origin/master --unattended" --output-format stream-json --verbose --permission-mode dontAsk --allowedTools "<JOB_ALLOWED_TOOLS>"` in `<dir>` and pipe to `node -e` calling `parseResult`. Expected: TS case `conflict_resolved` with a commit and no push; migration case `needs_you` with no `MERGE_HEAD` left; deleted-file case `needs_you`.
- [ ] **Step 4: Verify interactive use is unchanged**: run `/resolve-conflicts` without the flag on the TS fixture; it still asks before pushing and shows the per-file report.
- [ ] **Step 5: Report** the two skill diffs to Colt (they live in `~/.claude`, not this repo). Commit only `test-support/conflict-fixture.sh` when told.

---

### Task 7: CI watch

**Files:**
- Create: `jobs/branch-sync/ci-watch.js`
- Modify: `jobs/branch-sync/run.js` (default `watchCi`)
- Test: `test/branch-sync-ci.test.js`

**Interfaces:**
- Consumes: Task 5 `spawnSkill`, `ensureJobCheckout`, `resetJobCheckout`; Task 4 `formatCiReply`; `Store.summaryMessage`.
- Produces: `watchCi(watches: { target, itemId, outcome, files? }[], { store, notifier, runId, run, spawn, now, sleep, config }) → void` — polls `gh pr checks <n> --repo <repo> --json name,state,bucket,link,workflow` every 2 minutes for up to 60 minutes, ignoring `Test Status`, `Python Test Status`, `Notify Deployment Ready`; per PR emits exactly one of `ci_passed`, `ci_fixed`, `ci_reported`, `ci_timeout`, `ci_none`, each posted as a thread reply under the run summary.
  - Failure on a `conflict_resolved` item: checkout the PR head detached in the job checkout, `spawnSkill` with `/ci-fix --unattended <n> --only-files <files>` plus the failing check's name and link in the prompt, timeout 20 min; `fixed` → push `HEAD:refs/heads/<head>`, `ci_fixed`, keep watching the new head within the same 60 minutes; else `ci_reported`. One attempt per PR.
  - Failure on an `updated` item: `ci_reported`.
  - No checks after the first poll: `ci_none`, nothing posted.

- [ ] **Step 1: Write the failing tests** with a fake clock and `sleep`: `all green posts ✅ once`; `failure on a clean update is reported, Claude never spawned`; `failure on a resolved conflict spawns ci-fix with the resolved files`; `a fix is pushed and the new head is watched`; `second failure after a fix is reported, no second attempt`; `60 minutes pending is ci_timeout`; `rollup jobs are ignored`; `no checks is ci_none with no Slack post`.
- [ ] **Step 2: Run** `node --test test/branch-sync-ci.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement**, wire as `runBranchSync`'s default `watchCi`.
- [ ] **Step 4: Run** `node --test`. Expected: all pass.
- [ ] **Step 5: Commit** — `feat(branch-sync): watch CI and fix what the resolution broke`.

---

### Task 8: Scheduler, manual trigger, and server wiring

**Files:**
- Create: `jobs/scheduler.js`, `jobs/index.js`
- Modify: `server.js` (open store, recover interrupted runs, start scheduler, register job routes), `routes.js` (`POST /api/jobs/branch-sync/run`), `bin/work-dash` (`run <job>` subcommand POSTs to the running server)
- Test: `test/scheduler.test.js`, `test/jobs-route.test.js`

**Interfaces:**
- Consumes: Task 1 `openStore`, Task 2 `createNotifier`, Task 4 `runBranchSync`.
- Produces:
  - `dueTrigger({ now: Date, lastRun: Run | null, hours: number[], days: number[] }) → 'schedule' | 'catch-up' | null` — the most recent slot `≤ now` on an allowed day; due if `lastRun` started before it. `'schedule'` when `now` is within 5 minutes of the slot; `'catch-up'` when later and the next slot is more than 60 minutes away; otherwise `null`.
  - `createScheduler({ jobs: { name, hours, days, start(trigger) }[], store, now, setInterval }) → { tick(), stop() }` — ticks every 60 s; a job already `running` in the store records a `skipped` run with `error: 'overlap'`.
  - `recoverInterrupted(store, { resetCheckouts }) → number` — marks every `running` row `failed`/`interrupted`, resets job checkouts, returns the count.
  - `startJob(name, trigger) → { ok, runId?, message? }` in `jobs/index.js`, shared by the scheduler and the route; owns the `watching` set passed to `runBranchSync` (added when a watch starts, removed when it ends); `ok: false, message: 'already running'` when locked. The overlap lock is released when the update phase ends (the CI watch continues under the same `runId`).

- [ ] **Step 1: Write the failing tests:** `08:00 Monday with no run is schedule`; `Saturday 08:00 is null`; `woke at 09:30, missed 08:00, next is 11:00 → catch-up`; `woke at 10:30, next slot under an hour away → null`; `ran at 08:00, now 08:03 → null`; `overlap records a skipped run`; `recoverInterrupted marks a stale running row failed with interrupted` (Review Focus 1); `POST /api/jobs/branch-sync/run starts a manual run`; `POST while running returns already running`; the route rejects an untrusted Origin like every other POST.
- [ ] **Step 2: Run** both test files. Expected: FAIL.
- [ ] **Step 3: Implement** and wire into `server.js` after `server.listen`: `openStore`, `recoverInterrupted`, `createScheduler`. Add `run` to `bin/work-dash`'s USAGE: `work-dash run <job>     start a job now on the running server`.
- [ ] **Step 4: Run** `node --test`. Expected: all pass.
- [ ] **Step 5: Live check**: start the server with `WORK_DASH_DRY=1`, run `./bin/work-dash run branch-sync`. Expected: one `runs` row (`sqlite3 ~/.local/share/automations/automations.db "select automation,trigger,status from runs order by id desc limit 1"` → `branch-sync|manual|ok`), a Slack DM or macOS notification, and no remote change.
- [ ] **Step 6: Commit** — `feat(jobs): schedule branch sync four times a weekday`.

---

### Task 9: Always-on and doctor

**Files:**
- Create: `cli/agent.js`
- Modify: `bin/work-dash` (`agent install|uninstall|status`), `cli/doctor.js`, `README.md` (Automations section), `SETUP.md` (Slack bot and LaunchAgent steps)
- Test: `test/agent.test.js`, extend `test/cli.test.js`

**Interfaces:**
- Produces:
  - `plistFor({ nodePath, binPath, cwd, pathEnv, logPath }) → string` — label `com.work-dash.server`, `RunAtLoad` true, `KeepAlive` true, `EnvironmentVariables.PATH` = `pathEnv`, stdout and stderr to `logPath` (`~/.local/share/automations/logs/server.log`).
  - `work-dash agent install` writes `~/Library/LaunchAgents/com.work-dash.server.plist` with `pathEnv` built from the directories of `which node git gh claude` in the installing shell, then `launchctl bootstrap gui/<uid> <plist>`; `uninstall` runs `launchctl bootout`; `status` prints `launchctl print gui/<uid>/com.work-dash.server` state.
  - Doctor checks (each with its fix): LaunchAgent loaded; DB opens and is writable; `slack.botToken` passes `auth.test` (or `note`: falling back to macOS notifications); `slack.appToken` is not checked (unused until the listener exists); each job checkout exists and is a clone of its repo; `claude`, `gh`, `git` resolve on the plist's `PATH`.

- [ ] **Step 1: Write the failing tests:** `plist sets PATH, KeepAlive and RunAtLoad`; `plist PATH contains each tool's directory once`; doctor: `missing job checkout fails with the create command`; `no slack token is a note, not a failure`; `claude missing from the agent PATH fails naming the directory to add`.
- [ ] **Step 2: Run** `node --test test/agent.test.js test/cli.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement**, then document in `README.md` (what the job does, where the DB and logs live, `work-dash run branch-sync`, `work-dash agent install`) and `SETUP.md` (create the Slack app two-way ready, per the spec's Slack section: bot scopes `chat:write`, `im:write`, `im:history`; Socket Mode on with an app-level token with `connections:write`; Interactivity on; event subscription `message.im`; install it, put `slack.botToken`, `slack.appToken` and `slack.userId` in `config.json`, noting only the bot token is used today; run `work-dash agent install`; run `work-dash doctor` until clean).
- [ ] **Step 4: Run** `node --test` and `./bin/work-dash doctor`. Expected: tests pass; doctor clean except notes Colt accepts.
- [ ] **Step 5: Live check before enabling the schedule**: stop the manually started server, `./bin/work-dash agent install`, then `./bin/work-dash run branch-sync` against real PRs. Expected: the Slack summary matches the PRs on the board, and `select outcome, count(*) from run_items where run_id = (select max(id) from runs) group by outcome` matches it.
- [ ] **Step 6: Commit** — `feat(agent): keep work-dash running with launchd`.
