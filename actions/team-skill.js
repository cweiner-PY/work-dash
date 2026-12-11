import { launchScript, q } from './open.js'

const KEY_PATTERN = /^[A-Z][A-Z0-9]+-\d+$/

export function buildTeamLauncher({ skill, args = '', keys = [], cwd, quiet = false }) {
  const prompt = ['/' + skill, args, ...keys].filter(Boolean).join(' ')
  return [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    ...(quiet ? ['export CLAUDE_CODE_DISABLE_TERMINAL_TITLE=1'] : []),
    `cd ${q(cwd)}`,
    `claude -n ${q(skill)} ${q(prompt)}`,
    '',
  ].join('\n')
}

export async function runTeamSkill(body, { config, ...deps } = {}) {
  const team = config?.team
  if (!team) return { ok: false, message: 'No team configured in config.json' }
  const spec = (team.skills ?? []).find((entry) => entry.name === body?.skill)
  if (!spec) return { ok: false, message: `${body?.skill ?? 'That skill'} is not one of the team skills.` }

  const keys = Array.isArray(body.keys) ? body.keys.map((key) => String(key).trim().toUpperCase()).filter(Boolean) : []
  if (spec.needsKeys && keys.length === 0) return { ok: false, message: `${spec.name} needs one or more ticket keys.` }
  const bad = keys.filter((key) => !KEY_PATTERN.test(key))
  if (bad.length) return { ok: false, message: `Not ticket keys: ${bad.join(', ')}` }

  const title = `${team.name} · ${spec.name}`
  const naming = { title, titleOnly: config.terminalTitleOnly !== false }
  const script = buildTeamLauncher({
    skill: spec.name, args: spec.args ?? '', keys: spec.needsKeys ? keys : [], cwd: team.notesDir, quiet: naming.titleOnly,
  })
  return launchScript({ script, name: `team-${spec.name}`, naming, config, skill: spec.name, slot: { dir: team.notesDir } }, deps)
}
