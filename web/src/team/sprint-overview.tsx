import type { ReactNode } from 'react'
import { Bug, RotateCcw, TriangleAlert } from 'lucide-react'
import { csmFlags, jqlUrl, sprintLabel } from '@shared/team-format.js'
import { Card, CardContent } from '@/components/ui/card'
import { ExternalLink, JiraCount } from '@/team/team-links'
import type { Team } from '@/team/types'

const DAY_MS = 24 * 60 * 60 * 1000

function sprintDays(start: number, end: number, now: number) {
  const total = Math.max(1, Math.round((end - start) / DAY_MS))
  const day = Math.min(total, Math.max(1, Math.floor((now - start) / DAY_MS) + 1))
  return { day, total }
}

const plural = (count: number, one: string, many: string) => (count === 1 ? one : many)

function Stat({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="text-sm font-medium tabular-nums">{children}</span>
    </div>
  )
}

type Attention = { key: string; icon: typeof Bug; className: string; text: string; keys: string[] }

export function SprintOverview({ team, jiraSite }: { team: Team; jiraSite: string }) {
  const { sprints, metrics } = team
  const activeIndex = sprints.findIndex((sprint) => sprint.state === 'active')
  const index = activeIndex === -1 ? sprints.length - 1 : activeIndex
  const sprint = sprints[index]
  if (!sprint) return null

  const velocity = metrics.velocity[index]
  const committed = velocity?.committedPoints ?? 0
  const completed = velocity?.completedPoints ?? 0
  const donePercent = committed ? Math.min(100, Math.round((completed / committed) * 100)) : 0
  const days = activeIndex === -1 ? null : sprintDays(sprint.start, sprint.end, Date.now())
  const elapsedPercent = days ? Math.round((days.day / days.total) * 100) : null

  const flagged = metrics.openCsm.filter((row) => csmFlags(row).length).map((row) => row.key)
  const escapedKeys = metrics.escapedVsCaught[index]?.escapedKeys ?? []
  const bounceKeys = metrics.bounceBacks[index]?.byParent.flatMap((group) => group.keys) ?? []
  const attention: Attention[] = [
    flagged.length && {
      key: 'csm', icon: TriangleAlert, className: 'text-danger-ink', keys: flagged,
      text: `${flagged.length} CSM ${plural(flagged.length, 'ticket', 'tickets')} waiting over 30 days or unassigned`,
    },
    escapedKeys.length && {
      key: 'escaped', icon: Bug, className: 'text-warning-ink', keys: escapedKeys,
      text: `${escapedKeys.length} escaped ${plural(escapedKeys.length, 'bug', 'bugs')} landed this sprint`,
    },
    bounceKeys.length && {
      key: 'bounces', icon: RotateCcw, className: 'text-warning-ink', keys: bounceKeys,
      text: `${bounceKeys.length} bug ${plural(bounceKeys.length, 'sub-task', 'sub-tasks')} filed under the pod's stories`,
    },
  ].filter((entry): entry is Attention => Boolean(entry))

  return (
    <Card className="gap-5 py-5">
      <CardContent className="flex flex-col gap-5 px-5">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h2 className="text-sm font-semibold">
            {activeIndex === -1 ? 'Last sprint' : 'This sprint'}: {sprintLabel(sprint.name)}
          </h2>
          {days && <span className="text-sm text-muted-foreground tabular-nums">Day {days.day} of {days.total}</span>}
        </div>

        <div className="flex flex-col gap-2">
          <p className="flex items-baseline gap-2">
            <span className="text-2xl font-semibold tabular-nums">{completed}</span>
            <span className="text-sm text-muted-foreground">of {committed} committed points done</span>
          </p>
          <div
            className="relative h-2 rounded-full bg-muted"
            role="img"
            aria-label={`${donePercent}% of committed points done${elapsedPercent != null ? `, ${elapsedPercent}% of the sprint gone` : ''}`}
          >
            <div className="h-full rounded-full bg-primary" style={{ width: `${donePercent}%` }} />
            {elapsedPercent != null && (
              <div className="absolute -top-1 -bottom-1 w-0.5 rounded-full bg-foreground" style={{ left: `${elapsedPercent}%` }} aria-hidden />
            )}
          </div>
          {elapsedPercent != null && (
            <p className="text-xs text-muted-foreground">The dark tick shows how far through the sprint we are ({elapsedPercent}%).</p>
          )}
        </div>

        {velocity && (
          <div className="flex flex-wrap gap-x-8 gap-y-3">
            <Stat label="Added mid-sprint"><JiraCount jiraSite={jiraSite} keys={velocity.addedKeys} value={velocity.addedPoints} /> pts</Stat>
            <Stat label="Carried in"><JiraCount jiraSite={jiraSite} keys={velocity.carryoverKeys} value={velocity.carryoverPoints} /> pts</Stat>
            <Stat label="Pulled out"><JiraCount jiraSite={jiraSite} keys={velocity.removedKeys} value={velocity.removedPoints} /> pts</Stat>
            <Stat label="Unpointed"><JiraCount jiraSite={jiraSite} keys={velocity.unpointedKeys} /> {plural(velocity.unpointedKeys.length, 'ticket', 'tickets')}</Stat>
          </div>
        )}

        <div className="grid gap-5 md:grid-cols-2">
          <div className="flex flex-col gap-2">
            <h3 className="text-xs font-medium text-muted-foreground">Needs attention</h3>
            {attention.length ? (
              <ul className="flex flex-col gap-1.5">
                {attention.map((entry) => (
                  <li key={entry.key} className="flex items-start gap-2 text-sm">
                    <entry.icon className={`mt-0.5 size-4 shrink-0 ${entry.className}`} aria-hidden />
                    <ExternalLink quiet href={jqlUrl(jiraSite, entry.keys)} title="Open them in Jira">{entry.text}</ExternalLink>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">Nothing flagged right now.</p>
            )}
          </div>
          <div className="flex flex-col gap-2">
            <h3 className="text-xs font-medium text-muted-foreground">In flight by person</h3>
            <ul className="flex flex-wrap gap-x-5 gap-y-1.5">
              {metrics.workload.map((row) => (
                <li key={row.name} className="text-sm">
                  <ExternalLink quiet href={jqlUrl(jiraSite, row.keys)} title={row.keys.length ? `Open ${row.name}'s in-flight tickets in Jira` : null}>
                    {row.name}
                  </ExternalLink>{' '}
                  <span className="font-medium tabular-nums">{row.inFlight}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </CardContent>
    </Card>
  )
}
