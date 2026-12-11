import { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { refreshLabel } from '@shared/board-display.js'
import { Button } from '@/components/ui/button'
import { sentenceCase } from '@/lib/text'
import { cn } from '@/lib/utils'

export function RefreshButton({ startedAt, onRefresh }: { startedAt: number | null; onRefresh: () => void }) {
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (startedAt == null) return
    setNow(Date.now())
    const tick = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(tick)
  }, [startedAt])

  const busy = startedAt != null
  const label = refreshLabel({ busy, elapsedMs: busy ? now - startedAt : 0 })
  return (
    <Button variant="outline" size="sm" onClick={onRefresh} disabled={busy} className="tabular-nums">
      <RefreshCw className={cn(busy && 'animate-spin')} />
      {sentenceCase(label)}
    </Button>
  )
}
