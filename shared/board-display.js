const LANES = [
  { id: 'needs-you', label: 'Needs you' },
  { id: 'waiting', label: 'Waiting on others' },
  { id: 'in-flight', label: 'In flight' },
  { id: 'ready-to-start', label: 'Ready to start' },
  { id: 'backlog', label: 'Backlog' },
]

export function groupForDisplay(items, { showBacklog, showStale }) {
  const hidden = { backlog: 0, stale: 0, total: 0 }
  const visible = items.filter((i) => !i.nestedUnder).filter((i) => {
    // ready-to-start is sprint-committed work the user has not started — that belongs
    // in view by default. Only backlog stays behind the toggle.
    const isBacklogish = i.lane === 'backlog'
    const isStale = i.signals.stale || i.signals.foreign
    if (!showBacklog && isBacklogish) { hidden.backlog++; hidden.total++; return false }
    // A needs-you item is never hidden by the stale/foreign filter — "ticket is Done but
    // the PR is still open" is precisely the cross-source insight this tool exists to
    // surface, and it must not look identical to "nothing to do" by default.
    if (!showStale && isStale && i.lane !== 'needs-you') { hidden.stale++; hidden.total++; return false }
    return true
  })

  // Anything whose lane is not one of the five known ids still gets rendered, under a
  // catch-all group. Dropping it would be a silent data loss, and this dashboard's whole
  // value rests on the board being a complete picture of outstanding work. Unreachable
  // today (lanes.js defaults to 'backlog'), but the failure direction must be "show
  // something unexpected", never "quietly lose work".
  const KNOWN = new Set(LANES.map((l) => l.id))
  const orphans = visible.filter((i) => !KNOWN.has(i.lane))

  const lanes = []
  for (const lane of LANES) {
    const mine = visible.filter((i) => i.lane === lane.id)
    if (!mine.length) continue
    if (lane.id !== 'in-flight') { lanes.push({ ...lane, items: mine, subgroups: null }); continue }
    const byStatus = new Map()
    for (const i of mine) {
      if (!byStatus.has(i.statusGroup)) byStatus.set(i.statusGroup, { label: i.statusGroup, sortIndex: i.sortIndex, items: [] })
      byStatus.get(i.statusGroup).items.push(i)
    }
    const subgroups = [...byStatus.values()].sort((a, b) => {
      if (a.label === 'no ticket') return 1
      if (b.label === 'no ticket') return -1
      if (a.sortIndex !== b.sortIndex) return a.sortIndex - b.sortIndex
      return a.label.localeCompare(b.label)
    })
    lanes.push({ ...lane, items: null, subgroups })
  }
  if (orphans.length) {
    lanes.push({ id: 'other', label: 'Other (unrecognised lane)', items: orphans, subgroups: null })
  }
  return { lanes, hidden }
}

// board.js's source() can report three distinguishable states: ok:true/error:null,
// ok:true/error:"..." (the collector returned data but recorded partial failures — a
// degraded source, not a failed one), and ok:false. All three must look different on
// screen; a degraded source rendering identically to a healthy one hides exactly the
// kind of partial failure this dashboard exists to surface.
export function sourceChip(name, s) {
  const cls = s.ok ? (s.error ? 'warn' : 'ok') : 'bad'
  const text = `${name} ${s.ok ? s.count : 'unavailable'}${s.ok && s.error ? ' (degraded)' : ''}`
  return { cls, text, error: s.error ?? null }
}

// The PR row's behind-base chip. Returns null when there is nothing worth saying — an
// up-to-date branch needs no chip. An unknown comparison DOES get one: the card must not
// stay silent about a fact it failed to establish, which is how the false "up to date"
// went unnoticed for as long as it did.
export function prBehindChip(pr) {
  const cmp = pr.baseCompare
  if (!cmp) return null
  const base = pr.baseRefName ?? 'base'
  // A colleague's review-requested PR is deliberately never compared (see fetchGithub), so
  // "unknown" there would report a failure that never happened. Only a PR we actually tried
  // to compare can honestly be unknown.
  if (cmp.known !== true) return pr.isMine === false ? null : { cls: 'warn', text: `behind ${base}: unknown` }
  if (cmp.behind > 0) return { cls: 'warn', text: `${cmp.behind} behind ${base}` }
  return null
}

// Time since the PR last saw activity — a push, a comment, a review. The board otherwise
// has no sense of time at all: a PR that has been awaiting review since last Tuesday
// renders identically to one opened this morning, and which of the two it is decides
// whether you go and nudge someone. updatedAt has been collected since the first version
// of the collector and used nowhere until now.
//
// Nothing under a day: "idle 2h" on every card is noise, not information. `now` is passed
// in rather than read from the clock so this stays testable.
export function idleChip(pr, now = Date.now()) {
  if (!pr?.updatedAt) return null
  const then = Date.parse(pr.updatedAt)
  // An unparseable timestamp says nothing rather than rendering "idle NaNd". A future one
  // (clock skew between here and GitHub) falls out the same way, via days < 1.
  if (!Number.isFinite(then)) return null
  const days = Math.floor((now - then) / 86_400_000)
  if (days < 1) return null
  return { cls: days >= 7 ? 'bad' : days >= 3 ? 'warn' : '', text: `idle ${days}d`, days }
}

// A PR whose required-check state could not be read (known !== true) must never render
// as the confident "no required checks" — the merge gate already fails safe on this
// case (see mergeGateFor), and the card must not contradict it. known is checked first,
// before total/failing/pending, so that distinction survives to the last rendering step.
export function prChecksChip(rc, humanGateChecks = []) {
  if (rc.known !== true) return { cls: 'bad', text: 'check status unknown' }
  const gates = new Set(humanGateChecks)
  const failingCi = rc.failing.filter((name) => !gates.has(name))
  if (failingCi.length) return { cls: 'bad', text: `required failing: ${failingCi.join(', ')}` }
  if (rc.failing.length) return { cls: 'warn', text: `awaiting ${rc.failing.join(', ')}` }
  if (rc.pending?.length) return { cls: 'warn', text: `required ${rc.pending.length} running` }
  if (rc.total === 0) return { cls: 'ok', text: 'no required checks' }
  return { cls: 'ok', text: `required ${rc.total}/${rc.total}` }
}

// The update-branch button's label and enabled state, driven by GitHub's own comparison
// of the PR branch against its base — NOT by mergeStateStatus, which cannot answer the
// question: BLOCKED and DIRTY outrank BEHIND, and BEHIND is only reported at all when
// branch protection requires branches be up to date. An earlier version of this function
// read CLEAN/BLOCKED/UNSTABLE as "up to date" and told the user a PR 24 commits behind
// master had nothing to do. See BASE_COMPARE_QUERY in collect/github.js.
// Pure and exported so it is testable without a DOM, same as prChecksChip. The first
// argument is ONE BRANCH of an item — the thing that has at most one PR and at most one
// checkout. It used to be the item, whose scalar `slot` and first PR could describe two
// different branches, so the label came off one and the action ran against the other.
// `mainPr` is that branch's OWN PR (never a colleague's review request) or null.
export function updateBranchSpec(branch, mainPr) {
  if (mainPr) {
    const base = mainPr.baseRefName ?? 'the base branch'
    // Conflicts come first and outrank the behind count: however far behind the branch
    // is, GitHub cannot merge the base into it server-side while it conflicts.
    if (mainPr.mergeStateStatus === 'DIRTY' || mainPr.mergeable === 'CONFLICTING') {
      // GitHub cannot resolve a conflict server-side, but "go and do it yourself" is not
      // an action — a disabled button naming a task the user must perform elsewhere is
      // just a label. This one opens a Terminal in the checkout with the merge already
      // started and left conflicted, which is the actual first step.
      return {
        label: 'resolve conflicts', disabled: false, action: 'resolve-conflicts',
        title: `#${mainPr.number} conflicts with ${base} — opens a terminal with the merge started.`,
      }
    }
    const cmp = mainPr.baseCompare ?? {}
    if (cmp.known !== true) {
      // A BEHIND status still proves the branch is behind even when the comparison
      // failed, so it is worth acting on. Anything else fails closed: an unread
      // comparison must never render as the confident "up to date".
      if (mainPr.mergeStateStatus === 'BEHIND') {
        return { label: 'update branch', disabled: false, action: 'update-branch', title: null }
      }
      return {
        label: 'behind state unknown', disabled: true, action: 'update-branch',
        title: `Could not compare #${mainPr.number} with ${base} — try again after the next refresh.`,
      }
    }
    if (cmp.behind > 0) {
      return {
        label: `update branch (${cmp.behind} behind)`, disabled: false, action: 'update-branch',
        title: `#${mainPr.number} is ${cmp.behind} commit(s) behind ${base}.`,
      }
    }
    return { label: 'up to date', disabled: true, action: 'update-branch', title: `Already up to date with ${base}.` }
  }
  // No PR: fall back to the old local-only signal. The count is only as fresh as the
  // user's last manual fetch, so it must never be presented as current.
  if (!branch.slot) return null
  return {
    label: branch.slot.behind > 0 ? `update (${branch.slot.behind} behind, as of last fetch)` : 'update branch',
    disabled: branch.slot.dirty,
    action: 'update-branch',
    title: branch.slot.dirty ? `${branch.slot.dirtyCount} uncommitted change(s)` : null,
  }
}

// These three mirror actions/slot.js and lanes.js without importing them: public/app.js runs
// in the browser as a static file, and server.js's static-file guard deliberately will not
// serve anything outside public/ (lanes.js/actions/ included) to a client.

// The branch's own PR, and only when it is the user's. A colleague's review-requested PR must
// never drive this branch's buttons.
export const ownPrOf = (branch) => (branch?.pr && branch.pr.isMine !== false ? branch.pr : null)

// The branch name a plain `open` would check out — null when the branch exists only because a
// colleague asked for a review, since /api/review is the action for that and it checks out
// detached. Mirrors checkoutBranchOf in actions/slot.js, which is the authority.
export function checkoutNameOf(branch) {
  if (!branch) return null
  const colleaguesPr = branch.pr && branch.pr.isMine === false
  const ownCheckout = branch.slot && !branch.detached
  if (colleaguesPr && !ownCheckout) return null
  return branch.name ?? null
}

// The branch name minus the ticket key the card already shows. Mirrors shortBranch in lanes.js.
export function shortBranchName(item, branch) {
  const name = branch?.name
  if (!name) return null
  return item?.key && name.startsWith(`${item.key}-`) ? name.slice(item.key.length + 1) : name
}

// What identifies one branch block among an item's others — and NOTHING for a single-branch
// item, where the PR row and the checkout row already say everything and labelling the only
// branch is pure noise. That is what keeps a one-branch card looking exactly as it did.
//
// On a multi-branch card it is the block's TITLE, so it always has content: this used to
// return null for a branch that had both a PR and a checkout (on the grounds that the
// checkout row repeats the name), which left the expanded block headed by a bare fold
// chevron and nothing else.
export function branchLabel(item, branch, branchCount) {
  if (branchCount < 2) return null
  const name = shortBranchName(item, branch)
  if (branch.pr) return name ?? `#${branch.pr.number}`
  return name ? `no PR yet · ${name}` : 'not started'
}

// Which branch blocks open on first render. A block earns its full height when it is WHY the
// card sits in the lane it does — so on a needs-you card the branches that need you are open
// and the rest fold to one line. This NEVER reorders anything: blocks stay in creation order
// (see orderBranches in join.js), because pr3 reading above pr2 would lie about the shape of
// the work. Urgency is flagged on the block, not promoted to the top.
export function branchExpanded(item, branch, index = 0) {
  const branches = item.branches ?? []
  // A lone branch IS the card. Nothing to fold, and nothing to tell apart.
  if (branches.length < 2) return true
  if (branch.lane === item.lane) return true
  // The item's lane can come from the TICKET rather than from any branch (ready-to-start,
  // backlog), in which case nothing matches and the card would be nothing but one-liners.
  // Open the first — in creation order, that is where the work started.
  return index === 0 && !branches.some((b) => b.lane === item.lane)
}

// What a FOLDED branch says in its single line. Enough to decide whether to unfold it: which
// branch, where it is checked out, and the first thing it has to say. A fold that showed only
// names would cost more than it saved.
export function branchSummary(item, branch) {
  const reasons = branch?.reasons ?? []
  return {
    pr: branch?.pr?.number ?? null,
    name: shortBranchName(item, branch),
    slot: branch?.slot ? branch.slot.dir.split('/').pop() : null,
    lane: branch?.lane ?? null,
    note: reasons[0] ?? null,
    more: Math.max(0, reasons.length - 1),
  }
}

// Plans fold away like subtasks do — a column of checkboxes is worth the space at launch time
// and never otherwise. The summary carries the SELECTED count, not just the total: folding
// something that quietly feeds --add-dir arguments to Claude must not also hide how many.
export function plansSummary(plans = [], selected = null) {
  const files = plans.reduce((n, f) => n + (f.files?.length ?? 0), 0)
  const n = selected ?? files
  return `plans — ${n} of ${files} file${files === 1 ? '' : 's'} · ` +
         `${plans.length} folder${plans.length === 1 ? '' : 's'}`
}

export function hasBranch(branch) {
  return Boolean(checkoutNameOf(branch))
}

// A branchless, repo-less item (a To Do ticket Jira never identifies a repo for) cannot
// resolve a slot pool on its own — the user must say which repo. A branch that already has a
// name, or an item that knows its repo, keeps today's single-button rendering.
export function needsRepoChoice(item, branch) {
  return !hasBranch(branch) && !item.repo
}

// docsSubdir is already the short name PerformYard uses for this repo elsewhere (see
// config.repos[...].docsSubdir) — reused here rather than inventing a second short name,
// and falls back to the full "Owner/Repo" key if a repo has none configured.
export function repoLabel(config, repoKey) {
  return config?.repos?.[repoKey]?.docsSubdir ?? repoKey
}

// Pure bucketing, not a sort within either bucket: openList holds every subtask whose
// statusCategory isn't 'Done' (rendered first in the card), doneList holds the rest
// (rendered after, dimmed) — regardless of the order they arrived in.
export function summarizeSubtasks(subtasks) {
  const openList = subtasks.filter((s) => s.statusCategory !== 'Done')
  const doneList = subtasks.filter((s) => s.statusCategory === 'Done')
  return { open: openList.length, done: doneList.length, total: subtasks.length, openList, doneList }
}

// What a checkout is holding, for the slot row. A detached checkout has no branch name, so
// "detached" was all the board could say — join now identifies it by its HEAD sha, and if
// that is a known PR's head this reports which one. That is how "PY-1 is holding the review
// of #7353" becomes visible instead of a card titled null.
export function slotHolding(slot) {
  if (!slot) return null
  if (slot.holdingPr) return { text: `reviewing #${slot.holdingPr}`, cls: 'slot-reviewing' }
  if (slot.branch) return { text: slot.branch, cls: 'slot-branch' }
  // Detached and unattributable: say the sha rather than a bare "detached", so it is at
  // least traceable by hand.
  return { text: slot.headSha ? `detached at ${slot.headSha.slice(0, 8)}` : 'detached', cls: 'slot-branch' }
}

// The checkouts no item claimed: spare capacity, and any detached one whose HEAD matched no
// known PR. Shown as one compact line rather than cards — they used to render as items
// titled "master", which read as work in flight.
export function idleSlotsLine(idleSlots, config) {
  if (!idleSlots?.length) return null
  const parts = idleSlots.map((s) => {
    const name = s.dir.split('/').pop()
    const holding = slotHolding(s)
    const dirt = s.dirty ? ` · ${s.dirtyCount} uncommitted` : ''
    return `${name} (${holding?.text ?? '?'}${dirt})`
  })
  return `free checkouts: ${parts.join(' · ')}`
}

// The review button for ONE branch, or null when that branch is not somebody else's PR
// awaiting your review. Per branch rather than per item because the branch is where the PR
// lives; the label still carries the PR number, since an item can legitimately have several.
export function reviewSpecOf(branch, config) {
  const p = branch?.pr
  if (!p || p.isMine !== false || !p.headRefName) return null
  const skill = config?.reviewSkill ?? 'critical-review'
  return {
    prNumber: p.number,
    label: `review #${p.number}`,
    title: `Check out ${p.headRefName} detached in a slot and run /${skill} as reviewer` +
           `${p.author ? ` \u2014 ${p.author}'s PR` : ''}. Makes no changes.`,
  }
}

// The checkout directory on the slot row, made clickable to open it in the editor —
// following the two affordances already on the card, where the ticket key opens Jira and
// the PR number opens GitHub. The identifier IS the control; there is no separate button.
// Returns null when the item has no local checkout, in which case there is no slot row to
// click at all — a To Do ticket without one is the ordinary case, not a problem to flag.
export function editorSpec(branch, config) {
  if (!branch?.slot?.dir) return null
  const editor = config?.editor ?? 'Cursor'
  return {
    dir: branch.slot.dir,
    name: branch.slot.dir.split('/').pop(),   // the same short name the slot row always showed
    editor,
    title: `Open ${branch.slot.dir} in ${editor}`,
  }
}

// Everything render() actually draws, and nothing else — so an auto-poll that brings back an
// identical board can skip the rebuild entirely.
//
// `generatedAt` is deliberately EXCLUDED. It moves on every single collection, so including it
// would make every board look different and defeat the comparison completely. The timestamp is
// the one thing that legitimately changes when nothing else has, and it is redrawn on its own.
//
// A rebuild is not free: it destroys every folded branch, re-checks every plan file the user
// deselected, wipes the last action's result, and replays the entrance animation on every card.
// The plan checkbox is the one that matters — silently re-selecting a file the user removed
// means the next launch hands Claude a file they had excluded.
export function uiReviewTag(item) {
  const missing = item?.missingUiReviews
  return missing?.length ? `Missing UI review: ${missing.join(', ')}` : null
}

export function boardFingerprint(board) {
  if (!board) return ''
  return JSON.stringify({
    items: board.items,
    idleSlots: board.idleSlots,
    orphanSubtasks: board.orphanSubtasks,
    sources: board.sources,
  })
}

// Whether to run a collection now. A hidden tab has nobody looking at it, and one
// collection costs ~10 gh invocations plus the Jira calls; with the server's cache TTL
// equal to the poll interval, essentially every tick really does re-collect, so a tab
// buried behind a dozen others polls all day for nothing.
//
// minAgeMs lets one rule serve both callers: the interval tick (any age will do) and the
// moment the tab is looked at again (only worth it if what is on screen is actually
// stale). Anything other than 'hidden' counts as watchable — failing open means an
// unfamiliar visibilityState degrades to polling, never to silently never polling again.
export function shouldCollect({ visibility, lastLoadedAt = 0, now, minAgeMs = 0 }) {
  if (visibility === 'hidden') return false
  return now - lastLoadedAt >= minAgeMs
}

// The refresh button's label as a pure function of busy state and elapsed time, testable
// without a DOM. A forced refresh runs ~6s against live Jira/GitHub; a static "refreshing…"
// reads as stuck the whole time, so a ticking counter is what tells the user it's making
// progress. Under one second it stays plain — a "0s"/"1s" flicker right at click time
// would read as noise, not progress.
export function refreshLabel({ busy, elapsedMs = 0 }) {
  if (!busy) return 'refresh'
  const seconds = Math.floor(elapsedMs / 1000)
  return seconds < 1 ? 'refreshing…' : `refreshing… ${seconds}s`
}
