import { run as defaultRun } from '../util/run.js'
import { macNotify } from './mac.js'
import { slackSender } from './slack.js'

const plainText = (text) => text.replaceAll('*', '')

export function createNotifier(config, { fetch = globalThis.fetch, run = defaultRun } = {}) {
  const slack = config.slack?.botToken ? slackSender(config.slack, { fetch }) : null

  const viaMac = async (text, error) => {
    await macNotify({ title: 'work-dash', message: plainText(text) }, { run })
    return error ? { via: 'mac', error } : { via: 'mac' }
  }

  return {
    async post({ text, blocks, threadTs }) {
      if (!slack) return viaMac(text)
      try {
        const { channel, ts } = await slack.post({ text, blocks, threadTs })
        return { via: 'slack', channel, ts }
      } catch (error) {
        return viaMac(text, error.message)
      }
    },

    async update({ channel, ts, text, blocks }) {
      if (!slack) return { ok: false }
      try {
        await slack.update({ channel, ts, text, blocks })
        return { ok: true }
      } catch {
        return { ok: false }
      }
    },
  }
}
