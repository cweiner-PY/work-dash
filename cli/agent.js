import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { loadConfig } from '../config.js'
import { run as defaultRun } from '../util/run.js'

export const LABEL = 'com.work-dash.server'
export const PLIST_PATH = join(homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`)
export const AGENT_TOOLS = ['node', 'git', 'gh', 'claude']
const SYSTEM_PATH = ['/usr/bin', '/bin', '/usr/sbin', '/sbin']
const ROOT = join(import.meta.dirname, '..')

const xml = (value) => String(value)
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')

export function plistFor({ nodePath, binPath, cwd, pathEnv, logPath }) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xml(nodePath)}</string>
    <string>${xml(binPath)}</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${xml(cwd)}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${xml(pathEnv)}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${xml(logPath)}</string>
  <key>StandardErrorPath</key>
  <string>${xml(logPath)}</string>
</dict>
</plist>
`
}

export function pathEnvFor(toolPaths) {
  return [...new Set([...toolPaths.map((toolPath) => dirname(toolPath)), ...SYSTEM_PATH])].join(':')
}

export function agentPathFromPlist(text) {
  const match = /<key>PATH<\/key>\s*<string>([^<]*)<\/string>/.exec(text)
  return match ? match[1].replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&amp;', '&') : null
}

export function readAgentPath(path = PLIST_PATH) {
  try {
    return agentPathFromPlist(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

export async function whichTool(tool, { run = defaultRun } = {}) {
  const found = await run('which', [tool])
  return found.code === 0 ? found.stdout.trim() || null : null
}

const domain = () => `gui/${process.getuid()}`

async function install({ run }) {
  const config = loadConfig()
  const toolPaths = []
  for (const tool of AGENT_TOOLS) {
    const toolPath = await whichTool(tool, { run })
    if (!toolPath) throw new Error(`${tool} is not on this shell's PATH; install it or fix PATH, then run again`)
    toolPaths.push(toolPath)
  }
  for (const checkout of Object.values(config.automations.checkouts ?? {})) {
    const tool = checkout.install?.[0]
    const toolPath = tool ? await whichTool(tool, { run }) : null
    if (toolPath) toolPaths.push(toolPath)
  }
  const logPath = join(config.automations.logsDir, 'server.log')
  mkdirSync(config.automations.logsDir, { recursive: true })
  mkdirSync(dirname(PLIST_PATH), { recursive: true })
  writeFileSync(PLIST_PATH, plistFor({
    nodePath: toolPaths[0], binPath: join(ROOT, 'bin', 'work-dash'), cwd: ROOT, pathEnv: pathEnvFor(toolPaths), logPath,
  }))
  await run('launchctl', ['bootout', `${domain()}/${LABEL}`])
  const loaded = await run('launchctl', ['bootstrap', domain(), PLIST_PATH])
  if (loaded.code !== 0) throw new Error(`launchctl bootstrap failed: ${(loaded.stderr || loaded.stdout).trim()}`)
  return `installed ${PLIST_PATH}\nwork-dash now starts at login and restarts if it stops. Logs: ${logPath}`
}

async function uninstall({ run }) {
  const unloaded = await run('launchctl', ['bootout', `${domain()}/${LABEL}`])
  rmSync(PLIST_PATH, { force: true })
  return unloaded.code === 0 ? `stopped and removed ${LABEL}` : `${LABEL} was not loaded; removed ${PLIST_PATH} if it existed`
}

async function status({ run }) {
  const printed = await run('launchctl', ['print', `${domain()}/${LABEL}`])
  if (printed.code !== 0) return `${LABEL} is not loaded. Run: work-dash agent install`
  const field = (name) => new RegExp(`^\\s*${name} = (.+)$`, 'm').exec(printed.stdout)?.[1] ?? 'unknown'
  return `${LABEL}: state ${field('state')}, pid ${field('pid')}, last exit ${field('last exit code')}`
}

const ACTIONS = { install, uninstall, status }

export async function main(action, { run = defaultRun } = {}) {
  const handler = ACTIONS[action]
  if (!handler) {
    process.stderr.write('Usage: work-dash agent install|uninstall|status\n')
    process.exitCode = 1
    return
  }
  try {
    process.stdout.write(`${await handler({ run })}\n`)
  } catch (error) {
    process.stderr.write(`${error.message}\n`)
    process.exitCode = 1
  }
}
