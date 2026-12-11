import { useState } from 'react'
import { ChevronRight, FileText } from 'lucide-react'
import { Checkbox } from '@/components/ui/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { planKey, useBoardContext, useSelectedPlans } from '@/board/board-context'
import type { Item } from '@/lib/types'
import { cn } from '@/lib/utils'

export function PlanPicker({ item }: { item: Item }) {
  const { isPlanSelected, togglePlan } = useBoardContext()
  const [open, setOpen] = useState(false)
  const total = item.plans.reduce((count, folder) => count + folder.files.length, 0)
  const selected = useSelectedPlans(item).length

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger className="flex items-center gap-2 text-xs text-muted-foreground hover:text-foreground">
        <ChevronRight className={cn('size-3.5 transition-transform', open && 'rotate-90')} aria-hidden />
        <FileText className="size-3.5" aria-hidden />
        Plans for Claude: {selected} of {total} {total === 1 ? 'file' : 'files'}
      </CollapsibleTrigger>
      <CollapsibleContent className="mt-2 flex flex-col gap-3 pl-5.5">
        {item.plans.map((folder) => (
          <fieldset key={folder.dir} className="flex flex-col gap-1.5">
            <legend className="mb-1 font-mono text-xs text-muted-foreground">{folder.folder}</legend>
            {folder.files.map((file) => {
              const key = planKey(folder.dir, file)
              const id = `plan-${item.id}-${key}`
              return (
                <label key={key} htmlFor={id} className="flex items-center gap-2 font-mono text-xs">
                  <Checkbox id={id} checked={isPlanSelected(item.id, key)} onCheckedChange={() => togglePlan(item.id, key)} />
                  {file}
                </label>
              )
            })}
          </fieldset>
        ))}
      </CollapsibleContent>
    </Collapsible>
  )
}
