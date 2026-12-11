import { useState, type FormEvent } from 'react'
import { Loader2, Play } from 'lucide-react'
import { toast } from 'sonner'
import { parseKeys } from '@shared/team-format.js'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { SKILL_CLASS } from '@/board/branch-actions'
import { api } from '@/lib/api'
import { sentenceCase } from '@/lib/text'
import type { TeamSkill } from '@/team/types'

function SkillButton({ skill }: { skill: TeamSkill }) {
  const [keys, setKeys] = useState('')
  const [pending, setPending] = useState(false)

  const run = async (event: FormEvent) => {
    event.preventDefault()
    setPending(true)
    try {
      const result = await api<{ ok: boolean; message: string }>('/api/team/run', {
        skill: skill.name,
        keys: skill.needsKeys ? parseKeys(keys) : [],
      })
      const message = sentenceCase(result.message ?? (result.ok ? 'Done' : 'The skill did not start'))
      if (result.ok) toast.success(message)
      else toast.error(message, { duration: 10_000 })
    } catch (caught) {
      toast.error(`Request failed: ${caught instanceof Error ? caught.message : String(caught)}`, { duration: 10_000 })
    } finally {
      setPending(false)
    }
  }

  return (
    <form onSubmit={run} className="flex max-w-full flex-wrap items-center gap-2">
      <Button type="submit" variant="outline" size="sm" className={SKILL_CLASS} disabled={pending}>
        {pending ? <Loader2 className="animate-spin" /> : <Play className="text-primary" />}
        /{skill.name}
      </Button>
      {skill.needsKeys && (
        <Input
          value={keys}
          onChange={(event) => setKeys(event.target.value)}
          placeholder="PY-1234 PY-5678"
          aria-label={`${skill.name} ticket keys`}
          className="h-7 w-44 font-mono text-xs md:text-xs"
        />
      )}
    </form>
  )
}

export function TeamSkills({ skills }: { skills: TeamSkill[] }) {
  if (!skills.length) return <p className="text-sm text-muted-foreground">No pod-lead skills in config.json.</p>
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
      {skills.map((skill) => <SkillButton key={skill.name} skill={skill} />)}
    </div>
  )
}
