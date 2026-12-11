import { useCallback, useEffect, useRef, useState } from 'react'
import { boardFingerprint, shouldCollect } from '@shared/board-display.js'
import { api } from '@/lib/api'
import type { Board } from '@/lib/types'

const POLL_MS = 60_000

export function useBoard({ active }: { active: boolean }) {
  const [board, setBoard] = useState<Board | null>(null)
  const [syncedAt, setSyncedAt] = useState<Board['generatedAt'] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [refreshStartedAt, setRefreshStartedAt] = useState<number | null>(null)
  const busy = useRef(false)
  const fingerprint = useRef('')
  const lastLoadedAt = useRef(0)

  const load = useCallback(async ({ force = false } = {}) => {
    if (busy.current) return
    busy.current = true
    if (force) setRefreshStartedAt(Date.now())
    try {
      const next = await api<Board>(force ? '/api/refresh' : '/api/items', force ? {} : undefined, { strict: true })
      const print = boardFingerprint(next)
      if (print !== fingerprint.current) {
        fingerprint.current = print
        setBoard(next)
      }
      setSyncedAt(next.generatedAt)
      lastLoadedAt.current = Date.now()
      setError(null)
    } catch (caught) {
      setError(`Refresh failed: ${caught instanceof Error ? caught.message : String(caught)}`)
    } finally {
      busy.current = false
      setRefreshStartedAt(null)
    }
  }, [])

  useEffect(() => { load() }, [load])

  useEffect(() => {
    if (!active) return
    const due = (minAgeMs: number) => shouldCollect({
      visibility: document.visibilityState,
      lastLoadedAt: lastLoadedAt.current,
      now: Date.now(),
      minAgeMs,
    })
    const tick = setInterval(() => { if (due(0)) load() }, POLL_MS)
    const onVisibilityChange = () => { if (due(POLL_MS)) load() }
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      clearInterval(tick)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [active, load])

  const refresh = useCallback(() => load({ force: true }), [load])
  return { board, syncedAt, error, refreshStartedAt, refresh }
}
