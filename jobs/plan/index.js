import { fetchByKeys as defaultFetchByKeys } from '../../collect/jira.js'
import { createSlackListener } from '../../slack/listener.js'
import { handleAction as defaultHandleAction } from './actions.js'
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

export function startButtonListener(
  { config, store, notifier, wakePlans, builds = null, dry },
  { createListener = createSlackListener, handleAction = defaultHandleAction } = {},
) {
  if (dry || !config.slack?.appToken || !config.slack?.userId) return { state: () => null, stop: () => {} }
  const listener = createListener({
    appToken: config.slack.appToken,
    userId: config.slack.userId,
    onAction: (action) => handleAction(action, { config, store, notifier, wakePlans, builds }),
  })
  listener.start()
  return { state: () => listener.state(), stop: () => listener.stop() }
}
