import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'

export function localDate(date) {
  const pad = (number) => String(number).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function snapshotRecord(teamData, now = new Date()) {
  const { metrics } = teamData
  const openEscapedByArea = {}
  for (const row of metrics.openEscaped ?? []) {
    const area = row.productArea ?? 'Unset'
    openEscapedByArea[area] = (openEscapedByArea[area] ?? 0) + 1
  }
  return {
    date: localDate(now),
    inFlightByPerson: Object.fromEntries((metrics.workload ?? []).map((row) => [row.name, row.inFlight])),
    openCsm: (metrics.openCsm ?? []).map((row) => ({ key: row.key, ageHours: row.ageHours })),
    openEscapedByArea,
  }
}

async function readDates(file) {
  try {
    const text = await readFile(file, 'utf8')
    return new Set(text.split('\n').filter(Boolean).map((line) => {
      try { return JSON.parse(line).date } catch { return null }
    }))
  } catch (error) {
    if (error.code === 'ENOENT') return new Set()
    throw error
  }
}

export async function hasSnapshotFor(file, date) {
  return (await readDates(file)).has(date)
}

export async function appendSnapshotIfNew(file, record) {
  if (await hasSnapshotFor(file, record.date)) return false
  await mkdir(dirname(file), { recursive: true })
  await appendFile(file, `${JSON.stringify(record)}\n`)
  return true
}
