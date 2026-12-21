# Shared Decision Pieces Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Pull job 3's Slack button routing, thread helpers and fix runner into `jobs/shared/` so job 2 and later jobs reuse them, with no change in job 3's behaviour.

**Architecture:** Three small modules in `jobs/shared/`. A router maps decision subjects to the job that owns them; the listener sends every click through it. Thread helpers and the fix runner move out of `jobs/plan/` and plan imports them back.

**Tech Stack:** Node 26 ESM, `node:sqlite`, `node:test`. No new dependencies.

**Spec:** `docs/specs/2026-12-21-shared-decisions-design.md`

## Global Constraints

- Behaviour-neutral: no new buttons, messages or schema.
- Side effects injected (`notifier`, `now`, `git`, `spawn`, `createListener`).
- No code comments unless Colt approves. No single-letter names, callback params included.
- Shared modules never mention tickets, PR positions, build phases or plan subjects.
- Commits: stop before each commit step so Colt reviews; never stage `package.json` or lockfiles.
- Work on a branch off `origin/main` in the current checkout, no worktree.

## Review Focus

1. **A click on a plan decision after the move** (brief, finding, ship, checkpoint, not-mine, plan-failed) still reaches plan's handler. A subject missed from plan's list would answer "not available". Test in Task 3 iterates every subject job 3 writes.
2. **A plan-brief click** must keep its buttons (the brief is redrawn, not closed). Covered by the existing "plan brief not redrawn" test in `test/plan-actions.test.js`, which must stay green.
3. **A fix run that throws on `git switch`** returns a failure, so job 3 still re-offers Fix / Skip. Test in Task 2.
4. **A dry run or missing app token** starts no listener. Existing guard tests move with `startButtonListener` in Task 3.

---

## File Structure

| File | Responsibility |
|---|---|
| `jobs/shared/thread.js` (new) | `section`, `actions`, `threadReply`, `findingButtons`, `closeThreadReply` |
| `jobs/shared/fix.js` (new) | `fixPrompt`, `runFix` |
| `jobs/shared/listener.js` (new) | `createActionRouter`, `startButtonListener` |
| `jobs/plan/brief.js` | imports `section`, `actions`, `threadReply` from shared; re-export of `threadReply` dropped |
| `jobs/plan/actions.js` | imports `closeThreadReply`; exports `PLAN_SUBJECTS` |
| `jobs/plan/build.js` | finding posts use `findingButtons`; `runFix` body uses shared `fixPrompt` + `runFix` |
| `jobs/plan/index.js`, `jobs/plan/plan.js` | import `threadReply` from shared; `startButtonListener` removed from plan |
| `server.js` | builds the router, registers plan, starts the listener |

---

### Task 1: Shared thread helpers

**Files:**
- Create: `jobs/shared/thread.js`, `test/shared-thread.test.js`
- Modify: `jobs/plan/brief.js`, `jobs/plan/actions.js`, `jobs/plan/build.js`, `jobs/plan/index.js`, `jobs/plan/plan.js`, `test/plan-brief.test.js`

**Interfaces:**
- Produces: `section(text)`, `actions(decisionId, list)`, `threadReply({ text, buttons = [], decisionId = null }) -> { text, blocks }`, `findingButtons(n) -> { options: string[], buttons: { label, option, primary? }[] }`, `closeThreadReply(action, decision, { notifier, now, keep = [] }) -> Promise<void>`.

- [ ] **Step 1: Write the failing tests** in `test/shared-thread.test.js`:
  - `threadReply` test moved from `test/plan-brief.test.js:114` (same assertions, new import).
  - `findingButtons(2)` deep-equals `{ options: ['fix:2', 'skip:2', 'open-session'], buttons: [{ label: 'Fix', option: 'fix:2', primary: true }, { label: 'Skip', option: 'skip:2' }, { label: 'Open session', option: 'open-session' }] }`.
  - `closeThreadReply` with a two-block message (section + actions for `decision:5:`), option `skip:1`, `now` = `2026-12-21T17:15:00Z`: `notifier.update` gets the section plus a context block `✓ Skip · <local time>`, and no actions block.
  - `closeThreadReply` with `keep: ['plan-brief']` and `decision.subject === 'plan-brief'`: `notifier.update` not called.
  - `closeThreadReply` when `notifier.update` throws: resolves, no throw.
- [ ] **Step 2: Run** `node --test test/shared-thread.test.js`. Expected: FAIL, module not found.
- [ ] **Step 3: Create `jobs/shared/thread.js`** by moving `section`, `button`, `actions`, `threadReply` from `brief.js` and `chosenLabel`, `closeThreadReply` from `actions.js`; replace the hard-coded `plan-brief` check with `keep.includes(decision.subject)`. Add `findingButtons`.
- [ ] **Step 4: Point plan at it.** `brief.js` imports `section`, `actions`, `threadReply` (drop its own copies and its `threadReply` export). `actions.js`, `build.js`, `index.js`, `plan.js` import `threadReply` from `../shared/thread.js`. `handleAction` calls `closeThreadReply(action, decision, { ...deps, keep: ['plan-brief'] })`. `build.js` finding posts (lines ~132 and ~239) use `findingButtons(n)`.
- [ ] **Step 5: Run** `npm test`. Expected: all pass (1148 + new).
- [ ] **Step 6: Stop for Colt's review, then commit** `refactor(shared): thread replies, finding buttons and closing clicked buttons`.

### Task 2: Shared fix runner

**Files:**
- Create: `jobs/shared/fix.js`, `test/shared-fix.test.js`
- Modify: `jobs/plan/build.js` (`runFix`, ~line 214)

**Interfaces:**
- Produces: `fixPrompt({ what, branch, file = '', details }) -> string`; `runFix({ checkout, branch, prompt, resume = null }, { git, spawn }) -> Promise<{ ok: true, commit } | { ok: false, error }>` where `git(dir, args)` throws on failure and `spawn(prompt, { resume })` resolves to the `spawnSkill` outcome (`{ result, error }`).

- [ ] **Step 1: Write the failing tests** in `test/shared-fix.test.js`:
  - `fixPrompt({ what: 'raised finding 3', branch: 'PY-1-x', file: 'a.js', details: 'Missing check.' })` starts with `Fix raised finding 3 on branch PY-1-x (a.js): Missing check.` and ends with `WD_RESULT {"ok":false,"error":"<one line>"} if you couldn't fix it.`
  - `runFix` calls `git(checkout, ['switch', branch])` before `spawn`, passes `resume`, and returns `{ ok: true, commit: 'abc' }` when the result is `{ ok: true, commit: 'abc' }`.
  - No result and no error → `{ ok: false, error: 'no result' }`; `{ error: 'timed out' }` → `{ ok: false, error: 'timed out' }`; result `{ ok: false, error: 'tests fail' }` → that error.
  - `git` throws `git switch failed: x` → `{ ok: false, error: 'git switch failed: x' }` and `spawn` not called.
- [ ] **Step 2: Run** `node --test test/shared-fix.test.js`. Expected: FAIL, module not found.
- [ ] **Step 3: Create `jobs/shared/fix.js`.** `fixPrompt` returns today's text from `build.js:226` with `what`, `branch`, `file`, `details` filled in.
- [ ] **Step 4: Use it in `build.js` `runFix`.** Keep its `active`/`fixing`/`markDecisionDone`/re-offer logic; replace the switch + prompt + skill call + result reading with `runFix({ checkout: ticket.checkout, branch: pr.branch, prompt: fixPrompt({ what: \`raised finding ${findingNumber}\`, ... }), resume: ticket.session_id }, { git, spawn: (prompt, extra) => skill(key, \`fix-${findingNumber}\`, ticket.checkout, prompt, extra) })`.
- [ ] **Step 5: Run** `npm test`. Expected: all pass; `test/plan-build.test.js` WD_RESULT and fix tests unchanged.
- [ ] **Step 6: Stop for Colt's review, then commit** `refactor(shared): fix runner with the WD_RESULT prompt`.

### Task 3: Router and one listener

**Files:**
- Create: `jobs/shared/listener.js`, `test/shared-listener.test.js`
- Modify: `jobs/plan/actions.js` (export `PLAN_SUBJECTS`), `jobs/plan/index.js` (remove `startButtonListener`), `server.js:17,130`, `test/plan-index.test.js` (move the three `startButtonListener` tests)

**Interfaces:**
- Consumes: `handleAction(action, deps)` from `jobs/plan/actions.js`.
- Produces: `createActionRouter({ store }) -> { register(subjects: string[], handle: (action) => Promise<object>), handle(action) -> Promise<object> }`; `startButtonListener({ config, router, dry }, { createListener }) -> { state(), stop() }`; `PLAN_SUBJECTS = ['plan-brief', 'plan-failed', 'not-mine', 'checkpoint', 'finding', 'ship']`.

- [ ] **Step 1: Write the failing tests** in `test/shared-listener.test.js` (in-memory store):
  - A decision with subject `review-comment` registered to a second handler reaches that handler, not plan's.
  - No owner for the subject → `{ ephemeral: 'That button isn’t available here.' }`.
  - Missing decision id → `{ ephemeral: 'Already handled.' }`.
  - For every subject in `PLAN_SUBJECTS`, a decision of that subject reaches the plan handler.
  - `register` of a subject already owned throws.
  - The three `startButtonListener` tests from `test/plan-index.test.js:145-188`, rewritten to pass a router and assert `onAction` calls `router.handle`.
- [ ] **Step 2: Run** `node --test test/shared-listener.test.js`. Expected: FAIL, module not found.
- [ ] **Step 3: Create `jobs/shared/listener.js`** and export `PLAN_SUBJECTS` from `actions.js`. Check with `grep -rn "subject: '" jobs/plan` that the list matches every subject plan writes.
- [ ] **Step 4: Wire it.** Remove `startButtonListener` and the `createSlackListener` import from `jobs/plan/index.js`. In `server.js`: create the router, `router.register(PLAN_SUBJECTS, (action) => handleAction(action, { config, store, notifier, wakePlans, builds: jobs.builds }))`, then `startButtonListener({ config, router, dry })`.
- [ ] **Step 5: Run** `npm test`. Expected: all pass.
- [ ] **Step 6: Stop for Colt's review, then commit** `refactor(shared): one button listener routes clicks by decision subject`.

### After the last task

- Full suite green; final whole-branch review.
- With Colt's go-ahead: push, restart (`launchctl kickstart -k gui/$(id -u)/com.work-dash.server`) only when no ticket is building or fixing, confirm the listener connects, and check a finding card's buttons on the next real finding.
