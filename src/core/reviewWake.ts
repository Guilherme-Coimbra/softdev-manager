import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { PullRequestSummary } from './github'
import { checksSummary } from './pullReadiness'

/** What a waiting review session is told when its pull request changed: a key per change, so it is told once. */
export interface ReviewWake {
  signal: string
  text: string
}

/**
 * Whether the pull request of a review that waits changed in a way the review session must hear about: the checks
 * are green and the branch clean (merge), the branch is behind (update it), or a check failed (follow the rules for a
 * red check). Checks still running, drafts, conflicts and closed pull requests say nothing.
 */
export function reviewWakeFor(pr: PullRequestSummary): ReviewWake | undefined {
  if (pr.state !== 'OPEN' || pr.isDraft || pr.mergeable === 'CONFLICTING' || pr.mergeStateStatus === 'DIRTY') return undefined
  const checks = checksSummary(pr.checks)
  if (checks.failing > 0) {
    const names = checks.failingNames.join(', ')
    return { signal: `${pr.number}:failing:${[...checks.failingNames].sort().join(',')}`, text: `A check failed: ${names}. Follow the rules for a red check.` }
  }
  if (pr.mergeStateStatus === 'BEHIND') {
    return { signal: `${pr.number}:behind`, text: `The branch is behind ${pr.baseRefName ?? 'the base branch'}; update it, then merge when green.` }
  }
  if (checks.total > 0 && checks.pending === 0 && pr.mergeStateStatus === 'CLEAN') {
    return { signal: `${pr.number}:green`, text: 'Required checks are green; merge.' }
  }
  return undefined
}

/** Whether a reply names the human-review stage ("human-review", "human review"). */
export function threadNamesReview(text: string): boolean {
  return /\bhuman[- ]review\b/i.test(text)
}

const WOKEN_FILE = 'review-wakes.json'

/** The change each waiting review was last woken for (instance id → signal), so it is woken once per change. */
export async function readWoken(root: string): Promise<Record<string, string>> {
  try {
    const parsed = JSON.parse(await readFile(join(root, WOKEN_FILE), 'utf8')) as Record<string, unknown>
    return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
  } catch {
    return {}
  }
}

export async function writeWoken(root: string, woken: Record<string, string>): Promise<void> {
  await mkdir(root, { recursive: true })
  const file = join(root, WOKEN_FILE)
  await writeFile(`${file}.tmp`, JSON.stringify(woken, null, 2))
  await rename(`${file}.tmp`, file)
}
