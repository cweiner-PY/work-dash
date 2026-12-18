# work-dash automations, job 3: plan and approve — Design

**Date:** 2026-12-17
**Status:** Design, pending Colt's approval
**Builds on:** `docs/specs/2026-12-17-automations-design.md` (store, Slack bot, scheduler, job checkouts, branch sync)

## Purpose

When Colt is given a ticket for the current sprint, he wants a plan for it to exist before he
sits down to it: researched, checked against other ways of building it, and summarized in
Slack. From the Slack thread he decides what happens next: talk through the open questions,
approve the plan, or start the build. He sets how much he watches the build: none for a small
bug, every PR for a large feature.

work-dash also records which phase each ticket is in, so other automations can see it.

## Users and use

- Colt, alone, on his Mac, the same as the rest of the automations.
- He works from the Slack DM with the work-dash bot. The local pages and the database support
  it; he does not need to open them.

## Goals

1. Plan every qualifying ticket automatically with `ticket-planner`, run unattended.
2. Scrutinize each plan in a fresh session with a new `plan-scrutiny` skill. It weighs
   alternatives grounded in how the app already works, rewrites the plan when one alternative
   is a clear winner, and raises an open question when none is.
3. Keep one Slack thread per ticket: a short brief, then every later update and button.
4. Let Colt open the planning session from Slack to work through open questions.
5. Approve a plan without starting it. On approval, create the plan's subtasks in Jira and
   leave the ticket in To Do.
6. Start a build in one of three modes: hands-off, checkpoints or steer. Work-dash suggests one.
7. Track each ticket's phase.
8. A Slack listener (Socket Mode), so buttons act on one click.

## Non-goals

- Job 2 (code-review resolver).
- Planning tickets outside the active sprint, or tickets already past To Do.
- Merging PRs. Builds stop at draft PRs and drafted Jira text; nothing goes out until Ship it.
- A board tab for job 3. The Slack thread is the interface.
- Replacing the link-button decision page. It stays in the spec's design but is not needed by
  job 3 (see Approaches).

## Anti-goals (failure even if it "works")

- Writing to Jira without a click from Colt. Planning never writes to Jira. Only Approve
  (subtasks) and a start button (In Progress) do.
- Building on top of Colt. If he starts a ticket himself, the automation stands down.
- Touching Colt's checkouts (`PY-1..3`, `Logan`, `Logan2`, `Logan3`) during planning or a
  hands-off or checkpoints build.
- A plan rewritten silently. Every rewrite is named in the brief and the original kept.
- Burying the DM: every message about a ticket after the first goes in that ticket's thread.

## Decisions made with Colt

| Topic | Decision |
|---|---|
| Trigger | One check, run on each pass: assigned to Colt, in the active sprint, status category To Do, not planned yet. It covers both orders ("in sprint, then assigned" and "assigned, then pulled into the sprint"). The same gate as the board's display |
| Plan already exists | If the docs folder already has a `plan.md` (Colt ran `/ticket-planner` by hand), adopt it: skip planning, run scrutiny only, send the brief. Never overwrite it |
| Subtask status | work-dash moves each subtask: In Progress when its build starts, In Code Review when its PR goes to review (on Ship it) |
| Finishing skills | A build runs `ticket-finisher`, `test-ticket` (testing instructions and QA Impact for Colt's own ticket), `open-pr` (draft) and, for bugs, `bug-notes`, all unattended. Every other skill is available and used when it fits |
| What goes out without Colt | Nothing others see. PRs open as drafts; Jira text (testing instructions, QA Impact, bug Root Cause and comment) is drafted, not posted. The thread presents it all with a **Ship it** button |
| Browser checks | Need port 8888. If it's taken, wait up to 30 minutes (configurable), then say so in the thread |
| Planned once | A ticket is planned once. Leaving To Do and returning does not re-plan it. Re-plan is a button |
| Concurrency | One plan at a time |
| Plan location | The existing docs layout: `<docsDir>/<Project>/<ticket>:<Title-Cased-Name>/plan.md`, with `alternatives.md` beside it |
| Scrutiny | A separate skill in a fresh session. Clear winner → rewrite the plan and say so. No clear winner → open question |
| Slack | One thread per ticket. Brief, then every update as a reply |
| Splitting | Large work is split into subtasks, one PR each, **stacked** (PR 2 based on PR 1's branch). Small bugs are one PR, no subtasks |
| Approve | Separate from starting. Creates the subtasks if the plan has a split. The ticket stays in To Do |
| Start | Moves the ticket to In Progress (creating the subtasks first if Approve was skipped), then builds |
| Modes | Hands-off, checkpoints, steer. Work-dash suggests one |
| Suggested mode | Hands-off: a bug fix, or a small step count without much backend work and nothing security-sensitive. Checkpoints: a large step count, real backend changes, or anything security-related. Steer: never suggested, Colt picks it. Open questions left: no start buttons |
| Checkpoint | One PR. Finish a subtask, open its draft PR, pause in the thread |
| Where builds run | A job checkout per ticket (`~/Work/.auto/tickets/<KEY>`), separate from branch sync's, so a long build never blocks a sync slot. Steer hands the session to Colt |
| Clicks | A Slack listener (Socket Mode). Real buttons, one click |
| Phases | work-dash tracks Planning → Planned → Approved. In progress, Code review, Testing, Ready to merge and Done come from Jira and GitHub |

## Approaches considered

**How button clicks reach work-dash**

1. **Slack listener over Socket Mode** (chosen). The app is already configured for it
   (`slack.appToken`, interactivity, `message.im`). One click acts: Approve approves, Open
   session opens Terminal. Costs a WebSocket connection with reconnects in the always-on
   server. Job 3 asks Colt several things per ticket (approve, start, continue at each
   checkpoint), so two clicks each adds up.
2. Link buttons to the local decision page, as the automations spec has them. Simpler and
   independent of Slack's connection, but every action is two clicks: Slack, then the browser.
3. Both. The most robust, and the most to build and test.

**Where the job lives:** work-dash, as a second job beside branch sync. It reuses the
scheduler, store, Slack sender, job checkouts and `spawnSkill`. Xavier and a new repo were
ruled out for the same reasons as in the automations spec.

**Where builds run**

1. **A job checkout per ticket, separate from branch sync's** (chosen). Nothing of Colt's is
   touched. A build can run for an hour without holding branch sync's lock. A ticket waiting
   at a checkpoint or in steer for days never blocks the next ticket's plan, and a resumed
   session always finds its own ticket's code. *(Builder's call, after the builder check: a
   single checkout per repo made a queued plan reset the tree under a paused build.)*
2. One job checkout per repo, under a lock. Fewer installs, but a paused build blocks every
   later plan in that repo, and planning's reset would pull the code out from under a
   resumable session.
3. Share branch sync's checkout. Fewer clones, but a build would block the 11:00 sync.
4. One of Colt's free `PY-*` slots. He could follow in his editor, but the automation would be
   writing in his checkouts, which is an anti-goal. Steer mode gets this benefit by handing
   the session over instead.

**How a rewritten plan is shown:** a one-line "Changed:" in the brief and the original approach
in `alternatives.md`, instead of a diff in Slack. Diffs in Slack were rejected as clutter;
checkpoint review happens on the GitHub PR.

## Architecture

```
work-dash server
  ├─ scheduler                    (existing; adds plan-watch every 15 min, weekdays)
  ├─ jobs/branch-sync             (existing)
  ├─ jobs/plan                    (new)
  │    ├─ watch.js    gate check over the Jira data work-dash already fetches
  │    ├─ plan.js     claude -p /ticket-planner (unattended), then claude -p /plan-scrutiny
  │    ├─ brief.js    Block Kit for the brief and thread updates
  │    ├─ approve.js  Jira subtasks; ticket status
  │    └─ build.js    hands-off / checkpoints / steer, one subtask per PR, stacked
  ├─ slack
  │    ├─ outbound Web API         (existing)
  │    └─ listener (Socket Mode)   (new)
  └─ store                         (existing; migration 002)
```

### The flow

1. **Watch.** Every 15 minutes on weekdays (on the existing scheduler, same weekday rule as
   branch sync), the job reads Colt's Jira issues with the board's collector
   (`collect/jira.js`: `statusCategory`, `activeSprint`, assignee) and finds tickets that pass
   the gate and have no `tickets` row (below). They go into a queue. One plan runs at a time.
   If the ticket's docs folder already holds a `plan.md`, step 2 is skipped and that plan is
   adopted as is.
2. **Plan.** In the ticket's own job checkout (below), created from fresh `origin/master` for
   the ticket's repo (PY tickets → PY, Logan → Logan, the same mapping `ticket-planner` uses),
   `claude -p "/ticket-planner <KEY> --unattended"` writes `plan.md` to the docs folder. The
   result line (`WD_RESULT`) gives the docs folder, workstreams, step count, subtask split,
   open questions, ticket kind (bug or not), whether it touches backend, security or
   migrations, and the session id.
3. **Scrutinize.** A fresh `claude -p "/plan-scrutiny <docs folder> --unattended"` in the same
   checkout. It writes `alternatives.md`, may rewrite `plan.md`, and returns what changed and
   the final open-question list.
4. **Brief.** work-dash posts the brief as a new DM message. Its `ts` becomes the ticket's
   thread. Everything after goes in that thread.
5. **Colt acts** from the buttons (below).
6. **Build** in the chosen mode, posting to the thread.

### Ticket checkouts *(builder's call)*

- One per ticket at `~/Work/.auto/tickets/<KEY>`: a git worktree of the repo's job clone
  (`~/Work/PerformYard` for PY, as `.auto/PY` is today; the Logan job clone for Logan),
  created when planning starts, removed when the ticket is Done.
- Dependencies are installed with the repo's checkout config (`installIfLockChanged`) before
  a build, not before planning.
- Every session for the ticket (planning, scrutiny, builds, steer) runs in it, so
  `claude --resume` always finds its own tree.
- **Concurrency:** one plan at a time across all tickets, one running build at a time across
  all tickets. Others queue and the thread says "queued". A ticket waiting at a checkpoint or
  in steer does not count as running.

### The brief

```
PY-16001 · Add export button to goals report
Planned · 2 PRs (stacked) · 7 steps · 1 open question
Changed: uses the existing report-export job, not a new Lambda
Open: does export respect the report's column filters?
Suggest: Checkpoints (touches a backend route)
[Open session] [Approve] [Re-plan]
```

- "Changed" appears once per rewrite the scrutiny made, and is absent when there were none.
- "Open" lists each open question in one line, up to three, then "+N more".
- The start buttons (`Hands-off`, `Checkpoints`, `Steer`) appear only with zero open
  questions. The suggested one is the primary (styled) button.
- When Colt answers questions in the session, the plan changes in the docs folder. A
  **Refresh** reply action re-reads `plan.md` and edits the brief (counts, open questions,
  suggestion, buttons). See Open-session below.

### Buttons and what they do

| Button | Shown when | Does |
|---|---|---|
| Open session | Always until Done | Opens Terminal in the ticket's checkout on `claude --resume <session id>` for the ticket's latest session (planning, or the build at a checkpoint, failure or stop), on that session's branch, through the existing Terminal launcher in `actions/open.js` |
| Refresh | After Open session was used | Re-reads `plan.md` and edits the brief |
| Approve | Planned | Creates the plan's subtasks in Jira (if any) under the ticket. The ticket stays in To Do. Phase → Approved. Thread reply: "Approved · N subtasks created" |
| Re-plan | Planned or Approved, not started | Runs plan and scrutiny again. The new artifacts supersede the old. Subtasks already created are reused by position (renamed if the title changed, on the next Approve). Ones the new split no longer needs are left alone and listed in the thread for Colt to close; work-dash never deletes or closes Jira issues |
| Hands-off / Checkpoints / Steer | Planned or Approved, zero open questions | Creates subtasks if not yet, moves the ticket (and the first subtask) to In Progress, then builds |
| Continue | A checkpoint is waiting | Starts the next subtask |
| Stop | A build is running or waiting | Stops after the current step. The branch and any PRs stay |
| Ship it | A build finished with drafts ready | Marks every draft PR ready (`open-pr ready`), moves each subtask to In Code Review, posts the drafted testing instructions as a Jira comment, writes QA Impact, and for bugs writes Root Cause and posts the resolution comment. The message above the button lists exactly these, and the click covers only what it lists |

Every click is a decision answered through `store.answerDecision(id, { answer, via: 'slack' })`
(the automations spec's one answer path). After it, the server edits the message so the button
can't be pressed twice.

### Build modes

- **Hands-off.** Every subtask in order, each on its own branch stacked on the previous, each
  ending in a draft PR. A thread reply per PR opened, and one at the end.
- **Checkpoints.** The same, but after each draft PR it posts "PR 1 of 4 ready" with the PR
  link and `Continue` / `Open session` / `Stop`, and waits.
- **Steer.** Creates the first branch in the job checkout, moves the ticket to In Progress,
  and opens Terminal on a session started from the plan. Colt drives. work-dash watches only
  for phase.
- **Finishing each PR** (all modes but steer): after a subtask's steps, the build runs
  `ticket-finisher` unattended (see "Review findings" below), then `open-pr` (draft). After the last PR,
  `test-ticket` drafts testing instructions and QA Impact, and for a bug `bug-notes` drafts
  the Root Cause and resolution comment. The drafts are saved in the docs folder
  (`ship.md`) and shown in the thread with **Ship it**.
- **Review findings:** `ticket-finisher` analyzes each of its review findings and decides
  whether to fix it. It fixes a finding itself only when all hold: the bug is in this
  branch's own code, the fix is in scope for the ticket, it follows an existing pattern, and
  a test can reproduce it first. Everything else needs Colt's approval and is raised in the
  ticket's thread, one line per finding with the analysis and **Fix** / **Skip** buttons
  (and Open session for discussion). Fix runs the fix in the ticket's checkout and pushes to
  the draft PR. Ship it appears only once every raised finding is answered.
- **Other skills:** the build's instructions name the skills above as required steps and tell
  it every other skill is available (e.g. `seed-and-login` for browser checks, `ci-fix` for
  CI after a push, `resolve-conflicts` if the base moved). The headless run's allowed tools
  include `Skill` and the Jira read tools. Jira writes are left to work-dash on Ship it.
- **Port 8888** (browser checks in `ticket-finisher` and `test-ticket`): the build checks
  `lsof -iTCP:8888 -sTCP:LISTEN`. If it's taken, it polls every minute for up to 30 minutes
  (`config.automations.portWaitMinutes`). If it's still taken, it posts "browser checks
  skipped: 8888 busy" in the thread and continues without them; the Ship it summary lists
  them as not done. *(Builder's call: continue rather than pause, since the checks can be
  run by hand before Ship it.)* A server the build started is stopped when it finishes.
- A build runs the plan's steps with the plan's own checks (its tests and the repo's lint and
  type checks), using `ticket-planner`'s "work the plan" mode unattended. A step whose checks
  fail after the skill's own attempts stops the build: thread reply with the failure and
  `Open session` / `Stop`.
- PRs use `pr-description` for their body and are drafts. Each PR's base is the previous
  subtask's branch; the first is based on master. Branch sync keeps the stack current from
  then on.
- If one plan has no split, the build is one branch and one PR.
- **Branch sync and a running build** *(builder's call)*: branch sync skips a ticket's branches
  while its build is `building`, and treats the ticket checkout like Colt's slots (in use).
  Before each subtask starts, the build fetches and bases the new branch on the latest head of
  the previous PR's branch, so any sync done during a checkpoint pause is picked up.
- **New subtasks** *(builder's call, from PY-15682)*: issue type Sub-task under the ticket,
  assigned to Colt, the title from the plan's split. Sprint and other fields follow the parent
  as Jira sets them.

### Standing down

On each watch pass, for every ticket with an active build or a pending decision:

- Moved to In Progress (or further) by someone else, and work-dash did not start it: phase
  follows Jira, start buttons are removed, thread reply "started outside work-dash".
- Unassigned or out of the sprint before a start: decisions expire, thread reply says why.
- Moved to Done: everything for it stops.

### Phases

`tickets.phase` holds the phases work-dash owns: `planning`, `planned`, `approved`,
`building`, `waiting` (at a checkpoint), `ready-to-ship` (drafts done, waiting on Ship it), `stopped`, `handed-off` (steer). Once a build has
started, the reported phase is derived on read:

| Phase | From |
|---|---|
| In progress | Jira status category In Progress, no open PR |
| Code review | an open non-draft PR, or Jira "In Code Review" |
| Testing | Jira "Ready To Test" |
| Ready to merge | every PR approved and CI green |
| Done | Jira status category Done |

## The `plan-scrutiny` skill

New, in Colt's ColtW skills, invoked by the job and usable by hand.

- **Input:** a docs folder holding `plan.md`.
- **Work:** list the plan's main choices (where code lives, mechanism, storage, job or
  request path, UI pattern, PR split). For each, find two or three alternatives, each grounded
  in an existing use in the repo with `file:line`. Weigh them on: fit with existing patterns,
  size of change, risk (security, data, migrations), testability, and what the ticket
  delivers.
- **Clear winner** (all three must hold): the alternative follows a pattern the app already
  uses, cited with `file:line`; it scores at least as well as the plan on every criterion; it
  does not change what the ticket delivers. Then rewrite the affected steps in `plan.md` and
  record the change.
- **Otherwise:** add an open question to `plan.md` naming the options and their trade-offs.
- **Output:** `alternatives.md` (each choice, its alternatives, the weighing, the original
  approach of anything rewritten) and, in unattended mode, a `WD_RESULT` line with
  `{ changes: [..], openQuestions: [..] }`.

## Changes to `ticket-planner`

- **Unattended mode** (`--unattended`), like `resolve-conflicts` and `ci-fix`: no chat rename,
  no questions to the user (anything it would ask becomes an open question), no
  presentation; end with a `WD_RESULT` line.
- **Subtask split.** When the plan has more than one workstream, or is large, propose a split:
  one subtask per PR, each with a title, the steps it owns, and its place in the stack. Small
  bugs stay one PR. Written in `plan.md` under a "PR split" section.
- **Size facts** in the result: ticket kind, step count, whether it touches backend routes,
  permissions or auth, customer data access, or migrations. The job derives the suggested mode
  from these; the skill does not pick it.
- **Work the plan unattended** for builds: run the steps of one subtask, commit per the plan,
  stop at the subtask's end.

## Changes to other skills

Each gets an unattended mode (`--unattended`): no questions, nothing posted or transitioned,
drafts written to a file, and a `WD_RESULT` line at the end.

- **`ticket-finisher`:** runs its checklist and fixes check failures in the branch's own
  code. For review findings it writes a fix-or-raise analysis per finding (above), fixes the
  clear ones, and returns the rest for the thread. Skips its Jira step.
- **`open-pr`:** draft only in unattended mode; never `ready`. Skips its CI watch (work-dash
  watches CI, as branch sync does).
- **`test-ticket`:** own-ticket mode only; writes testing instructions and QA Impact to
  `ship.md` instead of Jira.
- **`bug-notes`** (was `close-bug`): reworked as part of this project (below).
- Ship it posts what these drafted, through work-dash's Jira calls and `open-pr ready`.

## The `bug-notes` rework (was `close-bug`)

Planned with Colt on 2026-12-18. `close-bug` is renamed `bug-notes` and runs during code
review, not at close-out. It finds the root cause and when the bug was introduced, drafts
Root Cause, Bug Introduced and a short Jira resolution comment, and checks the PR's bug
checklist. It never changes the ticket's status. Interactive runs write each piece after
approval. `--unattended` writes `## Root cause`, `## Bug introduced`, `## Resolution comment`
and `## PR checklist` to `ship.md` and ends with a `WD_RESULT` line, so Ship it can post them.

## Store: migration 002

```sql
tickets (                              -- one row per ticket job 3 has seen
  key            TEXT PRIMARY KEY,     -- 'PY-16001'
  repo           TEXT NOT NULL,        -- 'PY' | 'Logan'
  title          TEXT,
  docs_dir       TEXT,
  phase          TEXT NOT NULL,        -- vocabulary above, plus 'ready-to-ship'
  mode           TEXT,                 -- 'hands-off' | 'checkpoints' | 'steer'
  suggested_mode TEXT,
  checkout       TEXT,                 -- ~/Work/.auto/tickets/<KEY>
  session_id     TEXT,                 -- latest session (planning or build), for Open session
  session_branch TEXT,                 -- the branch that session was on
  slack_channel  TEXT,
  slack_ts       TEXT,                 -- the brief: the ticket's thread
  open_questions INTEGER,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
)

ticket_prs (                           -- the stack, in order
  ticket_key     TEXT NOT NULL REFERENCES tickets(key),
  position       INTEGER NOT NULL,     -- 1-based
  subtask_key    TEXT,                 -- null when there is no split
  title          TEXT NOT NULL,
  branch         TEXT,
  pr_number      INTEGER,
  state          TEXT NOT NULL,        -- 'pending' | 'building' | 'opened' | 'failed'
  PRIMARY KEY (ticket_key, position)
)
```

- `runs.automation = 'plan'` for planning and `'build'` for builds; `run_items.ticket_key` set.
- `artifacts`: `plan` and `plan-alternative` rows per planning run; a re-plan sets
  `supersedes_id`.
- `decisions`: one `pending` row per button set (subject `plan-brief`, `checkpoint`), with
  `slack_ts` of the message holding the buttons.
- `slack_messages.kind` gains `plan-brief` and `plan-update`.

## Slack listener

As sketched in the automations spec's "Two-way ready", now built:

- `apps.connections.open` with `slack.appToken`, Node's built-in `WebSocket`, ack every envelope
  within 3 seconds, reconnect on `disconnect` and on socket close with backoff.
- Acts only on `block_actions` from `slack.userId`. `action_id` is `decision:<id>:<option>`.
  An action on a decision that is no longer pending gets an ephemeral "already handled".
- `doctor` gains a check that the app token is set and `apps.connections.open` succeeds, and
  the listener's state (connected, last reconnect) is in `doctor` and the server log.
- If the listener is down, buttons do nothing in Slack. The server reconnects on its own; the
  missed click is simply clicked again.

## Failure handling

- Planning or scrutiny fails or times out: thread (or a new DM if there is no brief yet) says
  so, with `Re-plan` and `Open session` when a session id exists. Phase stays `planning` with
  the error recorded; the ticket is not retried automatically.
- Jira write fails on Approve or start: the decision stays pending, the thread says what
  failed, and nothing else happens.
- The server restarts mid-build: like `recoverInterrupted` for branch sync, a `building` ticket
  becomes `stopped` with a thread reply and `Continue` / `Open session`.

## Left to the builder

- Timeouts for planning, scrutiny and each subtask build.
- The allowed-tools list for each headless run (planning reads, scrutiny edits docs only,
  builds need git, gh and the repo's check commands).
- The Block Kit layout details, within the brief sketch above.
- How "large" is measured for the suggested mode (a step-count threshold), recorded in config
  so Colt can tune it.
