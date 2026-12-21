# Shared decision pieces — Design

**Date:** 2026-12-21
**Status:** Approved by Colt (short design)
**Location:** `/Users/cweiner/Work/work-dash`

## Intent

Job 3 (plan and approve) built a Slack pattern Colt wants to repeat: a thread reply with buttons (Fix / Skip / Open session), a headless fix run that reports a `WD_RESULT` line, and buttons that close after a click. Job 2 (code-review resolver) is next and needs the same pattern, and Colt expects more jobs after it. Today those pieces live inside job 3, wired to its tickets table and its build runner, so a second job has nowhere to plug in.

This change pulls the shared pieces out. It lands on its own before job 2, so job 3 runs on it for a while first.

## Goals

1. One button listener, started once by the server, that hands each click to the job that owns the decision.
2. Shared Slack thread helpers: thread replies with buttons, the finding card, and closing a reply's buttons after a click.
3. A shared fix runner: switch to a branch, run a fix prompt that ends in `WD_RESULT`, return a plain ok/failure result.
4. Job 3 uses all three with no change in behaviour.

## Non-goals

- Any new behaviour, button or message.
- A generic job framework, a plugin system, or a job registry beyond routing clicks.
- Schema changes. Decisions are routed by their existing `subject` column.
- Moving job 3's queues, per-ticket locks, finisher lock or "starts when the build pauses" logic. Those stay in `jobs/plan/build.js`.

## Anti-goals

- A job 3 regression: a click that used to work now says "not available", or a finding's buttons stop closing.
- Shared code that knows about tickets, PR positions or build phases.

## Constraints

- Node 26 ESM, `node:test`, no new dependencies. Side effects stay injected.
- No code comments unless Colt approves. No single-letter names.
- The full suite stays green (1148 tests before this change).

## Approaches

1. **Pull out shared pieces now, before job 2 (chosen).** Small, behaviour-neutral, proven by job 3's existing tests, then job 2 is the second user.
2. **Build job 2 by copying job 3's pieces, pull out later.** Faster to start, but two copies drift and the pull-out gets harder.
3. **A full job framework (lifecycle, phases, registry).** Guesses at a third job's needs; nothing asks for it yet.

Colt chose 1 and asked for it to land before job 2.

## Design

### Button routing

- `jobs/shared/listener.js` exports `createActionRouter()` and `startButtonListener()`.
- A job registers the decision subjects it owns with a handler: `router.register(['plan-brief', 'finding', ...], (action) => handleAction(action, deps))`.
- On a click the router reads the decision. Missing → "Already handled." Subject with no owner → "That button isn't available here." Otherwise it calls the owner's handler. The owner still does its own option checks and `answerDecision`.
- `startButtonListener` moves from `jobs/plan/index.js`, takes the router instead of plan's handler, and keeps its current guards (no app token, no user id, or dry → inert).
- `server.js` builds the router, registers plan's subjects, and starts the listener.
- Plan's subjects: `plan-brief`, `plan-failed`, `not-mine`, `checkpoint`, `finding`, `ship`.

### Thread helpers

`jobs/shared/thread.js`:
- `section`, `actions`, `threadReply({ text, buttons, decisionId })`: moved from `jobs/plan/brief.js`, same output.
- `findingButtons(n)` → `{ options: ['fix:N', 'skip:N', 'open-session'], buttons: [Fix (primary), Skip, Open session] }`.
- `closeThreadReply(action, decision, { notifier, now })`: moved from `jobs/plan/actions.js`. The `plan-brief` exclusion becomes a `keep` list the caller passes (`{ keep: ['plan-brief'] }`), so shared code names no plan subject.
- `findingText` stays in plan: its fields (PR position, "Why it's yours") are job 3's.

### Fix runner

`jobs/shared/fix.js`:
- `fixPrompt({ what, branch, file, details })` → the instruction text job 3 uses today, ending with the exact `WD_RESULT` line.
- `runFix({ checkout, branch, prompt, resume }, { git, spawn })` → switches the checkout to `branch`, calls `spawn(prompt, { resume })`, and returns `{ ok: true, commit }` or `{ ok: false, error }` (`error` is the run's error, or `'no result'`; a thrown error becomes its message).
- `spawn` is the caller's wrapper, so job 3 keeps its log paths, step timing and allowed tools.

## Proof

- The existing suite stays green with no assertions changed except import paths.
- New tests: the router sends a second job's subject to its own handler; unknown subject and missing decision give their messages; `findingButtons`; `closeThreadReply` honouring `keep`; `fixPrompt` ends with the `WD_RESULT` instruction; `runFix` maps success, missing result and a thrown git error.
- After merge: restart the server, see the listener connect, and check a finding card's buttons still work and close.

## Left to the builder

File-internal names beyond the exports above, and how `jobs/plan/build.js` adapts its `skill()` wrapper into `spawn`.
