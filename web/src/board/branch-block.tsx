import { useEffect, useState } from 'react'
import { ChevronRight, CircleCheck, CircleSlash, GitPullRequest, HardDrive } from 'lucide-react'
import {
  branchExpanded,
  branchLabel,
  branchSummary,
  editorSpec,
  idleChip,
  ownPrOf,
  prBehindChip,
  prChecksChip,
  slotHolding,
} from '@shared/board-display.js'
import { Badge } from '@/components/ui/badge'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { useBoardContext } from '@/board/board-context'
import { BranchActions } from '@/board/branch-actions'
import { choiceKey } from '@/board/actions'
import { useBranchAction, type BranchAction } from '@/board/use-branch-action'
import { reviewLabel, sentenceCase } from '@/lib/text'
import type { Branch, Item, PullRequest } from '@/lib/types'
import { cn } from '@/lib/utils'

const TONE: Record<string, string> = {
  ok: 'text-success-ink',
  warn: 'text-warning-ink',
  bad: 'text-danger-ink',
  '': 'text-muted-foreground',
}

const LANE_FLAG: Record<string, { label: string; className: string }> = {
  'needs-you': { label: 'Needs you', className: 'bg-danger/10 text-danger-ink' },
  waiting: { label: 'Waiting', className: 'bg-warning/10 text-warning-ink' },
  'in-flight': { label: 'In flight', className: 'bg-primary/10 text-primary' },
}

function PrLine({ pr }: { pr: PullRequest }) {
  const { config } = useBoardContext()
  const checks = prChecksChip(pr.requiredChecks, config?.humanGateChecks ?? [])
  const behind = prBehindChip(pr)
  const idle = idleChip(pr)
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
      <GitPullRequest className="size-3.5 text-muted-foreground" aria-hidden />
      <a href={pr.url} target="_blank" rel="noreferrer" className="font-mono font-medium hover:text-primary">#{pr.number}</a>
      <span className="text-muted-foreground">{pr.repo}</span>
      <span className={pr.reviewDecision === 'APPROVED' ? 'text-success-ink' : 'text-warning-ink'}>{reviewLabel(pr.reviewDecision)}</span>
      <span className={TONE[checks.cls]}>{sentenceCase(checks.text)}</span>
      {behind && <span className={TONE[behind.cls]}>{sentenceCase(behind.text)}</span>}
      {idle && <span className={TONE[idle.cls]}>{sentenceCase(idle.text)}</span>}
      {pr.isDraft && <Badge variant="outline">Draft</Badge>}
      {pr.isMine === false && <Badge variant="outline">Your review is requested</Badge>}
    </div>
  )
}

function MergeGateLine({ branch }: { branch: Branch }) {
  const gate = branch.mergeGate ?? { allowed: false, blockers: ['merge gate not evaluated'] }
  if (gate.allowed) {
    return (
      <div className="flex items-center gap-3 text-xs text-success-ink">
        <CircleCheck className="size-3.5" aria-hidden />
        Ready to squash and merge
      </div>
    )
  }
  return (
    <div className="flex items-start gap-3 text-xs text-muted-foreground">
      <CircleSlash className="mt-px size-3.5 shrink-0" aria-hidden />
      <span>Can't merge yet: {gate.blockers.join(', ')}</span>
    </div>
  )
}

function CheckoutLine({ branch, action }: { branch: Branch; action: BranchAction }) {
  const { config } = useBoardContext()
  const slot = branch.slot
  if (!slot) return null
  const holding = slotHolding(slot)
  const editor = editorSpec(branch, config)
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
      <HardDrive className="size-3.5 text-muted-foreground" aria-hidden />
      {editor ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              disabled={action.pending !== null}
              onClick={() => action.run({ actionKey: 'editor', path: '/api/open-editor', refresh: false })}
              className="rounded-sm font-mono font-medium underline decoration-dotted underline-offset-4 hover:text-primary disabled:opacity-50"
            >
              {editor.name}
            </button>
          </TooltipTrigger>
          <TooltipContent>{editor.title}</TooltipContent>
        </Tooltip>
      ) : (
        <span className="font-mono font-medium">{slot.dir.split('/').pop()}</span>
      )}
      {holding && <span className="font-mono text-muted-foreground">{holding.text}</span>}
      {slot.dirty && <span className="text-danger-ink">{slot.dirtyCount} uncommitted</span>}
      {(slot.behind ?? 0) > 0 && <span className="text-warning-ink">{slot.behind} behind as of last fetch</span>}
      {branch.reclaimable && <Badge variant="outline">Reclaimable</Badge>}
    </div>
  )
}

function BranchBody({ item, branch }: { item: Item; branch: Branch }) {
  const ownPr = ownPrOf(branch)
  const action = useBranchAction(item, branch)
  return (
    <div className="flex flex-col gap-1.5">
      {branch.pr && <PrLine pr={branch.pr} />}
      {ownPr && <MergeGateLine branch={branch} />}
      <CheckoutLine branch={branch} action={action} />
      {branch.reasons.length > 0 && (
        <ul className="flex flex-col gap-0.5 pl-6.5 text-xs text-muted-foreground">
          {branch.reasons.map((reason) => <li key={reason} className="list-disc">{reason}</li>)}
        </ul>
      )}
      <BranchActions item={item} branch={branch} action={action} />
    </div>
  )
}

function FoldSummary({ item, branch }: { item: Item; branch: Branch }) {
  const summary = branchSummary(item, branch)
  return (
    <span className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
      {summary.slot && <span className="font-mono">{summary.slot}</span>}
      {summary.note && <span className="truncate">{summary.note}</span>}
      {summary.more > 0 && <span className="shrink-0">and {summary.more} more</span>}
    </span>
  )
}

export function BranchBlock({ item, branch, index }: { item: Item; branch: Branch; index: number }) {
  const branches = item.branches ?? []
  const { choices } = useBoardContext()
  const [open, setOpen] = useState(() => branchExpanded(item, branch, index))
  const hasChoices = Boolean(choices[choiceKey(item, branch)])

  useEffect(() => {
    if (hasChoices) setOpen(true)
  }, [hasChoices])

  if (branches.length < 2) return <BranchBody item={item} branch={branch} />

  const flag = branch.lane ? LANE_FLAG[branch.lane] : null
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="rounded-md border bg-background">
      <CollapsibleTrigger className="flex w-full items-center gap-2 px-3 py-2 text-left">
        <ChevronRight className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform', open && 'rotate-90')} aria-hidden />
        <span className="shrink-0 font-mono text-xs font-medium">{branchLabel(item, branch, branches.length)}</span>
        {flag && <span className={cn('shrink-0 rounded px-1.5 py-0.5 text-xs font-medium', flag.className)}>{flag.label}</span>}
        {!open && <FoldSummary item={item} branch={branch} />}
      </CollapsibleTrigger>
      <CollapsibleContent className="border-t px-3 py-2">
        <BranchBody item={item} branch={branch} />
      </CollapsibleContent>
    </Collapsible>
  )
}
