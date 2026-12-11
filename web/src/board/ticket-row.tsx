import { useEffect, useState } from 'react'
import { ChevronRight, HardDrive } from 'lucide-react'
import { uiReviewTag } from '@shared/board-display.js'
import { Badge } from '@/components/ui/badge'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { useBoardContext } from '@/board/board-context'
import { ItemDetail } from '@/board/item-detail'
import { PrChip } from '@/board/pr-chip'
import { statusLabel } from '@/lib/text'
import type { Item, PullRequest } from '@/lib/types'
import { cn } from '@/lib/utils'

function pullRequestsOf(item: Item) {
  const seen = new Map<string, PullRequest>()
  const fromBranches = (item.branches ?? []).map((branch) => branch.pr).filter((pr): pr is PullRequest => pr != null)
  for (const pr of [...fromBranches, ...item.prs]) seen.set(`${pr.repo}#${pr.number}`, pr)
  return [...seen.values()]
}

function checkoutsOf(item: Item) {
  return (item.branches ?? [])
    .map((branch) => branch.slot?.dir.split('/').pop())
    .filter((name): name is string => Boolean(name))
}

type TicketRowProps = { item: Item; urgent: boolean; showStatus: boolean }

function subtasksNeedingYou(item: Item, items: Item[]) {
  if (!item.key) return 0
  return items.filter((other) => other.nestedUnder === item.key
    && (other.branches ?? []).some((branch) => branch.lane === 'needs-you')).length
}

export function TicketRow({ item, urgent, showStatus }: TicketRowProps) {
  const { items, reveal } = useBoardContext()
  const [open, setOpen] = useState(false)
  const urgentSubtasks = subtasksNeedingYou(item, items)
  const uiTag = uiReviewTag(item)

  useEffect(() => {
    if (!reveal) return
    const target = items.find((other) => other.id === reveal.itemId)
    if (target && (target.id === item.id || (item.key && target.nestedUnder === item.key))) setOpen(true)
  }, [reveal, items, item.id, item.key])
  const reasons = item.reasons
  const title = item.title ?? item.id

  return (
    <Collapsible asChild open={open} onOpenChange={setOpen}>
      <li data-item-id={item.id} className={cn(
        'relative scroll-mt-20',
        urgent && 'before:absolute before:inset-y-0 before:left-0 before:z-20 before:w-[3px] before:bg-danger',
        open && 'bg-muted/40',
      )}>
        <div className={cn(
          'relative grid grid-cols-[6rem_minmax(0,1fr)] gap-x-3 gap-y-1 px-4 py-2.5 md:grid-cols-[6rem_minmax(0,1fr)_auto]',
          urgent && 'py-3.5',
        )}>
          <span className="relative z-10 self-center">
            {item.key && (
              <a
                href={item.jira?.url ?? undefined}
                target="_blank"
                rel="noreferrer"
                className="font-mono text-xs font-medium text-muted-foreground hover:text-primary"
              >
                {item.key}
              </a>
            )}
          </span>
          <CollapsibleTrigger
            className="flex min-w-0 items-center gap-1.5 self-center text-left text-sm font-medium after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:rounded-sm focus-visible:after:ring-2 focus-visible:after:ring-ring"
            title={open ? undefined : title}
          >
            <span className={open ? 'break-words' : 'truncate'}>{title}</span>
            <ChevronRight className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform', open && 'rotate-90')} aria-hidden />
          </CollapsibleTrigger>
          <div className="relative z-10 col-start-2 flex flex-wrap items-center gap-2 md:col-start-3 md:row-start-1 md:justify-end">
            {urgentSubtasks > 0 && (
              <span className="rounded bg-danger/10 px-1.5 py-0.5 text-xs font-medium text-danger-ink">
                {urgentSubtasks} {urgentSubtasks === 1 ? 'subtask needs' : 'subtasks need'} you
              </span>
            )}
            {uiTag && (
              <span className="rounded bg-warning/10 px-1.5 py-0.5 text-xs font-medium text-warning-ink">{uiTag}</span>
            )}
            {showStatus && item.jira?.status && <Badge variant="secondary">{statusLabel(item.jira.status)}</Badge>}
            {pullRequestsOf(item).map((pr) => <PrChip key={`${pr.repo}#${pr.number}`} pr={pr} />)}
            {checkoutsOf(item).map((name) => (
              <span key={name} className="inline-flex items-center gap-1 font-mono text-xs text-muted-foreground">
                <HardDrive className="size-3.5" aria-hidden />
                {name}
              </span>
            ))}
          </div>
          {!open && reasons.length > 0 && (
            <p className={cn('col-start-2 truncate text-xs md:col-span-2', urgent ? 'text-danger-ink' : 'text-muted-foreground')}>
              {reasons.join(', ')}
            </p>
          )}
        </div>
        <CollapsibleContent className="px-4 pb-4 md:pl-[calc(1rem+6rem+0.75rem)]">
          <ItemDetail item={item} />
        </CollapsibleContent>
      </li>
    </Collapsible>
  )
}
