import { FETCH_TIMEOUT } from '../checkout.js'

export function fixPrompt({ what, branch, file = '', details }) {
  return `Fix ${what} on branch ${branch} (${file}): ${details} Write a failing test first, make it pass, commit, then push the branch. The last line of your output is exactly one result line, plain text, no code fence: WD_RESULT {"ok":true,"commit":"<sha>"} when it's pushed, or WD_RESULT {"ok":false,"error":"<one line>"} if you couldn't fix it.`
}

export async function runFix({ checkout, branch, prompt, resume = null }, { git, spawn }) {
  try {
    await git(checkout, ['fetch', 'origin', branch], { timeout: FETCH_TIMEOUT })
    await git(checkout, ['switch', branch])
    await git(checkout, ['merge', '--ff-only', `origin/${branch}`])
    const outcome = await spawn(prompt, { resume })
    if (outcome.result?.ok === true) return { ok: true, commit: outcome.result.commit }
    return { ok: false, error: outcome.result?.error ?? outcome.error ?? 'no result' }
  } catch (error) {
    return { ok: false, error: error.message }
  }
}
