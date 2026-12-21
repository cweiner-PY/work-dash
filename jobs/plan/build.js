import { dirname, join } from 'node:path'
import { launchScript, q } from '../../actions/open.js'
import { run as defaultRun } from '../../util/run.js'
import { BUILD_ALLOWED_TOOLS, spawnSkill as defaultSpawnSkill } from '../claude.js'
import { FETCH_TIMEOUT, installIfLockChanged } from '../checkout.js'
import { findingText, threadReply } from './brief.js'
import { createSubtask, transitionTo } from './jira-write.js'
import { waitForPort } from './port.js'
import { parseShip, readShip, shipActions } from './ship.js'
import { ensureSubtasks } from './subtasks.js'

const APP_PORT = 8888
export const BUILD_STEPS = ['work', 'finisher', 'open-pr', 'test-ticket', 'bug-notes', 'fix']
const BRANCH_LIMIT = 60
const CHECKPOINT_OPTIONS = ['continue', 'open-session', 'stop']

export function branchName({ key, subtaskKey, title }) {
  const prefix = subtaskKey ?? key
  const slug = (title ?? '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  return `${prefix}-${slug}`.slice(0, BRANCH_LIMIT).replace(/-+$/, '')
}

export function createBuilds({ config, store, notifier }, io = {}) {
  const {
    run = defaultRun,
    spawnSkill = defaultSpawnSkill,
    jira = { transitionTo, createSubtask },
    launch = launchScript,
    sleep = (ms) => new Promise((done) => setTimeout(done, ms)),
    install = installIfLockChanged,
    now = Date.now,
  } = io
  const stopRequested = new Set()
  const fixing = new Map()
  const chains = new Map()
  const building = new Set()
  const active = new Set()
  const waiting = []
  let version = 0
  let finisherTurn = Promise.resolve()
  let finisherHolder = null

  const plan = config.automations?.plan ?? {}
  const maxBuilds = plan.maxBuilds ?? 2
  const timeoutMs = (plan.buildTimeoutMinutes ?? 90) * 60_000
  const logPath = (key, step) => join(config.automations?.logsDir ?? '', 'build', `${key}-${step}.jsonl`)

  async function say(key, text, { buttons = [], subject = null, question = '', options = [] } = {}) {
    const ticket = store.ticket(key)
    let decisionId = null
    if (buttons.length) {
      decisionId = store.addDecision({ subject, ticketKey: key, question, status: 'pending', options })
    }
    const posted = await notifier.post({ ...threadReply({ text, buttons, decisionId }), threadTs: ticket.slack_ts ?? undefined })
    if (decisionId && posted?.ts) store.setDecisionMessage(decisionId, { channel: posted.channel, ts: posted.ts })
    return decisionId
  }

  async function git(dir, args, options = {}) {
    const result = await run('git', ['-C', dir, ...args], options)
    if (result.code !== 0) throw new Error(`git ${args[0]} failed: ${(result.stderr || result.stdout).trim()}`)
    return result
  }

  async function skill(key, step, cwd, prompt, { waitedMs = 0, ...extra } = {}) {
    const ticket = store.ticket(key)
    const startedAt = now()
    const outcome = await spawnSkill({
      cwd, prompt, allowedTools: BUILD_ALLOWED_TOOLS, addDirs: [dirname(ticket.docs_dir)],
      timeoutMs, logPath: logPath(key, step), ...extra,
    })
    const perPr = /^pr(\d+)-(.+)$/.exec(step)
    store.addBuildStep({
      ticketKey: key, position: perPr ? Number(perPr[1]) : null, step: perPr ? perPr[2] : step.replace(/-\d+$/, ''),
      startedAt: new Date(startedAt).toISOString(), finishedAt: new Date(now()).toISOString(), ok: outcome.result?.ok === true, waitedMs,
    })
    return outcome
  }

  function schedule(key, task) {
    const next = (chains.get(key) ?? Promise.resolve()).then(task).catch((error) => console.warn(`build ${key}: ${error.message}`))
    chains.set(key, next)
    version += 1
    return next
  }

  async function inFinisherTurn(key, position, task) {
    const previous = finisherTurn
    let release
    finisherTurn = new Promise((done) => { release = done })
    if (finisherHolder) await say(key, `PR ${position}: waiting for ${finisherHolder} to finish its review step, then this one starts.`)
    const queuedAt = now()
    await previous
    finisherHolder = key
    try {
      return await task(now() - queuedAt)
    } finally {
      finisherHolder = null
      release()
    }
  }

  async function moveSubtask(key, names) {
    if (!key) return
    const moved = await jira.transitionTo(config, key, names).catch((error) => ({ ok: false, error: error.message }))
    if (!moved.ok) console.warn(`could not move ${key} to ${names[0]}: ${moved.error ?? moved.available?.join(', ')}`)
  }

  async function checkoutBranch(key, pr, prs) {
    const ticket = store.ticket(key)
    const dir = ticket.checkout
    const branch = pr.branch ?? branchName({ key, subtaskKey: pr.subtask_key, title: pr.title })
    const previous = prs.find((row) => row.position === pr.position - 1)
    const base = previous ? previous.branch : 'master'
    await git(dir, ['fetch', 'origin'], { timeout: FETCH_TIMEOUT })
    if (pr.branch) await git(dir, ['switch', branch])
    else await git(dir, ['switch', '-c', branch, `origin/${base}`])
    store.updateTicketPr(key, pr.position, { branch })
    const checkout = config.automations.checkouts?.[ticket.repo] ?? {}
    await install(dir, { run, lockfile: checkout.lockfile, install: checkout.install })
    return { dir, branch, base }
  }

  async function raiseFindings(key, position, raised) {
    const already = store.db.prepare("SELECT COUNT(*) AS count FROM decisions WHERE ticket_key = ? AND subject = 'finding'").get(key).count
    for (const [index, finding] of raised.entries()) {
      const n = already + index + 1
      const record = { ...finding, n, position }
      await say(key, findingText(record), {
        subject: 'finding',
        question: JSON.stringify(record),
        options: [`fix:${n}`, `skip:${n}`, 'open-session'],
        buttons: [{ label: 'Fix', option: `fix:${n}`, primary: true }, { label: 'Skip', option: `skip:${n}` }, { label: 'Open session', option: 'open-session' }],
      })
    }
  }

  async function buildPr(key, pr, prs) {
    const ticket = store.ticket(key)
    await moveSubtask(pr.subtask_key, ['In Progress'])
    store.updateTicketPr(key, pr.position, { state: 'building' })
    let checkedOut
    try {
      checkedOut = await checkoutBranch(key, pr, prs)
    } catch (error) {
      return { ok: false, step: 'checkout', error: error.message }
    }
    const { dir, branch, base } = checkedOut
    store.updateTicket(key, { sessionBranch: branch })

    const work = await skill(key, `pr${pr.position}-work`, dir, `/ticket-planner ${key} --unattended --work ${pr.position}`)
    if (work.sessionId) store.updateTicket(key, { sessionId: work.sessionId })
    if (work.result?.ok !== true) return { ok: false, step: work.result?.failedStep ?? 'work', error: work.result?.error ?? work.error ?? 'no result' }
    if (stopRequested.has(key)) return { ok: false, stopped: true }

    const finished = await inFinisherTurn(key, pr.position, async (lockWaitMs) => {
      const portWaitStart = now()
      const portFree = await waitForPort(APP_PORT, { run, sleep, minutes: plan.portWaitMinutes ?? 30 })
      if (!portFree) {
        const usual = store.stepTimes('finisher')
        const typical = usual ? `; the review step usually takes ${usual.medianMinutes} min (longest ${usual.maxMinutes})` : ''
        await say(key, `PR ${pr.position}: browser checks skipped: ${APP_PORT} busy for ${plan.portWaitMinutes ?? 30} minutes${typical}.`)
      }
      const finisherPrompt = `/ticket-finisher --unattended --docs ${ticket.docs_dir} --base origin/${base} --pr ${pr.position}${portFree ? '' : ' --no-browser'}`
      return skill(key, `pr${pr.position}-finisher`, dir, finisherPrompt, { waitedMs: lockWaitMs + (now() - portWaitStart) })
    })
    if (finished.result?.ok !== true) return { ok: false, step: 'ticket-finisher', error: finished.result?.failed ?? finished.result?.error ?? finished.error ?? 'no result' }
    if (finished.result.raised?.length) await raiseFindings(key, pr.position, finished.result.raised)
    if (stopRequested.has(key)) return { ok: false, stopped: true }

    const title = `${pr.subtask_key ?? key} ${pr.title}`
    const opened = await skill(key, `pr${pr.position}-open-pr`, dir, `/open-pr --unattended --base ${base} --title "${title.replaceAll('"', "'")}" --docs ${ticket.docs_dir}`)
    if (opened.result?.ok !== true) return { ok: false, step: 'open-pr', error: opened.result?.error ?? opened.error ?? 'no result' }
    store.updateTicketPr(key, pr.position, { state: 'opened', prNumber: opened.result.pr })
    return { ok: true, url: opened.result.url, pr: opened.result.pr }
  }

  async function offerShipIfClear(key) {
    const ticket = store.ticket(key)
    if (ticket.phase !== 'ready-to-ship') return
    const pending = store.pendingDecisions(key)
    if (pending.some((row) => row.subject === 'finding' || row.subject === 'ship')) return
    if ((fixing.get(key) ?? 0) > 0) return
    const prs = store.ticketPrs(key)
    let drafts
    try {
      drafts = readShip(ticket.docs_dir)
    } catch {
      drafts = parseShip('')
    }
    const actions = shipActions(key, prs, drafts).map((action) => `• ${action}`).join('\n')
    const plural = prs.length === 1 ? 'draft PR' : 'draft PRs'
    await say(key, `*Ready to ship* · ${prs.length} ${plural}\nShip it will:\n${actions}\nDrafts are in \`${join(ticket.docs_dir, 'ship.md')}\`. Edit it first to change what gets posted.`, {
      subject: 'ship', options: ['ship', 'open-session'],
      buttons: [{ label: 'Ship it', option: 'ship', primary: true }, { label: 'Open session', option: 'open-session' }],
    })
  }

  async function finish(key) {
    const ticket = store.ticket(key)
    const top = store.ticketPrs(key).at(-1)
    const tested = await skill(key, 'test-ticket', ticket.checkout, `/test-ticket ${key} --unattended --docs ${ticket.docs_dir} --base origin/master`)
    if (tested.result?.ok !== true) await say(key, `Testing notes weren't drafted: ${tested.result?.error ?? tested.error ?? 'no result'}. Write them by hand before Ship it.`)
    if (stopRequested.has(key)) return stopNow(key)
    if (store.ticketBrief(key)?.facts?.kind === 'bug') {
      const noted = await skill(key, 'bug-notes', ticket.checkout, `/bug-notes ${key} --unattended --docs ${ticket.docs_dir}`)
      if (noted.result?.ok !== true) await say(key, `Bug notes weren't drafted: ${noted.result?.error ?? noted.error ?? 'no result'}.`)
      if (stopRequested.has(key)) return stopNow(key)
    }
    store.updateTicket(key, { phase: 'ready-to-ship', sessionBranch: top?.branch ?? null })
    await offerShipIfClear(key)
  }

  async function runFix(key, findingNumber) {
    active.add(key)
    const decision = store.fixAnswered(key, findingNumber)
    const finding = decision ? JSON.parse(decision.question) : null
    let failure = null
    try {
      const ticket = store.ticket(key)
      const pr = store.ticketPrs(key).find((row) => row.position === finding?.position) ?? store.ticketPrs(key).at(-1)
      await git(ticket.checkout, ['switch', pr.branch])
      const details = finding?.issue
        ? `${finding.issue} Proposed fix: ${finding.fix ?? 'none given'} Precedent: ${finding.precedent ?? 'none given'}.`
        : `${finding?.finding ?? ''} ${finding?.analysis ?? ''}`
      const prompt = `Fix raised finding ${findingNumber} on branch ${pr.branch} (${finding?.file ?? ''}): ${details} Write a failing test first, make it pass, commit, then push the branch. The last line of your output is exactly one result line, plain text, no code fence: WD_RESULT {"ok":true,"commit":"<sha>"} when it's pushed, or WD_RESULT {"ok":false,"error":"<one line>"} if you couldn't fix it.`
      const fixed = await skill(key, `fix-${findingNumber}`, ticket.checkout, prompt, { resume: ticket.session_id })
      if (fixed.result?.ok === true) await say(key, `Finding ${findingNumber} fixed and pushed to ${pr.branch}.`)
      else failure = fixed.result?.error ?? fixed.error ?? 'no result'
    } catch (error) {
      failure = error.message
    } finally {
      active.delete(key)
      fixing.set(key, fixing.get(key) - 1)
      if (decision) store.markDecisionDone(decision.id)
    }
    if (failure) {
      await say(key, `Finding ${findingNumber} fix didn't finish: ${failure}`, {
        subject: 'finding', question: decision?.question ?? JSON.stringify({ n: findingNumber }), options: [`fix:${findingNumber}`, `skip:${findingNumber}`, 'open-session'],
        buttons: [{ label: 'Fix', option: `fix:${findingNumber}`, primary: true }, { label: 'Skip', option: `skip:${findingNumber}` }, { label: 'Open session', option: 'open-session' }],
      })
    }
    await offerShipIfClear(key)
  }

  async function stopNow(key, reason = null) {
    stopRequested.delete(key)
    const opened = store.ticketPrs(key).filter((pr) => pr.state === 'opened').length
    const total = store.ticketPrs(key).length
    store.updateTicket(key, { phase: 'stopped', error: reason })
    await say(key, `Stopped · ${opened} of ${total} PRs open. Continue picks up from the next PR.`, {
      subject: 'checkpoint', options: CHECKPOINT_OPTIONS,
      buttons: [{ label: 'Continue', option: 'continue' }, { label: 'Open session', option: 'open-session' }],
    })
  }

  async function runBuild(key) {
    active.add(key)
    store.updateTicket(key, { phase: 'building', error: null })
    try {
      for (;;) {
        const prs = store.ticketPrs(key)
        const next = prs.find((pr) => pr.state !== 'opened')
        if (!next) return await finish(key)
        const built = await buildPr(key, next, prs)
        if (built.stopped) {
          store.updateTicketPr(key, next.position, { state: 'stopped' })
          return await stopNow(key)
        }
        if (!built.ok) {
          store.updateTicketPr(key, next.position, { state: 'failed' })
          store.updateTicket(key, { phase: 'stopped', error: `${built.step}: ${built.error}` })
          await say(key, `PR ${next.position} stopped at ${built.step}: ${built.error}`, {
            subject: 'checkpoint', options: CHECKPOINT_OPTIONS,
            buttons: [{ label: 'Retry', option: 'continue', primary: true }, { label: 'Open session', option: 'open-session' }, { label: 'Stop', option: 'stop' }],
          })
          return
        }
        const remaining = store.ticketPrs(key).filter((pr) => pr.state !== 'opened').length
        if (stopRequested.has(key)) return await stopNow(key)
        if (store.ticket(key).mode === 'checkpoints' && remaining > 0) {
          store.updateTicket(key, { phase: 'waiting' })
          await say(key, `PR ${next.position} of ${prs.length} ready: ${built.url}`, {
            subject: 'checkpoint', options: CHECKPOINT_OPTIONS,
            buttons: [{ label: 'Continue', option: 'continue', primary: true }, { label: 'Open session', option: 'open-session' }, { label: 'Stop', option: 'stop' }],
          })
          return
        }
        await say(key, `PR ${next.position} of ${prs.length} opened as a draft: ${built.url}`)
      }
    } catch (error) {
      store.updateTicket(key, { phase: 'stopped', error: error.message })
      await say(key, `Build stopped: ${error.message}`, {
        subject: 'checkpoint', options: CHECKPOINT_OPTIONS,
        buttons: [{ label: 'Retry', option: 'continue' }, { label: 'Open session', option: 'open-session' }],
      })
    } finally {
      active.delete(key)
      building.delete(key)
      stopRequested.delete(key)
      startWaiting()
    }
  }

  function startBuild(key) {
    building.add(key)
    schedule(key, () => runBuild(key))
  }

  function startWaiting() {
    while (building.size < maxBuilds && waiting.length) {
      const key = waiting.shift()
      if (store.ticket(key)?.phase === 'build-queued') startBuild(key)
    }
  }

  async function enqueue(key) {
    if (building.has(key) || waiting.includes(key)) return
    if (building.size < maxBuilds) {
      startBuild(key)
      return
    }
    store.updateTicket(key, { phase: 'build-queued' })
    waiting.push(key)
    await say(key, `Queued behind ${[...building].join(', ')}. The build starts when one of them finishes or pauses.`)
  }

  async function steer(key) {
    const prs = store.ticketPrs(key)
    const first = prs[0]
    await moveSubtask(first?.subtask_key, ['In Progress'])
    const { dir, branch } = await checkoutBranch(key, first, prs)
    const ticket = store.ticket(key)
    store.updateTicket(key, { phase: 'handed-off', sessionBranch: branch })
    const prompt = `Work ${key} with me step by step. The plan is ${join(ticket.docs_dir, 'plan.md')}; start with PR 1 (${first.title}) on branch ${branch}. Use /ticket-planner's working-through-the-plan commands.`
    const script = `#!/bin/bash\nexport CLAUDE_CODE_DISABLE_TERMINAL_TITLE=1\ncd ${q(dir)} || exit 1\nclaude --add-dir ${q(dirname(ticket.docs_dir))} ${q(prompt)}\n`
    const launched = await launch({ script, name: key, naming: { title: `${key} — ${ticket.title ?? ''} · steer`, titleOnly: true }, config, skill: null, slot: { dir } })
    await say(key, launched?.ok === false ? `Steer: branch ${branch} is ready, but Terminal didn't open: ${launched.message}` : `Steer: branch ${branch} is ready and a session is open in Terminal. It's yours from here.`)
  }

  return {
    async start(key, mode) {
      const subtasks = await ensureSubtasks(key, { store, config, jira })
      if (!subtasks.ok) {
        await say(key, `Start failed creating subtasks: ${subtasks.error}. Nothing was moved in Jira.`)
        return { ok: false }
      }
      const moved = await jira.transitionTo(config, key, ['In Progress']).catch((error) => ({ ok: false, error: error.message }))
      if (!moved.ok) {
        await say(key, `Start failed: couldn't move ${key} to In Progress (${moved.error ?? `available: ${moved.available?.join(', ')}`}).`)
        return { ok: false }
      }
      store.updateTicket(key, { mode })
      if (mode === 'steer') {
        try {
          await steer(key)
        } catch (error) {
          await say(key, `Steer failed: ${error.message}`)
          return { ok: false }
        }
        return { ok: true }
      }
      await enqueue(key)
      return { ok: true }
    },

    async continue(key) {
      await enqueue(key)
    },

    async stop(key) {
      const queuedAt = waiting.indexOf(key)
      if (queuedAt !== -1) waiting.splice(queuedAt, 1)
      if (active.has(key) && building.has(key)) {
        stopRequested.add(key)
        await say(key, 'Stopping after the current step.')
        return
      }
      await stopNow(key)
    },

    async fix(key, findingNumber) {
      fixing.set(key, (fixing.get(key) ?? 0) + 1)
      const behindBuild = active.has(key)
      schedule(key, () => runFix(key, findingNumber))
      if (behindBuild) await say(key, `Finding ${findingNumber}: the fix starts when this ticket's build finishes or pauses.`)
    },

    async findingAnswered(key) {
      await offerShipIfClear(key)
    },

    busyBranches() {
      const busy = new Set()
      for (const ticket of store.ticketsInPhases(['building'])) {
        for (const pr of store.ticketPrs(ticket.key)) if (pr.branch) busy.add(`${ticket.repo}#${pr.branch}`)
      }
      return busy
    },

    async idle() {
      for (;;) {
        const seen = version
        await Promise.all(chains.values())
        if (seen === version) return
      }
    },
  }
}
