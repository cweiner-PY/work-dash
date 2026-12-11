import { useState, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { cn } from '@/lib/utils'

function storedOpen(storageKey: string) {
  try {
    return localStorage.getItem(storageKey) === 'open'
  } catch {
    return false
  }
}

export function TeamSection({ id, title, summary, children }: { id: string; title: string; summary: string; children: ReactNode }) {
  const storageKey = `work-dash:team-section:${id}`
  const [open, setOpen] = useState(() => storedOpen(storageKey))
  const changeOpen = (next: boolean) => {
    setOpen(next)
    try { localStorage.setItem(storageKey, next ? 'open' : 'closed') } catch {}
  }

  return (
    <Collapsible open={open} onOpenChange={changeOpen} asChild>
      <section className="flex flex-col gap-4">
        <h2>
          <CollapsibleTrigger className="group flex w-full items-baseline gap-2 rounded-sm text-left">
            <ChevronRight className={cn('size-4 shrink-0 self-center text-muted-foreground transition-transform', open && 'rotate-90')} aria-hidden />
            <span className="text-sm font-semibold group-hover:text-primary">{title}</span>
            <span className="truncate text-sm text-muted-foreground">{summary}</span>
          </CollapsibleTrigger>
        </h2>
        <CollapsibleContent className="flex flex-col gap-4">{children}</CollapsibleContent>
      </section>
    </Collapsible>
  )
}
