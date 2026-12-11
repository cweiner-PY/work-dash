import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '@/lib/api'
import type { Team } from '@/team/types'

export function useTeam({ active }: { active: boolean }) {
  const [team, setTeam] = useState<Team | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [refreshStartedAt, setRefreshStartedAt] = useState<number | null>(null)
  const busy = useRef(false)

  const load = useCallback(async ({ force = false } = {}) => {
    if (busy.current) return
    busy.current = true
    if (force) setRefreshStartedAt(Date.now())
    try {
      setTeam(await api<Team>(force ? '/api/team/refresh' : '/api/team', force ? {} : undefined, { strict: true }))
      setError(null)
    } catch (caught) {
      setError(`Team refresh failed: ${caught instanceof Error ? caught.message : String(caught)}`)
    } finally {
      busy.current = false
      setRefreshStartedAt(null)
    }
  }, [])

  useEffect(() => {
    if (active && !team) load()
  }, [active, team, load])

  const refresh = useCallback(() => load({ force: true }), [load])
  return { team, error, refreshStartedAt, refresh }
}
