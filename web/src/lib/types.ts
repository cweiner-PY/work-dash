export type Source = { ok: boolean; error: string | null; count?: number }

export type Slot = {
  dir: string
  repo: string
  branch: string | null
  headSha?: string
  holdingPr?: number
  dirty?: boolean
  dirtyCount?: number
  behind?: number
}

export type RequiredChecks = { known: boolean; total?: number; failing: string[]; pending?: string[] }

export type PullRequest = {
  number: number
  url: string
  repo: string
  title?: string
  reviewDecision: string | null
  requiredChecks: RequiredChecks
  isDraft?: boolean
  isMine?: boolean
  headRefName?: string
  baseRefName?: string
  baseCompare?: { known: boolean; behind?: number } | null
  updatedAt?: string
}

export type Branch = {
  name: string | null
  repo: string | null
  pr: PullRequest | null
  slot: Slot | null
  lane: string | null
  reasons: string[]
  mergeGate?: { allowed: boolean; blockers: string[] }
  skills?: string[]
  reclaimable?: boolean
  detached?: boolean
}

export type PlanFolder = { folder: string; dir: string; files: string[] }

export type Subtask = {
  key: string
  summary?: string
  status?: string
  statusCategory?: string
  issuetype?: string
  assignee?: string | null
  url?: string
}

export type Item = {
  id: string
  key?: string
  title?: string
  lane: string
  statusGroup: string
  jira: { status?: string; url?: string; issuetype?: string } | null
  branches?: Branch[]
  prs: PullRequest[]
  plans: PlanFolder[]
  subtasks: Subtask[]
  reasons: string[]
  ticketReasons?: string[]
  missingUiReviews?: string[] | null
  nestedUnder?: string | null
  signals?: { stale: boolean; foreign: boolean; reclaimable: boolean }
}

export type OrphanSubtask = {
  key: string
  url?: string
  status?: string
  issuetype?: string
  parentKey?: string
  parentSummary?: string
}

export type Config = { jiraSite?: string; humanGateChecks?: string[]; repos: Record<string, unknown> }

export type Board = {
  generatedAt: string | number
  items: Item[]
  slots: Slot[]
  idleSlots: Slot[]
  orphanSubtasks: OrphanSubtask[]
  sources: Record<string, Source>
}
