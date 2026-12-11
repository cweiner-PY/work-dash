import { Check, Eye, GitPullRequest } from 'lucide-react'
import { idleChip, prBehindChip, prChecksChip } from '@shared/board-display.js'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useBoardContext } from '@/board/board-context'
import { reviewLabel, sentenceCase } from '@/lib/text'
import type { PullRequest } from '@/lib/types'
import { cn } from '@/lib/utils'

const DOT: Record<string, string> = { ok: 'bg-success', warn: 'bg-warning', bad: 'bg-danger', '': 'bg-muted-foreground' }

export function PrChip({ pr }: { pr: PullRequest }) {
  const { config } = useBoardContext()
  const checks = prChecksChip(pr.requiredChecks, config?.humanGateChecks ?? [])
  const behind = prBehindChip(pr)
  const idle = idleChip(pr)
  const mine = pr.isMine !== false
  const details = [
    !mine && 'Your review is requested',
    sentenceCase(checks.text),
    reviewLabel(pr.reviewDecision),
    behind && sentenceCase(behind.text),
    idle && sentenceCase(idle.text),
    pr.isDraft && 'Draft',
  ].filter((line): line is string => Boolean(line))
  const Icon = mine ? GitPullRequest : Eye

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <a
          href={pr.url}
          target="_blank"
          rel="noreferrer"
          aria-label={`PR #${pr.number}: ${details.join(', ')}`}
          className={cn(
            'inline-flex items-center gap-1.5 rounded-md border bg-background px-1.5 py-0.5 font-mono text-xs hover:bg-accent',
            pr.isDraft && 'border-dashed',
          )}
        >
          <Icon className="size-3.5 text-muted-foreground" />
          <span>#{pr.number}</span>
          <span className={cn('size-1.5 rounded-full', DOT[checks.cls])} aria-hidden />
          {pr.reviewDecision === 'APPROVED' && <Check className="size-3 text-success-ink" aria-hidden />}
        </a>
      </TooltipTrigger>
      <TooltipContent>
        <ul>{details.map((line) => <li key={line}>{line}</li>)}</ul>
      </TooltipContent>
    </Tooltip>
  )
}
