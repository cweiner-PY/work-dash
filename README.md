# work-dash

One local board for your Jira tickets, open PRs, PRs awaiting your review, and
your git checkouts — grouped by what needs action, with a button on every item
that does the next thing.

A single Node process serving a React app (Vite, Tailwind and shadcn/ui), talking
to nothing beyond Jira's REST API and the `gh` CLI. Binds `127.0.0.1` only. The actions
that launch things (**open**, **run a skill**, **resolve conflicts**, the editor
link) are macOS-only; collecting the board and the git/GitHub actions aren't.

## Quick start

```bash
npm install                          # the UI's packages; the server itself needs none
cp config.example.json config.json   # gitignored: it holds your Jira API token
./bin/work-dash whoami               # prints your Jira accountId + GitHub login
./bin/work-dash doctor               # checks every precondition, says how to fix each failure
./bin/work-dash                      # builds the UI if needed, starts it, prints the URL
```

**First time? Follow [SETUP.md](SETUP.md)** — a runbook with a verification after
every step, written to be followed by a person or executed by a coding agent.

`doctor` exits non-zero while anything is wrong, so it works as a loop
condition. It checks the Node floor, config keys, `docsDir`, that each slot is a
real clone of the repo it's listed under, `gh` auth, that `githubLogin` and
`myAccountId` match the accounts actually authenticated, that every skill rule
parses, the editor, and the port.

## Running the server

Once `./bin/work-dash agent install` has run, you never start work-dash yourself.
A macOS LaunchAgent runs it in the background: it starts at login, restarts if it
crashes, and serves <http://127.0.0.1:4210>. The scheduled jobs and the Slack
buttons only work while it's up.

| To | Run |
|---|---|
| Restart it (after pulling code or editing `config.json`) | `launchctl kickstart -k gui/$(id -u)/com.work-dash.server` |
| Check it's loaded and running | `./bin/work-dash agent status` |
| Check everything, including the Slack button listener | `./bin/work-dash doctor` |
| Stop it and keep it from starting at login | `./bin/work-dash agent uninstall` |
| Turn it back on | `./bin/work-dash agent install` |
| Run it by hand instead (with the agent uninstalled) | `./bin/work-dash` |

The server loads its code once at startup, so backend changes need the restart
above. `npm run dev` doesn't restart it: when a server is already on the port it
reuses that one and only adds the hot-reloading UI. The log is
`~/.local/share/automations/logs/server.log`.

## The board

Every item lands in exactly one lane, in this order:

| Lane | When |
|---|---|
| **Needs you** | A review is requested of you · the ticket is Done but your PR is still open · a **required** CI check is failing · review threads are waiting on your reply · changes were requested · your PR conflicts with its base · or it's approved and mergeable and just needs the button pressed |
| **Waiting on others** | Your PR is open, not a draft, no failing required checks, and either awaiting first review or **already updated since a changes-requested review** — the reviewer's move either way |
| **In flight** | It has a local checkout, a draft PR, or Jira status category *In Progress*. Sub-grouped by Jira status in `inFlightStatusOrder` order |
| **Ready to start** | Status category *To Do* **and** committed to the active sprint |
| **Backlog** | Everything else |

Only **Backlog** and stale items (assigned to someone else, or whose ticket is
already Done) are hidden by default; the two checkboxes reveal them. Anything
hidden is still counted — "6 backlog · 3 stale" — so nothing vanishes silently.

**A card is a ticket; its blocks are branches.** Split a big feature across
several branches carrying one Jira key and each gets its own block on that
ticket's card: its own PR state, its own checkout, its own reasons, and its own
buttons. A ticket with one branch renders flat, exactly as before — the blocks
only appear when there is something to tell apart.

Blocks stay in **creation order**, first branch to last, ordered by PR number
(monotonic per repo, so ascending number *is* creation order; a branch with no PR
yet sorts last). They are never sorted by urgency: the branches of one feature are
sequential, and showing `pr3` above `pr2` would lie about the shape of the work.
Urgency is **flagged** instead — each block's left edge carries its own lane
colour, the same vocabulary the card's edge already uses.

A block **folds to one line** unless it is why the card sits in the lane it does,
so a five-branch ticket is ~610px rather than ~950px. The folded line names the
branch, its checkout, and the first thing it has to say. Click to unfold. The plan
picker folds the same way, with the selected file count in its summary.

Each block carries: that branch's PR state and required checks, how far behind
its base it is, an `idle Nd` chip once a PR has gone a day without activity
(amber at 3, red at 7), its local checkout, and why it is in its lane. Plan
files and Jira subtasks belong to the ticket and sit once at the bottom.

Every action names the branch it acts on. The server **refuses** to act on a
multi-branch ticket without one rather than picking — so `update branch` can no
longer read its label off one branch and run against another.

**Checkouts** are matched to branches by name, and a **detached** one — which
is what a review leaves behind — by its HEAD sha against known PR heads, so it
reads `reviewing #7353` on that PR's block rather than appearing as a blank item.
Checkouts no card claims are listed as `free checkouts:` in the masthead, with
their state, so an exhausted pool is visible. A checkout sitting on the default
branch is capacity and gets no card; it used to render as an item titled
`master`.

## Actions

| Action | What it does |
|---|---|
| **open** | New Terminal, `cd` to the checkout, check out the branch if needed, start `claude` with the ticket, branch, PR and selected plan paths in its system prompt — then waits for you to type |
| **`/skill-name`** | The same, but submits `/skill-name TICKET-KEY` immediately. Only skills the server computed as applicable are accepted |
| **review #N** | Appears where a PR awaits **your** review. Resolves a slot, `git fetch` + `git checkout --detach origin/<their-branch>`, and runs `reviewSkill` (default `/critical-review`) with a system prompt stating you are the reviewer, not the author, and must change nothing. Detached on purpose: an accidental commit lands on no branch and cannot reach their PR. One button per reviewable PR, so you pick |
| **update branch (N behind)** | `gh pr update-branch`, then a local `git pull --ff-only` if that branch is checked out. With no PR, `git fetch` + `git merge origin/<base>` locally. Refused on a detached checkout — the merge would land on no branch |
| **resolve conflicts** | Replaces the update button when the PR conflicts, which GitHub can't fix server-side. Opens a Terminal, runs the merge, and hands Claude an instruction based on whether it actually conflicted |
| **squash & merge** | `gh pr merge --squash`, gated (below) |
| **the checkout name** | Click `PY-2` on a block's checkout row to open that folder in your editor. The ticket key opens Jira and the PR number opens GitHub, same idea |

### The merge gate

A PR is offered for merge only when it's approved, GitHub reports it
`MERGEABLE`, it isn't a draft, the required-check list was **actually read**,
and every check in it passed. The button shows the gate but the server
re-checks it independently, requires explicit confirmation, and refuses to merge
a PR you don't own.

Only *required* checks gate it — a PR with failing non-required checks still
merges. A repo configuring no required checks is gated on approval alone.

"Behind" comes from GitHub's `Ref.compare`, never `mergeStateStatus` — that
field answers "can this merge", not "is this behind" (see the comment in
`collect/github.js`). An unreadable comparison shows **behind state unknown**
and disables the button rather than guessing zero.

## Configuration

Everything lives in `config.json`. `work-dash whoami` finds the two values you
can't guess; `doctor` validates the rest.

| Key | | |
|---|---|---|
| `jiraSite` | required | Jira base URL |
| `jiraEmail` | required | The email your **Atlassian** account signs in with — not always your work address. A wrong one returns `200` with zero issues |
| `jiraToken` | required | API token from id.atlassian.com |
| `myAccountId` | required | Your Jira account id |
| `docsDir` | required | Root of your plans/docs tree |
| `repos` | required | `"Owner/Repo"` → `{ docsSubdir, slots: [...], defaultBranch? }`. `slots` are the checkouts work-dash may drive; `defaultBranch` defaults to `master` |
| `jiraProject` | | Project key. Default `PY` |
| `githubLogin` | | Distinguishes your own PR comments from a teammate's review feedback |
| `port` | | Default 4200 |
| `checkoutMode` | | `slots` (default) or `worktrees` — see below |
| `reviewSkill` | | The skill a **review #N** launch submits. Default `critical-review`. Read from config, never from the request — which is why that route needs no applicability gate |
| `terminalApp` | | `terminal` (default) or `warp`. Warp is launched through a one-shot [Launch Configuration](https://docs.warp.dev/terminal/sessions/launch-configurations) written to `~/.warp/launch_configurations/`, which deletes itself when it runs. It always opens a new window, so `terminalMode: tab` is ignored there |
| `terminalMode` | | `window` (default) or `tab`. Tab opens the session as a tab of the front Terminal window — it needs Accessibility granted to Terminal, and falls back to a window (saying so) if refused |
| `terminalTitle` | | What the launched window and tab are called. Default `{key} — {title} · {slot}`; `""` leaves Terminal to name its own windows. Placeholders below |
| `terminalTitleOnly` | | Default `true` — a named window shows only that name. `false` keeps the title a program sets for itself, which is where Claude Code's `◐` busy indicator lives |
| `worktreeRoot` | | Where worktrees live. Default `~/.cache/work-dash-worktrees` |
| `humanGateChecks` | | Required checks that are human gates, not CI — they explain a card but never claim to be your move. Default `["QA Code Review"]` |
| `editor` | | Any installed app name, resolved by `open -a`. Default `Cursor` |
| `notifications` | | macOS notification when an item newly needs you. Default `true` |
| `inFlightStatusOrder` | | Jira statuses in the order their subgroups appear |
| `skills` | | Below |

A missing required key stops the server naming that key, rather than starting
half-configured.

### Naming the windows

Terminal names a window after whatever is running in it, which for work-dash meant a
launcher path:

```
work-dash — ◐ review-7353 — caffeinate • work-dash-PY-12349-cfd02880-0ad5-…sh — 201×59
```

`terminalTitle` replaces that with something you can pick out of a Window menu. The
placeholders are `{key}` `{title}` `{slot}` `{repo}` `{branch}` `{skill}`, and a
placeholder that resolves to nothing takes its separator with it — a ticket with no title
renders `PY-12746 · PY-3`, not `PY-12746 —  · PY-3`. An unknown `{placeholder}` is left in
the title verbatim, so a typo shows up rather than silently eating a separator.

A **review #N** launch is named after the PR instead of the ticket, since that is what the
window is for: `{key}` becomes `Review #7353` and `{title}` the PR's title.

work-dash switches off every title segment Terminal exposes per tab — dimensions, TTY name,
shell command, and the working directory — on **its own tab only**. Your Terminal profile is
never written to, and every other window you have open is untouched.

Terminal keeps a title set by an escape sequence in the **same field** as the custom title,
so an agent that names its own window overwrites the name work-dash gave it a second or two
after the window opens. Naming a window therefore means asking the agent not to name it, and
the generated launcher exports `CLAUDE_CODE_DISABLE_TERMINAL_TITLE=1` to do exactly that.
`terminalTitleOnly: false` skips both halves and lets Claude's `◐` indicator win instead.

One segment, the active process name, is not in Terminal's AppleScript dictionary, so
`PY-12746 — Competency Catalog · PY-3 — claude ◂ -zsh` is as far as config alone gets. To
drop that too — it applies only to tabs that have a custom title, so only work-dash's
windows change:

```bash
defaults write com.apple.Terminal ShowComponentsWhenTabHasCustomTitle -bool false
```

Quit and reopen Terminal afterwards. `doctor` reports this as a `note`, never a failure.

### Your own skills

Per-user config, not code. Each rule is a name and a condition; when it holds,
that item gets a button that opens a terminal on the right checkout and submits
`/name TICKET-KEY`. The skill has to exist in **your** Claude setup — the
dashboard only submits the slash command.

```json
"skills": [
  { "name": "ticket-planner",      "when": "!branch && !pr && jira.issuetype != 'Bug'" },
  { "name": "bug-triage",          "when": "!branch && !pr && jira.issuetype == 'Bug'" },
  { "name": "critical-review",     "when": "slot" },
  { "name": "resolve-code-review", "when": "pr.hasReviewComments || pr.changesRequested" },
  { "name": "design-qa",           "when": "uiSubtasks && !review" },
  { "name": "ship",                "when": "branch && !review && !pr" },
  { "name": "ship ready",          "when": "pr.isDraft" },
  { "name": "ci-fix",              "when": "pr.failingCi" },
  { "name": "toggle-logan-env",    "when": "repo == 'PerformYard/Logan'" }
]
```

A name can carry arguments: the button submits `/<name> <KEY>`, so `ship ready` runs `/ship ready PY-123`.
Arrays count as false when empty, so `pr.failingCi` holds only when a required CI check is failing. It leaves out the human gates in `humanGateChecks` (QA Code Review), which `pr.requiredChecks.failing` still includes.

`when` sees `key`, `repo`, `slot`, `branch`, `plans`, `jira`, `uiSubtasks`, `pr` and `review`,
with `!`, `&&`, `||`, `==`, `!=`, parentheses, single-quoted strings and dotted
paths. A hand-written parser, not `eval` — note there are no comparison operators
beyond `==` / `!=`, so `slot.behind > 0` is not a valid rule.

Rules are evaluated **once per branch**, so `slot` and `pr` are singular for
real: on a ticket with a PR on one branch and a checkout on another, the
`pr`-gated skills appear on the first block and the `slot`-gated ones on the
second, each acting on its own branch.

`uiSubtasks` is the ticket's UI/UX subtasks that are still To Do or In Progress, so `/design-qa` disappears once they move to Ready To Test.

`pr` is deliberately **your own** PR, never a colleague's review request, so a
`pr`-gated skill won't fire on someone else's work. `review` is its mirror — that
branch's PR when it is *somebody else's*, or null. You need it to express "my own
work on a branch": `branch` alone is true of a colleague's review-requested branch
too, so `branch && !review` is the gate for anything that writes.

That is what `/pr-description` and `/ticket-finisher` use. Both are **pre-PR**
tools — `ticket-finisher` is a checklist to run *before* opening the PR, and
`pr-description` works from `git diff master...HEAD` — so gating them on `pr` made
them appear only after the PR existed, past the point of use. A rule that fails to parse
is skipped with a warning — meaning its button silently never appears, which is
why `doctor` checks every rule.

### Checkout mode: slots or worktrees

Where an agent session runs. Set `checkoutMode` in `config.json`:

**`slots`** (default) — a fixed pool of pre-cloned directories per repo, listed in
`repos.*.slots`. A launch picks a free one, preferring a checkout sitting on
master, and refuses a dirty one. You clone them once, up front; the pool can be
exhausted if you have more work in flight than directories.

**`worktrees`** — one `git worktree` per branch, created on demand under
`worktreeRoot` (default `~/.cache/work-dash-worktrees`), grouped by repo name.
Nothing to pre-clone and no pool to run out of. Needs one clone per repo to
create worktrees from: `repos.*.root`, falling back to the first `slots` entry so
a slots config works unchanged.

New worktrees are created **detached** at `origin/<branch>` (or
`origin/<defaultBranch>` for a ticket with no branch yet). Detached on purpose —
a branch can only be checked out in one worktree at a time, so a launch can never
fail because that branch is open somewhere else; the agent makes a local branch if
it needs to push. Relaunching the same ticket reuses its worktree rather than
making another. Clean worktrees older than 72h are swept on the next launch;
a dirty one is never touched, and `git worktree remove` refuses one anyway.

Worktree mode still shows every directory in `repos.*.slots` as well as the
worktrees it discovers, so switching modes changes where *new* launches go
without hiding checkouts you already have.

### Appearance and polling

Light, dark or system theme from the toggle in the top bar, stored per browser and
defaulting to light. The colours are CSS variables at the top of
`web/src/index.css`. Press ⌘K (Ctrl+K) to jump to any ticket or lane, or to run an
action or skill without opening its row.

The page polls every 60s, skips it entirely while the tab is hidden, and catches
up when you return if the board is stale. A collection takes ~3.5s: one GraphQL
call for every PR in every repo, then required checks and base comparisons
concurrently.

## Automations

The server also runs jobs on a schedule and reports to you in a Slack DM (or a
macOS notification when no Slack bot is set up).

**Branch sync** keeps your open PRs current with their bases at 08:00, 11:00,
14:00 and 17:00 on weekdays:

- A PR that is only behind is updated with `gh pr update-branch`.
- A PR with conflicts is merged in a job checkout (`~/Work/.auto/PY` or
  `~/Work/.auto/Logan`, never your own slots) by `claude -p` running
  `/resolve-conflicts --unattended`. Anything it should not decide alone is
  aborted and reported as "needs you". It pushes with a plain push, never force.
- CI on every pushed PR is watched for up to an hour. A failure on a PR whose
  conflicts it resolved gets one `/ci-fix --unattended` attempt; anything else is
  reported.
- A branch checked out in one of your slots with local changes or unpushed
  commits is skipped. A clean, level slot is fast-forwarded after its branch moves.

A missed slot (the Mac was asleep) runs once on wake unless the next slot is
under an hour away. One run at a time; a slot that fires during a run is
recorded as skipped.

**Plan and approve** picks up tickets assigned to you, in the active sprint and in
To Do, every 15 minutes on weekdays (`./bin/work-dash run plan-watch` to check now):

- In a per-ticket job checkout (`~/Work/.auto/tickets/<KEY>`), `claude -p` runs
  `/ticket-planner --unattended`, then `/plan-scrutiny --unattended`. The plan and
  `alternatives.md` go in your usual docs folder. An existing `plan.md` is kept and
  only scrutinized. Logan work found in a PY ticket is re-planned in a Logan checkout.
  If the ticket, its comments or your notes say it's going to another team, nothing
  is planned: Slack says why, with **Plan anyway** and **Open session**.
- You get a brief in Slack, one thread per ticket: what changes, the PR split, and
  the open questions in the thread. Buttons: **Open session** (resume the planning
  session in Terminal), **Refresh** (re-read `plan.md` after you edit it), **Approve**
  (create the split's subtasks; the ticket stays in To Do) and **Re-plan**.
- With no open questions, the brief also offers a start mode, with one suggested:
  **Hands-off** builds every PR and stops at Ship it; **Checkpoints** pauses after each
  PR; **Steer** creates the first branch and opens Terminal for you. Starting moves the
  ticket to In Progress.
- A build stacks one draft PR per subtask (branches named after the subtask key),
  running the plan's steps, `/ticket-finisher`, then `/open-pr` as a draft. Review
  findings it can't safely fix itself come to the thread with Fix / Skip, and a Fix
  waits only for its own ticket's build. Up to two builds run at once, each in its own
  checkout; more queue. `/ticket-finisher` holds port 8888 for its browser checks, so
  builds take turns at that step: one waits for the other to finish it, then runs. If
  something else holds 8888 (your own `pydev`), it waits up to 30 minutes, then skips
  browser checks and says how long that step usually takes. Branch sync leaves a
  building ticket's branches alone.
- At the end, `/test-ticket` (and `/bug-notes` for bugs) draft the testing
  instructions, QA Impact and bug fields into `ship.md`. **Ship it** lists exactly what
  it will do: mark the PRs ready, move the subtasks to In Code Review, and post those
  drafts to Jira. Edit `ship.md` first to change what gets posted. A partial failure
  says what failed, and Ship it again does only that.
- It stands down when the ticket is started outside work-dash, unassigned or moved
  out of the sprint, and removes the ticket's checkout when it's Done. A restart
  mid-plan or mid-build leaves Re-plan or Continue in the thread.

**Code review** checks your open PRs every 15 minutes on weekdays
(`./bin/work-dash run review-watch` to check now). A PR with a new review or comment from
a teammate, approvals included, gets one round:

- In the ticket's job checkout, `claude -p` runs `/resolve-code-review --unattended`,
  which files the new comments in `code-review.md` with a proposal for each. Nothing
  changes until you click.
- Each comment comes to the ticket's thread (or a new message for a PR you opened
  yourself) with **Fix** / **Skip** / **Open session**; questions get **Reply** instead
  of Fix. Fix commits and pushes in the job checkout, so pull the branch before working
  on it in your own.
- Once every comment is decided, the replies are drafted into `code-review.md`. **Post
  replies** posts them (edit the file first to change them), then **Re-request review**
  asks the reviewers who asked for changes or commented.
- An approved PR whose round is settled offers **Move to Ready to Test**. On the last
  code subtask, the same click moves the parent too.
- A branch with no ticket key, a Done ticket or a building branch is skipped. A restart
  mid-round leaves **Retry** in the thread. Tune it under `automations.review`:
  `maxRuns` (default 2) and `timeoutMinutes` (default 30).

`GET /api/automations/state` lists tracked tickets and their phase (planned, building,
code-review, testing, ready-to-merge…), and how long each build step usually takes
(median and longest of the last 20). Use those to tune it under `automations.plan` in
`config.json`: `repos`, `smallSteps` (the step count under which Hands-off is
suggested), `maxBuilds` (default 2), `portWaitMinutes`, `planTimeoutMinutes`,
`buildTimeoutMinutes`.

```bash
./bin/work-dash run branch-sync      # run it now on the running server
WORK_DASH_DRY=1 ./bin/work-dash      # every job logs what it would do, changes nothing remote
./bin/work-dash agent install        # start at login and restart if it stops (launchd)
./bin/work-dash agent status
./bin/work-dash agent uninstall
```

Runs, per-PR outcomes and events go in a SQLite database at
`~/.local/share/automations/automations.db`; Claude transcripts and the
LaunchAgent's `server.log` go in `~/.local/share/automations/logs/`. Both paths
can be changed under `automations` in `config.json`.

## Safety guarantees

- `collect/slots.js` is read-only. The only git it runs against your checkouts
  is `branch --show-current`, `status --porcelain`, and `rev-list --count`.
- **update branch** refuses a dirty tree, and never rebases, stashes,
  force-pushes, or aborts a conflicted merge — on conflict it leaves the repo
  exactly as git left it.
- **open** / **run** never check a branch out over uncommitted changes, and
  never touch a checkout belonging to a different repo than the item.
- **squash & merge** needs explicit confirmation, re-checks the gate server-side
  whatever the UI showed, and refuses a PR you don't own.
- Unreadable state is never treated as good state: an unread check list blocks
  the gate, an unread comparison disables the update button.
- The token is stripped from `GET /api/config` and redacted from Jira errors.
  `config.json` is gitignored, has never been committed, and
  `test/gitignore.test.js` asserts both.

## Troubleshooting

Start with `work-dash doctor` — it covers nearly everything. Beyond it:

**Board empty but I have tickets.** Jira answers a wrong-email request with
`200` and zero issues, not an error. work-dash re-checks `/myself` whenever the
primary query returns nothing and reports a credentials error naming the likely
cause, rather than showing a blank board.

**Merge button won't enable.** Its tooltip lists every blocker, not just the
first. "Check status unknown" usually means `gh` auth expired — an unreadable
check list blocks the gate rather than being assumed clean. A ticket whose Jira
UI Review is "UI Review Required" also stays blocked until both Design Review and
QA Testing are checked under Reviews Completed (`uiReview` in config).

**A code change or config edit isn't showing up.** The background server still
has the old code loaded. Restart it: `launchctl kickstart -k gui/$(id -u)/com.work-dash.server`.

**Page says the UI is not built.** `node server.js` serves `dist/` but never builds
it. Run `npm run build`, or start with `./bin/work-dash`, which rebuilds whenever
`web/` or `shared/` is newer than the build.


## Development

```bash
npm test                           # full suite, no network
npm run dev                        # Vite on :5173 with hot reload, proxying /api to the server (reuses a running one; restart it for backend changes)
npm run build                      # build the UI into dist/
npm run typecheck                  # tsc over web/ and shared/
WORK_DASH_DRY=1 ./bin/work-dash    # actions print what they would run
work-dash doctor                   # verifies the live environment (this one does hit the network)
```

The UI lives in `web/src`: `board/` for the board, `team/` for the Team tab,
`components/ui/` for the shadcn components. Pure display helpers shared with the
tests are plain JS in `shared/`.

`join.js` and `lanes.js` are pure — no fs, no child_process, no clock — and are
tested against recorded fixtures. Collectors and actions take their `run`/`fetch`
dependency as an argument, which tests replace with fakes, and every action
takes a `dry` flag checked before it runs anything.
