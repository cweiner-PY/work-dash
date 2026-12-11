import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runTeamSkill } from '../actions/team-skill.js'

const config = {
  terminalTitleOnly: true,
  team: {
    name: 'Street Sharks',
    notesDir: '/Users/cweiner/Work/street-sharks',
    skills: [
      { name: 'standup-prep', args: '--pod "Street Sharks"' },
      { name: 'ticket-lead-assigner', args: '"Street Sharks"', needsKeys: true },
    ],
  },
}

function deps() {
  const written = []
  return {
    written,
    run: async () => ({ code: 0, stdout: '', stderr: '' }),
    writeFile: async (path) => { written.push(path) },
  }
}

test('an unknown skill is rejected', async () => {
  const result = await runTeamSkill({ skill: 'rm-rf' }, { config, ...deps() })
  assert.equal(result.ok, false)
})

test('ticket-lead-assigner without keys is rejected', async () => {
  const result = await runTeamSkill({ skill: 'ticket-lead-assigner', keys: [] }, { config, ...deps() })
  assert.equal(result.ok, false)
  assert.match(result.message, /ticket keys/)
})

test('anything but ticket keys is rejected before a script is written', async () => {
  const stub = deps()
  const result = await runTeamSkill({ skill: 'ticket-lead-assigner', keys: ['PY-1; rm -rf ~'] }, { config, ...stub, dry: false })
  assert.equal(result.ok, false)
  assert.deepEqual(stub.written, [])
})

test('standup-prep runs in the notes folder with its configured arguments', async () => {
  const result = await runTeamSkill({ skill: 'standup-prep' }, { config, ...deps(), dry: true })
  assert.equal(result.ok, true)
  assert.match(result.detail, /cd '\/Users\/cweiner\/Work\/street-sharks'/)
  assert.match(result.detail, /'\/standup-prep --pod "Street Sharks"'/)
})

test('ticket-lead-assigner passes the keys after its arguments', async () => {
  const result = await runTeamSkill({ skill: 'ticket-lead-assigner', keys: ['PY-15802', 'py-15803'] }, { config, ...deps(), dry: true })
  assert.match(result.detail, /'\/ticket-lead-assigner "Street Sharks" PY-15802 PY-15803'/)
})
