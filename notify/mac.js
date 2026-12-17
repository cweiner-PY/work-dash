import { displayNotification } from '../util/notify.js'

export async function macNotify({ title, message, url }, { run }) {
  const which = await run('which', ['terminal-notifier'])
  if (which.code !== 0) return displayNotification({ title, message }, { run })
  const args = ['-title', title, '-message', message]
  if (url) args.push('-open', url)
  return run('terminal-notifier', args)
}
