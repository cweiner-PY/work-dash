import { useState, type ReactNode } from 'react'
import { ChevronDown, GitMerge, Loader2, Play } from 'lucide-react'
import { needsRepoChoice, ownPrOf, repoLabel, reviewSpecOf, updateBranchSpec } from '@shared/board-display.js'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useBoardContext } from '@/board/board-context'
import type { BranchAction } from '@/board/use-branch-action'
import { sentenceCase } from '@/lib/text'
import type { Branch, Item, PullRequest } from '@/lib/types'
import { cn } from '@/lib/utils'

export const SKILL_CLASS = 'h-7 gap-1.5 px-2.5 font-mono text-xs font-normal [&_svg:not([class*=size-])]:size-3'

type ActionButtonProps = {
  actionKey: string
  action: BranchAction
  onClick: () => void
  variant?: 'default' | 'outline' | 'secondary' | 'ghost'
  disabled?: boolean
  title?: string | null
  className?: string
  children: ReactNode
}

function ActionButton({ actionKey, action, onClick, variant = 'outline', disabled = false, title, className, children }: ActionButtonProps) {
  const blocked = disabled && Boolean(title)
  const button = (
    <Button
      size="sm"
      variant={variant}
      disabled={action.pending !== null || (disabled && !title)}
      aria-disabled={blocked || undefined}
      onClick={blocked ? undefined : onClick}
      className={cn(blocked && 'cursor-not-allowed opacity-50 hover:bg-background', className)}
    >
      {action.pending === actionKey && <Loader2 className="animate-spin" />}
      {children}
    </Button>
  )
  if (!title) return button
  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent className="max-w-xs">{title}</TooltipContent>
    </Tooltip>
  )
}

function RepoMenu({ label, action, actionKey, onPick, mono = false }: {
  label: string
  action: BranchAction
  actionKey: string
  onPick: (repo: string) => void
  mono?: boolean
}) {
  const { config } = useBoardContext()
  const repos = Object.keys(config?.repos ?? {})
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          size="sm"
          variant="outline"
          disabled={action.pending !== null}
          className={mono ? SKILL_CLASS : undefined}
        >
          {action.pending === actionKey ? <Loader2 className="animate-spin" /> : mono && <Play className="text-primary" />}
          {label}
          <ChevronDown />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Choose a repo</DropdownMenuLabel>
        {repos.map((repo) => (
          <DropdownMenuItem key={repo} onSelect={() => onPick(repo)}>{repoLabel(config, repo)}</DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function MergeButton({ pr, branch, action }: { pr: PullRequest; branch: Branch; action: BranchAction }) {
  const [confirming, setConfirming] = useState(false)
  const gate = branch.mergeGate ?? { allowed: false, blockers: ['merge gate not evaluated'] }
  const base = pr.baseRefName ?? 'master'
  return (
    <>
      <ActionButton
        actionKey="merge"
        action={action}
        variant={gate.allowed ? 'default' : 'outline'}
        disabled={!gate.allowed}
        title={gate.allowed ? null : gate.blockers.join(', ')}
        onClick={() => setConfirming(true)}
      >
        <GitMerge />
        Squash and merge
      </ActionButton>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Squash and merge #{pr.number}?</AlertDialogTitle>
            <AlertDialogDescription>
              “{pr.title ?? pr.headRefName}” will be squashed into {base} on GitHub. This can't be undone from here.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => action.run({ actionKey: 'merge', path: '/api/merge', body: { prNumber: pr.number, confirmed: true } })}>
              Squash and merge
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

export function BranchActions({ item, branch, action }: { item: Item; branch: Branch; action: BranchAction }) {
  const { config } = useBoardContext()
  const ownPr = ownPrOf(branch)
  const repoChoice = needsRepoChoice(item, branch) && Object.keys(config?.repos ?? {}).length > 0
  const review = reviewSpecOf(branch, config)
  const update = updateBranchSpec(branch, ownPr)
  const skills = branch.skills ?? []
  const choices = action.choices

  return (
    <div className="flex flex-col gap-2 pt-1">
      <div className="flex flex-wrap items-center gap-2">
        {repoChoice ? (
          <RepoMenu label="Open in" action={action} actionKey="open" onPick={(repo) => action.run({ actionKey: 'open', path: '/api/open', body: { repo } })} />
        ) : (
          <ActionButton actionKey="open" action={action} onClick={() => action.run({ actionKey: 'open', path: '/api/open' })}>Open</ActionButton>
        )}
        {review && (
          <ActionButton
            actionKey="review"
            action={action}
            title={review.title}
            onClick={() => action.run({ actionKey: 'review', path: '/api/review', body: { prNumber: review.prNumber } })}
          >
            {sentenceCase(review.label)}
          </ActionButton>
        )}
        {update && (
          <ActionButton
            actionKey="update"
            action={action}
            disabled={update.disabled}
            title={update.title}
            onClick={() => (update.action === 'resolve-conflicts'
              ? action.run({ actionKey: 'update', path: '/api/open', body: { resolveConflicts: true } })
              : action.run({ actionKey: 'update', path: '/api/update-branch' }))}
          >
            {sentenceCase(update.label)}
          </ActionButton>
        )}
        {ownPr && <MergeButton pr={ownPr} branch={branch} action={action} />}
      </div>
      {skills.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {skills.map((skill) => (repoChoice ? (
            <RepoMenu
              key={skill}
              label={`/${skill}`}
              mono
              action={action}
              actionKey={`skill:${skill}`}
              onPick={(repo) => action.run({ actionKey: `skill:${skill}`, path: '/api/run', body: { skill, repo } })}
            />
          ) : (
            <ActionButton
              key={skill}
              actionKey={`skill:${skill}`}
              action={action}
              className={SKILL_CLASS}
              onClick={() => action.run({ actionKey: `skill:${skill}`, path: '/api/run', body: { skill } })}
            >
              {action.pending !== `skill:${skill}` && <Play className="text-primary" />}
              /{skill}
            </ActionButton>
          )))}
        </div>
      )}
      {choices && (
        <div className="rounded-md border bg-background p-3 text-xs">
          <p>{choices.message}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {choices.options.map((option) => (
              <Button
                key={option.label}
                size="sm"
                variant="secondary"
                className="text-xs font-normal"
                disabled={action.pending !== null}
                onClick={() => choices && action.run({ actionKey: choices.actionKey, path: choices.path, body: option.body, refresh: choices.refresh })}
              >
                {option.label}
              </Button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
