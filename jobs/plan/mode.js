export function suggestMode(facts, { smallSteps }) {
  if (facts.openQuestions?.length) return null
  const touches = facts.touches ?? {}
  if (touches.migrations) return { mode: 'checkpoints', reason: 'has a migration' }
  if (touches.security) return { mode: 'checkpoints', reason: 'touches permissions' }
  if (facts.kind === 'bug') return { mode: 'hands-off', reason: `bug fix, ${facts.steps} steps` }
  if (touches.backend) return { mode: 'checkpoints', reason: 'touches a backend route' }
  if (facts.steps > smallSteps) return { mode: 'checkpoints', reason: `${facts.steps} steps` }
  return { mode: 'hands-off', reason: `${facts.steps} steps, frontend only` }
}
