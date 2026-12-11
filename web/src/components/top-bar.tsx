import { Search } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Separator } from '@/components/ui/separator'
import { SidebarTrigger } from '@/components/ui/sidebar'
import { Switch } from '@/components/ui/switch'
import { RefreshButton } from '@/components/refresh-button'
import { ThemeToggle } from '@/components/theme-toggle'
import type { Theme } from '@/lib/theme'
import type { Tab } from '@/lib/use-stored-tab'

type Filters = { showBacklog: boolean; showStale: boolean }

type TopBarProps = {
  tab: Tab
  filters: Filters
  onFiltersChange: (filters: Filters) => void
  refreshStartedAt: number | null
  onRefresh: () => void
  theme: Theme
  onThemeChange: (theme: Theme) => void
  onOpenPalette: () => void
}

function SwitchField({ id, label, checked, onChange }: { id: string; label: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <div className="flex items-center gap-2">
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
      <Label htmlFor={id} className="font-normal text-muted-foreground">{label}</Label>
    </div>
  )
}

export function TopBar({ tab, filters, onFiltersChange, refreshStartedAt, onRefresh, theme, onThemeChange, onOpenPalette }: TopBarProps) {
  return (
    <header className="sticky top-0 z-30 flex h-14 shrink-0 items-center gap-3 border-b bg-background/90 px-4 backdrop-blur">
      <SidebarTrigger className="-ml-1" />
      <Separator orientation="vertical" className="data-[orientation=vertical]:h-5" />
      <h1 className="text-sm font-semibold">{tab === 'board' ? 'Board' : 'Team'}</h1>
      <Button
        variant="outline"
        size="sm"
        onClick={onOpenPalette}
        aria-label="Jump to a ticket or action"
        className="ml-2 w-9 justify-start gap-2 px-2.5 font-normal text-muted-foreground md:w-64"
      >
        <Search />
        <span className="hidden md:inline">Jump to a ticket or action</span>
        <kbd className="ml-auto hidden rounded border bg-muted px-1.5 font-sans text-[11px] md:inline">⌘K</kbd>
      </Button>
      <div className="ml-auto flex items-center gap-5">
        {tab === 'board' && (
          <div className="hidden items-center gap-5 sm:flex">
            <SwitchField id="show-backlog" label="Backlog" checked={filters.showBacklog}
              onChange={(showBacklog) => onFiltersChange({ ...filters, showBacklog })} />
            <SwitchField id="show-stale" label="Stale slots" checked={filters.showStale}
              onChange={(showStale) => onFiltersChange({ ...filters, showStale })} />
          </div>
        )}
        <RefreshButton startedAt={refreshStartedAt} onRefresh={onRefresh} />
        <ThemeToggle theme={theme} onThemeChange={onThemeChange} />
      </div>
    </header>
  )
}
