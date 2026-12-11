import type { ReactNode } from 'react'
import { TriangleAlert } from 'lucide-react'
import { csmFlags, formatHours, formatPercent, jqlUrl, prSearchUrl, sprintLabel, sumAcross, topParents } from '@shared/team-format.js'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Card, CardContent, CardDescription, CardHeader } from '@/components/ui/card'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { ExternalLink, JiraCount, KeyLink, KeyList } from '@/team/team-links'
import { SprintOverview } from '@/team/sprint-overview'
import { TeamSection } from '@/team/team-section'
import { SprintBarChart, type Series } from '@/team/sprint-bar-chart'
import { TeamSkills } from '@/team/team-skills'
import { TeamTable } from '@/team/team-table'
import type { BounceRow, EscapedRow, IntakeRow, Team, VelocityRow } from '@/team/types'

type AreaCounts = Record<string, { escaped: number; caught: number; escapedKeys: string[]; caughtKeys: string[] }>

const COMMITTED: Series<VelocityRow> = { key: 'committed', label: 'Committed', color: 'var(--chart-1)', value: (row) => row.committedPoints, keys: (row) => row.committedKeys }
const COMPLETED: Series<VelocityRow> = { key: 'completed', label: 'Completed', color: 'var(--chart-2)', value: (row) => row.completedPoints, keys: (row) => row.completedKeys }
const ESCAPED: Series<EscapedRow> = { key: 'escaped', label: 'Escaped', color: 'var(--chart-1)', value: (row) => row.escaped, keys: (row) => row.escapedKeys }
const CAUGHT: Series<EscapedRow> = { key: 'caught', label: 'Caught in dev', color: 'var(--chart-2)', value: (row) => row.caught, keys: (row) => row.caughtKeys }
const BOUNCES: Series<BounceRow> = { key: 'bounces', label: 'Bug sub-tasks', color: 'var(--chart-1)', value: (row) => row.count, keys: (row) => row.byParent.flatMap((group) => group.keys) }

const CLICK_HINT = 'Click a bar to open its tickets in Jira.'

function Panel({ title, description, children, className }: { title: ReactNode; description?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <Card className={`min-w-0 gap-4 py-5 ${className ?? ''}`}>
      <CardHeader className="px-5">
        <h3 className="text-sm leading-none font-semibold">{title}</h3>
        {description && <CardDescription>{description}</CardDescription>}
      </CardHeader>
      <CardContent className="flex flex-col gap-4 px-5">{children}</CardContent>
    </Card>
  )
}

function Grid({ children }: { children: ReactNode }) {
  return <div className="grid items-start gap-4 lg:grid-cols-2">{children}</div>
}

function SubHeading({ children }: { children: ReactNode }) {
  return <h4 className="flex flex-wrap items-center gap-2 text-sm font-medium">{children}</h4>
}

export function TeamView({ team, jiraSite }: { team: Team; jiraSite: string }) {
  const { sprints, metrics } = team
  const labels = sprints.map((sprint) => sprintLabel(sprint.name))
  const sprintHeaders = ['', ...labels]

  const areas = sumAcross(metrics.escapedVsCaught, (row: EscapedRow) => row.byProductArea) as AreaCounts
  const intakeTotals = sumAcross(metrics.bugIntake, (row: IntakeRow) => row.keysByProductArea) as Record<string, string[]>
  const intakeAreas = [...new Set(metrics.bugIntake.flatMap((row) => Object.keys(row.byProductArea)))]
    .sort((left, right) => (intakeTotals[right]?.length ?? 0) - (intakeTotals[left]?.length ?? 0))
  const types = sumAcross(metrics.bugIntake, (row: IntakeRow) => row.byType) as Record<string, number>
  const flagged = metrics.openCsm.filter((row) => csmFlags(row).length)
  const statuses = Object.keys(metrics.timeInStatus[0]?.medianHours ?? {})

  return (
    <div className="flex flex-col gap-6">
      {(team.errors?.length ?? 0) > 0 && (
        <Alert>
          <TriangleAlert className="text-warning-ink" />
          <AlertTitle>Some team data is incomplete</AlertTitle>
          <AlertDescription>
            <ul>{team.errors?.map((line) => <li key={line}>{line}</li>)}</ul>
          </AlertDescription>
        </Alert>
      )}

      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Tooltip>
          <TooltipTrigger asChild>
            <h2 tabIndex={0} className="rounded-sm text-xs font-medium text-muted-foreground">Pod-lead skills</h2>
          </TooltipTrigger>
          <TooltipContent>Each opens Claude in {team.notesDir ?? 'the pod notes folder'}.</TooltipContent>
        </Tooltip>
        <TeamSkills skills={team.skills ?? []} />
      </div>

      <SprintOverview team={team} jiraSite={jiraSite} />

      <TeamSection id="trends" title="Trends" summary={`Velocity, bugs, CSM triage, waits and PR flow over the last ${sprints.length} sprints`}>
        <Grid>
        <Panel title="Velocity" description={`Story points on the pod at sprint start vs. done by sprint end. ${CLICK_HINT}`}>
          <SprintBarChart title="Velocity per sprint" sprints={sprints} rows={metrics.velocity} series={[COMMITTED, COMPLETED]} jiraSite={jiraSite} />
          <TeamTable headers={sprintHeaders} numeric={[-1]} rows={[
            { key: 'committed', cells: ['Committed', ...metrics.velocity.map((row) => <JiraCount jiraSite={jiraSite} keys={row.committedKeys} value={row.committedPoints} />)] },
            { key: 'completed', cells: ['Completed', ...metrics.velocity.map((row) => <JiraCount jiraSite={jiraSite} keys={row.completedKeys} value={row.completedPoints} />)] },
            { key: 'added', cells: ['Added mid-sprint', ...metrics.velocity.map((row) => <JiraCount jiraSite={jiraSite} keys={row.addedKeys} value={row.addedPoints} />)] },
            { key: 'carried', cells: ['Carried over', ...metrics.velocity.map((row) => <JiraCount jiraSite={jiraSite} keys={row.carryoverKeys} value={row.carryoverPoints} />)] },
            { key: 'pulled', cells: ['Pulled from sprint', ...metrics.velocity.map((row) => <JiraCount jiraSite={jiraSite} keys={row.removedKeys} value={row.removedPoints} />)] },
            { key: 'unpointed', cells: ['Unpointed tickets', ...metrics.velocity.map((row) => <JiraCount jiraSite={jiraSite} keys={row.unpointedKeys} />)] },
          ]} />
        </Panel>
        <Panel title="Bounce-backs" description={`Bug sub-tasks created under the pod's stories. ${CLICK_HINT}`}>
          <SprintBarChart title="Bug sub-tasks per sprint" sprints={sprints} rows={metrics.bounceBacks} series={[BOUNCES]} jiraSite={jiraSite} />
          <TeamTable headers={sprintHeaders} numeric={[-1]} rows={[
            { key: 'bounces', cells: ['Bug sub-tasks', ...metrics.bounceBacks.map((row) => <JiraCount jiraSite={jiraSite} keys={BOUNCES.keys?.(row)} value={row.count} />)] },
          ]} />
          <TeamTable headers={['Most bounced', 'Sub-tasks']} numeric={[1]} rows={topParents(metrics.bounceBacks).map((row) => ({
            key: row.parentKey,
            cells: [<KeyLink jiraSite={jiraSite} issueKey={row.parentKey} />, row.count],
          }))} />
        </Panel>
        </Grid>
        <Grid>
        <Panel title="Escaped vs. caught" description={`Escaped: Bug and CSM Reported Bug landing on the pod. Caught: Bug Sub-task. ${CLICK_HINT}`}>
          <SprintBarChart title="Escaped vs. caught bugs" sprints={sprints} rows={metrics.escapedVsCaught} series={[ESCAPED, CAUGHT]} jiraSite={jiraSite} />
          <TeamTable headers={sprintHeaders} numeric={[-1]} rows={[
            { key: 'escaped', cells: ['Escaped', ...metrics.escapedVsCaught.map((row) => <JiraCount jiraSite={jiraSite} keys={row.escapedKeys} value={row.escaped} />)] },
            { key: 'caught', cells: ['Caught in dev', ...metrics.escapedVsCaught.map((row) => <JiraCount jiraSite={jiraSite} keys={row.caughtKeys} value={row.caught} />)] },
            { key: 'ratio', cells: ['Caught ratio', ...metrics.escapedVsCaught.map((row) => formatPercent(row.caughtRatio))] },
          ]} />
        </Panel>
        <Panel title="CSM triage" description="From landing on the pod until converted to Bug or closed.">
          <TeamTable headers={sprintHeaders} numeric={[-1]} rows={[
            { key: 'triaged', cells: ['Triaged', ...metrics.csmTriage.map((row) => <JiraCount jiraSite={jiraSite} keys={row.keys} />)] },
            { key: 'median', cells: ['Median', ...metrics.csmTriage.map((row) => formatHours(row.medianHours))] },
            { key: 'p90', cells: ['p90', ...metrics.csmTriage.map((row) => formatHours(row.p90Hours))] },
          ]} />
          <SubHeading>
            Still CSM Reported Bug ({metrics.openCsm.length})
            {flagged.length > 0 && (
              <ExternalLink
                href={jqlUrl(jiraSite, flagged.map((row) => row.key))}
                title="Waiting over 30 days or with no assignee. Click to open them in Jira."
                className="inline-flex items-center gap-1 rounded-md bg-destructive/10 px-1.5 py-0.5 text-xs font-medium text-danger-ink"
              >
                <TriangleAlert className="size-3" />
                {flagged.length} need attention
              </ExternalLink>
            )}
          </SubHeading>
          <TeamTable headers={['Ticket', 'Summary', 'Area', 'Assignee', 'Waiting', 'Flag']} numeric={[4]} empty="None open." rows={metrics.openCsm.map((row) => {
            const flags = csmFlags(row)
            return {
              key: row.key,
              flagged: flags.length > 0,
              cells: [
                <KeyLink jiraSite={jiraSite} issueKey={row.key} />,
                row.summary,
                row.productArea,
                row.assignee,
                formatHours(row.ageHours),
                flags.length ? <span className="inline-flex items-center gap-1 text-xs whitespace-nowrap text-danger-ink"><TriangleAlert className="size-3 shrink-0" />{flags.join(', ')}</span> : '',
              ],
            }
          })} />
        </Panel>
        </Grid>
        <Grid>
        <Panel className="lg:col-span-2" title="Bug intake by Product Area" description="Escaped bugs landing on the pod, per sprint.">
          <TeamTable headers={['Product Area', ...labels, 'Total']} numeric={[-1]} rows={intakeAreas.map((area) => ({
            key: area,
            cells: [
              area,
              ...metrics.bugIntake.map((row) => <JiraCount jiraSite={jiraSite} keys={row.keysByProductArea[area]} />),
              <JiraCount jiraSite={jiraSite} keys={intakeTotals[area]} />,
            ],
          }))} />
          <TeamTable headers={['Type as it landed', 'Total']} numeric={[1]} rows={Object.entries(types).map(([type, count]) => ({ key: type, cells: [type, count] }))} />
        </Panel>
        </Grid>
        <Grid>
        <Panel title="Where tickets wait" description="Median time in each status for tickets done in the sprint.">
          <TeamTable headers={['Status', ...labels]} numeric={[-1]} rows={statuses.map((name) => ({
            key: name,
            cells: [name, ...metrics.timeInStatus.map((row) => {
              const keys = row.keysByStatus?.[name]
              return (
                <ExternalLink quiet href={jqlUrl(jiraSite, keys)} title={keys?.length ? `Open the ${keys.length} tickets behind this median in Jira` : null}>
                  {formatHours(row.medianHours[name])}
                </ExternalLink>
              )
            })],
          }))} />
        </Panel>
        <Panel title="PR flow" description="Merged PRs on pod tickets, by the sprint they merged in.">
          <TeamTable headers={sprintHeaders} numeric={[-1]} rows={[
            { key: 'merged', cells: ['Merged', ...metrics.prFlow.map((row, index) => (team.github && row.count
              ? (
                <ExternalLink
                  quiet
                  href={prSearchUrl(team.github, sprints[index])}
                  title="Search GitHub for the pod's merged PRs in this sprint. GitHub can't filter to pod tickets, so it may list a few more."
                >
                  {row.count}
                </ExternalLink>
              )
              : row.count))] },
            { key: 'review', cells: ['To first review', ...metrics.prFlow.map((row) => formatHours(row.medianHoursToFirstReview))] },
            { key: 'size', cells: ['Median size (lines)', ...metrics.prFlow.map((row) => row.medianSize ?? '—')] },
          ]} />
        </Panel>
        </Grid>
      </TeamSection>

      <TeamSection id="detail" title="Detail" summary="Product areas, open escaped bugs, single-person areas, repeat bugs, backward moves">
        <Grid>
        <Panel title="Escaped and caught by Product Area" description="Totals across the window.">
          <TeamTable headers={['Product Area', 'Escaped', 'Caught']} numeric={[1, 2]} rows={Object.entries(areas)
            .sort((left, right) => right[1].escaped - left[1].escaped)
            .map(([area, counts]) => ({
              key: area,
              cells: [area, <JiraCount jiraSite={jiraSite} keys={counts.escapedKeys} />, <JiraCount jiraSite={jiraSite} keys={counts.caughtKeys} />],
            }))} />
        </Panel>
        <Panel title={`Open escaped bugs (${metrics.openEscaped.length})`}>
          <TeamTable headers={['Ticket', 'Summary', 'Area', 'Age']} numeric={[3]} empty="None open." rows={metrics.openEscaped.map((row) => ({
            key: row.key,
            cells: [<KeyLink jiraSite={jiraSite} issueKey={row.key} />, row.summary, row.productArea, `${row.ageDays}d`],
          }))} />
        </Panel>
        </Grid>
        <Grid>
        <Panel title="Single-person areas" description="Product Areas where only one person was assignee or PR author this window.">
          <TeamTable headers={['Product Area', 'Person', 'Tickets']} rows={metrics.soloAreas.map((row) => ({
            key: `${row.productArea}::${row.person}`,
            cells: [row.productArea, row.person, <KeyList jiraSite={jiraSite} keys={row.keys} />],
          }))} />
        </Panel>
        <Panel title="Repeat bugs" description="Bugs linked to a ticket that was already done.">
          <TeamTable headers={sprintHeaders} numeric={[-1]} rows={[
            { key: 'count', cells: ['Count', ...metrics.repeatBugs.map((row) => <JiraCount jiraSite={jiraSite} keys={row.pairs.map((pair) => pair.key)} />)] },
          ]} />
          <TeamTable headers={['Bug', 'Linked done ticket']} empty="No repeat bugs this window." rows={metrics.repeatBugs.flatMap((row) => row.pairs).map((pair) => ({
            key: `${pair.key}::${pair.linkedKey}`,
            cells: [<KeyLink jiraSite={jiraSite} issueKey={pair.key} />, <KeyLink jiraSite={jiraSite} issueKey={pair.linkedKey} />],
          }))} />
        </Panel>
        </Grid>
        <Grid>
        <Panel title="Backward moves" description="Status moved back down the flow. Usually a mis-click; not used in other metrics.">
          <TeamTable headers={sprintHeaders} numeric={[-1]} rows={[
            { key: 'count', cells: ['Count', ...metrics.backwardMoves.map((row) => (
              <JiraCount jiraSite={jiraSite} keys={[...new Set(row.moves.map((move) => move.key))]} value={row.count} />
            ))] },
          ]} />
          <TeamTable headers={['Ticket', 'From', 'To']} empty="No backward moves this window." rows={metrics.backwardMoves.flatMap((row) => row.moves).map((move) => ({
            key: `${move.key}::${move.at}`,
            cells: [<KeyLink jiraSite={jiraSite} issueKey={move.key} />, move.from, move.to],
          }))} />
        </Panel>
        </Grid>
      </TeamSection>
    </div>
  )
}
