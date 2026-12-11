export type Sprint = { id: number; name: string; state: string; start: number; end: number; until?: number }

type SprintRow = { sprintId: number; sprintName: string }

export type VelocityRow = SprintRow & {
  committedPoints: number
  completedPoints: number
  addedPoints: number
  carryoverPoints: number
  removedPoints: number
  committedKeys: string[]
  completedKeys: string[]
  addedKeys: string[]
  carryoverKeys: string[]
  removedKeys: string[]
  unpointedKeys: string[]
}

export type BounceRow = SprintRow & { count: number; byParent: { parentKey: string; count: number; keys: string[] }[] }

export type EscapedRow = SprintRow & {
  escaped: number
  caught: number
  caughtRatio: number | null
  escapedKeys: string[]
  caughtKeys: string[]
  byProductArea: Record<string, { escaped: number; caught: number; escapedKeys: string[]; caughtKeys: string[] }>
}

export type IntakeRow = SprintRow & {
  byProductArea: Record<string, number>
  keysByProductArea: Record<string, string[]>
  byType: Record<string, number>
}

export type CsmTriageRow = SprintRow & { triaged: number; medianHours: number | null; p90Hours: number | null; keys: string[] }
export type OpenCsm = { key: string; summary: string; productArea: string; assignee: string; ageHours: number }
export type OpenEscaped = { key: string; summary: string; productArea: string; issuetype: string; ageDays: number }
export type RepeatRow = SprintRow & { count: number; pairs: { key: string; linkedKey: string }[] }
export type StatusRow = SprintRow & { count: number; medianHours: Record<string, number | null>; keysByStatus?: Record<string, string[]> }
export type BackwardRow = SprintRow & { count: number; moves: { key: string; from: string; to: string; at: number }[] }
export type PrFlowRow = SprintRow & { count: number; medianHoursToFirstReview: number | null; medianSize: number | null }
export type WorkloadRow = { name: string; inFlight: number; keys: string[] }
export type SoloArea = { productArea: string; person: string; keys: string[] }

export type TeamSkill = { name: string; args?: string; needsKeys?: boolean }

export type Team = {
  generatedAt: number
  team: string
  notesDir?: string
  sprints: Sprint[]
  skills?: TeamSkill[]
  github?: { repos: string[]; logins: string[] } | null
  complete?: boolean
  errors?: string[]
  metrics: {
    velocity: VelocityRow[]
    bounceBacks: BounceRow[]
    escapedVsCaught: EscapedRow[]
    bugIntake: IntakeRow[]
    openEscaped: OpenEscaped[]
    csmTriage: CsmTriageRow[]
    openCsm: OpenCsm[]
    repeatBugs: RepeatRow[]
    timeInStatus: StatusRow[]
    backwardMoves: BackwardRow[]
    prFlow: PrFlowRow[]
    workload: WorkloadRow[]
    soloAreas: SoloArea[]
  }
}
