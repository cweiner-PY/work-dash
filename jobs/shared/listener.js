import { createSlackListener } from '../../slack/listener.js'

export function createActionRouter({ store }) {
  const owners = new Map()
  return {
    register(subjects, handle) {
      for (const subject of subjects) {
        if (owners.has(subject)) throw new Error(`decision subject ${subject} already has an owner`)
        owners.set(subject, handle)
      }
    },
    async handle(action) {
      const decision = store.decision(action.decisionId)
      if (!decision) return { ephemeral: 'Already handled.' }
      const owner = owners.get(decision.subject)
      if (!owner) return { ephemeral: 'That button isn’t available here.' }
      return owner(action)
    },
  }
}

export function startButtonListener({ config, router, dry }, { createListener = createSlackListener } = {}) {
  if (dry || !config.slack?.appToken || !config.slack?.userId) return { state: () => null, stop: () => {} }
  const listener = createListener({
    appToken: config.slack.appToken,
    userId: config.slack.userId,
    onAction: (action) => router.handle(action),
  })
  listener.start()
  return { state: () => listener.state(), stop: () => listener.stop() }
}
