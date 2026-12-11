# work-dash Team tab — Design

**Date:** 2026-12-06
**Status:** Approved design, pending implementation plan
**Location:** `/Users/cweiner/Work/work-dash`

## Purpose

Colt becomes Street Sharks pod lead on Tue 2026-12-08. The Team tab is where he
gathers evidence about the pod so he can make changes that actually move it:
where bugs come from, where tickets wait, how work and domain knowledge are
spread across people. It is separate from his own board so the two never mix.

He has no hypothesis yet about what to fix. The first version is therefore a
**baseline**: a broad set of numbers, recorded before he changes anything, so
later changes have a "before". The metrics Justin and Doug currently care about
are velocity and bug bounce-backs; those lead.

The tab also launches the pod-lead skills, so his recurring lead rituals start
from the same place.

## Users and use

- Colt, alone, on his machine. Not shared, not hosted.
- Used mainly to investigate and to prep rituals (standup, grooming, retro).
- Reporting upward (Justin, Doug) is MVP+ (see Non-goals).

## Goals

1. A Team tab in the existing work-dash page, alongside the current board.
2. Baseline metrics for Street Sharks over the last ~6 sprints (see Metrics).
3. A daily snapshot of point-in-time numbers, written to disk, so trends exist
   for things Jira's history cannot reconstruct.
4. A row of pod-lead skill buttons that open a Claude session running the skill.

## Non-goals

- No upward reporting in MVP: no "copy report", no published artifact. MVP+.
- No writes to Jira or GitHub from the tab. Skills that write (e.g.
  `ticket-lead-assigner`) do so inside their own Claude session, with their own
  approval gates.
- No Logan / Mongo connection. work-dash keeps talking only to Jira and `gh`.
- Not a live standup board. Current-state lists appear only where they serve a
  metric (e.g. aging CSM bugs).

## Anti-goals

- Counting against the pod anything that happened before work reached the pod.
- Numbers that read as per-person scorecards. Per-person views exist to show
  load and single-person domains, not to rank people.
- Slowing down the existing work board.

## Scope: what is "the pod's work"

- Project `PY`, `Assigned Team` = Street Sharks (`cf[10055]`).
- Roster comes from a new `team` block in `config.json` (members, with Jira
  accountId and GitHub login), plus a partial-exclude list. Marcus Withers is
  on it: his `Bug` and `CSM Reported Bug` tickets count everywhere (he is still
  in the bug rotation); his other tickets are Tide Pod work and are dropped
  from every metric. Colt will remove him from the list when he leaves the
  rotation, so the rule must live in config, not code.
- Tickets on Street Sharks assigned to someone outside the roster still count
  toward pod metrics; they only stay out of per-person views.
- A ticket's pod clock starts when its `Assigned Team` became Street Sharks
  (from the changelog), or at creation if it was created on the pod.

## Metrics

Per sprint, last ~6 closed sprints plus the active one, unless noted.

1. **Velocity.** Story points committed at sprint start vs. completed by sprint
   end, plus carryover (committed, not done). Sprints are shared across pods and
   Justin/Doug only see whole-board velocity, so this is the pod's own number,
   rebuilt from changelogs; it does not need to match any Jira report.
   Committed = in the sprint and on Street Sharks at sprint start. Completed =
   Done by sprint end. All issue types with story points count (automation
   gives bugs points). A ticket that leaves the pod mid-sprint drops out of
   both.
2. **Bounce-backs.** `Bug Sub-task`s created under a story, per sprint and per
   parent story (which stories keep coming back). The pod does not move tickets
   backward or reopen bugs; this is how a failed test shows up.
3. **Escaped vs. caught bugs.** Caught = `Bug Sub-task`. Escaped = `Bug` +
   `CSM Reported Bug`. Ratio per sprint, and broken down by Product Area.
4. **Bug intake.** New escaped bugs per sprint by Product Area and by type,
   plus age of currently open bugs.
5. **CSM triage time.** From when a `CSM Reported Bug` lands on the pod until
   the first of: issuetype changed to `Bug` (Jira automation does this on ✅),
   or moved to Done. Still-open CSM bugs show as an aging list, oldest first.
6. **Repeat bugs.** New bugs linked to a ticket that was already Done.
   Approximates the role page's "bug reopen rate".
7. **Time in status.** Time spent in each status (In Progress, In Code Review,
   Ready To Test, In Testing, Ready To Merge), to show where work waits.
8. **Workload and ownership.** In-flight tickets per person (current, by
   assignee), and Product Areas where only one person has done work in the
   window. "Did work" = assignee or PR author on the ticket's PR. The
   Engineering Lead only pre-plans the work, and reviewers don't count.
9. **PR flow** (GitHub). Time to first review and PR size for the pod's PRs.
10. **Backward moves.** A small side count of status moves that go backward
    (e.g. Ready To Merge → Ready To Test). Likely mis-clicks; shown, not used
    in any other metric.

Presentation: velocity and bounce-backs lead the tab. The rest follow, each
with enough detail (ticket keys) to click through to Jira.

## Daily snapshot

Once a day, append a JSON record of point-in-time numbers to a file on disk:
in-flight tickets per person, open CSM bugs and their ages, open escaped bugs by
Product Area. These cannot be reconstructed later from Jira history.

The snapshot should start as soon as the feature ships, ideally before Tue
2026-12-08, so the baseline begins before Colt changes anything.

## Skill buttons

A row on the Team tab, one button per skill. Each opens a Terminal running
Claude with `/<skill> …` in `~/Work/street-sharks`, so output lands beside the
pod notes.

| Skill | Arguments |
|---|---|
| `standup-prep` | `--pod "Street Sharks"` |
| `sprint-retro-brainstorm` | `--pod "Street Sharks"` |
| `ticket-lead-assigner` | `"Street Sharks" <ticket keys>`: needs an input for keys |
| `weekly-pod-update` | `Street Sharks` |

The three Greg skills (`standup-prep`, `ticket-lead-assigner`,
`sprint-retro-brainstorm`) are copied from `claude_code_tools/GregK/skills` into
`claude_code_tools/ColtW/skills`; `weekly-pod-update` is already there.
Adapting them is part of this build:

- Repoint output paths to `~/Work/street-sharks` (e.g. `standup-prep` writes to
  `~/.claude/standup-notes/` today).
- Replace the `~/.claude/gregk.config.json` dependency with Colt's own config.
- Link them into `~/.claude/skills` the same way Colt's existing skills are
  (see `claude_code_tools/SYMLINK_SETUP.md`).
- Each button must run its skill end to end once before the build is done.

## Approaches

1. **New tab in the existing server (chosen).** `collect/team.js`, a
   `GET /api/team` route, a Team tab in the existing page. Reuses config, Jira
   auth, the cache pattern, and the launcher in `actions/open.js`. Cost: Team
   fetches are heavier (changelogs), so they need their own cache.
2. **Separate page on its own port.** Fully isolated, but duplicates config,
   auth and launcher, and is a second process. Rejected.
3. **Option 1 plus a nightly snapshot (chosen, as an add-on).** Jira history
   covers most metrics after the fact, but not point-in-time load. The snapshot
   starts the baseline now.

Chosen: 1 + 3.

## Constraints

- Keep work-dash's style: one Node process, no runtime dependencies, no build
  step, localhost only.
- Team data must not slow the work board: separate cache from `cache.board` in
  `server.js`, and a separate refresh cadence.
- Changelogs are paged per issue (search returns only the newest few). Cache
  changelogs on disk; Done tickets rarely change, so re-fetch only issues whose
  `updated` moved.
- Field IDs differ per site: Story Points, Product Area, Sprint
  (`customfield_10020`), Assigned Team (`customfield_10055`). Configure them
  in `config.json` like `jiraSprintField`.

## Decided

- Bounce-back = Bug Sub-task, not a backward status move.
- Escaped = `Bug` + `CSM Reported Bug`; caught = `Bug Sub-task`.
- CSM triage ends on conversion to `Bug` or on Done.
- Pod clock starts when the ticket lands on Street Sharks.
- Roster in config, not Logan.
- Skill runs happen in `~/Work/street-sharks`.
- Velocity is the pod's own; no need to match Jira's whole-board report.
- Adapting the Greg skills is in scope.

## Left to the builder

- Layout and charts within the tab (follow the existing style; no chart
  library dependency).
- Cache file locations, snapshot file format, and how the daily snapshot is
  triggered while the server runs.
- How PRs are tied to the pod (roster authors, Jira key in branch/title, or
  both).
- `doctor` checks for the new config keys.
