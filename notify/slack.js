export async function slackApi(method, body, { token, fetch }) {
  const response = await fetch(`https://slack.com/api/${method}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json; charset=utf-8',
    },
    body: JSON.stringify(body),
  })
  const json = await response.json()
  if (!json.ok) throw new Error(json.error ?? `${method} failed`)
  return json
}

export function slackSender({ botToken, userId }, { fetch }) {
  const call = (method, body) => slackApi(method, body, { token: botToken, fetch })
  let channelPromise = null

  const dmChannel = () => {
    channelPromise ??= call('conversations.open', { users: userId })
      .then((json) => json.channel.id)
      .catch((error) => {
        channelPromise = null
        throw error
      })
    return channelPromise
  }

  return {
    async post({ text, blocks, threadTs }) {
      const channel = await dmChannel()
      const json = await call('chat.postMessage', { channel, text, blocks, thread_ts: threadTs })
      return { channel: json.channel, ts: json.ts }
    },

    async update({ channel, ts, text, blocks }) {
      await call('chat.update', { channel, ts, text, blocks })
    },
  }
}
