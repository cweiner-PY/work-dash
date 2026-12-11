import { useEffect, useState } from 'react'
import { ChevronRight, ListTree } from 'lucide-react'
import { summarizeSubtasks } from '@shared/board-display.js'
import { Badge } from '@/components/ui/badge'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { useBoardContext } from '@/board/board-context'
import { ItemDetail } from '@/board/item-detail'
import { statusLabel } from '@/lib/text'
import type { Item, Subtask } from '@/lib/types'
import { cn } from '@/lib/utils'

const hasLane = (child: Item) => (child.branches ?? []).some((branch) => branch.lane)
const needsYou = (child: Item) => (child.branches ?? []).some((branch) => branch.lane === 'needs-you')

function SubtaskLine({ subtask, done, child }: { subtask: Subtask; done: boolean; child?: Item }) {
  return (
    <span className={cn('flex min-w-0 flex-1 items-center gap-3 text-xs', done && 'opacity-60')}>
      <a
        href={subtask.url ?? undefined}
        target="_blank"
        rel="noreferrer"
        onClick={(event) => event.stopPropagation()}
        className="shrink-0 font-mono font-medium text-muted-foreground hover:text-primary"
      >
        {subtask.key}
      </a>
      <span className="min-w-0 truncate">{subtask.summary}</span>
      <span className="ml-auto flex shrink-0 items-center gap-2">
        {child && needsYou(child) && <span className="rounded bg-danger/10 px-1.5 py-0.5 text-xs font-medium text-danger-ink">Needs you</span>}
        {subtask.issuetype && subtask.issuetype !== 'Sub-task' && <Badge variant="outline">{subtask.issuetype}</Badge>}
        {subtask.status && <Badge variant="secondary">{statusLabel(subtask.status)}</Badge>}
        <span className="w-24 truncate text-right text-muted-foreground">{subtask.assignee ?? 'Unassigned'}</span>
      </span>
    </span>
  )
}

function SubtaskRow({ subtask, done, child }: { subtask: Subtask; done: boolean; child?: Item }) {
  const { reveal } = useBoardContext()
  const [open, setOpen] = useState(() => (child ? hasLane(child) : false))

  useEffect(() => {
    if (child && reveal?.itemId === child.id) setOpen(true)
  }, [reveal, child])
  if (!child) {
    return <li className="flex items-center py-1.5 pl-5.5"><SubtaskLine subtask={subtask} done={done} /></li>
  }
  return (
    <li data-item-id={child.id} className="scroll-mt-20">
      <Collapsible open={open} onOpenChange={setOpen}>
        <CollapsibleTrigger className="flex w-full items-center gap-2 py-1.5 text-left">
          <ChevronRight className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform', open && 'rotate-90')} aria-hidden />
          <SubtaskLine subtask={subtask} done={done} child={child} />
        </CollapsibleTrigger>
        <CollapsibleContent className="mb-2 ml-5.5 rounded-md border bg-background p-3">
          <ItemDetail item={child} nested />
        </CollapsibleContent>
      </Collapsible>
    </li>
  )
}

export function SubtaskList({ item }: { item: Item }) {
  const { items, reveal } = useBoardContext()
  const nested = new Map(items.filter((other) => other.nestedUnder === item.key).map((other) => [other.key, other]))
  const { open: openCount, done: doneCount, openList, doneList } = summarizeSubtasks(item.subtasks)
  const [open, setOpen] = useState(() => [...nested.values()].some(hasLane))

  useEffect(() => {
    if (!reveal) return
    if (items.some((other) => other.id === reveal.itemId && other.nestedUnder === item.key)) setOpen(true)
  }, [reveal, items, item.key])

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger className="flex items-center gap-2 text-xs text-muted-foreground hover:text-foreground">
        <ChevronRight className={cn('size-3.5 transition-transform', open && 'rotate-90')} aria-hidden />
        <ListTree className="size-3.5" aria-hidden />
        Subtasks: {openCount} open, {doneCount} done
      </CollapsibleTrigger>
      <CollapsibleContent className="mt-1">
        <ul className="divide-y">
          {openList.map((subtask: Subtask) => (
            <SubtaskRow key={subtask.key} subtask={subtask} done={false} child={nested.get(subtask.key)} />
          ))}
        </ul>
        {doneList.length > 0 && (
          <>
            <p className="mt-2 pl-5.5 text-xs font-medium text-muted-foreground">Done</p>
            <ul className="divide-y">
              {doneList.map((subtask: Subtask) => (
                <SubtaskRow key={subtask.key} subtask={subtask} done child={nested.get(subtask.key)} />
              ))}
            </ul>
          </>
        )}
      </CollapsibleContent>
    </Collapsible>
  )
}
