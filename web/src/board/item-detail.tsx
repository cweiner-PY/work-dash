import { BranchBlock } from '@/board/branch-block'
import { PlanPicker } from '@/board/plan-picker'
import { SubtaskList } from '@/board/subtask-list'
import type { Item } from '@/lib/types'

export function ItemDetail({ item, nested = false }: { item: Item; nested?: boolean }) {
  const branches = item.branches ?? []
  const ticketReasons = item.ticketReasons ?? []
  return (
    <div className="flex flex-col gap-3">
      {ticketReasons.length > 0 && (
        <ul className="flex flex-col gap-0.5 pl-4 text-xs text-muted-foreground">
          {ticketReasons.map((reason) => <li key={reason} className="list-disc">{reason}</li>)}
        </ul>
      )}
      {branches.length > 0 && (
        <div className="flex flex-col gap-2">
          {branches.map((branch, index) => (
            <BranchBlock key={branch.name ?? `branch-${index}`} item={item} branch={branch} index={index} />
          ))}
        </div>
      )}
      {item.plans.length > 0 && <PlanPicker item={item} />}
      {!nested && item.subtasks.length > 0 && <SubtaskList item={item} />}
    </div>
  )
}
