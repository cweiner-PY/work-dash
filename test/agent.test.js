import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LABEL, agentPathFromPlist, pathEnvFor, plistFor } from '../cli/agent.js'

const plist = () => plistFor({
  nodePath: '/opt/homebrew/bin/node',
  binPath: '/Users/me/work-dash/bin/work-dash',
  cwd: '/Users/me/work-dash',
  pathEnv: '/opt/homebrew/bin:/Users/me/.local/bin:/usr/bin:/bin',
  logPath: '/Users/me/.local/share/automations/logs/server.log',
})

test('plist sets PATH, KeepAlive and RunAtLoad', () => {
  const text = plist()
  assert.equal(LABEL, 'com.work-dash.server')
  assert.match(text, /<key>Label<\/key>\s*<string>com\.work-dash\.server<\/string>/)
  assert.match(text, /<key>RunAtLoad<\/key>\s*<true\/>/)
  assert.match(text, /<key>KeepAlive<\/key>\s*<true\/>/)
  assert.match(text, /<key>PATH<\/key>\s*<string>\/opt\/homebrew\/bin:\/Users\/me\/\.local\/bin:\/usr\/bin:\/bin<\/string>/)
  assert.match(text, /<string>\/opt\/homebrew\/bin\/node<\/string>\s*<string>\/Users\/me\/work-dash\/bin\/work-dash<\/string>/)
  assert.match(text, /<key>WorkingDirectory<\/key>\s*<string>\/Users\/me\/work-dash<\/string>/)
  assert.match(text, /<key>StandardOutPath<\/key>\s*<string>[^<]*server\.log<\/string>/)
  assert.match(text, /<key>StandardErrorPath<\/key>\s*<string>[^<]*server\.log<\/string>/)
})

test('plist escapes XML in paths', () => {
  const text = plistFor({ nodePath: '/a&b/node', binPath: '/x', cwd: '/x', pathEnv: '/a&b', logPath: '/l' })
  assert.match(text, /\/a&amp;b\/node/)
  assert.doesNotMatch(text, /\/a&b/)
})

test('plist PATH contains each tool\'s directory once', () => {
  const pathEnv = pathEnvFor(['/opt/homebrew/bin/node', '/opt/homebrew/bin/git', '/opt/homebrew/bin/gh', '/Users/me/.local/bin/claude'])
  assert.equal(pathEnv, '/opt/homebrew/bin:/Users/me/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin')
})

test('the PATH is read back from an installed plist', () => {
  assert.equal(agentPathFromPlist(plist()), '/opt/homebrew/bin:/Users/me/.local/bin:/usr/bin:/bin')
  assert.equal(agentPathFromPlist('<plist></plist>'), null)
})
