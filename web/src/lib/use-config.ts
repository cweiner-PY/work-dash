import { useEffect, useState } from 'react'
import { api } from '@/lib/api'
import type { Config } from '@/lib/types'

export function useConfig() {
  const [config, setConfig] = useState<Config | null>(null)
  useEffect(() => {
    api<Config>('/api/config').then(setConfig, () => setConfig(null))
  }, [])
  return config
}
