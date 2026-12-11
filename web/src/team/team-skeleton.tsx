import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'

function PanelSkeleton({ chart }: { chart: boolean }) {
  return (
    <Card className="gap-4 py-5">
      <CardHeader className="gap-2 px-5">
        <Skeleton className="h-4 w-28" />
        <Skeleton className="h-3 w-3/4" />
      </CardHeader>
      <CardContent className="flex flex-col gap-3 px-5">
        {chart && <Skeleton className="h-44 w-full" />}
        {Array.from({ length: 4 }, (_, index) => <Skeleton key={index} className="h-3 w-full" />)}
      </CardContent>
    </Card>
  )
}

export function TeamSkeleton() {
  return (
    <div className="flex flex-col gap-4" aria-hidden>
      <Card className="gap-4 py-5">
        <CardHeader className="gap-2 px-5">
          <Skeleton className="h-4 w-32" />
          <Skeleton className="h-3 w-1/2" />
        </CardHeader>
        <CardContent className="flex gap-3 px-5">
          {Array.from({ length: 4 }, (_, index) => <Skeleton key={index} className="h-7 w-36" />)}
        </CardContent>
      </Card>
      <div className="grid gap-4 lg:grid-cols-2">
        <PanelSkeleton chart />
        <PanelSkeleton chart />
      </div>
    </div>
  )
}
