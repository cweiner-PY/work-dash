# Code-review Resolver (Job 2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When someone reviews one of Colt's open PRs, work-dash runs `resolve-code-review` headless, posts one Slack card per comment, and drives fixes, replies, re-request and Ready to Test from button clicks.

**Architecture:** A third job, `review-watch`, every 15 minutes reads the board and queues PRs with new human review activity. A resolver runs the skill's new `--unattended` mode in the ticket's checkout, stores the round in a new `review_prs` table and posts cards. A click handler registered on the shared router (`jobs/shared/listener.js`) answers cards, runs fixes with `jobs/shared/fix.js`, drafts and posts replies, re-requests review and moves Jira issues.

**Tech Stack:** Node 26 ESM, `node:sqlite`, `node:test`, `gh`, `claude -p`, Jira REST v3, Slack Web API. No new dependencies.

**Spec:** `docs/specs/2026-12-21-review-resolver-design.md` (builds on `docs/specs/2026-12-21-shared-decisions-design.md`)

## Global Constraints

- No new dependencies. Every side effect injected (`run`, `spawnSkill`, `fetch`, `now`, `notifier`, `launch`).
- No code comments unless Colt approves. No single-letter variable names, callback params included.
- Nothing posts to GitHub, re-requests review or writes Jira except from Colt's click.
- Never touch `PY-1..3`, `Logan`, `Logan2`, `Logan3`. Work runs in `~/Work/.auto/tickets/<KEY>`.
- The unattended review run is told never to post, push or edit code; it gets `BUILD_ALLOWED_TOOLS` (prompt-level enforcement, Colt's choice).
- Every Slack message about a PR's review is a reply in the ticket's thread.
- Commits: stop before each commit step so Colt reviews; no `Co-Authored-By` trailer; never stage `package.json` or lockfiles.
- Skill files live in `~/Work/claude_code_tools/ColtW/skills/`. Show Colt the skill diff before committing there; never commit his `critical-review` edit or untracked skill folders.

## Review Focus

1. **A review arrives while the PR's round is still waiting on Colt.** The PR is held, and the new comments become the next round after it settles. Never a second set of cards for the same round. Test in Task 3.
2. **The PR's branch moved on GitHub since the checkout last saw it** (Colt pushed from PY-1, or branch sync merged master). The resolver fast-forwards, and if it can't, it fails with a Retry rather than working on stale code or resetting. Test in Task 5.
3. **A restart mid-run or mid-fix.** `queued`/`resolving`/`replying` → `failed` with Retry; an answered-but-unfinished fix is re-offered. Test in Task 9.
4. **One reply fails to post** (deleted comment, 404). The others still post, and Post again retries only the failures. Test in Task 7.
5. **Ready to Test on the last code subtask when Jira says the parent's transition isn't available.** The subtask moves, the reply says the parent didn't, and nothing is retried silently. Test in Task 8.

---

## File Structure

| File | Responsibility |
|---|---|
| `collect/github.js` | adds `lastReviewAt` and `reviewers` to each normalized PR |
| `store/migrations/007-review-prs.js`, `store/review-prs.js` | `review_prs` table and its store area |
| `jobs/review/watch.js` | which PRs are due, held, skipped |
| `jobs/review/cards.js` | round header, comment card, replies message text |
| `jobs/review/resolve.js` | checkout prep, unattended run, posting a round, run queue |
| `jobs/review/actions.js` | click handling: fix, skip, reply, open session, retry, post replies, re-request, not now |
| `jobs/review/ready.js` | Ready to Test offer and transitions |
| `jobs/review/index.js` | `runReviewWatch`, `registerReviewButtons`, `recoverReviews` |
| `jobs/index.js`, `server.js`, `jobs/scheduler.js` | schedule and wiring |
| `~/Work/claude_code_tools/ColtW/skills/resolve-code-review/SKILL.md` | `--unattended` and `--unattended --replies` |

---

### Task 1: Review activity on the board

**Files:**
- Modify: `collect/github.js` (`normalizePr`, ~line 131)
- Test: `test/collect-github.test.js`

**Interfaces:**
- Produces on each normalized PR: `lastReviewAt: string | null` (newest `submittedAt` of any review, **any state including APPROVED**, by a human teammate other than Colt, using `hasHumanReviewFeedback`'s association set); `reviewers: [{ login, state, at }]`, each human non-Colt reviewer's latest review.

- [ ] **Step 1: Write the failing tests:**
  - `normalizePr` with reviews `[{state:'COMMENTED', submittedAt:'2026-12-20T10:00:00Z', author:{login:'pb'}, authorAssociation:'MEMBER'}, {state:'APPROVED', submittedAt:'2026-12-21T09:00:00Z', author:{login:'pb'}, authorAssociation:'MEMBER'}, {state:'COMMENTED', submittedAt:'2026-12-21T11:00:00Z', author:{login:'me'}, authorAssociation:'MEMBER'}, {state:'COMMENTED', submittedAt:'2026-12-21T12:00:00Z', author:{login:'cursor'}, authorAssociation:'NONE'}]`, `myLogin: 'me'` → `lastReviewAt === '2026-12-21T09:00:00.000Z'`, `reviewers` deep-equals `[{ login: 'pb', state: 'APPROVED', at: '2026-12-21T09:00:00.000Z' }]`.
  - No reviews → `lastReviewAt === null`, `reviewers` `[]`.
- [ ] **Step 2: Run** `node --test test/collect-github.test.js`. Expected: FAIL on the new assertions.
- [ ] **Step 3: Implement** in `normalizePr` (reviews arrive unordered: take the max time, as `latestChangesRequestedAt` does).
- [ ] **Step 4: Run** `npm test`. Expected: all pass.
- [ ] **Step 5: Stop for Colt's review, then commit** `feat(review): latest human review time and reviewer states on each PR`.

### Task 2: `review_prs` store

**Files:**
- Create: `store/migrations/007-review-prs.js`, `store/review-prs.js`, `test/store-review-prs.test.js`
- Modify: `store/db.js` (register migration and area)

**Interfaces:**
- Table `review_prs`: `repo TEXT, pr_number INTEGER, ticket_key TEXT NOT NULL, issue_key TEXT NOT NULL, branch TEXT NOT NULL, checkout TEXT, docs_dir TEXT, session_id TEXT, phase TEXT NOT NULL, round INTEGER NOT NULL DEFAULT 0, activity_at TEXT, last_handled_at TEXT, comments TEXT, outcomes TEXT, ready_offered TEXT, slack_channel TEXT, slack_ts TEXT, error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (repo, pr_number)`. `comments`, `outcomes` JSON.
- Produces: `store.upsertReviewPr({ repo, prNumber, ticketKey, issueKey, branch, phase, activityAt })` (insert, or update those fields on an existing row, keeping the rest); `store.reviewPr(repo, prNumber)` (JSON parsed); `store.updateReviewPr(repo, prNumber, fields)` (camelCase keys: `checkout, docsDir, sessionId, phase, round, activityAt, lastHandledAt, comments, outcomes, readyOffered, slackChannel, slackTs, error`; unknown key throws); `store.reviewPrsInPhases(phases)`; `store.reviewPrsForTicket(ticketKey)`; `store.reviewThread(ticketKey) -> { channel, ts } | null` (job 3's `tickets.slack_ts` first, else any `review_prs` row of that ticket with `slack_ts`).

- [ ] **Step 1: Write the failing tests:** upsert then read back; second upsert keeps `session_id` and `round`; `updateReviewPr` round-trips `comments` and `outcomes` JSON; unknown field throws `unknown review field: nope`; `reviewThread` prefers a job 3 ticket's thread, falls back to a review row's, returns `null` with neither; `reviewPrsInPhases(['resolving'])` filters.
- [ ] **Step 2: Run** `node --test test/store-review-prs.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement**, following `store/tickets.js` (column map + `assignments`) and the migration shape of `006`.
- [ ] **Step 4: Run** `npm test`. Expected: all pass, including `test/store.test.js`'s migration checks.
- [ ] **Step 5: Stop for review, then commit** `feat(review): review_prs table`.

### Task 3: Which PRs are due

**Files:**
- Create: `jobs/review/watch.js`, `test/review-watch.test.js`

**Interfaces:**
- Consumes: board items (`item.key`, `item.jira.statusCategory`, `item.branches[]` with `myPrOfBranch(branch)` from `actions/slot.js`), Task 1's `lastReviewAt`, Task 2's store.
- Produces: `HELD_PHASES = ['queued', 'resolving', 'deciding', 'replying', 'failed']`; `async findDue(board, { store, busyBranches, latestIssueCommentAt }) -> { due: [{ repo, prNumber, ticketKey, issueKey, branch, activityAt }], skipped: [{ repo, prNumber, reason }] }` where `latestIssueCommentAt(repo, prNumber) -> Promise<string | null>` is the newest general PR comment by a human other than Colt (injected; real one in Task 9 is one `gh api repos/{repo}/issues/{n}/comments` call).

Rules, in order: no ticket key at the start of the branch (`/^[A-Z][A-Z0-9]*-\d+/`) → skipped `no ticket key`; ticket Done → skipped `ticket done`; branch in `busyBranches` (`${repo}#${branch}`) → skipped `build running`; row phase in `HELD_PHASES` → skipped `round open` (or `failed, waiting for Retry`); otherwise `activityAt = max(lastReviewAt, latestIssueCommentAt)` and due when `activityAt > (row?.last_handled_at ?? '')`. `latestIssueCommentAt` is called only for PRs that reach the last rule. `ticketKey` is `item.key`; `issueKey` is the branch's key.

- [ ] **Step 1: Write the failing tests** (one each): new review → due with `activityAt`; already handled at that time → not due; lone issue comment newer than handled → due; PR in `deciding` with a newer review → skipped `round open`, `latestIssueCommentAt` not called; branch `fix-typo` → skipped `no ticket key`; Done ticket and busy branch skipped; subtask branch `PY-12-x` under item `PY-10` → `ticketKey 'PY-10'`, `issueKey 'PY-12'`.
- [ ] **Step 2: Run** `node --test test/review-watch.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement `findDue`.**
- [ ] **Step 4: Run** `npm test`. Expected: all pass.
- [ ] **Step 5: Stop for review, then commit** `feat(review): find PRs with new review activity`.

### Task 4: Skill `--unattended` mode

**Files:**
- Modify: `~/Work/claude_code_tools/ColtW/skills/resolve-code-review/SKILL.md` (Quick Start + a new `## Unattended Mode` section before `## Guidelines`)

Content (follow ticket-planner's Unattended Mode section for tone and tool rules):
- `--unattended --pr <N> [--docs <dir>]`: run from the PR's branch in a work-dash checkout. Phase 1 without asking (create the docs folder when missing; use `--docs` when given). Phase 2 as written, except new comments are **always** a new round; never resume an older round's unchecked items. Phase 3: read the code and write each new item's proposal into its `Notes:` (Issue / Proposal / Precedent / Recommend); no code edits, no box ticks. Skip Phases 4–6.
- `--unattended --replies` (resumed session): the prompt lists each comment's outcome. Fill `Notes:`, tick boxes, update Progress, write `## Proposed Replies` per Phase 5's rules.
- Never post, push, commit, re-request or write Jira. Run each `git`/`gh` command on its own.
- Result lines exactly as the spec's "The skill's unattended mode" section: `WD_RESULT {"ok":true,"docsDir":"…","round":N,"comments":[{"n","id","kind":"inline|review|issue","category":"issue|question|suggestion|nit","reviewer","file","line","body","issue","proposal","precedent","recommend":"fix|skip|answer"}],"filtered":{"outdated":N,"replied":N,"bots":N}}` and `WD_RESULT {"ok":true,"replies":[{"n","id","kind","body"}]}`; failure `{"ok":false,"error":"…"}`. Zero new comments is `ok:true` with `comments: []`.

- [ ] **Step 1: Write the section.**
- [ ] **Step 2: Check** `grep -n "Unattended" SKILL.md` shows the Quick Start lines and the section; the result-line JSON parses (`node -e 'JSON.parse(...)'` on each example).
- [ ] **Step 3: Show Colt the diff (`git -C ~/Work/claude_code_tools diff`), then commit in that repo only when told** `resolve-code-review: unattended mode for work-dash`.

### Task 5: Resolve a PR and post its round

**Files:**
- Create: `jobs/review/cards.js`, `jobs/review/resolve.js`, `test/review-cards.test.js`, `test/review-resolve.test.js`

**Interfaces:**
- Consumes: Task 2 store, `ensureTicketCheckout` (`jobs/plan/checkout.js`), `withCheckoutLock` (`jobs/checkout.js`), `spawnSkill`, `BUILD_ALLOWED_TOOLS` (`jobs/claude.js`), `threadReply`, `findingButtons` (`jobs/shared/thread.js`).
- Produces:
  - `cards.js`: `roundHeader({ round, prNumber, comments, filtered }) -> string` (e.g. `Round 2 · #8392 · 3 comments from pbernius-py (1 issue, 1 question, 1 nit) · 2 skipped (outdated/already replied)`); `commentCard(comment) -> string` (`*#2 · Question · pbernius-py* · \`file.js:40\``, the body quoted with `>` per line, clipped to 2900 chars, then `*Proposal:*` and `*Precedent:*`); `commentButtons(comment) -> { options, buttons }` (`findingButtons(n)` unless `category === 'question'`, then Reply / Skip / Open session with options `reply:N`, `skip:N`, `open-session`).
  - `resolve.js`: `createResolver({ config, store, notifier }, io) -> { enqueue(due), retry(repo, prNumber), idle() }` with `io = { run, spawnSkill, now }`; at most `config.automations.review?.maxRuns ?? 2` runs at once, one per PR.
- A run: `upsertReviewPr({... phase: 'queued'})`; then `resolving`. Checkout = the job 3 ticket's `checkout` if `store.ticket(ticketKey)` has one, else `ensureTicketCheckout({ key: ticketKey, repo }, config, { run })`. Inside `withCheckoutLock(checkout)`: `git fetch origin <branch>`, `git switch <branch>` (creating it from `origin/<branch>` when missing), `git merge --ff-only origin/<branch>`; any failure → failed. Spawn `/resolve-code-review --unattended --pr <N>` plus ` --docs <dir>` when known (job 3 ticket's `docs_dir` or the row's), `allowedTools: BUILD_ALLOWED_TOOLS`, log `logs/review/<repo-name>-<N>-round<R>.jsonl`, timeout `config.automations.review?.timeoutMinutes ?? 30`.
- On `ok:true`: store `sessionId`, `docsDir`, `round`, `comments`, `outcomes: {}`, `phase: 'deciding'`. Post (thread from `store.reviewThread(ticketKey)`; when null, post a top-level `*<KEY>* · <title> — review from <reviewers> on #<N>` and store its ts on the row) the round header, then one card per comment with a decision (`subject: 'review-comment'`, `ticketKey`, `question: JSON.stringify({ repo, prNumber, round, ...comment })`). Zero comments → `phase: 'waiting-review'`, `lastHandledAt: activityAt`, no cards.
- On failure (`ok:false`, no result, timeout, thrown): `phase: 'failed'`, `error`, one reply `Review on #<N> couldn't be worked through: <error>` with Retry (`retry`) / Open session, subject `review-failed`.

- [ ] **Step 1: Write the failing tests** for `cards.js` (header counts and wording; a question gets Reply; a 5000-char body is clipped; file and line shown) and `resolve.js` with fake `run`/`spawnSkill`/notifier: happy path posts header + 2 cards with the right options and stores the round; a job 3 ticket uses its checkout and thread, no new checkout; a hand-made PR creates the checkout and a top-level message; `merge --ff-only` failing → `failed` + Retry, skill never spawned; no `WD_RESULT` → `failed` + Retry; zero comments → `waiting-review` and `last_handled_at` set; a second `enqueue` of the same PR while running is ignored; with `maxRuns: 1` the second PR waits until the first finishes.
- [ ] **Step 2: Run** `node --test test/review-cards.test.js test/review-resolve.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test`. Expected: all pass.
- [ ] **Step 5: Stop for review, then commit** `feat(review): run the resolver and post one card per comment`.

### Task 6: Card clicks

**Files:**
- Create: `jobs/review/actions.js`, `test/review-actions.test.js`

**Interfaces:**
- Consumes: `closeThreadReply` (`jobs/shared/thread.js`), `fixPrompt`, `runFix` (`jobs/shared/fix.js`), `launchScript`, `q` (`actions/open.js`), Task 5's resolver (`retry`).
- Produces: `REVIEW_SUBJECTS = ['review-comment', 'review-failed', 'review-replies', 'review-rerequest', 'ready-to-test']`; `createReviewActions(deps, io) -> { handle(action), settleIfDone(repo, prNumber) }`, `deps = { config, store, notifier, resolver, replies }` (`replies` from Task 7), `io = { run, spawnSkill, launch, now, fetch }`.

Behaviour of `handle(action)`: reads the decision by id (missing → `Already handled.`); `open-session` is repeatable and keeps buttons (launch `claude --resume <session>` in the row's checkout, as `jobs/plan/actions.js` `openSession` does); otherwise `answerDecision`, `closeThreadReply(action, decision, deps)`, then:
- `skip:N` / `reply:N` → `outcomes[N] = { kind: 'skipped' }` / `{ kind: 'answer' }`, then `settleIfDone`.
- `fix:N` → per-PR serial queue: inside `withCheckoutLock`, `runFix({ checkout, branch, prompt: fixPrompt({ what: \`review comment #${N}\`, branch, file, details: \`${comment.body} Proposal: ${comment.proposal} Precedent: ${comment.precedent}\` }), resume: sessionId }, { git, spawn })`. ok → `outcomes[N] = { kind: 'fixed', commit }`, reply `#N fixed and pushed to <branch>.`, `markDecisionDone`. Failure → reply `#N fix didn't finish: <error>` with the card's buttons again (new `review-comment` decision, same question), `markDecisionDone` on the old one. Then `settleIfDone`.
- `retry` → `resolver.retry(repo, prNumber)`.
- `settleIfDone`: when every comment of the round has an outcome and no fix is queued or running for the PR → `replies.draft(repo, prNumber)` (Task 7).

- [ ] **Step 1: Write the failing tests:** skip records the outcome and closes the card; reply on a question records `answer`; fix success records the commit, posts the reply, marks done; fix failure re-posts the card with Fix / Skip / Open session; open session keeps buttons and launches with the session id; a second click on the same card → `Already handled.`; the last outcome triggers `replies.draft` exactly once, and not while a fix is still running.
- [ ] **Step 2: Run** `node --test test/review-actions.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test`. Expected: all pass.
- [ ] **Step 5: Stop for review, then commit** `feat(review): fix, skip, reply and open session on comment cards`.

### Task 7: Replies, posting and re-request

**Files:**
- Create: `jobs/review/replies.js`, `test/review-replies.test.js`
- Modify: `jobs/review/cards.js` (`repliesMessage({ replies, pulledNote })`; `pulledNote` true adds `Fixes were pushed from work-dash's copy; pull <branch> in your checkout before working on it.`, set when the PR isn't a job 3 ticket's and any outcome is `fixed`), `jobs/review/actions.js` (route `post-replies`, `post-again`, `redraft`, `rerequest`, `not-now`; `not-now` on `review-rerequest` → `settle`, on `ready-to-test` → nothing)

**Interfaces:**
- Produces: `createReplies(deps, io) -> { draft(repo, prNumber), post(repo, prNumber, { only }), offerRerequest(repo, prNumber), rerequest(repo, prNumber), settle(repo, prNumber) }`; `parseProposedReplies(markdown) -> [{ n, id, skip, body }]` reading `### Reply to #<N> — <id>` blocks under `## Proposed Replies` (a heading containing `*(skip` → `skip: true`).
- `draft`: `phase: 'replying'`; spawn resumed session with `/resolve-code-review --unattended --replies` and the outcomes (`#1 fixed in abc123`, `#2 skipped`, `#3 answer as proposed`); on ok post `repliesMessage(replies)` with Post replies (`post-replies`) / Open session, subject `review-replies`; failure → reply with Retry drafting (`redraft`) / Open session.
- `post`: re-read `<docs_dir>/code-review.md` (or `code-review-pr<N>.md` when that's the file the run named), post each non-skipped reply via `run`: inline → `gh api repos/<repo>/pulls/<N>/comments/<id>/replies -X POST -f body=<body>`; review/issue → `gh pr comment <N> --repo <repo> --body <body>` (kind from the stored comment with that `n`). Report `Posted 3 replies.`; failures listed with Post again (`post-again`, which posts only those `n`). Once nothing failed → `offerRerequest`.
- `offerRerequest`: `gh pr view <N> --repo <repo> --json latestReviews`; reviewers whose latest state is `CHANGES_REQUESTED` or `COMMENTED` → reply listing them with Re-request review (`rerequest`) / Not now (`not-now`), subject `review-rerequest`; none → `settle`.
- `rerequest`: `gh api repos/<repo>/pulls/<N>/requested_reviewers -X POST --input -` with `{"reviewers":[…]}` on stdin, then `settle`.
- `settle`: `phase: 'waiting-review'`, `lastHandledAt: activityAt`; then Task 8's `ready.offerIfReady(repo, prNumber)`.

- [ ] **Step 1: Write the failing tests:** `parseProposedReplies` on a sample with one skip; draft posts the message with both buttons; post uses the inline endpoint for an inline comment and `gh pr comment` for an issue comment; an edited reply in the file wins over the drafted one; one 404 → `Posted 1 reply. Failed: #2 (…)` with Post again, and Post again posts only #2; re-request lists only CHANGES_REQUESTED/COMMENTED reviewers and sends exactly them; no such reviewers → settles straight away; settle sets `waiting-review` and `last_handled_at = activity_at`.
- [ ] **Step 2: Run** `node --test test/review-replies.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test`. Expected: all pass.
- [ ] **Step 5: Stop for review, then commit** `feat(review): draft, post and re-request from Slack`.

### Task 8: Move to Ready to Test

**Files:**
- Create: `jobs/review/ready.js`, `test/review-ready.test.js`
- Modify: `jobs/review/actions.js` (route `ready-to-test`)

**Interfaces:**
- Consumes: `transitionTo(config, key, names, { fetch })` (`jobs/plan/jira-write.js`); board PR fields `reviewDecision`, `openThreads`.
- Produces: `createReady(deps, io) -> { offerIfReady(repo, prNumber, pr), move(repo, prNumber) }`; `readIssue(config, key, { fetch }) -> { status, parentKey, subtasks: [{ key, status }] }` (`GET /rest/api/3/issue/<key>?fields=status,parent,subtasks`); `LATER_STATUSES = ['ready to test', 'in testing', 'done']` (case-insensitive).
- `offerIfReady(..., pr)`: when `pr.reviewDecision === 'APPROVED'`, `pr.openThreads === 0`, and `row.ready_offered !== pr.headSha`: decide the label, then post with Move to Ready to Test (`ready-to-test`) / Not now (`not-now`), subject `ready-to-test`; set `readyOffered: pr.headSha`. Label: issue is the parent (`issueKey === ticketKey`) → `Move <KEY> to Ready to Test`; a subtask → read the parent; if every **code** subtask other than this one (a subtask key found in `review_prs.issue_key` or `ticket_prs.subtask_key` for this parent) is in a later status → `Move <SUB> to Ready to Test (and <PARENT>: last one)`, else `Move <SUB> to Ready to Test`.
- `move`: transition the issue; on a subtask, re-read the parent (state may have changed since the offer) and transition the parent too when the rule still holds. Reply with what moved; a transition not available → `<KEY> couldn't move: Ready To Test isn't available (available: …)` and stop.
- Called from `settle` (Task 7) and from the watch run (Task 9) for every `waiting-review` row whose board PR is approved.

- [ ] **Step 1: Write the failing tests:** not approved or an open thread → no offer; a parent-key PR → plain label, move transitions the parent only; a subtask that isn't last → subtask only; the last code subtask (a non-code subtask still To Do) → label says `(and PY-10: last one)`, move transitions both; same head SHA → not offered twice, new head SHA → offered again; parent transition unavailable → subtask moved, reply names what's available.
- [ ] **Step 2: Run** `node --test test/review-ready.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test`. Expected: all pass.
- [ ] **Step 5: Stop for review, then commit** `feat(review): move to Ready to Test, parent last`.

### Task 9: Wire it up

**Files:**
- Create: `jobs/review/index.js`, `test/review-index.test.js`
- Modify: `jobs/index.js` (`SCHEDULES['review-watch'] = { everyMinutes: 15, days: [1, 2, 3, 4, 5] }`, runner), `server.js` (register review buttons, recovery), `README.md` (one paragraph on job 2 under the automations section), `config.example.json` (`automations.review: { maxRuns: 2, timeoutMinutes: 30 }`)

**Interfaces:**
- Produces: `runReviewWatch({ config, store, getBoard, resolver, ready, busyBranches, trigger }, { run }) -> Promise<void>` (a `review-resolver` run row with summary `{ due, skipped }`; enqueues due PRs; calls `ready.offerIfReady` for `waiting-review` rows); `registerReviewButtons(router, deps)` registers `REVIEW_SUBJECTS`; `recoverReviews({ store, notifier }) -> Promise<number>` (`queued`/`resolving`/`replying` rows → `failed` with Retry; answered `review-comment` `fix:N` decisions with no `done_at` → re-offered card, old one marked done).

- [ ] **Step 1: Write the failing tests:** the watch run records a `review-resolver` run and enqueues only due PRs; `registerReviewButtons` routes a `review-comment` click to the review handler and a `finding` click still to plan; recovery fails a `resolving` row with Retry and re-offers a dropped fix; `createJobs` lists `review-watch` with its schedule.
- [ ] **Step 2: Run** `node --test test/review-index.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement**; real `latestIssueCommentAt` uses `gh api repos/<repo>/issues/<N>/comments --paginate` filtered to non-Colt humans; `recoverInterrupted` gets `recoverTickets + recoverReviews`.
- [ ] **Step 4: Run** `npm test`. Expected: all pass.
- [ ] **Step 5: Stop for review, then commit** `feat(review): schedule review-watch and route its buttons`.

### After the last task

- Full suite green; final whole-branch review.
- With Colt's go-ahead: push, restart when nothing is building or fixing, and watch the first real review round in Slack.
