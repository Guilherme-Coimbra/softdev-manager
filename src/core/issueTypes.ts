import type { GitHub } from './github'
import type { IssueRef } from './journal'

/**
 * GitHub issue types, remembered for a couple of minutes so code that only has an issue reference (which pipeline
 * of a collaborator an issue belongs to) can ask without a call of its own. Whoever starts something for an issue
 * loads them first with `loadIssueTypes`.
 */
const types = new Map<string, string>()
const loadedAt = new Map<string, number>()

const repoKey = (ref: { owner: string; repo: string }): string => `${ref.owner}/${ref.repo}`.toLowerCase()
const issueKey = (ref: IssueRef): string => `${repoKey(ref)}#${ref.number}`

export function cachedIssueType(ref: IssueRef): string | undefined {
  return types.get(issueKey(ref))
}

export async function loadIssueTypes(github: Pick<GitHub, 'issueTypes'>, ref: IssueRef, ttlMs = 120_000): Promise<void> {
  const key = repoKey(ref)
  if (Date.now() - (loadedAt.get(key) ?? 0) < ttlMs) return
  const found = await github.issueTypes({ owner: ref.owner, name: ref.repo }, 'open')
  for (const [number, type] of Object.entries(found)) types.set(`${key}#${number}`, type)
  loadedAt.set(key, Date.now())
}

/** For tests: forget everything. */
export function forgetIssueTypes(): void {
  types.clear()
  loadedAt.clear()
}
