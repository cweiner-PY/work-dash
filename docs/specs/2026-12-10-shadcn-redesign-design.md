# work-dash shadcn redesign — Design

**Date:** 2026-12-10
**Status:** Draft design, pending approval
**Location:** `/Users/cweiner/Work/work-dash`

## Purpose

The board works, but its retro look (grain, masthead, ten novelty palettes) reads as
a toy. This redesign rebuilds the frontend in React with shadcn/ui so it looks like a
professional engineering tool and gains real components: accessible menus, dialogs,
tooltips, toasts and a command palette.

It is a full overhaul of the frontend. Behaviour and data stay the same: the server,
collectors, `/api/*` routes and lane rules do not change.

## Goals

1. Replace `public/` (vanilla JS + hand-written CSS) with a Vite + React + TypeScript +
   Tailwind + shadcn/ui app.
2. A layout built around the board's job: show what needs me first, everything else
   quieter.
3. Light and dark themes only, built on shadcn's CSS variables.
4. Keep every existing action and every existing test of display logic.

## Non-goals

- No change to `server.js` beyond serving the built assets.
- No change to `/api/*` request or response shapes.
- No new data sources or metrics.
- No hosting. Still local, still one user.

## Visual direction

The page is a triage inbox, not a kanban wall. Tickets are dense rows that expand
in place, not identical cards in a grid.

**Colour (light)**

| Role            | Hex       |
|-----------------|-----------|
| Background      | `#F6F7F9` |
| Surface (rows)  | `#FFFFFF` |
| Ink             | `#16181D` |
| Muted ink       | `#667085` |
| Border          | `#E3E6EB` |
| Primary / focus | `#2F5BEA` |
| Passing         | `#1F9D55` |
| Running         | `#C98A04` |
| Failing / needs you | `#D93D42` |

Dark: background `#0E1116`, surface `#151A21`, border `#262C36`, ink `#E6E8EC`; status
colours lightened for contrast. Status colours carry GitHub's meanings and are the only
saturated colour on the page apart from primary.

**Type:** IBM Plex Sans for UI text. IBM Plex Mono only for real identifiers: ticket
keys, branch names, PR numbers, checkout folders. Sentence case everywhere; no all-caps
labels.

**The one bold element:** the Needs-you lane. Its rows get a solid red signal bar,
slightly more height, and PR blockers listed inline. Every other lane is quiet grey.

**Motion:** only in response to the user: row expand/collapse, toast in, dialog open.
Respect `prefers-reduced-motion`.

## Layout

```
┌──────────────┬──────────────────────────────────────────────────────────┐
│ work-dash    │  ⌘K Jump to ticket or action…        ☐ Backlog ☐ Stale ⟳ ◐ │
│              ├──────────────────────────────────────────────────────────┤
│ Board        │ ▌Needs you  3                                            │
│  Needs you 3 │ ▌PY-4821  Bulk-edit goal owners   Ready to Test  #912 ✓  py-2│
│  Waiting   2 │ ▌  ↳ not approved · 1 required check running             │
│  In flight 6 │                                                          │
│  Backlog  11 │  Waiting  2                                              │
│ Team         │   PY-4790  Review cycle export     In Review    #899 ◷   │
│              │                                                          │
│ synced 2m ago│  In flight › In Progress  4                              │
└──────────────┴──────────────────────────────────────────────────────────┘
```

- **Sidebar** (shadcn `Sidebar`): Board and Team. Under Board, each lane with its count;
  clicking scrolls to it. Footer shows source status (Jira, GitHub, checkouts) and last
  sync time; a source error turns its dot red with the message in a tooltip.
- **Top bar:** command palette trigger, Backlog and Stale switches, Refresh, theme
  toggle.
- **Rows** (shadcn `Collapsible`): key, title, Jira status `Badge`, PR/CI badges,
  checkout. Expanded: branches, PRs with merge gate, checkouts, plans, subtasks, and
  the row's actions.
- Left-aligned throughout. Responsive: sidebar collapses to a sheet below 900px; rows
  wrap badges under the title on narrow screens.

## Component mapping

| Today                          | shadcn                                  |
|--------------------------------|-----------------------------------------|
| Board/Team tabs                | `Sidebar` nav                           |
| Backlog / stale checkboxes     | `Switch`                                |
| Palette swatches               | Theme toggle (`DropdownMenu`: light, dark, system) |
| Ticket card                    | Row with `Collapsible`                  |
| Status / CI / idle chips       | `Badge` variants                        |
| Merge blockers, chip details   | `Tooltip` / `HoverCard`                 |
| `confirm()` before merge       | `AlertDialog`                           |
| Inline `action-msg`            | `Sonner` toast (same text, same verb as the button) |
| Action buttons                 | `Button` + `DropdownMenu` for per-repo skills |
| Source errors banner           | `Alert`                                 |
| Team panels                    | `Card`                                  |
| Team bar charts                | shadcn `Chart` (Recharts)               |
| Team tables                    | `Table`                                 |
| New                            | `Command` palette: jump to ticket, run any action or skill |

## Architecture

```
web/                     Vite + React + TS + Tailwind v4 + shadcn
  src/components/ui/     shadcn components (generated, owned by us)
  src/board/             lanes, rows, row detail, actions
  src/team/              team panels and charts
  src/lib/api.ts         fetch wrapper (port of app.js api/post)
shared/                  plain JS, no DOM, no React
  board-display.js       pure helpers moved from public/app.js
  team-format.js         pure helpers moved from public/team.js
dist/                    vite build output, gitignored
```

- **Pure logic moves, not rewrites.** The exported helpers (`groupForDisplay`,
  `sourceChip`, `prChecksChip`, `boardFingerprint`, `sprintLabel`, `formatPercent`,
  and the rest) move verbatim into `shared/` as plain JS. The React app imports them;
  `test/render.test.js` and `test/team-render.test.js` change only their import paths.
- **Serving:** `server.js` serves `dist/` instead of `public/`.
- **Build:** `npm run build` runs `vite build`. `bin/work-dash` builds first when
  `dist/` is missing or older than `web/src` or `shared/`, so the CLI keeps working
  with no extra step. `work-dash doctor` reports a missing or failed build.
- **Dev:** `npm run dev` runs the Node server and the Vite dev server together; Vite
  proxies `/api` to Node for hot reload.
- **Polling and refresh:** same intervals, same `boardFingerprint` skip, same
  pause-on-hidden behaviour as today, moved into a `useBoard` hook.
- **Dependencies:** this intentionally adds `react`, `react-dom`, `vite`, `tailwindcss`,
  `recharts`, Radix packages via shadcn, and `typescript`. `package.json` and the
  lockfile are part of this change.

## Build order

1. ✅ Move pure helpers into `shared/`; repoint tests; `npm test` green.
2. ✅ Scaffold `web/` (Vite, Tailwind, shadcn init, Plex fonts, colour tokens, theme
   toggle); `server.js` serves `dist/`; build-on-start in `bin/work-dash`.
   Note: served at `/next/` during the migration; `/` switches in step 9.
3. ✅ App shell: sidebar, top bar, source status, polling hook.
4. ✅ Board: lanes and collapsed rows.
5. ✅ Row detail: branches, PRs, merge gate, checkouts, plans, subtasks.
6. ✅ Actions: every `/api/*` POST, toasts, merge `AlertDialog`.
   Note: also added the parent-row "N subtasks need you" tag and skill-button chips.
7. ✅ Command palette.
   Note: squash and merge deliberately excluded from the palette.
8. ✅ Team tab: cards, charts, tables, skill buttons.
   Note: Team view is lazy-loaded so Recharts stays out of the board bundle; an
   accessibility and usability audit followed (items 12 and 13 deferred).
9. ✅ Delete `public/` and palette code; update README and SETUP.
   Note: `/` now serves `dist/`; `/next/` and `/shared/` routes removed.

## Verification

- `npm test` after step 1 and at the end.
- Browser check against live data at the end of steps 4, 6 and 8: every action on the
  old board has a working equivalent; light, dark, keyboard focus, reduced motion,
  900px and mobile widths.

## Open questions

- Remember the theme choice in `localStorage` like the palette is today? (Assumed yes.)
