import { LayoutList, Users } from 'lucide-react'
import { slotHolding, sourceChip } from '@shared/board-display.js'
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
} from '@/components/ui/sidebar'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { Slot, Source } from '@/lib/types'
import type { Tab } from '@/lib/use-stored-tab'
import { cn } from '@/lib/utils'

export type LaneSummary = { id: string; label: string; count: number }

type AppSidebarProps = {
  tab: Tab
  onTabChange: (tab: Tab) => void
  lanes: LaneSummary[]
  idleSlots: Slot[]
  sources: Record<string, Source> | null
  syncedAt: string | number | null
}

const SOURCE_LABELS: Record<string, string> = { jira: 'Jira', github: 'GitHub', slots: 'Checkouts', plans: 'Plans' }
const DOT = { ok: 'bg-success', warn: 'bg-warning', bad: 'bg-danger' } as const

function SourceRow({ name, source }: { name: string; source: Source }) {
  const { cls, error } = sourceChip(name, source) as { cls: keyof typeof DOT; error: string | null }
  const row = (
    <div className="flex items-center gap-2 rounded-md px-2 py-1 text-xs">
      <span className={cn('size-2 shrink-0 rounded-full', DOT[cls])} aria-hidden />
      <span>{SOURCE_LABELS[name] ?? name}</span>
      <span className={cn('ml-auto tabular-nums text-muted-foreground', cls !== 'ok' && 'text-foreground')}>
        {source.ok ? `${source.count ?? 0}${source.error ? ', degraded' : ''}` : 'unavailable'}
      </span>
    </div>
  )
  if (!error) return row
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button type="button" className="w-full text-left">{row}</button>
      </TooltipTrigger>
      <TooltipContent side="right" className="max-w-xs">{error}</TooltipContent>
    </Tooltip>
  )
}

function IdleSlotRow({ slot }: { slot: Slot }) {
  const holding = slotHolding(slot)
  return (
    <li className="flex items-baseline gap-2 px-2 py-1 text-xs">
      <span className="font-mono">{slot.dir.split('/').pop()}</span>
      <span className="truncate text-muted-foreground">{holding?.text}</span>
      {slot.dirty && (
        <span className="ml-auto shrink-0 tabular-nums text-warning-ink">{slot.dirtyCount} uncommitted</span>
      )}
    </li>
  )
}

export function AppSidebar({ tab, onTabChange, lanes, idleSlots, sources, syncedAt }: AppSidebarProps) {
  return (
    <Sidebar>
      <SidebarHeader>
        <div className="flex h-10 items-center gap-2 px-2">
          <span className="grid size-6 place-items-center rounded-md bg-primary text-xs font-semibold text-primary-foreground">w</span>
          <span className="font-semibold tracking-tight">work-dash</span>
        </div>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <nav aria-label="Main">
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton isActive={tab === 'board'} aria-current={tab === 'board' ? 'page' : undefined} onClick={() => onTabChange('board')}>
                  <LayoutList />
                  <span>Board</span>
                </SidebarMenuButton>
                {lanes.length > 0 && (
                  <SidebarMenuSub>
                    {lanes.map((lane) => (
                      <SidebarMenuSubItem key={lane.id}>
                        <SidebarMenuSubButton asChild>
                          <a href={`#lane-${lane.id}`} onClick={() => onTabChange('board')}>
                            <span>{lane.label}</span>
                            <span className={cn(
                              'ml-auto rounded-full px-1.5 text-xs tabular-nums',
                              lane.id === 'needs-you' ? 'bg-danger-ink font-medium text-white' : 'text-muted-foreground',
                            )}>
                              {lane.count}
                            </span>
                          </a>
                        </SidebarMenuSubButton>
                      </SidebarMenuSubItem>
                    ))}
                  </SidebarMenuSub>
                )}
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton isActive={tab === 'team'} aria-current={tab === 'team' ? 'page' : undefined} onClick={() => onTabChange('team')}>
                  <Users />
                  <span>Team</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </nav>
        </SidebarGroup>
        {idleSlots.length > 0 && (
          <SidebarGroup>
            <SidebarGroupLabel>Free checkouts</SidebarGroupLabel>
            <SidebarGroupContent>
              <ul>{idleSlots.map((slot) => <IdleSlotRow key={slot.dir} slot={slot} />)}</ul>
            </SidebarGroupContent>
          </SidebarGroup>
        )}
      </SidebarContent>
      <SidebarFooter className="border-t">
        {sources && Object.entries(sources).map(([name, source]) => <SourceRow key={name} name={name} source={source} />)}
        <p className="px-2 pt-1 text-xs text-muted-foreground">
          {syncedAt == null ? 'Not synced yet' : `Updated ${new Date(syncedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`}
        </p>
      </SidebarFooter>
    </Sidebar>
  )
}
