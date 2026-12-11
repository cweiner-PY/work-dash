import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react'
import type { ActionDeps, Choices, Plan } from '@/board/actions'
import type { Config, Item } from '@/lib/types'

export type RevealRequest = { itemId: string; nonce: number } | null

type BoardContextValue = {
  items: Item[]
  config: Config | null
  refresh: () => void
  reveal: RevealRequest
  isPlanSelected: (itemId: string, planKey: string) => boolean
  togglePlan: (itemId: string, planKey: string) => void
  selectedPlansOf: (item: Item) => Plan[]
  choices: Record<string, Choices>
  actionDeps: (item: Item) => ActionDeps
}

const BoardContext = createContext<BoardContextValue | null>(null)

export const planKey = (dir: string, file: string) => `${dir}/${file}`

type BoardProviderProps = {
  items: Item[]
  config: Config | null
  refresh: () => void
  reveal: RevealRequest
  children: ReactNode
}

export function BoardProvider({ items, config, refresh, reveal, children }: BoardProviderProps) {
  const [deselected, setDeselected] = useState<Record<string, string[]>>({})
  const [choices, setChoiceMap] = useState<Record<string, Choices>>({})

  const isPlanSelected = useCallback(
    (itemId: string, key: string) => !(deselected[itemId] ?? []).includes(key),
    [deselected],
  )

  const togglePlan = useCallback((itemId: string, key: string) => {
    setDeselected((previous) => {
      const keys = new Set(previous[itemId] ?? [])
      if (keys.has(key)) keys.delete(key)
      else keys.add(key)
      return { ...previous, [itemId]: [...keys] }
    })
  }, [])

  const selectedPlansOf = useCallback((item: Item) => item.plans.flatMap((folder) => folder.files
    .filter((file) => isPlanSelected(item.id, planKey(folder.dir, file)))
    .map((file) => ({ dir: folder.dir, file }))), [isPlanSelected])

  const setChoices = useCallback((key: string, next: Choices | null) => {
    setChoiceMap((previous) => {
      const { [key]: _removed, ...rest } = previous
      return next ? { ...rest, [key]: next } : rest
    })
  }, [])

  const actionDeps = useCallback(
    (item: Item): ActionDeps => ({ plans: selectedPlansOf(item), refresh, setChoices }),
    [selectedPlansOf, refresh, setChoices],
  )

  const value = useMemo(
    () => ({ items, config, refresh, reveal, isPlanSelected, togglePlan, selectedPlansOf, choices, actionDeps }),
    [items, config, refresh, reveal, isPlanSelected, togglePlan, selectedPlansOf, choices, actionDeps],
  )
  return <BoardContext.Provider value={value}>{children}</BoardContext.Provider>
}

export function useBoardContext() {
  const value = useContext(BoardContext)
  if (!value) throw new Error('useBoardContext must be used inside BoardProvider')
  return value
}

export function useSelectedPlans(item: Item) {
  return useBoardContext().selectedPlansOf(item)
}
