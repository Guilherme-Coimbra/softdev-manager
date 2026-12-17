import type { GitHub } from './github'
import type { ScopeRule } from './scope'

const MEMBERS_TTL_MS = 60_000
const MAX_DEPTH = 4
const MAX_MEMBERS = 2000
const cache = new Map<string, { at: number; members: Set<string> }>()

/** Every issue under a parent issue (owner/repo#n), at any depth, as owner/repo#n. */
async function descendants(github: Pick<GitHub, 'subIssues'>, parent: string, now: number): Promise<Set<string>> {
  const hit = cache.get(parent)
  if (hit && now - hit.at < MEMBERS_TTL_MS) return hit.members
  const members = new Set<string>()
  let level = [parent]
  for (let depth = 0; depth < MAX_DEPTH && level.length > 0 && members.size < MAX_MEMBERS; depth += 1) {
    const next: string[] = []
    for (const key of level) {
      const match = /^([^/]+)\/([^/]+)#(\d+)$/.exec(key)
      if (!match) continue
      for (const child of await github.subIssues({ owner: match[1], name: match[2] }, Number(match[3]))) {
        if (members.has(child) || child === parent) continue
        members.add(child)
        next.push(child)
      }
    }
    level = next
  }
  cache.set(parent, { at: now, members })
  return members
}

/** For each parent issue a scope names, the issues beneath it. Empty when no rule uses parents. */
export async function loadParentMembers(
  github: Pick<GitHub, 'subIssues'>,
  rules: ScopeRule[],
  now = Date.now(),
): Promise<Record<string, Set<string>>> {
  const out: Record<string, Set<string>> = {}
  for (const rule of rules) {
    if (rule.kind !== 'parent') continue
    for (const value of rule.values) out[value] ??= await descendants(github, value, now)
  }
  return out
}

/** The scope parents an issue sits under. */
export function ancestorsOf(members: Record<string, Set<string>>, issue: string): string[] {
  return Object.entries(members).filter(([, set]) => set.has(issue)).map(([parent]) => parent)
}
