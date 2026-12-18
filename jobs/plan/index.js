import { fetchByKeys as defaultFetchByKeys } from '../../collect/jira.js'
import { watchTickets } from './watch.js'

export function defaultStandDown(store) {
  return async (key, reason) => {
    store.expireDecisions(key)
    if (reason === 'done') store.updateTicket(key, { phase: 'done' })
    else store.updateTicket(key, { phase: 'stood-down', error: reason })
  }
}

export async function runPlanWatch(
  { config, store, trigger, getBoard, onQueued, standDown = defaultStandDown(store) },
  { fetchByKeys = defaultFetchByKeys } = {},
) {
  const runId = store.startRun({ automation: 'plan-watch', trigger })
  try {
    const summary = await watchTickets({ config, store, getBoard, fetchByKeys, onQueued, standDown })
    store.finishRun(runId, { status: 'ok', summary })
  } catch (error) {
    store.finishRun(runId, { status: 'failed', error: error.message })
  }
}
