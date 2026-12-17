import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadConfig } from '../config.js'
import { createNotifier } from '../notify/index.js'
import { macNotify } from '../notify/mac.js'
import { slackApi } from '../notify/slack.js'

const slackConfig = { slack: { botToken: 'xoxb-1', appToken: 'xapp-1', userId: 'U123' } }

function fakeSlack(responses = {}) {
  const calls = []
  const fetch = async (url, options) => {
    const method = url.split('/').pop()
    const body = JSON.parse(options.body)
    calls.push({ method, body, headers: options.headers })
    const reply = responses[method] ?? (method === 'conversations.open'
      ? { ok: true, channel: { id: 'D1' } }
      : { ok: true, channel: body.channel, ts: '1.2' })
    return { json: async () => reply }
  }
  return { fetch, calls }
}

function fakeRun({ hasTerminalNotifier = false } = {}) {
  const calls = []
  const run = async (cmd, args) => {
    calls.push({ cmd, args })
    if (cmd === 'which') return { code: hasTerminalNotifier ? 0 : 1, stdout: '', stderr: '' }
    return { code: 0, stdout: '', stderr: '' }
  }
  return { run, calls }
}

test('posts to the DM opened for the configured user', async () => {
  const slack = fakeSlack()
  const notifier = createNotifier(slackConfig, { fetch: slack.fetch, run: fakeRun().run })
  const result = await notifier.post({ text: 'hello' })
  assert.deepEqual(slack.calls.map((call) => call.method), ['conversations.open', 'chat.postMessage'])
  assert.equal(slack.calls[0].body.users, 'U123')
  assert.equal(slack.calls[1].body.channel, 'D1')
  assert.equal(slack.calls[1].body.text, 'hello')
  assert.equal(slack.calls[1].headers.Authorization, 'Bearer xoxb-1')
  assert.deepEqual(result, { via: 'slack', channel: 'D1', ts: '1.2' })
})

test('threads a reply', async () => {
  const slack = fakeSlack()
  const notifier = createNotifier(slackConfig, { fetch: slack.fetch, run: fakeRun().run })
  await notifier.post({ text: 'CI passed', threadTs: '1.2' })
  assert.equal(slack.calls.at(-1).body.thread_ts, '1.2')
})

test('opens the DM once per notifier', async () => {
  const slack = fakeSlack()
  const notifier = createNotifier(slackConfig, { fetch: slack.fetch, run: fakeRun().run })
  await notifier.post({ text: 'one' })
  await notifier.post({ text: 'two' })
  assert.equal(slack.calls.filter((call) => call.method === 'conversations.open').length, 1)
})

test('update edits the message in place', async () => {
  const slack = fakeSlack()
  const notifier = createNotifier(slackConfig, { fetch: slack.fetch, run: fakeRun().run })
  const result = await notifier.update({ channel: 'D1', ts: '1.2', text: 'done' })
  assert.deepEqual(result, { ok: true })
  assert.equal(slack.calls[0].method, 'chat.update')
  assert.deepEqual(
    { channel: slack.calls[0].body.channel, ts: slack.calls[0].body.ts, text: slack.calls[0].body.text },
    { channel: 'D1', ts: '1.2', text: 'done' },
  )
})

test('no bot token falls back to mac', async () => {
  const mac = fakeRun()
  const slack = fakeSlack()
  const notifier = createNotifier({}, { fetch: slack.fetch, run: mac.run })
  const result = await notifier.post({ text: '*Branch sync · 11:00* · 7 open PRs' })
  assert.equal(result.via, 'mac')
  assert.equal(slack.calls.length, 0)
  const shown = mac.calls.find((call) => call.cmd === 'osascript')
  assert.ok(shown, 'osascript ran')
  assert.ok(shown.args.includes('Branch sync · 11:00 · 7 open PRs'), 'Slack bold markers are stripped')
  assert.ok(shown.args.includes('work-dash'))
})

test('update is a no-op without Slack', async () => {
  const notifier = createNotifier({}, { fetch: fakeSlack().fetch, run: fakeRun().run })
  assert.deepEqual(await notifier.update({ channel: 'D1', ts: '1.2', text: 'x' }), { ok: false })
})

test('a revoked token falls back to mac and reports why', async () => {
  const mac = fakeRun()
  const slack = fakeSlack({ 'conversations.open': { ok: false, error: 'token_revoked' } })
  const notifier = createNotifier(slackConfig, { fetch: slack.fetch, run: mac.run })
  const result = await notifier.post({ text: 'hello' })
  assert.equal(result.via, 'mac')
  assert.equal(result.error, 'token_revoked')
  assert.ok(mac.calls.some((call) => call.cmd === 'osascript'))
})

test('a network failure falls back to mac and reports why', async () => {
  const fetch = async () => { throw new Error('getaddrinfo ENOTFOUND slack.com') }
  const notifier = createNotifier(slackConfig, { fetch, run: fakeRun().run })
  const result = await notifier.post({ text: 'hello' })
  assert.equal(result.via, 'mac')
  assert.match(result.error, /ENOTFOUND/)
})

test('slackApi throws Slack’s error string', async () => {
  const fetch = async () => ({ json: async () => ({ ok: false, error: 'channel_not_found' }) })
  await assert.rejects(slackApi('chat.postMessage', {}, { token: 't', fetch }), /channel_not_found/)
})

test('macNotify uses terminal-notifier with the url when it is installed', async () => {
  const mac = fakeRun({ hasTerminalNotifier: true })
  await macNotify({ title: 'work-dash', message: 'hi', url: 'http://127.0.0.1:4200/decide/1' }, { run: mac.run })
  const shown = mac.calls.find((call) => call.cmd === 'terminal-notifier')
  assert.deepEqual(shown.args, ['-title', 'work-dash', '-message', 'hi', '-open', 'http://127.0.0.1:4200/decide/1'])
  assert.ok(!mac.calls.some((call) => call.cmd === 'osascript'))
})

test('toSafeJSON never includes either Slack token', () => {
  const loaded = loadConfig({
    local: {
      jiraSite: 'https://x.atlassian.net', jiraEmail: 'a@b.com', jiraToken: 'jira-secret', myAccountId: 'acct',
      repos: {}, ...slackConfig,
    },
    shared: { docsDir: '/d' },
  })
  const json = JSON.stringify(loaded.toSafeJSON())
  assert.ok(!json.includes('xoxb-1'))
  assert.ok(!json.includes('xapp-1'))
  assert.ok(json.includes('U123'), 'the user id is not a secret')
  assert.ok(!JSON.stringify(loaded).includes('xoxb-1'))
})
