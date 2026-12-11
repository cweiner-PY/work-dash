import { useState } from 'react'
import { Code, Eye, FolderOpen, GitBranch, LayoutList, Monitor, Moon, Play, RefreshCw, Sun, Ticket, ToggleLeft, Users } from 'lucide-react'
import { editorSpec, needsRepoChoice, ownPrOf, repoLabel, reviewSpecOf, shortBranchName, updateBranchSpec } from '@shared/board-display.js'
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import { performAction, type ActionRequest } from '@/board/actions'
import { useBoardContext } from '@/board/board-context'
import type { LaneSummary } from '@/components/app-sidebar'
import { sentenceCase } from '@/lib/text'
import type { Theme } from '@/lib/theme'
import type { Branch, Item } from '@/lib/types'
import type { Tab } from '@/lib/use-stored-tab'

type Filters = { showBacklog: boolean; showStale: boolean }

type CommandPaletteProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  lanes: LaneSummary[]
  filters: Filters
  onFiltersChange: (filters: Filters) => void
  onTabChange: (tab: Tab) => void
  onGoToLane: (laneId: string) => void
  onRevealItem: (item: Item) => void
  tab: Tab
  onRefresh: () => void
  onThemeChange: (theme: Theme) => void
}

type PaletteAction = {
  value: string
  label: string
  icon: typeof Play
  item: Item
  branch: Branch
  request: ActionRequest
}

function branchSuffix(item: Item, branch: Branch) {
  if ((item.branches ?? []).length < 2) return ''
  const name = shortBranchName(item, branch)
  return name ? ` (${name})` : ''
}

function actionsFor(item: Item, config: ReturnType<typeof useBoardContext>['config']): PaletteAction[] {
  const name = item.key ?? item.id
  const repos = Object.keys(config?.repos ?? {})
  return (item.branches ?? []).flatMap((branch, index) => {
    const suffix = branchSuffix(item, branch)
    const id = `${item.id}::${branch.name ?? index}`
    const out: PaletteAction[] = []
    const repoChoice = needsRepoChoice(item, branch) && repos.length > 0
    const add = (key: string, label: string, icon: typeof Play, request: ActionRequest) => {
      out.push({ value: `${label} ${id} ${key}`, label, icon, item, branch, request })
    }

    if (repoChoice) {
      for (const repo of repos) {
        add(`open-${repo}`, `Open ${name} in ${repoLabel(config, repo)}`, FolderOpen,
          { actionKey: 'open', path: '/api/open', body: { repo } })
      }
    } else {
      add('open', `Open ${name}${suffix}`, FolderOpen, { actionKey: 'open', path: '/api/open' })
    }

    const editor = editorSpec(branch, config)
    if (editor) {
      add('editor', `Open ${editor.name} in ${editor.editor}`, Code,
        { actionKey: 'editor', path: '/api/open-editor', refresh: false })
    }

    const review = reviewSpecOf(branch, config)
    if (review) {
      add('review', `${sentenceCase(review.label)} on ${name}`, Eye,
        { actionKey: 'review', path: '/api/review', body: { prNumber: review.prNumber } })
    }

    const update = updateBranchSpec(branch, ownPrOf(branch))
    if (update && !update.disabled) {
      add('update', `${sentenceCase(update.label)} on ${name}${suffix}`, GitBranch, update.action === 'resolve-conflicts'
        ? { actionKey: 'update', path: '/api/open', body: { resolveConflicts: true } }
        : { actionKey: 'update', path: '/api/update-branch' })
    }

    for (const skill of branch.skills ?? []) {
      if (repoChoice) {
        for (const repo of repos) {
          add(`skill-${skill}-${repo}`, `/${skill} on ${name} in ${repoLabel(config, repo)}`, Play,
            { actionKey: `skill:${skill}`, path: '/api/run', body: { skill, repo } })
        }
      } else {
        add(`skill-${skill}`, `/${skill} on ${name}${suffix}`, Play,
          { actionKey: `skill:${skill}`, path: '/api/run', body: { skill } })
      }
    }
    return out
  })
}

function ticketKeywords(item: Item) {
  const branches = item.branches ?? []
  return [
    item.key ?? '',
    ...branches.map((branch) => branch.name ?? ''),
    ...branches.map((branch) => (branch.pr ? `#${branch.pr.number}` : '')),
    ...item.prs.map((pr) => `#${pr.number}`),
  ].filter(Boolean)
}

export function CommandPalette(props: CommandPaletteProps) {
  const { open, onOpenChange, lanes, filters, onFiltersChange, onTabChange, onGoToLane, onRevealItem, tab, onRefresh, onThemeChange } = props
  const { items, config, actionDeps } = useBoardContext()
  const [search, setSearch] = useState('')

  const close = () => {
    onOpenChange(false)
    setSearch('')
  }
  const choose = (effect: () => void) => () => {
    close()
    effect()
  }

  const runAction = async (action: PaletteAction) => {
    close()
    const { hasChoices } = await performAction(action.item, action.branch, actionDeps(action.item), action.request)
    if (hasChoices) onRevealItem(action.item)
  }

  const tickets = items.filter((item) => item.key || item.title)
  const actions = search.trim() ? tickets.flatMap((item) => actionsFor(item, config)) : []

  return (
    <CommandDialog
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(true) : close())}
      title="Jump to a ticket or action"
      description="Search tickets, lanes and actions"
    >
      <CommandInput placeholder="Search tickets, PRs, branches or actions…" value={search} onValueChange={setSearch} />
      <CommandList>
        <CommandEmpty>No tickets or actions match.</CommandEmpty>
        <CommandGroup heading="Go to">
          <CommandItem value="Board" onSelect={choose(() => onTabChange('board'))}><LayoutList />Board</CommandItem>
          {lanes.map((lane) => (
            <CommandItem key={lane.id} value={`Lane ${lane.label}`} onSelect={choose(() => onGoToLane(lane.id))}>
              <LayoutList className="opacity-0" />
              {lane.label}
              <span className="ml-auto text-xs tabular-nums text-muted-foreground">{lane.count}</span>
            </CommandItem>
          ))}
          <CommandItem value="Team" onSelect={choose(() => onTabChange('team'))}><Users />Team</CommandItem>
        </CommandGroup>
        <CommandGroup heading="Tickets">
          {tickets.map((item) => (
            <CommandItem
              key={item.id}
              value={`${item.key ?? item.id} ${item.title ?? ''}`}
              keywords={ticketKeywords(item)}
              onSelect={choose(() => onRevealItem(item))}
            >
              <Ticket />
              <span className="shrink-0 font-mono text-xs text-muted-foreground">{item.key ?? item.id}</span>
              <span className="truncate">{item.title}</span>
            </CommandItem>
          ))}
        </CommandGroup>
        {actions.length > 0 && (
          <CommandGroup heading="Actions">
            {actions.map((action) => (
              <CommandItem key={action.value} value={action.value} onSelect={() => runAction(action)}>
                <action.icon />
                <span className="truncate">{action.label}</span>
              </CommandItem>
            ))}
          </CommandGroup>
        )}
        <CommandGroup heading="View">
          <CommandItem value={tab === 'team' ? 'Refresh team' : 'Refresh board'} onSelect={choose(onRefresh)}>
            <RefreshCw />{tab === 'team' ? 'Refresh team' : 'Refresh board'}
          </CommandItem>
          <CommandItem
            value="Toggle backlog"
            onSelect={choose(() => onFiltersChange({ ...filters, showBacklog: !filters.showBacklog }))}
          >
            <ToggleLeft />{filters.showBacklog ? 'Hide backlog' : 'Show backlog'}
          </CommandItem>
          <CommandItem
            value="Toggle stale slots"
            onSelect={choose(() => onFiltersChange({ ...filters, showStale: !filters.showStale }))}
          >
            <ToggleLeft />{filters.showStale ? 'Hide stale slots' : 'Show stale slots'}
          </CommandItem>
        </CommandGroup>
        <CommandGroup heading="Theme">
          <CommandItem value="Theme light" onSelect={choose(() => onThemeChange('light'))}><Sun />Light</CommandItem>
          <CommandItem value="Theme dark" onSelect={choose(() => onThemeChange('dark'))}><Moon />Dark</CommandItem>
          <CommandItem value="Theme system" onSelect={choose(() => onThemeChange('system'))}><Monitor />System</CommandItem>
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  )
}
