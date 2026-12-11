import type { ReactNode } from 'react'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { cn } from '@/lib/utils'

export type TeamRow = { key: string; cells: ReactNode[]; flagged?: boolean }

export function TeamTable({ headers, rows, numeric = [], empty = 'Nothing this window.' }: {
  headers: ReactNode[]
  rows: TeamRow[]
  numeric?: number[]
  empty?: string
}) {
  if (!rows.length) return <p className="text-sm text-muted-foreground">{empty}</p>
  const alignRight = (index: number) => numeric.includes(index) || (numeric.includes(-1) && index > 0)
  return (
    <Table>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          {headers.map((header, index) => (
            <TableHead key={index} scope="col" className={cn('h-8 text-xs font-medium text-muted-foreground', alignRight(index) && 'text-right')}>
              {header === '' ? <span className="sr-only">Measure</span> : header}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.key} className={cn(row.flagged && 'bg-destructive/5 hover:bg-destructive/10')}>
            {row.cells.map((cell, index) => (index === 0 ? (
              <TableHead key={index} scope="row" className="h-auto py-1.5 font-normal whitespace-normal text-foreground">
                {cell ?? '—'}
              </TableHead>
            ) : (
              <TableCell key={index} className={cn('py-1.5', alignRight(index) ? 'text-right tabular-nums' : 'whitespace-normal')}>
                {cell ?? '—'}
              </TableCell>
            )))}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}
