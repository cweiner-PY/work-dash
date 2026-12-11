import { Bar, BarChart, CartesianGrid, LabelList, XAxis, YAxis } from 'recharts'
import { jqlUrl, sprintLabel } from '@shared/team-format.js'
import { ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, ChartTooltipContent, type ChartConfig } from '@/components/ui/chart'
import type { Sprint } from '@/team/types'

export type Series<Row> = {
  key: string
  label: string
  color: string
  value: (row: Row) => number
  keys?: (row: Row) => string[]
}

type ChartDatum = { sprint: string; current: boolean } & Record<string, number | string | boolean>

export function SprintBarChart<Row>({ title, sprints, rows, series, jiraSite }: {
  title: string
  sprints: Sprint[]
  rows: Row[]
  series: Series<Row>[]
  jiraSite: string
}) {
  const config: ChartConfig = Object.fromEntries(series.map((entry) => [entry.key, { label: entry.label, color: entry.color }]))
  const data: ChartDatum[] = rows.map((row, index) => ({
    sprint: sprintLabel(sprints[index]?.name),
    current: sprints[index]?.state === 'active',
    ...Object.fromEntries(series.map((entry) => [entry.key, entry.value(row) ?? 0])),
  }))

  const openInJira = (entry: Series<Row>, index: number) => {
    const href = entry.keys ? jqlUrl(jiraSite, entry.keys(rows[index])) : null
    if (href) window.open(href, '_blank', 'noopener')
  }

  return (
    <ChartContainer config={config} className="aspect-auto h-52 w-full" role="img" aria-label={title}>
      <BarChart accessibilityLayer={false} data={data} margin={{ top: 18, right: 4, left: 4, bottom: 0 }} barGap={2}>
        <CartesianGrid vertical={false} />
        <XAxis dataKey="sprint" tickLine={false} axisLine={false} tickMargin={8} interval={0} />
        <YAxis hide domain={[0, 'auto']} />
        <ChartTooltip
          cursor={false}
          content={<ChartTooltipContent
            indicator="dot"
            labelFormatter={(label, payload) => (payload?.[0]?.payload?.current ? `${label} (current sprint)` : label)}
          />}
        />
        {series.length > 1 && <ChartLegend itemSorter={null} content={<ChartLegendContent />} />}
        {series.map((entry) => (
          <Bar
            key={entry.key}
            dataKey={entry.key}
            fill={`var(--color-${entry.key})`}
            radius={[4, 4, 0, 0]}
            maxBarSize={26}
            className={entry.keys ? 'cursor-pointer' : undefined}
            onClick={(_bar, index) => openInJira(entry, index)}
          >
            <LabelList dataKey={entry.key} position="top" offset={4} className="fill-muted-foreground tabular-nums" fontSize={11} />
          </Bar>
        ))}
      </BarChart>
    </ChartContainer>
  )
}
