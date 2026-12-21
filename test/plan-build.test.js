import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore } from '../store/db.js'
import { branchName, createBuilds } from '../jobs/plan/build.js'

const REPO = 'PerformYard/PerformYard'

function setup({ prs = [{ position: 1, title: 'Add the route', subtaskKey: 'PY-101' }, { position: 2, title: 'Show the button', subtaskKey: 'PY-102' }], kind = 'story', skills = {}, portBusy = false, gitFail = null, maxBuilds = undefined, stepTimes = [] } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'plan-build-'))
  const docsDir = join(root, 'docs', 'PY-1:Export')
  mkdirSync(docsDir, { recursive: true })
  const store = openStore(':memory:', { now: () => new Date('2026-12-18T17:00:00Z') })
  store.addTicket({ key: 'PY-1', repo: REPO, title: 'Export', phase: 'approved' })
  store.updateTicket('PY-1', {
    docsDir, checkout: '/auto/tickets/PY-1', sessionId: 'plan-session', slackChannel: 'D1', slackTs: '5.5',
    brief: { facts: { kind, steps: 3, touches: {} }, changes: [], openQuestions: [], suggestion: null },
  })
  store.setTicketPrs('PY-1', prs)
  for (const [index, minutes] of stepTimes.entries()) {
    store.addBuildStep({ ticketKey: `PY-9${index}`, position: 1, step: 'finisher', startedAt: new Date(0).toISOString(), finishedAt: new Date(minutes * 60_000).toISOString(), ok: true })
  }
  const posted = []
  const updated = []
  const transitions = []
  const created = []
  const spawned = []
  const gitCalls = []
  const launched = []
  let prNumber = 10
  let clock = 0
  const defaults = {
    work: () => ({ ok: true, commits: 2 }),
    finisher: () => ({ ok: true, fixed: [], raised: [], browser: 'done' }),
    openPr: () => ({ ok: true, pr: prNumber++, url: `https://github.com/pr/${prNumber - 1}` }),
    testTicket: () => { writeFileSync(join(docsDir, 'ship.md'), '## Testing instructions\n\n1. Try it.\n\n## QA Impact\n\nExports.\n'); return { ok: true, ship: join(docsDir, 'ship.md') } },
    bugNotes: () => ({ ok: true, ship: join(docsDir, 'ship.md') }),
    fix: () => ({ ok: true }),
  }
  const behaviour = { ...defaults, ...skills }
  const spawnSkill = async (options) => {
    spawned.push(options)
    const which = options.resume ? 'fix'
      : options.prompt.includes('--work') ? 'work'
        : options.prompt.startsWith('/ticket-finisher') ? 'finisher'
          : options.prompt.startsWith('/open-pr') ? 'openPr'
            : options.prompt.startsWith('/test-ticket') ? 'testTicket'
              : 'bugNotes'
    const result = await behaviour[which](options)
    return { code: result ? 0 : 1, result, sessionId: `${which}-session`, ...(result ? {} : { error: 'claude exited with 1' }) }
  }
  const builds = createBuilds(
    {
      config: {
        myAccountId: 'me', jiraSite: 'https://j.test', docsDir: join(root, 'docs'),
        automations: { plan: { portWaitMinutes: 30, buildTimeoutMinutes: 90, maxBuilds }, checkouts: { [REPO]: { lockfile: 'package-lock.json', install: ['npm', 'ci'] } } },
      },
      store,
      notifier: {
        post: async (message) => { posted.push(message); return { channel: 'D1', ts: `7.${posted.length}` } },
        update: async (message) => { updated.push(message); return { ok: true } },
      },
    },
    {
      run: async (cmd, args) => {
        gitCalls.push([cmd, ...args])
        if (gitFail && args.includes(gitFail)) return { code: 1, stdout: '', stderr: `${gitFail} broke` }
        if (cmd === 'lsof') return portBusy ? { code: 0, stdout: 'node *:8888 (LISTEN)', stderr: '' } : { code: 1, stdout: '', stderr: '' }
        if (args.includes('rev-parse') && args.includes('--verify')) return { code: 1, stdout: '', stderr: '' }
        return { code: 0, stdout: '', stderr: '' }
      },
      spawnSkill,
      jira: {
        transitionTo: async (_config, key, names) => { transitions.push([key, names[0]]); return { ok: true, to: names[0] } },
        createSubtask: async (_config, subtask) => { created.push(subtask.summary); return `PY-20${created.length}` },
      },
      launch: async (options) => { launched.push(options); return { ok: true } },
      sleep: async () => {},
      install: async () => false,
      now: () => (clock += 60_000),
    },
  )
  return { root, docsDir, store, builds, posted, updated, transitions, created, spawned, gitCalls, launched, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

const textOf = (message) => message.blocks.filter((block) => block.type === 'section').map((block) => block.text.text).join('\n')
const optionsOf = (message) => message.blocks.filter((block) => block.type === 'actions').flatMap((block) => block.elements.map((element) => element.action_id.split(':').slice(2).join(':')))
const switches = (context) => context.gitCalls.filter((call) => call.includes('switch')).map((call) => call.slice(call.indexOf('switch') + 1))

test('branchName starts with the subtask or ticket key and slugs the title', () => {
  assert.equal(branchName({ key: 'PY-1', subtaskKey: 'PY-101', title: 'Add the Route (API)!' }), 'PY-101-add-the-route-api')
  assert.equal(branchName({ key: 'PY-1', subtaskKey: null, title: 'Export' }), 'PY-1-export')
  assert.ok(branchName({ key: 'PY-1', subtaskKey: null, title: 'x'.repeat(200) }).length <= 60)
})

test('start moves the ticket and each subtask to In Progress as it starts', async () => {
  const context = setup()
  try {
    await context.builds.start('PY-1', 'hands-off')
    await context.builds.idle()
    assert.deepEqual(context.transitions, [['PY-1', 'In Progress'], ['PY-101', 'In Progress'], ['PY-102', 'In Progress']])
  } finally {
    context.cleanup()
  }
})

test('start creates missing subtasks first', async () => {
  const context = setup({ prs: [{ position: 1, title: 'A' }, { position: 2, title: 'B' }] })
  try {
    await context.builds.start('PY-1', 'hands-off')
    await context.builds.idle()
    assert.deepEqual(context.created, ['A', 'B'])
    assert.deepEqual(context.store.ticketPrs('PY-1').map((pr) => pr.subtask_key), ['PY-201', 'PY-202'])
  } finally {
    context.cleanup()
  }
})

test('subtasks are stacked: PR 2 branches from PR 1 and targets it', async () => {
  const context = setup()
  try {
    await context.builds.start('PY-1', 'hands-off')
    await context.builds.idle()
    assert.deepEqual(switches(context), [['-c', 'PY-101-add-the-route', 'origin/master'], ['-c', 'PY-102-show-the-button', 'origin/PY-101-add-the-route']])
    const openPrs = context.spawned.filter((call) => call.prompt.startsWith('/open-pr'))
    assert.match(openPrs[0].prompt, /--base master /)
    assert.match(openPrs[1].prompt, /--base PY-101-add-the-route /)
    assert.match(openPrs[0].prompt, /--title "PY-101 Add the route"/)
    assert.deepEqual(context.store.ticketPrs('PY-1').map((pr) => [pr.branch, pr.pr_number, pr.state]), [
      ['PY-101-add-the-route', 10, 'opened'], ['PY-102-show-the-button', 11, 'opened'],
    ])
  } finally {
    context.cleanup()
  }
})

test('each PR runs work, finisher with its base, then open-pr, with build tools and the docs dir', async () => {
  const context = setup()
  try {
    await context.builds.start('PY-1', 'hands-off')
    await context.builds.idle()
    const prompts = context.spawned.map((call) => call.prompt.split(' ').slice(0, 1).join(' ') + (call.prompt.includes('--work') ? ' --work' : ''))
    assert.deepEqual(prompts, ['/ticket-planner --work', '/ticket-finisher', '/open-pr', '/ticket-planner --work', '/ticket-finisher', '/open-pr', '/test-ticket'])
    assert.match(context.spawned[1].prompt, new RegExp(`--docs ${context.docsDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} --base origin/master --pr 1`))
    assert.match(context.spawned[4].prompt, /--base origin\/PY-101-add-the-route --pr 2/)
    assert.ok(context.spawned.every((call) => call.allowedTools.includes('Bash(git push:*)')))
    assert.ok(context.spawned.every((call) => call.addDirs.includes(context.docsDir.replace(/\/PY-1:Export$/, ''))))
  } finally {
    context.cleanup()
  }
})

test('hands-off runs to the end, drafts the testing notes and offers Ship it', async () => {
  const context = setup()
  try {
    await context.builds.start('PY-1', 'hands-off')
    await context.builds.idle()
    assert.equal(context.store.ticket('PY-1').phase, 'ready-to-ship')
    const ship = context.posted.at(-1)
    assert.match(textOf(ship), /Ready to ship\* · 2 draft PRs/)
    assert.match(textOf(ship), /Ship it will:\n• mark PRs #10, #11 ready for review\n• move PY-101, PY-102 to In Code Review\n• post the testing instructions as a comment on PY-1\n• write QA Impact/)
    assert.deepEqual(optionsOf(ship), ['ship', 'open-session'])
    assert.equal(context.store.pendingDecisions('PY-1').at(-1).subject, 'ship')
  } finally {
    context.cleanup()
  }
})

test('a bug also runs bug-notes before Ship it', async () => {
  const context = setup({ kind: 'bug', prs: [{ position: 1, title: 'Fix it' }] })
  try {
    await context.builds.start('PY-1', 'hands-off')
    await context.builds.idle()
    assert.ok(context.spawned.some((call) => call.prompt.startsWith('/bug-notes PY-1 --unattended')))
  } finally {
    context.cleanup()
  }
})

test('checkpoints mode waits after each PR with Continue / Open session / Stop', async () => {
  const context = setup()
  try {
    await context.builds.start('PY-1', 'checkpoints')
    await context.builds.idle()
    assert.equal(context.store.ticket('PY-1').phase, 'waiting')
    const checkpoint = context.posted.at(-1)
    assert.deepEqual(optionsOf(checkpoint), ['continue', 'open-session', 'stop'])
    assert.match(textOf(checkpoint), /PR 1 of 2 ready.*github\.com\/pr\/10/)
    assert.equal(context.spawned.filter((call) => call.prompt.startsWith('/open-pr')).length, 1)
    await context.builds.continue('PY-1')
    await context.builds.idle()
    assert.equal(context.store.ticket('PY-1').phase, 'ready-to-ship')
  } finally {
    context.cleanup()
  }
})

test('a raised finding gets Fix / Skip and holds back Ship it until answered', async () => {
  const context = setup({
    prs: [{ position: 1, title: 'Export' }],
    skills: { finisher: () => ({ ok: true, fixed: [], raised: [{ n: 1, finding: 'Unscoped query', analysis: 'changes who can see data', file: 'a.ts:3' }], browser: 'done' }) },
  })
  try {
    await context.builds.start('PY-1', 'hands-off')
    await context.builds.idle()
    const finding = context.posted.find((message) => /Finding 1/.test(textOf(message)))
    assert.deepEqual(optionsOf(finding), ['fix:1', 'skip:1', 'open-session'])
    assert.match(textOf(finding), /Unscoped query[\s\S]*changes who can see data[\s\S]*a\.ts:3/)
    assert.ok(!context.posted.some((message) => optionsOf(message).includes('ship')))
    const decision = context.store.pendingDecisions('PY-1').find((row) => row.subject === 'finding')
    context.store.answerDecision(decision.id, { answer: 'skip:1', via: 'slack' })
    await context.builds.findingAnswered('PY-1')
    assert.ok(optionsOf(context.posted.at(-1)).includes('ship'))
  } finally {
    context.cleanup()
  }
})

test('fix resumes the build session on that PR’s branch and pushes', async () => {
  const context = setup({
    prs: [{ position: 1, title: 'Export' }],
    skills: { finisher: () => ({ ok: true, fixed: [], raised: [{ n: 1, finding: 'Missing check', analysis: 'a', file: 'a.ts:1' }], browser: 'done' }) },
  })
  try {
    await context.builds.start('PY-1', 'hands-off')
    await context.builds.idle()
    const decision = context.store.pendingDecisions('PY-1').find((row) => row.subject === 'finding')
    context.store.answerDecision(decision.id, { answer: 'fix:1', via: 'slack' })
    await context.builds.fix('PY-1', 1)
    await context.builds.idle()
    const fix = context.spawned.at(-1)
    assert.equal(fix.resume, 'work-session')
    assert.match(fix.prompt, /Missing check/)
    assert.match(fix.prompt, /push/)
    assert.deepEqual(switches(context).at(-1), ['PY-1-export'])
    assert.ok(optionsOf(context.posted.at(-1)).includes('ship'))
  } finally {
    context.cleanup()
  }
})

test('a failed step stops the build with the failure and Retry / Open session / Stop', async () => {
  const context = setup({ skills: { work: () => ({ ok: false, failedStep: '1.3 Add the route', error: 'test still fails' }) } })
  try {
    await context.builds.start('PY-1', 'hands-off')
    await context.builds.idle()
    assert.equal(context.store.ticket('PY-1').phase, 'stopped')
    const failure = context.posted.at(-1)
    assert.match(textOf(failure), /PR 1 stopped at 1\.3 Add the route: test still fails/)
    assert.deepEqual(optionsOf(failure), ['continue', 'open-session', 'stop'])
    assert.equal(context.store.ticket('PY-1').session_id, 'work-session')
    assert.equal(context.store.ticketPrs('PY-1')[0].state, 'failed')
  } finally {
    context.cleanup()
  }
})

test('retrying a failed PR switches back to its branch instead of creating it', async () => {
  let attempts = 0
  const context = setup({ prs: [{ position: 1, title: 'Export' }], skills: { work: () => (++attempts === 1 ? { ok: false, failedStep: '1.1', error: 'x' } : { ok: true, commits: 1 }) } })
  try {
    await context.builds.start('PY-1', 'hands-off')
    await context.builds.idle()
    await context.builds.continue('PY-1')
    await context.builds.idle()
    assert.deepEqual(switches(context), [['-c', 'PY-1-export', 'origin/master'], ['PY-1-export']])
    assert.equal(context.store.ticket('PY-1').phase, 'ready-to-ship')
  } finally {
    context.cleanup()
  }
})

test('busy port: waits, then skips browser checks and says so', async () => {
  const context = setup({ prs: [{ position: 1, title: 'Export' }], portBusy: true })
  try {
    await context.builds.start('PY-1', 'hands-off')
    await context.builds.idle()
    assert.match(context.spawned.find((call) => call.prompt.startsWith('/ticket-finisher')).prompt, /--no-browser/)
    assert.ok(context.posted.some((message) => /browser checks skipped: 8888 busy/.test(textOf(message))))
  } finally {
    context.cleanup()
  }
})

test('stop between PRs leaves the build stopped with what is done', async () => {
  const context = setup()
  try {
    await context.builds.start('PY-1', 'checkpoints')
    await context.builds.idle()
    await context.builds.stop('PY-1')
    assert.equal(context.store.ticket('PY-1').phase, 'stopped')
    assert.match(textOf(context.posted.at(-1)), /Stopped · 1 of 2 PRs open/)
  } finally {
    context.cleanup()
  }
})

test('a second build waits for the first', async () => {
  const context = setup({ prs: [{ position: 1, title: 'Export' }], maxBuilds: 1 })
  context.store.addTicket({ key: 'PY-2', repo: REPO, title: 'Other', phase: 'approved' })
  context.store.updateTicket('PY-2', { docsDir: context.docsDir, checkout: '/auto/tickets/PY-2', slackTs: '8.8', brief: { facts: { kind: 'story' } } })
  context.store.setTicketPrs('PY-2', [{ position: 1, title: 'Other' }])
  try {
    await context.builds.start('PY-1', 'hands-off')
    await context.builds.start('PY-2', 'hands-off')
    assert.equal(context.store.ticket('PY-2').phase, 'build-queued')
    assert.ok(context.posted.some((message) => message.threadTs === '8.8' && /Queued/.test(textOf(message))))
    await context.builds.idle()
    assert.equal(context.store.ticket('PY-1').phase, 'ready-to-ship')
    assert.equal(context.store.ticket('PY-2').phase, 'ready-to-ship')
  } finally {
    context.cleanup()
  }
})

test('steer creates the first branch, moves Jira, opens Terminal and hands off', async () => {
  const context = setup()
  try {
    await context.builds.start('PY-1', 'steer')
    assert.equal(context.store.ticket('PY-1').phase, 'handed-off')
    assert.deepEqual(context.transitions, [['PY-1', 'In Progress'], ['PY-101', 'In Progress']])
    assert.deepEqual(switches(context), [['-c', 'PY-101-add-the-route', 'origin/master']])
    assert.equal(context.spawned.length, 0)
    assert.match(context.launched[0].script, /claude /)
    assert.match(context.launched[0].script, /plan\.md/)
  } finally {
    context.cleanup()
  }
})

test('busyBranches lists the branches of building tickets', async () => {
  const context = setup()
  try {
    context.store.updateTicket('PY-1', { phase: 'building' })
    context.store.updateTicketPr('PY-1', 1, { branch: 'PY-101-add-the-route' })
    assert.deepEqual([...context.builds.busyBranches()], [`${REPO}#PY-101-add-the-route`])
  } finally {
    context.cleanup()
  }
})

test('a fix waits for the running build, and Ship it waits for the fix', async () => {
  let context = null
  let raised = false
  context = setup({
    skills: {
      finisher: () => {
        if (raised) return { ok: true, fixed: [], raised: [], browser: 'done' }
        raised = true
        return { ok: true, fixed: [], raised: [{ n: 1, finding: 'Missing check', analysis: 'a', file: 'a.ts:1' }], browser: 'done' }
      },
      work: (options) => {
        if (options.prompt.endsWith('--work 2')) {
          const decision = context.store.pendingDecisions('PY-1').find((row) => row.subject === 'finding')
          context.store.answerDecision(decision.id, { answer: 'fix:1', via: 'slack' })
          context.builds.fix('PY-1', 1)
        }
        return { ok: true, commits: 1 }
      },
    },
  })
  try {
    await context.builds.start('PY-1', 'hands-off')
    await context.builds.idle()
    const lastOpen = context.spawned.findLastIndex((call) => call.prompt.startsWith('/open-pr'))
    const fixAt = context.spawned.findIndex((call) => call.resume)
    assert.ok(fixAt > lastOpen, `fix ran at ${fixAt}, before PR 2 opened at ${lastOpen}`)
    const fixedAt = context.posted.findIndex((message) => /Finding 1 fixed/.test(textOf(message)))
    const shipAt = context.posted.findIndex((message) => optionsOf(message).includes('ship'))
    assert.ok(fixedAt !== -1 && shipAt > fixedAt, `ship offered at ${shipAt}, fix reported at ${fixedAt}`)
  } finally {
    context.cleanup()
  }
})

test('a fix with no result is reported as not finished and keeps Ship it back', async () => {
  const context = setup({
    prs: [{ position: 1, title: 'Export' }],
    skills: { finisher: () => ({ ok: true, fixed: [], raised: [{ n: 1, finding: 'Missing check', analysis: 'a', file: 'a.ts:1' }], browser: 'done' }), fix: () => ({}) },
  })
  try {
    await context.builds.start('PY-1', 'hands-off')
    await context.builds.idle()
    const decision = context.store.pendingDecisions('PY-1').find((row) => row.subject === 'finding')
    context.store.answerDecision(decision.id, { answer: 'fix:1', via: 'slack' })
    await context.builds.fix('PY-1', 1)
    await context.builds.idle()
    const last = context.posted.at(-1)
    assert.match(textOf(last), /Finding 1 fix didn't finish/)
    assert.deepEqual(optionsOf(last), ['fix:1', 'skip:1', 'open-session'])
    assert.ok(!context.posted.some((message) => optionsOf(message).includes('ship')))
  } finally {
    context.cleanup()
  }
})

test('a steer start whose branch cannot be made says so and reports failure', async () => {
  const context = setup({ gitFail: 'switch' })
  try {
    assert.deepEqual(await context.builds.start('PY-1', 'steer'), { ok: false })
    assert.match(textOf(context.posted.at(-1)), /Steer failed: git switch failed: switch broke/)
    assert.notEqual(context.store.ticket('PY-1').phase, 'handed-off')
  } finally {
    context.cleanup()
  }
})

test('a queued build that went Done in Jira does not start', async () => {
  const context = setup({ prs: [{ position: 1, title: 'Export' }], maxBuilds: 1 })
  context.store.addTicket({ key: 'PY-2', repo: REPO, title: 'Other', phase: 'approved' })
  context.store.updateTicket('PY-2', { docsDir: context.docsDir, checkout: '/auto/tickets/PY-2', slackTs: '8.8', brief: { facts: { kind: 'story' } } })
  context.store.setTicketPrs('PY-2', [{ position: 1, title: 'Other' }])
  try {
    await context.builds.start('PY-1', 'hands-off')
    await context.builds.start('PY-2', 'hands-off')
    context.store.updateTicket('PY-2', { phase: 'done' })
    await context.builds.idle()
    assert.equal(context.store.ticket('PY-2').phase, 'done')
    assert.ok(!context.spawned.some((call) => call.cwd === '/auto/tickets/PY-2'))
  } finally {
    context.cleanup()
  }
})

test('stop during a step takes effect when that step ends', async () => {
  let context = null
  context = setup({
    prs: [{ position: 1, title: 'Export' }],
    skills: { work: () => { context.builds.stop('PY-1'); return { ok: true, commits: 1 } } },
  })
  try {
    await context.builds.start('PY-1', 'hands-off')
    await context.builds.idle()
    assert.ok(!context.spawned.some((call) => call.prompt.startsWith('/ticket-finisher')))
    assert.equal(context.store.ticket('PY-1').phase, 'stopped')
  } finally {
    context.cleanup()
  }
})

test('stop while drafting the ship notes stops before Ship it', async () => {
  let context = null
  context = setup({
    prs: [{ position: 1, title: 'Export' }],
    kind: 'bug',
    skills: { testTicket: () => { context.builds.stop('PY-1'); return { ok: true } } },
  })
  try {
    await context.builds.start('PY-1', 'hands-off')
    await context.builds.idle()
    assert.ok(!context.spawned.some((call) => call.prompt.startsWith('/bug-notes')))
    assert.equal(context.store.ticket('PY-1').phase, 'stopped')
    assert.ok(!context.posted.some((message) => optionsOf(message).includes('ship')))
  } finally {
    context.cleanup()
  }
})

function deferred() {
  let resolve
  const promise = new Promise((done) => { resolve = done })
  return { promise, resolve }
}

function addTicket(context, key) {
  context.store.addTicket({ key, repo: REPO, title: key, phase: 'approved' })
  context.store.updateTicket(key, { docsDir: context.docsDir, checkout: `/auto/tickets/${key}`, slackTs: `${key}.ts`, brief: { facts: { kind: 'story' } } })
  context.store.setTicketPrs(key, [{ position: 1, title: key }])
}

const settle = () => new Promise((resolve) => setImmediate(resolve))
const spawnedFor = (context, key, prefix) => context.spawned.filter((call) => call.cwd === `/auto/tickets/${key}` && call.prompt.startsWith(prefix))

test('two builds run side by side', async () => {
  const gate = deferred()
  const context = setup({ prs: [{ position: 1, title: 'Export' }], skills: { work: (options) => (options.cwd === '/auto/tickets/PY-1' ? gate.promise.then(() => ({ ok: true, commits: 1 })) : { ok: true, commits: 1 }) } })
  addTicket(context, 'PY-2')
  try {
    await context.builds.start('PY-1', 'hands-off')
    await context.builds.start('PY-2', 'hands-off')
    await settle()
    assert.equal(context.store.ticket('PY-1').phase, 'building')
    assert.notEqual(context.store.ticket('PY-2').phase, 'build-queued')
    assert.equal(spawnedFor(context, 'PY-2', '/ticket-planner').length, 1)
    gate.resolve()
    await context.builds.idle()
    assert.equal(context.store.ticket('PY-1').phase, 'ready-to-ship')
    assert.equal(context.store.ticket('PY-2').phase, 'ready-to-ship')
  } finally {
    context.cleanup()
  }
})

test('a build past the limit queues and starts when one finishes', async () => {
  const gate = deferred()
  const context = setup({ prs: [{ position: 1, title: 'Export' }], skills: { work: () => gate.promise.then(() => ({ ok: true, commits: 1 })) } })
  addTicket(context, 'PY-2')
  addTicket(context, 'PY-3')
  try {
    await context.builds.start('PY-1', 'hands-off')
    await context.builds.start('PY-2', 'hands-off')
    await context.builds.start('PY-3', 'hands-off')
    await settle()
    assert.equal(context.store.ticket('PY-3').phase, 'build-queued')
    assert.ok(context.posted.some((message) => message.threadTs === 'PY-3.ts' && /Queued behind PY-1, PY-2/.test(textOf(message))))
    gate.resolve()
    await context.builds.idle()
    assert.equal(context.store.ticket('PY-3').phase, 'ready-to-ship')
  } finally {
    context.cleanup()
  }
})

test('the review step waits for another build to finish its review step, then runs', async () => {
  const gate = deferred()
  const order = []
  const context = setup({
    prs: [{ position: 1, title: 'Export' }],
    skills: {
      finisher: (options) => {
        order.push(`start ${options.cwd}`)
        const finish = () => { order.push(`end ${options.cwd}`); return { ok: true, fixed: [], raised: [], browser: 'done' } }
        return options.cwd === '/auto/tickets/PY-1' ? gate.promise.then(finish) : finish()
      },
    },
  })
  addTicket(context, 'PY-2')
  try {
    await context.builds.start('PY-1', 'hands-off')
    await settle()
    await context.builds.start('PY-2', 'hands-off')
    await settle()
    assert.deepEqual(order, ['start /auto/tickets/PY-1'])
    assert.ok(context.posted.some((message) => message.threadTs === 'PY-2.ts' && /waiting for PY-1/.test(textOf(message))))
    gate.resolve()
    await context.builds.idle()
    assert.deepEqual(order, ['start /auto/tickets/PY-1', 'end /auto/tickets/PY-1', 'start /auto/tickets/PY-2', 'end /auto/tickets/PY-2'])
  } finally {
    context.cleanup()
  }
})

test('a fix does not wait for another ticket’s build', async () => {
  const gate = deferred()
  const context = setup({
    prs: [{ position: 1, title: 'Export' }],
    skills: {
      finisher: (options) => (options.cwd === '/auto/tickets/PY-1'
        ? { ok: true, fixed: [], raised: [{ n: 1, finding: 'Missing check', analysis: 'a', file: 'a.ts:1' }], browser: 'done' }
        : { ok: true, fixed: [], raised: [], browser: 'done' }),
      work: (options) => (options.cwd === '/auto/tickets/PY-2' ? gate.promise.then(() => ({ ok: true, commits: 1 })) : { ok: true, commits: 1 }),
    },
  })
  addTicket(context, 'PY-2')
  try {
    await context.builds.start('PY-1', 'hands-off')
    await context.builds.start('PY-2', 'hands-off')
    for (let tick = 0; tick < 20 && context.store.ticket('PY-1').phase !== 'ready-to-ship'; tick++) await settle()
    const decision = context.store.pendingDecisions('PY-1').find((row) => row.subject === 'finding')
    context.store.answerDecision(decision.id, { answer: 'fix:1', via: 'slack' })
    await context.builds.fix('PY-1', 1)
    for (let tick = 0; tick < 20 && !context.posted.some((message) => /Finding 1 fixed/.test(textOf(message))); tick++) await settle()
    assert.ok(context.posted.some((message) => /Finding 1 fixed/.test(textOf(message))))
    assert.ok(context.posted.some((message) => message.threadTs === '5.5' && optionsOf(message).includes('ship')))
    assert.equal(context.store.ticket('PY-2').phase, 'building')
    gate.resolve()
    await context.builds.idle()
  } finally {
    context.cleanup()
  }
})

test('every step’s time is recorded', async () => {
  const context = setup({ prs: [{ position: 1, title: 'Export' }] })
  try {
    await context.builds.start('PY-1', 'hands-off')
    await context.builds.idle()
    const steps = context.store.db.prepare('SELECT step, position, ok FROM build_steps ORDER BY id').all().map((row) => ({ ...row }))
    assert.deepEqual(steps, [
      { step: 'work', position: 1, ok: 1 },
      { step: 'finisher', position: 1, ok: 1 },
      { step: 'open-pr', position: 1, ok: 1 },
      { step: 'test-ticket', position: null, ok: 1 },
    ])
    assert.ok(context.store.stepTimes('finisher').medianMinutes > 0)
  } finally {
    context.cleanup()
  }
})

test('skipped browser checks say how long the review step usually takes', async () => {
  const context = setup({ prs: [{ position: 1, title: 'Export' }], portBusy: true, stepTimes: [4, 6, 8] })
  try {
    await context.builds.start('PY-1', 'hands-off')
    await context.builds.idle()
    assert.ok(context.posted.some((message) => /8888 busy for 30 minutes; the review step usually takes 6 min \(longest 8\)/.test(textOf(message))))
  } finally {
    context.cleanup()
  }
})

const RICH = {
  n: 1, priority: 'must fix', issue: 'Raw error text can reach the admin toast.', repro: 'Reject the secret read; the toast shows the ARN.',
  fix: 'Throw a fixed admin message and keep the raw error as cause.', precedent: 'no precedent',
  why: 'Plan Step 3 says to leave that message as it is.', file: 'packages/hris-sync/src/api-client.ts:382',
}

test('a raised finding shows the issue, repro, fix, precedent and why it is yours', async () => {
  const context = setup({ prs: [{ position: 1, title: 'Export' }], skills: { finisher: () => ({ ok: true, fixed: [], raised: [RICH], browser: 'done' }) } })
  try {
    await context.builds.start('PY-1', 'hands-off')
    await context.builds.idle()
    const text = textOf(context.posted.find((message) => /Finding 1/.test(textOf(message))))
    assert.equal(text, [
      '*Finding 1* · PR 1 · must fix',
      '*Issue:* Raw error text can reach the admin toast.',
      '*Repro:* Reject the secret read; the toast shows the ARN.',
      '*Fix:* Throw a fixed admin message and keep the raw error as cause.',
      '*Precedent:* no precedent',
      '*Why it’s yours:* Plan Step 3 says to leave that message as it is.',
      '`packages/hris-sync/src/api-client.ts:382`',
    ].join('\n'))
  } finally {
    context.cleanup()
  }
})

test('the fix starts from the proposed fix and precedent, and is marked done when it finishes', async () => {
  const context = setup({ prs: [{ position: 1, title: 'Export' }], skills: { finisher: () => ({ ok: true, fixed: [], raised: [RICH], browser: 'done' }) } })
  try {
    await context.builds.start('PY-1', 'hands-off')
    await context.builds.idle()
    const decision = context.store.pendingDecisions('PY-1').find((row) => row.subject === 'finding')
    context.store.answerDecision(decision.id, { answer: 'fix:1', via: 'slack' })
    assert.equal(context.store.droppedFixes().length, 1)
    await context.builds.fix('PY-1', 1)
    await context.builds.idle()
    const prompt = context.spawned.at(-1).prompt
    assert.match(prompt, /Raw error text can reach the admin toast/)
    assert.match(prompt, /Proposed fix: Throw a fixed admin message/)
    assert.match(prompt, /Precedent: no precedent/)
    assert.match(prompt, /last line of your output is exactly one result line[\s\S]*WD_RESULT \{"ok":true,"commit":"<sha>"\}[\s\S]*WD_RESULT \{"ok":false,"error":"<one line>"\}/)
    assert.equal(context.store.droppedFixes().length, 0)
  } finally {
    context.cleanup()
  }
})
