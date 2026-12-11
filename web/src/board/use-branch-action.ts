import { useCallback, useState } from 'react'
import { useBoardContext } from '@/board/board-context'
import { choiceKey, performAction, type ActionRequest, type Choices } from '@/board/actions'
import type { Branch, Item } from '@/lib/types'

export type BranchAction = {
  pending: string | null
  choices: Choices | null
  run: (request: ActionRequest) => Promise<void>
}

export function useBranchAction(item: Item, branch: Branch): BranchAction {
  const { actionDeps, choices } = useBoardContext()
  const [pending, setPending] = useState<string | null>(null)

  const run = useCallback(async (request: ActionRequest) => {
    setPending(request.actionKey)
    try {
      await performAction(item, branch, actionDeps(item), request)
    } finally {
      setPending(null)
    }
  }, [item, branch, actionDeps])

  return { pending, choices: choices[choiceKey(item, branch)] ?? null, run }
}
