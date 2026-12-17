import type { GitHub, RepoRef } from './github'
import type { DependencyCheck } from './status'

export interface DependencySource {
  check(ref: RepoRef, number: number, options?: { maxAgeMs?: number }): Promise<DependencyCheck>
}

export interface DependencyCheckerOptions {
  /** How long a successful answer may be reused within one process. */
  successTtlMs?: number
  /** How long a failed answer may be reused, to avoid a query storm. */
  failureTtlMs?: number
  now?: () => number
}

interface CacheEntry {
  check: DependencyCheck
  expiresAt: number
}

/**
 * Reads GitHub's native "blocked by" links and caches them briefly.
 *
 * The owner and the worker each hold one checker. The cache is deliberately short so a
 * blocker that closes or merges is observed within a poll or two, while several planner
 * rounds in one tick do not repeat the same GraphQL query.
 */
export class DependencyChecker implements DependencySource {
  private readonly github: GitHub
  private readonly successTtlMs: number
  private readonly failureTtlMs: number
  private readonly now: () => number
  private readonly cache = new Map<string, CacheEntry>()
  /** After one failure, stop hammering GitHub for every candidate in this tick. */
  private unavailableUntil = 0

  constructor(github: GitHub, options: DependencyCheckerOptions = {}) {
    this.github = github
    this.successTtlMs = options.successTtlMs ?? 60_000
    this.failureTtlMs = options.failureTtlMs ?? 15_000
    this.now = options.now ?? Date.now
  }

  /** Check one issue. `maxAgeMs: 0` forces a fresh request (used before a start). */
  async check(ref: RepoRef, number: number, options: { maxAgeMs?: number } = {}): Promise<DependencyCheck> {
    const key = `${ref.owner}/${ref.name}#${number}`
    const now = this.now()
    if (now < this.unavailableUntil) {
      return {
        at: now,
        dependencies: [],
        blockers: [],
        unknown: true,
        error: 'GitHub dependency check unavailable; retrying shortly',
      }
    }
    const cached = this.cache.get(key)
    if (cached && options.maxAgeMs !== 0) {
      const ttl = cached.check.unknown ? this.failureTtlMs : this.successTtlMs
      const maxAge = options.maxAgeMs ?? ttl
      if (now - cached.check.at <= maxAge && now < cached.expiresAt) return cached.check
    }

    try {
      const result = await this.github.blockedBy(ref, number)
      const blockers = result.nodes.filter((node) => !node.resolved).map((node) => node.ref)
      const check: DependencyCheck = {
        at: now,
        dependencies: result.nodes,
        blockers,
        unknown: result.truncated,
        ...(result.truncated ? { error: 'more than 100 blocking issues' } : {}),
      }
      this.unavailableUntil = 0
      this.cache.set(key, { check, expiresAt: now + this.successTtlMs })
      return check
    } catch (err) {
      const check: DependencyCheck = {
        at: now,
        dependencies: [],
        blockers: [],
        unknown: true,
        error: (err as Error).message.slice(0, 500),
      }
      this.unavailableUntil = now + this.failureTtlMs
      this.cache.set(key, { check, expiresAt: now + this.failureTtlMs })
      return check
    }
  }

  /** Drop cached answers, for a fresh start or an explicit test. */
  clear(): void {
    this.cache.clear()
    this.unavailableUntil = 0
  }
}
