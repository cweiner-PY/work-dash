// public/app.js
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
export function prChecksChip(rc) {
  if (rc.known !== true) return { cls: 'bad', text: 'check status unknown' }
  if (rc.failing.length) return { cls: 'bad', text: `required failing: ${rc.failing.join(', ')}` }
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

// --- appended to public/app.js ---
// Guarded so the module stays importable by node --test (no document there).
if (typeof document !== 'undefined') {
  // busy is the single in-flight flag for board collection: true while any load() call
  // (button click, auto-poll, or the initial load) is in progress. It is what makes a
  // double-click on refresh a no-op and makes a 60s auto-poll tick skip itself entirely
  // rather than colliding with a manual refresh already running.
  const state = { board: null, config: null, showBacklog: false, showStale: false, busy: false, lastLoadedAt: 0 }
  const $ = (sel) => document.querySelector(sel)
  const el = (tag, cls, text) => {
    const n = document.createElement(tag)
    if (cls) n.className = cls
    if (text != null) n.textContent = text
    return n
  }

  async function api(path, body, { strict = false } = {}) {
    const res = await fetch(path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const data = await res.json()
    // strict is for the board-loading calls only. /api/items and /api/refresh always
    // return 200 on success, so any other status (403 from the Host/Origin guard, 500
    // from a build failure) is a real failure load() must catch and surface, not silently
    // treat as board data. Action routes (open/run/update-branch/merge) deliberately stay
    // non-strict: they use 400 to carry a domain-level {ok:false, message} that post()
    // already reads straight from the body, and always did.
    if (strict && !res.ok) throw new Error(data?.message ?? `request failed (${res.status})`)
    return data
  }

  function refreshErrorEl() {
    let e = $('#refresh-error')
    if (!e) {
      // Reuses the existing degraded-source error styling (.src-errors) rather than
      // inventing a new one — same idea, same visual language: a source of truth failed
      // to update and here is why.
      e = el('p', 'src-errors')
      e.id = 'refresh-error'
      $('#top').append(e)
    }
    return e
  }
  const showRefreshError = (message) => { refreshErrorEl().textContent = message }
  const clearRefreshError = () => { const e = $('#refresh-error'); if (e) e.textContent = '' }

  async function load({ force = false } = {}) {
    // Single in-flight flag: a double-click cannot queue a second collection, and an
    // auto-poll tick that fires while a manual refresh is running just skips itself.
    if (state.busy) return
    state.busy = true

    const btn = $('#refresh')
    let tick = null
    if (force) {
      const start = Date.now()
      btn.disabled = true
      btn.textContent = refreshLabel({ busy: true, elapsedMs: 0 })
      tick = setInterval(() => {
        btn.textContent = refreshLabel({ busy: true, elapsedMs: Date.now() - start })
      }, 1000)
    }

    try {
      const next = force
        ? await api('/api/refresh', {}, { strict: true })
        : await api('/api/items', undefined, { strict: true })
      const unchanged = boardFingerprint(next) === state.fingerprint
      state.board = next
      // A poll that brings back an identical board must not rebuild anything. The rebuild
      // destroys every folded branch, re-checks every plan file the user deselected, wipes the
      // last action's result and replays the entrance animation on every card — a visible
      // flicker once a minute in exchange for redrawing information that did not change.
      // Only the clock actually moved, so only the clock is redrawn.
      if (unchanged) renderMeta()
      else render()
      state.lastLoadedAt = Date.now()
      clearRefreshError()
    } catch (e) {
      // Silent failure is the exact bug class this project keeps getting bitten by: old
      // data staying on screen is fine, but nothing telling the user it's stale is not.
      showRefreshError(`refresh failed: ${e.message}`)
    } finally {
      if (tick) clearInterval(tick)
      state.busy = false
      if (force) { btn.disabled = false; btn.textContent = refreshLabel({ busy: false }) }
    }
  }

  // Fetched once at startup, not on every poll — needed only to list configured repos
  // and their short (docsSubdir) labels for a branchless, repo-less item's per-repo
  // open/skill buttons (see needsRepoChoice/repoLabel).
  async function loadConfig() {
    state.config = await api('/api/config')
  }

  function sourceBar(sources) {
    const wrap = el('div')
    const bar = el('div', 'sources')
    const errorLines = []
    for (const [name, s] of Object.entries(sources)) {
      const { cls, text, error } = sourceChip(name, s)
      const chip = el('span', `src ${cls}`, text)
      if (error) { chip.title = error; errorLines.push(`${name}: ${error}`) }
      bar.append(chip)
    }
    wrap.append(bar)
    if (errorLines.length) wrap.append(el('div', 'src-errors', errorLines.join(' · ')))
    return wrap
  }

  function planPicker(item) {
    const details = el('details', 'plans-fold')
    details.dataset.fold = `${item.id}::plans`
    const summary = el('summary', null, plansSummary(item.plans))
    const box = el('div', 'plans')
    for (const folder of item.plans) {
      const group = el('div', 'plan-folder')
      group.append(el('div', 'plan-folder-name', folder.folder))
      for (const f of folder.files) {
        const id = `plan:${item.id}:${folder.dir}/${f}`
        const label = el('label', 'plan-file')
        const cb = el('input')
        cb.type = 'checkbox'; cb.checked = true; cb.dataset.dir = folder.dir; cb.dataset.file = f; cb.id = id
        label.append(cb, el('span', null, f))
        group.append(label)
      }
      box.append(group)
    }
    // Keep the summary honest while it is folded: it states how many files are being handed to
    // Claude, so it must not go stale the moment one is unchecked behind the fold.
    box.addEventListener('change', () => {
      const sel = box.querySelectorAll('input[type=checkbox]:checked').length
      summary.textContent = plansSummary(item.plans, sel)
    })
    details.append(summary, box)
    return details
  }

  function selectedPlans(card) {
    return [...card.querySelectorAll('.plan-file input:checked')]
      .filter((cb) => cb.closest('.subtask-nest, .card') === card)
      .map((cb) => ({ dir: cb.dataset.dir, file: cb.dataset.file }))
  }

  function subtaskRow(s, { done = false, tag = 'div' } = {}) {
    const row = el(tag, `subtask${done ? ' subtask-done' : ''}`)
    const a = el('a', 'subtask-key', s.key)
    a.href = s.url ?? '#'; a.target = '_blank'
    row.append(a)
    row.append(el('span', 'subtask-summary', s.summary ?? ''))
    row.append(el('span', 'chip', s.issuetype ?? ''))
    row.append(el('span', 'chip', s.status ?? ''))
    row.append(el('span', 'subtask-assignee', s.assignee ?? 'unassigned'))
    return row
  }

  // Native <details>/<summary> rather than a JS toggle: no state to manage, and
  // keyboard accessibility comes for free.
  function subtaskNest(child) {
    const nest = el('div', 'subtask-nest')
    const branches = child.branches ?? []
    branches.forEach((branch, index) => nest.append(branchBlock(child, branch, nest, branches.length, index)))
    if (child.plans.length) nest.append(planPicker(child))
    return nest
  }

  function subtasksDetails(item, allItems) {
    const { open, done, openList, doneList } = summarizeSubtasks(item.subtasks)
    const nested = new Map(allItems
      .filter((other) => other.nestedUnder === item.key)
      .map((other) => [other.key, other]))
    const details = el('details', 'subtasks')
    details.dataset.fold = `${item.id}::subtasks`
    details.open = [...nested.values()].some((child) => child.branches.some((branch) => branch.lane))
    details.append(el('summary', null, `subtasks — ${open} open · ${done} done`))
    const appendRow = (subtask, opts) => {
      const child = nested.get(subtask.key)
      if (!child) { details.append(subtaskRow(subtask, opts)); return }
      const fold = el('details', 'subtask-fold')
      fold.dataset.fold = `${child.id}::nest`
      fold.open = child.branches.some((branch) => branch.lane)
      fold.append(subtaskRow(subtask, { ...opts, tag: 'summary' }), subtaskNest(child))
      details.append(fold)
    }
    for (const s of openList) appendRow(s)
    if (doneList.length) {
      details.append(el('div', 'subtask-divider', '── done ──'))
      for (const s of doneList) appendRow(s, { done: true })
    }
    return details
  }

  // Not a lane: the user's own open subtasks whose parent is NOT on the board. Rendered
  // as one group after the lanes, outside groupForDisplay entirely, so it never affects
  // LANES, the lane list, or the hidden counts.
  function orphanSubtasksSection(orphans, index) {
    const sec = el('section', 'lane')
    sec.dataset.lane = 'other-subtasks'
    sec.append(laneHeading(index, 'My subtasks elsewhere', orphans.length))
    const grid = el('div', 'lane-grid')
    for (const s of orphans) {
      const row = el('div', 'orphan-subtask')
      const a = el('a', 'key', s.key)
      a.href = s.url ?? '#'; a.target = '_blank'
      row.append(a)
      row.append(el('span', 'chip', s.issuetype ?? ''))
      row.append(el('span', 'chip', s.status ?? ''))
      row.append(el('span', 'subtask-parent', `↳ parent ${s.parentKey ?? '?'} · ${s.parentSummary ?? ''}`))
      grid.append(row)
    }
    sec.append(grid)
    return sec
  }

  // --- one block per branch ---------------------------------------------------------------
  //
  // A card is a TICKET; its blocks are BRANCHES. A big feature gets split into separately
  // reviewable branches that all carry the same Jira key, and each has its own PR, its own
  // checkout, its own reasons and its own buttons. Before this the card offered ONE set of
  // buttons that acted on whichever branch came first, and its PR row and its checkout row
  // could describe two different branches with nothing on screen saying so.

  const reasonList = (reasons) => {
    const ul = el('ul', 'reasons')
    for (const r of reasons) ul.append(el('li', null, r))
    return ul
  }

  function prRow(pr) {
    const row = el('div', 'pr')
    const a = el('a', 'pr-num', `#${pr.number}`); a.href = pr.url; a.target = '_blank'
    row.append(a, el('span', 'pr-repo', pr.repo))
    row.append(el('span', `pr-review ${pr.reviewDecision === 'APPROVED' ? 'ok' : 'warn'}`, pr.reviewDecision ?? 'no review'))
    const { cls, text } = prChecksChip(pr.requiredChecks)
    row.append(el('span', `pr-checks ${cls}`, text))
    const behind = prBehindChip(pr)
    if (behind) row.append(el('span', `chip ${behind.cls}`, behind.text))
    const idle = idleChip(pr)
    if (idle) row.append(el('span', `chip ${idle.cls}`, idle.text))
    if (pr.isDraft) row.append(el('span', 'chip', 'draft'))
    return row
  }

  function slotRow(branch, post) {
    const slot = branch.slot
    const s = el('div', 'slot')
    // A <button>, not an <a>: this performs an action rather than navigating, so it must
    // not pretend to be a link. Styled as text, and keyboard-operable for free.
    // No refresh afterwards — opening an editor changes nothing the board reports, and
    // the route deliberately does not invalidate it either.
    const ed = editorSpec(branch, state.config)
    if (ed) {
      const b = el('button', 'slot-dir slot-open', ed.name)
      b.title = ed.title
      b.addEventListener('click', () => post('/api/open-editor', {}, b, { refresh: false }))
      s.append(b)
    } else {
      s.append(el('span', 'slot-dir', slot.dir.split('/').pop()))
    }
    const holding = slotHolding(slot)
    if (holding) s.append(el('span', holding.cls, holding.text))
    if (slot.dirty) s.append(el('span', 'chip bad', `${slot.dirtyCount} uncommitted`))
    if (slot.behind > 0) s.append(el('span', 'chip warn', `${slot.behind} behind (as of last fetch)`))
    if (branch.reclaimable) s.append(el('span', 'chip', 'reclaimable'))
    return s
  }

  // The one line a folded block shows. Built as separate spans so the fold can be styled, and
  // so the note reads as prose next to the identifiers rather than merging into them.
  function foldLine(item, branch) {
    const s = branchSummary(item, branch)
    const line = el('span', 'branch-fold-only')
    if (s.pr) line.append(el('span', 'fold-pr', `#${s.pr}`))
    if (s.name) line.append(el('span', 'fold-name', s.name))
    if (s.slot) line.append(el('span', 'fold-slot', s.slot))
    if (s.note) line.append(el('span', 'fold-note', s.note))
    if (s.more) line.append(el('span', 'fold-more', `+${s.more} more`))
    return line
  }

  function branchBlock(item, branch, c, branchCount, index) {
    // The lane flag: an urgent branch is made VISIBLE where it sits rather than moved to the
    // top, reusing the card's own lane vocabulary (signal / amber / ion) instead of inventing
    // a second one.
    const laneCls = branch.lane ? ` branch-lane-${branch.lane}` : ''
    const box = el('section', branchCount > 1 ? `branch branch-many${laneCls}` : 'branch')
    const label = branchLabel(item, branch, branchCount)

    // One branch: flat, exactly as it has always been — no fold, no summary, no chrome.
    // Several: each folds, and the ones that are why the card is in its lane start open.
    const many = branchCount > 1
    const body = many ? el('details', 'branch-fold') : box
    const foldKey = `${item.id}::${branch.name ?? ''}`
    if (many) {
      body.dataset.fold = foldKey
      body.open = branchExpanded(item, branch, index)
      const summary = el('summary', 'branch-summary')
      if (label) summary.append(el('span', 'branch-label', label))
      summary.append(foldLine(item, branch))
      body.append(summary)
      box.append(body)
    } else if (label) {
      box.append(el('span', 'branch-label', label))
    }

    const msg = el('p', 'action-msg')
    // Keyed so the last action's result survives a re-render. Without it, a poll landing a
    // second after "Opened PY-2" erases the only confirmation the user ever gets.
    msg.dataset.msg = foldKey

    // refresh:false for actions that change nothing the board reports. A forced refresh is
    // ~6s of live Jira and GitHub calls, so firing one after "open my editor" is pure cost.
    //
    // Every request names the branch it is for. The server refuses to guess when an item has
    // more than one (see pickBranch in routes.js), so this is not a nicety — it is what makes
    // the button work at all on a multi-branch ticket.
    const post = async (path, body, btn, { refresh = true } = {}) => {
      btn.disabled = true
      msg.className = 'action-msg'
      msg.textContent = 'working…'
      const res = await api(path, { id: item.id, branch: branch.name, plans: selectedPlans(c), ...body })
      msg.className = `action-msg ${res.ok ? 'ok' : 'bad'}`
      msg.textContent = res.message
      if (res.candidates?.length) {
        msg.append(document.createElement('br'))
        for (const cand of res.candidates) {
          const b = el('button', null, `${cand.dir.split('/').pop()} — ${cand.why}`)
          b.addEventListener('click', () => post(path, { ...body, slotDir: cand.dir }, b))
          msg.append(b)
        }
      }
      // Should not happen from this UI, which always names the branch — but if the server ever
      // does refuse to choose, offering the choices beats leaving a dead end on screen.
      if (res.needsBranch && res.branches?.length) {
        msg.append(document.createElement('br'))
        for (const b of res.branches) {
          const btn2 = el('button', null, b.name ?? '(no branch)')
          btn2.addEventListener('click', () => post(path, { ...body, branch: b.name }, btn2))
          msg.append(btn2)
        }
      }
      btn.disabled = false
      if (res.ok && refresh) setTimeout(() => load({ force: true }), 1200)
    }

    if (branch.pr) body.append(prRow(branch.pr))
    if (branch.slot) body.append(slotRow(branch, post))
    if (branch.reasons?.length) body.append(reasonList(branch.reasons))

    const actions = el('div', 'actions')

    // This branch's OWN PR, never a colleague's review-requested one — it drives both the
    // update-branch button and the merge button.
    const mainPr = ownPrOf(branch)

    // A branchless, repo-less item can't resolve a slot pool on its own — offer one
    // button per configured repo instead of guessing which one. Falls back to the plain
    // single-button rendering if config hasn't loaded yet or has no repos.
    const repoKeys = Object.keys(state.config?.repos ?? {})
    const offerRepoChoice = needsRepoChoice(item, branch) && repoKeys.length > 0

    if (offerRepoChoice) {
      actions.append(el('span', 'repo-choice-label', 'open in:'))
      for (const key of repoKeys) {
        const b = el('button', null, repoLabel(state.config, key))
        b.addEventListener('click', () => post('/api/open', { repo: key }, b))
        actions.append(b)
      }
    } else {
      const open = el('button', null, 'open')
      open.addEventListener('click', () => post('/api/open', {}, open))
      actions.append(open)
    }

    // Reviewing a colleague's PR is a different job from the skills below, which all act on
    // the user's own work — so it sits next to open rather than among them.
    const rv = reviewSpecOf(branch, state.config)
    if (rv) {
      const b = el('button', null, rv.label)
      b.title = rv.title
      b.addEventListener('click', () => post('/api/review', { prNumber: rv.prNumber }, b))
      actions.append(b)
    }

    // THIS branch's skills. A rule like `slot.dirty` can be true of one branch and false of
    // another, so the buttons belong to the branch that satisfies the rule.
    for (const skill of branch.skills ?? []) {
      if (offerRepoChoice) {
        actions.append(el('span', 'repo-choice-label', `/${skill} in:`))
        for (const key of repoKeys) {
          const b = el('button', null, repoLabel(state.config, key))
          b.addEventListener('click', () => post('/api/run', { skill, repo: key }, b))
          actions.append(b)
        }
      } else {
        const b = el('button', null, `/${skill}`)
        b.addEventListener('click', () => post('/api/run', { skill }, b))
        actions.append(b)
      }
    }

    const spec = updateBranchSpec(branch, mainPr)
    if (spec) {
      const u = el('button', null, spec.label)
      u.disabled = spec.disabled
      if (spec.title) u.title = spec.title
      // Two different endpoints behind one button position, chosen by the spec rather
      // than re-derived here: resolving a conflict is a launch, not a branch update.
      u.addEventListener('click', () => (spec.action === 'resolve-conflicts'
        ? post('/api/open', { resolveConflicts: true }, u)
        : post('/api/update-branch', {}, u)))
      actions.append(u)
    }

    if (mainPr) {
      const m = el('button', null, 'squash & merge')
      // This branch's gate. An item with two PRs has two, and one being mergeable says
      // nothing about the other.
      const gate = branch.mergeGate ?? { allowed: false, blockers: ['merge gate not evaluated'] }
      if (!gate.allowed) { m.disabled = true; m.title = gate.blockers.join('; ') }
      m.addEventListener('click', () => {
        if (!confirm(`Squash-merge #${mainPr.number} "${mainPr.title}" into ${mainPr.baseRefName ?? 'master'}?`)) return
        post('/api/merge', { prNumber: mainPr.number, confirmed: true }, m)
      })
      actions.append(m)
    }

    body.append(actions, msg)
    return box
  }

  function card(item) {
    const c = el('article', `card lane-${item.lane}`)
    const head = el('header')
    if (item.key) {
      const a = el('a', 'key', item.key)
      a.href = item.jira?.url ?? '#'; a.target = '_blank'
      head.append(a)
    }
    head.append(el('span', 'title', item.title ?? item.id))
    if (item.jira?.status) head.append(el('span', 'status', item.jira.status))
    c.append(head)

    // Ticket-level reasons only — true of the ticket whatever branch you look at. Each
    // branch's own reasons render inside its block, which already says which branch they
    // are about, so they need no "#7200:" prefix there.
    const ticketReasons = item.ticketReasons ?? item.reasons
    if (ticketReasons.length) c.append(reasonList(ticketReasons))

    // In creation order, always — join.js orders them and the card does not second-guess it.
    const branches = item.branches ?? []
    branches.forEach((branch, i) => c.append(branchBlock(item, branch, c, branches.length, i)))

    if (item.plans.length) c.append(planPicker(item))

    // Empty is rendered as nothing at all — no empty <details>, no zero-count line.
    if (item.subtasks.length > 0) c.append(subtasksDetails(item, state.board.items))

    c.dataset.id = item.id
    return c
  }

  // Lane header: an index plate, the lane name, a hairline running out to the margin,
  // then the tally. Built here rather than as CSS pseudo-elements because the index and
  // the count are real data a stylesheet cannot know.
  function laneHeading(index, label, count) {
    const h = el('h2')
    h.append(el('span', 'lane-index', String(index).padStart(2, '0')))
    h.append(el('span', 'lane-name', label))
    h.append(el('span', 'lane-rule'))
    h.append(el('span', 'lane-count', String(count)))
    return h
  }

  // The clock and the source bar, redrawn on their own so a poll that changed nothing can
  // update the time without touching a single card.
  function renderMeta() {
    const b = state.board
    $('#meta').replaceChildren(
      el('span', 'time', `updated ${new Date(b.generatedAt).toLocaleTimeString()}`),
      sourceBar(b.sources)
    )
  }

  // What the USER has done to the board, as opposed to what the collectors reported. A
  // re-render throws the DOM away, so this is carried across it. Keyed on item id plus
  // branch name rather than on position, so it survives a board where something moved.
  function captureUiState(root) {
    const folds = new Map()
    for (const d of root.querySelectorAll('details[data-fold]')) folds.set(d.dataset.fold, d.open)
    const checks = new Map()
    for (const cb of root.querySelectorAll('.plans input[type=checkbox]')) checks.set(cb.id, cb.checked)
    const msgs = new Map()
    for (const m of root.querySelectorAll('.action-msg[data-msg]')) {
      if (m.textContent) msgs.set(m.dataset.msg, { text: m.textContent, cls: m.className })
    }
    return { folds, checks, msgs }
  }

  function restoreUiState(root, ui) {
    for (const d of root.querySelectorAll('details[data-fold]')) {
      if (ui.folds.has(d.dataset.fold)) d.open = ui.folds.get(d.dataset.fold)
    }
    // A deselected plan file is a DECISION, not a display preference: silently re-checking it
    // would hand Claude a file the user removed on the next launch.
    for (const cb of root.querySelectorAll('.plans input[type=checkbox]')) {
      if (ui.checks.has(cb.id)) cb.checked = ui.checks.get(cb.id)
    }
    // The fold summary states the selected count, so it has to be recomputed after the boxes
    // are put back — otherwise a restored deselection hides behind a stale "5 of 5".
    for (const box of root.querySelectorAll('.plans')) box.dispatchEvent(new Event('change'))
    for (const m of root.querySelectorAll('.action-msg[data-msg]')) {
      const prev = ui.msgs.get(m.dataset.msg)
      if (prev) { m.textContent = prev.text; m.className = prev.cls }
    }
  }

  function render() {
    const b = state.board
    const root = $('#board')
    const ui = captureUiState(root)
    root.replaceChildren()
    renderMeta()
    const { lanes, hidden } = groupForDisplay(b.items, state)
    // One running index across the whole board (not per lane) so the entrance stagger
    // reads as a single sweep down the page. The CSS caps the delay, so a long board
    // still finishes arriving promptly.
    //
    // Only cards that are genuinely NEW get it. Replaying the entrance on a card that was
    // already sitting there reads as a flicker, not as an arrival — and it fired on every
    // card on every 60s poll.
    const seen = state.renderedIds ?? new Set()
    const next = new Set()
    let seq = 0
    const place = (sec, item) => {
      const c = card(item)
      next.add(item.id)
      if (seen.has(item.id)) c.classList.add('settled')
      else c.style.setProperty('--i', seq++)
      sec.append(c)
    }
    lanes.forEach((lane, n) => {
      const sec = el('section', 'lane')
      sec.dataset.lane = lane.id
      const count = lane.items?.length ?? lane.subgroups.reduce((t, s) => t + s.items.length, 0)
      sec.append(laneHeading(n + 1, lane.label, count))
      // Each group gets its own grid container rather than the whole lane being one
      // grid. A subgroup holding a single card can then span its full width, which a
      // lane-wide grid could not express: "only card in this subgroup" is invisible to
      // CSS once every card in the lane is a sibling.
      if (lane.items) {
        const grid = el('div', 'lane-grid')
        for (const i of lane.items) place(grid, i)
        sec.append(grid)
      } else {
        for (const sg of lane.subgroups) {
          sec.append(el('h3', 'subgroup', `${sg.label} · ${sg.items.length}`))
          const grid = el('div', 'lane-grid')
          for (const i of sg.items) place(grid, i)
          sec.append(grid)
        }
      }
      root.append(sec)
    })
    if (b.orphanSubtasks?.length) {
      root.append(orphanSubtasksSection(b.orphanSubtasks, lanes.length + 1))
    }
    $('#hidden').textContent = hidden.total
      ? `${hidden.backlog} backlog · ${hidden.stale} stale — use the toggles above`
      : ''
    // Capacity, not work: one line, in the masthead, never a card.
    let free = $('#free-checkouts')
    if (!free) {
      free = el('p', 'src-errors')
      free.id = 'free-checkouts'
      $('#top').append(free)
    }
    free.textContent = idleSlotsLine(b.idleSlots, state.config) ?? ''

    state.renderedIds = next
    restoreUiState(root, ui)
    // Recorded here rather than in load(), so EVERY path that draws the board — a poll, a
    // manual refresh, a backlog toggle — leaves a fingerprint matching what is on screen.
    state.fingerprint = boardFingerprint(b)
  }

  // Palette names live here, not in the HTML: the stylesheet defines one token block per
  // name (:root[data-palette=...]) and the picker is generated from this list, so adding
  // a fifth palette is a CSS block plus one string.
  // Each name has one complete token block in style.css. Lights first, since a palette
  // is now an explicit choice rather than something the OS decides.
  const PALETTES = ['ledger', 'clay', 'linen', 'sage', 'manifest', 'phosphor', 'cyber', 'arcade', 'win95', 'terminal']
  const PALETTE_KEY = 'work-dash:palette'
  // Fixed, not derived from prefers-color-scheme: that signal moves with the macOS
  // appearance schedule AND Chrome's own theme setting, neither of which is a statement
  // about this board. The palette changes when the user clicks a swatch, and not before.
  const DEFAULT_PALETTE = 'ledger'

  // persist is opt-in so that applying the DEFAULT never writes it down. Storing a value
  // the user never chose would silently pin the board to whatever the default was on the
  // day of their first visit, and no later change of default could reach them.
  function applyPalette(name, { persist = false } = {}) {
    document.documentElement.dataset.palette = name
    // localStorage throws outright in some privacy configurations rather than returning
    // null, and a failed *preference* write must never take the board down with it.
    if (persist) {
      try { localStorage.setItem(PALETTE_KEY, name) } catch { /* preference is best-effort */ }
    }
    for (const b of document.querySelectorAll('#palette button')) {
      b.setAttribute('aria-pressed', String(b.dataset.palette === name))
    }
  }

  function buildPalettePicker() {
    const box = $('#palette')
    for (const name of PALETTES) {
      const b = el('button')
      b.type = 'button'
      b.dataset.palette = name
      b.setAttribute('aria-label', `${name} palette`)
      b.addEventListener('click', () => applyPalette(name, { persist: true }))
      box.append(b)
    }
    let saved = null
    try { saved = localStorage.getItem(PALETTE_KEY) } catch { /* fall through to default */ }
    // An unknown or absent stored value falls back to the OS-appropriate default rather
    // than setting data-palette to something no CSS block matches.
    applyPalette(PALETTES.includes(saved) ? saved : DEFAULT_PALETTE)
  }

  buildPalettePicker()

  $('#refresh').addEventListener('click', () => load({ force: true }))
  $('#showBacklog').addEventListener('change', (e) => { state.showBacklog = e.target.checked; render() })
  $('#showStale').addEventListener('change', (e) => { state.showStale = e.target.checked; render() })

  // The first load is as slow as a forced one (~6s, uncached) — a blank board for that
  // whole stretch reads as broken. render() replaces this the moment real data lands.
  $('#board').append(el('p', 'boot', 'collecting — jira · github · checkouts'))

  loadConfig().then(load)

  const POLL_MS = 60_000
  setInterval(() => {
    if (shouldCollect({ visibility: document.visibilityState, lastLoadedAt: state.lastLoadedAt, now: Date.now() })) load()
  }, POLL_MS)

  // Catch up the moment the tab is looked at again — but only when the board on screen is
  // older than one poll, so flicking between tabs does not fire a collection each time.
  document.addEventListener('visibilitychange', () => {
    if (shouldCollect({
      visibility: document.visibilityState, lastLoadedAt: state.lastLoadedAt,
      now: Date.now(), minAgeMs: POLL_MS,
    })) load()
  })

  window.__workDash = { state, load, render, selectedPlans }
}
