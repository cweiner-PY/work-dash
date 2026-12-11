import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { TicketRow } from '@/board/ticket-row'
import { statusLabel } from '@/lib/text'
import type { Item, OrphanSubtask } from '@/lib/types'
import { cn } from '@/lib/utils'

export type DisplayLane = {
  id: string
  label: string
  items: Item[] | null
  subgroups: { label: string; items: Item[] }[] | null
}

export function laneCount(lane: DisplayLane) {
  return lane.items?.length ?? lane.subgroups?.reduce((total, subgroup) => total + subgroup.items.length, 0) ?? 0
}

type RowListProps = { items: Item[]; urgent: boolean; grouped?: boolean; }

function RowList({ items, urgent, grouped = false }: RowListProps) {
  return (
    <ul className="divide-y overflow-hidden rounded-lg border bg-card">
      {items.map((item) => (
        <TicketRow
          key={item.id}
          item={item}
          urgent={urgent}
          showStatus={!grouped || item.jira?.status !== item.statusGroup}
        />
      ))}
    </ul>
  )
}

function LaneHeading({ label, count, urgent = false }: { label: string; count: number; urgent?: boolean }) {
  return (
    <header className="mb-2 flex items-baseline gap-2">
      <h2 className={cn('text-sm font-semibold', urgent && 'text-danger-ink')}>{label}</h2>
      <span className="text-xs tabular-nums text-muted-foreground">{count}</span>
    </header>
  )
}

function LaneSection({ lane }: { lane: DisplayLane }) {
  const urgent = lane.id === 'needs-you'
  return (
    <section id={`lane-${lane.id}`} className="scroll-mt-20">
      <LaneHeading label={lane.label} count={laneCount(lane)} urgent={urgent} />
      {lane.items ? (
        <RowList items={lane.items} urgent={urgent} />
      ) : (
        <div className="flex flex-col gap-4">
          {lane.subgroups?.map((subgroup) => (
            <div key={subgroup.label}>
              <h3 className="mb-1.5 flex items-baseline gap-1.5 text-xs font-medium text-muted-foreground">
                {statusLabel(subgroup.label)}
                <span className="tabular-nums">{subgroup.items.length}</span>
              </h3>
              <RowList items={subgroup.items} urgent={urgent} grouped />
            </div>
          ))}
        </div>
      )}
    </section>
  )
}

function OrphanSubtasks({ subtasks }: { subtasks: OrphanSubtask[] }) {
  return (
    <section id="lane-other-subtasks" className="scroll-mt-20">
      <LaneHeading label="My subtasks elsewhere" count={subtasks.length} />
      <ul className="divide-y overflow-hidden rounded-lg border bg-card">
        {subtasks.map((subtask) => (
          <li key={subtask.key} className="grid grid-cols-[6rem_minmax(0,1fr)] gap-x-3 gap-y-1 px-4 py-2.5 md:grid-cols-[6rem_minmax(0,1fr)_auto]">
            <a
              href={subtask.url ?? undefined}
              target="_blank"
              rel="noreferrer"
              className="self-center font-mono text-xs font-medium text-muted-foreground hover:text-primary"
            >
              {subtask.key}
            </a>
            <span className="self-center truncate text-sm text-muted-foreground">
              Under {subtask.parentKey ?? 'an unknown parent'}{subtask.parentSummary ? `, ${subtask.parentSummary}` : ''}
            </span>
            <div className="col-start-2 flex flex-wrap items-center gap-2 md:col-start-3 md:row-start-1 md:justify-end">
              {subtask.issuetype && <Badge variant="outline">{subtask.issuetype}</Badge>}
              {subtask.status && <Badge variant="secondary">{statusLabel(subtask.status)}</Badge>}
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}

export function BoardView({ lanes, orphanSubtasks }: { lanes: DisplayLane[]; orphanSubtasks: OrphanSubtask[] }) {
  if (!lanes.length && !orphanSubtasks.length) {
    return <p className="text-sm text-muted-foreground">Nothing on your board right now.</p>
  }
  return (
    <div className="flex flex-col gap-8">
      {lanes.map((lane) => <LaneSection key={lane.id} lane={lane} />)}
      {orphanSubtasks.length > 0 && <OrphanSubtasks subtasks={orphanSubtasks} />}
    </div>
  )
}

const SKELETON_TITLE_WIDTHS = ['w-3/5', 'w-2/5', 'w-1/2']

export function BoardSkeleton() {
  return (
    <div className="flex flex-col gap-8" aria-hidden>
      {[3, 2].map((rows, laneIndex) => (
        <section key={laneIndex}>
          <Skeleton className="mb-3 h-4 w-28" />
          <ul className="divide-y overflow-hidden rounded-lg border bg-card">
            {Array.from({ length: rows }, (_, rowIndex) => (
              <li key={rowIndex} className="grid grid-cols-[6rem_minmax(0,1fr)_auto] items-center gap-x-3 px-4 py-3.5">
                <Skeleton className="h-3 w-16" />
                <Skeleton className={cn('h-3.5', SKELETON_TITLE_WIDTHS[rowIndex % SKELETON_TITLE_WIDTHS.length])} />
                <Skeleton className="h-5 w-14" />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}
