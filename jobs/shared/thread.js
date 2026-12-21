export const section = (text) => ({ type: 'section', text: { type: 'mrkdwn', text } })

function button(decisionId, { label, option, primary = false }) {
  const element = { type: 'button', text: { type: 'plain_text', text: label }, action_id: `decision:${decisionId}:${option}`, value: option }
  if (primary) element.style = 'primary'
  return element
}

export const actions = (decisionId, list) => ({ type: 'actions', elements: list.map((entry) => button(decisionId, entry)) })

export function threadReply({ text, buttons = [], decisionId = null }) {
  const blocks = [section(text)]
  if (buttons.length) blocks.push(actions(decisionId, buttons))
  return { text, blocks }
}

export function findingButtons(number) {
  return {
    options: [`fix:${number}`, `skip:${number}`, 'open-session'],
    buttons: [{ label: 'Fix', option: `fix:${number}`, primary: true }, { label: 'Skip', option: `skip:${number}` }, { label: 'Open session', option: 'open-session' }],
  }
}

function chosenLabel(blocks, actionId, option) {
  for (const block of blocks) {
    const found = (block.elements ?? []).find((element) => element.action_id === actionId)
    if (found) return found.text?.text ?? option
  }
  return option
}

export async function closeThreadReply(action, decision, { notifier, now, keep = [] }) {
  const { channel, messageTs, messageBlocks, messageText, decisionId, option } = action
  if (keep.includes(decision.subject) || !channel || !messageTs || !Array.isArray(messageBlocks)) return
  const prefix = `decision:${decisionId}:`
  const label = chosenLabel(messageBlocks, `${prefix}${option}`, option)
  const time = (now?.() ?? new Date()).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
  const kept = messageBlocks.filter((block) => !(block.type === 'actions' && block.elements?.some((element) => element.action_id?.startsWith(prefix))))
  const blocks = [...kept, { type: 'context', elements: [{ type: 'mrkdwn', text: `✓ ${label} · ${time}` }] }]
  try {
    await notifier.update({ channel, ts: messageTs, text: messageText ?? label, blocks })
  } catch (error) {
    console.warn(`could not close decision ${decisionId}'s buttons: ${error.message}`)
  }
}
