import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import { CircleAlert, TriangleAlert } from 'lucide-react'
import { groupForDisplay } from '@shared/board-display.js'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { SidebarInset, SidebarProvider } from '@/components/ui/sidebar'
import { TooltipProvider } from '@/components/ui/tooltip'
import { AppSidebar, type LaneSummary } from '@/components/app-sidebar'
import { CommandPalette } from '@/components/command-palette'
import { Toaster } from '@/components/toaster'
import { TopBar } from '@/components/top-bar'
import { BoardProvider, type RevealRequest } from '@/board/board-context'
import { BoardSkeleton, BoardView, laneCount, type DisplayLane } from '@/board/board-view'
import { useTheme } from '@/lib/theme'
import type { Item } from '@/lib/types'
import { useConfig } from '@/lib/use-config'
import { useBoard } from '@/lib/use-board'
import { useStoredTab } from '@/lib/use-stored-tab'
import { TeamSkeleton } from '@/team/team-skeleton'
import { useTeam } from '@/team/use-team'

const TeamView = lazy(() => import('@/team/team-view').then((module) => ({ default: module.TeamView })))

const SOURCE_LABELS: Record<string, string> = { jira: 'Jira', github: 'GitHub', slots: 'Checkouts', plans: 'Plans' }

function scrollToSelector(selector: string) {
  setTimeout(() => {
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    document.querySelector(selector)?.scrollIntoView({ block: 'start', behavior: reduceMotion ? 'auto' : 'smooth' })
  }, 150)
}

export function App() {
  const [tab, setTab] = useStoredTab()
  const { theme, setTheme } = useTheme()
  const [filters, setFilters] = useState({ showBacklog: false, showStale: false })
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [reveal, setReveal] = useState<RevealRequest>(null)
  const { board, syncedAt, error, refreshStartedAt, refresh } = useBoard({ active: tab === 'board' })
  const teamState = useTeam({ active: tab === 'team' })
  const config = useConfig()

  const grouped = useMemo(() => (board ? groupForDisplay(board.items, filters) : null), [board, filters])
  const displayLanes: DisplayLane[] = grouped?.lanes ?? []
  const orphanSubtasks = board?.orphanSubtasks ?? []
  const lanes: LaneSummary[] = displayLanes.map((lane) => ({ id: lane.id, label: lane.label, count: laneCount(lane) }))
  if (orphanSubtasks.length) lanes.push({ id: 'other-subtasks', label: 'My subtasks elsewhere', count: orphanSubtasks.length })
  const hidden = grouped?.hidden ?? { backlog: 0, stale: 0, total: 0 }
  const sourceErrors = Object.entries(board?.sources ?? {}).filter(([, source]) => source.error)

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() === 'k' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault()
        setPaletteOpen((open) => !open)
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [])

  const revealItem = useCallback((item: Item) => {
    const items = board?.items ?? []
    const top = item.nestedUnder ? items.find((other) => other.key === item.nestedUnder) ?? item : item
    const visibleIds = new Set(displayLanes.flatMap((lane) => [
      ...(lane.items ?? []),
      ...(lane.subgroups ?? []).flatMap((subgroup) => subgroup.items),
    ]).map((visible) => visible.id))
    if (!visibleIds.has(top.id)) {
      setFilters((current) => ({
        showBacklog: current.showBacklog || top.lane === 'backlog',
        showStale: current.showStale || Boolean(top.signals?.stale || top.signals?.foreign),
      }))
    }
    setTab('board')
    setReveal({ itemId: item.id, nonce: Date.now() })
    scrollToSelector(`[data-item-id="${CSS.escape(item.id)}"]`)
  }, [board, displayLanes, setTab])

  const goToLane = useCallback((laneId: string) => {
    setTab('board')
    scrollToSelector(`#lane-${CSS.escape(laneId)}`)
  }, [setTab])

  return (
    <TooltipProvider>
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-md focus:bg-background focus:px-3 focus:py-2 focus:text-sm focus:shadow-md focus:ring-2 focus:ring-ring"
      >
        Skip to {tab === 'board' ? 'board' : 'team metrics'}
      </a>
      <BoardProvider items={board?.items ?? []} config={config} refresh={refresh} reveal={reveal}>
        <SidebarProvider>
          <AppSidebar
            tab={tab}
            onTabChange={setTab}
            lanes={lanes}
            idleSlots={board?.idleSlots ?? []}
            sources={board?.sources ?? null}
            syncedAt={syncedAt}
          />
          <SidebarInset className="min-w-0">
            <TopBar
              tab={tab}
              filters={filters}
              onFiltersChange={setFilters}
              refreshStartedAt={tab === 'team' ? teamState.refreshStartedAt : refreshStartedAt}
              onRefresh={tab === 'team' ? teamState.refresh : refresh}
              theme={theme}
              onThemeChange={setTheme}
              onOpenPalette={() => setPaletteOpen(true)}
            />
            <div id="main-content" tabIndex={-1} className="flex w-full max-w-6xl flex-col gap-4 p-6 outline-none">
              {tab === 'board' ? (
                <>
                  {error && (
                    <Alert variant="destructive">
                      <CircleAlert />
                      <AlertTitle>{error}</AlertTitle>
                      <AlertDescription>The board below is from the last successful refresh.</AlertDescription>
                    </Alert>
                  )}
                  {sourceErrors.length > 0 && (
                    <Alert>
                      <TriangleAlert className="text-warning-ink" />
                      <AlertTitle>Some sources are incomplete</AlertTitle>
                      <AlertDescription>
                        <ul>
                          {sourceErrors.map(([name, source]) => (
                            <li key={name}>{SOURCE_LABELS[name] ?? name}: {source.error}</li>
                          ))}
                        </ul>
                      </AlertDescription>
                    </Alert>
                  )}
                  {!board && !error && (
                    <>
                      <p role="status" className="text-sm text-muted-foreground">Collecting from Jira, GitHub and your checkouts…</p>
                      <BoardSkeleton />
                    </>
                  )}
                  {hidden.total > 0 && (
                    <p className="text-sm text-muted-foreground">
                      Hiding {[hidden.backlog && `${hidden.backlog} backlog`, hidden.stale && `${hidden.stale} stale`].filter(Boolean).join(' and ')}{' '}
                      {hidden.total === 1 ? 'item' : 'items'}.
                    </p>
                  )}
                  {board && <BoardView lanes={displayLanes} orphanSubtasks={orphanSubtasks} />}
                </>
              ) : (
                <>
                  {teamState.error && (
                    <Alert variant="destructive">
                      <CircleAlert />
                      <AlertTitle>{teamState.error}</AlertTitle>
                      {teamState.team && <AlertDescription>The metrics below are from the last successful refresh.</AlertDescription>}
                    </Alert>
                  )}
                  {!teamState.team && !teamState.error && (
                    <>
                      <p role="status" className="text-sm text-muted-foreground">Collecting sprints, ticket history and merged PRs…</p>
                      <TeamSkeleton />
                    </>
                  )}
                  {teamState.team && (
                    <>
                      <p className="text-sm text-muted-foreground">
                        {teamState.team.team}, last {teamState.team.sprints.length} sprints. Built at{' '}
                        {new Date(teamState.team.generatedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.
                      </p>
                      <Suspense fallback={<TeamSkeleton />}>
                        <TeamView team={teamState.team} jiraSite={config?.jiraSite ?? ''} />
                      </Suspense>
                    </>
                  )}
                </>
              )}
            </div>
          </SidebarInset>
        </SidebarProvider>
        <CommandPalette
          open={paletteOpen}
          onOpenChange={setPaletteOpen}
          lanes={lanes}
          filters={filters}
          onFiltersChange={setFilters}
          onTabChange={setTab}
          onGoToLane={goToLane}
          onRevealItem={revealItem}
          tab={tab}
          onRefresh={tab === 'team' ? teamState.refresh : refresh}
          onThemeChange={setTheme}
        />
      </BoardProvider>
      <Toaster />
    </TooltipProvider>
  )
}
