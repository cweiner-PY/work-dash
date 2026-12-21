# Code-review resolver (Job 2) — Design

**Date:** 2026-12-21
**Status:** Design, pending Colt's approval
**Location:** `/Users/cweiner/Work/work-dash`
**Builds on:** `docs/specs/2026-12-17-automations-design.md`, `docs/specs/2026-12-17-plan-and-approve-design.md`, `docs/specs/2026-12-21-shared-decisions-design.md`

## Intent

When someone reviews one of Colt's PRs, work-dash notices, works through the comments the way `/resolve-code-review` does, and lets Colt handle the whole round from Slack: decide each comment, approve the replies, re-request review, and move the ticket on when it's approved. Today that's a terminal session per review round.

## Goals

1. Notice new review activity on every open PR of Colt's, drafts included, **approvals included**: an approval can still carry comments.
2. Run `resolve-code-review` headless to fetch, categorize and write `code-review.md`, and propose a fix or answer for each comment.
3. One Slack card per comment. Colt decides each one. Nothing changes in code until he clicks Fix.
4. Draft replies once every card is settled; post them only on a click.
5. Re-request review on a click.
6. When a subtask's PR is approved and no comment is open, offer **Move to Ready to Test** for that subtask; move the parent too once all its code subtasks are there.

## Non-goals

- Fixing anything without a click (option B, "clear fixes already done", may come later; the design should not block it).
- Merging PRs.
- Branch sync's work: carrying a fix up a stack is left to branch sync's next run.
- Reviewing other people's PRs.

## Anti-goals

- Posting a reply, re-requesting review or writing to Jira without Colt's click.
- Touching `PY-1..3`, `Logan`, `Logan2`, `Logan3`.
- Answering a comment Colt already replied to, or one from a bot (unless substantive, as the skill already rules).
- A second review round silently merged into the first: each round is its own set of cards.
- Silence that looks like success: a failed run says so in the thread with a Retry button.

## Decisions made with Colt

| Topic | Decision |
|---|---|
| Autonomy | Proposals only (A). Nothing changes until Fix is clicked. May move to B later. |
| Approvals | An approval with comments still gets the full pass. |
| Scope | **All** of Colt's open PRs, not only job 3's. |
| Ready to Test | A button per subtask, offered when that subtask's PR is approved and nothing is open; the click moves the subtask. When every code subtask of the parent is then in Ready to Test (or later), the same click also moves the parent. A ticket with no subtasks moves itself. The click is the approval for the Jira write. |
| Review-run posting | Prompt-level only: the unattended run is told never to post, and gets `gh api` like build runs. Revisit if a run ever posts. |
| Approach | An `--unattended` mode for `resolve-code-review` (below). |
| Shared pieces | Use `jobs/shared/` (router, thread helpers, fix runner), landed in `9c8dc78`. |

## Approaches considered

1. **`--unattended` mode for the skill (chosen).** The skill keeps all review logic (fetch, filter, categorize, `code-review.md`); work-dash posts cards and does the deterministic side effects (`gh` replies, re-request, Jira) itself after clicks. Interactive and Slack runs behave the same.
2. **work-dash fetches and filters comments itself, one Claude run per comment.** Duplicates the skill's filtering and categorizing, drifts from it, costs more, and loses the cross-comment picture.
3. **A notification with only Open session.** Almost nothing to build, but gives up handling reviews from Slack.

## How it works

### Watching

- A `review-watch` job every 15 minutes on weekdays, beside `plan-watch`, reading the board (which already carries each PR's `reviews`, `reviewDecision` and open thread count, `collect/github.js`).
- A PR is **due** when it has review activity from someone other than Colt newer than what work-dash last handled for it (latest review `submittedAt`, or a newer inline/issue comment — the builder may need one extra `gh` call per candidate PR to see comment times; reviews alone miss a lone inline reply).
- Skip a PR whose branch a job 3 build or fix is running on (`builds.busyBranches()`), and a PR whose ticket is Done. Pick it up on the next run.
- One resolve run per PR at a time; runs across PRs may overlap up to a small limit (default 2, config `automations.review.maxRuns`).
- **A PR mid-round is held** (*my call*): while a round's cards, replies or re-request are still waiting on Colt, new review activity on that PR waits. Once the round settles (replies posted, or Not now), the next watch run picks the new comments up as the next round.
- **PRs whose branch has no ticket key are skipped** (*my call*) and listed in the run's summary.

### Where it runs

- Job 3 tickets: their existing checkout (`tickets.checkout`).
- Any other PR: a ticket checkout made the same way, `~/Work/.auto/tickets/<KEY>`, via `ensureTicketCheckout`, created on the first review. Fixes are pushed from there, so Colt's local branch in `PY-1..3` may need a pull; the replies message says so when a fix was pushed for a hand-made PR.
- Uses `withCheckoutLock` so a resolve run, a fix and a job 3 step never share a checkout at once.

### The thread

- If the ticket has a job 3 thread (`tickets.slack_ts`), the review goes there.
- Otherwise the first review on that ticket posts a new top-level message (`*PY-1234* · <title> — review from <reviewer> on #8392`), which becomes the ticket's review thread for later rounds.
- Each round starts with one reply: `Round 2 · #8392 · 3 comments from pbernius-py (1 issue, 1 question, 1 nit) · 2 skipped (outdated/already replied)`.

### The skill's unattended mode

`/resolve-code-review --unattended --pr <number> --docs <docsDir>` (in `~/Work/claude_code_tools/ColtW/skills/resolve-code-review/`):

- Phases 1–2 as today: identify the PR, find or create the docs folder (unattended: create without asking), fetch, filter, categorize, write `code-review.md` (new round when the file exists).
- Phase 3 without waiting: for each new comment, read the code and fill its `Notes:` with the proposal; don't change code, don't check boxes.
- Last line: `WD_RESULT {"ok":true,"round":N,"comments":[{"n","id","kind":"inline|review|issue","category","reviewer","file","line","body","issue","proposal","precedent","recommend":"fix|skip|answer"}],"filtered":{"outdated":N,"replied":N,"bots":N}}`, or `{"ok":false,"error":"…"}`.
- Unattended runs always add new comments as a new round and never resume an older round's unchecked items (*my call*): work-dash owns the round's lifecycle.
- A second entry point, `--unattended --replies`, resumed in the same session: given each comment's outcome (fixed with commit, skipped with Colt's reason if any, answered), fills each item's `Notes:`, ticks its box, updates Progress, writes `## Proposed Replies` in the file and returns `WD_RESULT {"ok":true,"replies":[{"n","id","kind","body"}]}`. Replies follow the skill's rules (1–3 sentences, no SHAs).
- Allowed tools: the build set (which includes `gh api`). The prompt forbids posting, pushing and editing code; enforcement is prompt-level by Colt's choice.

### Comment cards

- One reply per comment, using `threadReply`: `*#2 · Question · pbernius-py* · \`file.js:40\`` then the comment quoted verbatim (clipped to Slack's limit), then **Proposal** and **Precedent**.
- Issues, suggestions, nits: `findingButtons(n)` → Fix / Skip / Open session.
- Questions: Reply / Skip / Open session. Reply means "answer as proposed, no code change".
- Decision subject `review-comment`; the question JSON holds the comment record plus repo and PR number.
- Fix uses `jobs/shared/fix.js`: `fixPrompt({ what: 'review comment #N', branch, file, details: issue + proposal + precedent })`, resuming the resolve session. On failure the card is re-offered, as job 3 does.
- Open session launches `claude --resume <session>` in the checkout, as job 3 does.

### Replies, re-request, Ready to Test

- When every card of the round is settled (fixed, skipped, or reply chosen) and no fix is running, run `--replies`, then post one message listing each draft, with **Post replies** / **Open session**. Subject `review-replies`.
- Post replies: work-dash posts each with `gh api` (inline → `pulls/{n}/comments/{id}/replies`; review/issue → `gh pr comment`), re-reading `code-review.md`'s `## Proposed Replies` first so edits made in Open session win. Reports what posted and what failed; failures get a Post again button for only those.
- Then **Re-request review** / **Not now**, listing reviewers whose latest state is CHANGES_REQUESTED or COMMENTED (the skill's rule). Subject `review-rerequest`.
- **Move to Ready to Test** (subject `ready-to-test`) is offered after a round settles or on a watch run, per PR, when that PR has `reviewDecision === 'APPROVED'` and no open thread.
  - **Which issue:** the PR's subtask (job 3: `ticket_prs.subtask_key`; hand-made PRs: the key the branch starts with, which is the subtask's key when job 3's `branchName` or Colt named it that way). A PR whose branch key is the parent itself, with no subtask, moves the parent.
  - **The parent:** after moving a subtask, read the parent's subtasks from Jira. If every *code* subtask (one with a PR of Colt's, open or merged) is in Ready To Test or a later status, move the parent in the same click. Subtasks without a PR (design QA and the like) don't count. The button says so up front: `Move PY-1235 to Ready to Test (and PY-1234: last one)`.
  - Uses `transitionTo(config, key, ['Ready To Test'])` (matching is case-insensitive). Logan is assumed to use the same status name; if the transition isn't available, the reply says so and nothing else moves.
  - Offered once per PR until clicked or the PR's state changes.

### Store

- New table `review_prs` (migration 007): `repo`, `pr_number`, `ticket_key`, `branch`, `checkout`, `session_id`, `last_handled_at`, `round`, `phase` (`queued`, `resolving`, `deciding`, `replying`, `waiting-review`, `failed`), `slack_channel`, `slack_ts`, `error`, timestamps. Primary key (`repo`, `pr_number`).
- Decisions keyed by `ticket_key` as today; PR identity in the question JSON.
- The `review-resolver` automation name the store already allows is used for runs.
- Router: the resolver registers `review-comment`, `review-replies`, `review-rerequest`, `ready-to-test`, `review-failed`.

### Restarts and failures

- A run cut off by a restart: phase `failed`, one thread reply with **Retry**.
- A fix cut off by a restart: re-offered, as job 3's dropped fixes are.
- A run with no `WD_RESULT`, a timeout or a crash: one failure reply with Retry; not retried automatically every 15 minutes.

## Constraints

- Node 26 ESM, `node:test`, no new dependencies, side effects injected.
- No code comments unless Colt approves. No single-letter names.
- Only events from `config.slack.userId` are acted on (the listener already enforces it).
- Skill changes: show Colt the diff before committing in `claude_code_tools`; never commit his `critical-review` edit or untracked skill folders there.

## Left to the builder

- Exactly how "due" is computed from reviews and comment timestamps, provided a lone new inline comment counts and Colt's own comments don't.
- File layout inside `jobs/review/`.
- Card wording beyond the shapes above.
