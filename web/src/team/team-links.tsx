import type { ReactNode } from 'react'
import { jqlUrl } from '@shared/team-format.js'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

const LINK_CLASS = 'text-primary underline-offset-4 hover:underline'
const QUIET_LINK_CLASS = 'underline decoration-muted-foreground/40 decoration-dotted underline-offset-4 hover:text-primary hover:decoration-primary hover:decoration-solid'

export function ExternalLink({ href, title, className, quiet = false, children }: {
  href: string | null
  title?: string | null
  className?: string
  quiet?: boolean
  children: ReactNode
}) {
  if (!href) return <>{children}</>
  const link = <a href={href} target="_blank" rel="noopener" className={cn(quiet ? QUIET_LINK_CLASS : LINK_CLASS, className)}>{children}</a>
  if (!title) return link
  return (
    <Tooltip>
      <TooltipTrigger asChild>{link}</TooltipTrigger>
      <TooltipContent>{title}</TooltipContent>
    </Tooltip>
  )
}

export function KeyLink({ jiraSite, issueKey }: { jiraSite: string; issueKey: string }) {
  return <ExternalLink href={`${jiraSite}/browse/${issueKey}`} className="font-mono text-xs whitespace-nowrap">{issueKey}</ExternalLink>
}

export function KeyList({ jiraSite, keys }: { jiraSite: string; keys: string[] }) {
  return (
    <span className="flex flex-wrap gap-x-2 gap-y-0.5">
      {keys.map((issueKey) => <KeyLink key={issueKey} jiraSite={jiraSite} issueKey={issueKey} />)}
    </span>
  )
}

export function JiraCount({ jiraSite, keys, value }: { jiraSite: string; keys?: string[] | null; value?: number | null }) {
  const shown = value ?? keys?.length ?? 0
  return (
    <ExternalLink quiet href={jqlUrl(jiraSite, keys)} title={keys?.length ? `Open these ${keys.length} tickets in Jira` : null}>
      {shown}
    </ExternalLink>
  )
}
