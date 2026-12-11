import { toast } from 'sonner'
import { api } from '@/lib/api'
import { sentenceCase } from '@/lib/text'
import type { Branch, Item } from '@/lib/types'

type ActionResult = {
  ok: boolean
  message: string
  candidates?: { dir: string; why: string }[]
  needsBranch?: boolean
  branches?: { name: string | null }[]
}

export type Plan = { dir: string; file: string }

export type Choices = {
  message: string
  actionKey: string
  path: string
  refresh: boolean
  options: { label: string; body: Record<string, unknown> }[]
}

export type ActionDeps = {
  plans: Plan[]
  refresh: () => void
  setChoices: (key: string, choices: Choices | null) => void
}

export type ActionRequest = {
  actionKey: string
  path: string
  body?: Record<string, unknown>
  refresh?: boolean
}

export const choiceKey = (item: Item, branch: Branch) => `${item.id}::${branch.name ?? ''}`

export async function performAction(item: Item, branch: Branch, deps: ActionDeps, request: ActionRequest) {
  const { actionKey, path, body = {}, refresh = true } = request
  const key = choiceKey(item, branch)
  deps.setChoices(key, null)
  try {
    const result = await api<ActionResult>(path, { id: item.id, branch: branch.name, plans: deps.plans, ...body })
    const message = sentenceCase(result.message ?? (result.ok ? 'Done' : 'The action failed'))
    if (result.ok) toast.success(message)
    else toast.error(message, { duration: 10_000 })

    const options = [
      ...(result.candidates ?? []).map((candidate) => ({
        label: `${candidate.dir.split('/').pop()}: ${candidate.why}`,
        body: { ...body, slotDir: candidate.dir },
      })),
      ...(result.needsBranch ? result.branches ?? [] : []).map((choice) => ({
        label: choice.name ?? 'No branch',
        body: { ...body, branch: choice.name },
      })),
    ]
    if (options.length) deps.setChoices(key, { message, actionKey, path, refresh, options })
    if (result.ok && refresh) setTimeout(deps.refresh, 1200)
    return { hasChoices: options.length > 0 }
  } catch (caught) {
    toast.error(`Request failed: ${caught instanceof Error ? caught.message : String(caught)}`, { duration: 10_000 })
    return { hasChoices: false }
  }
}
