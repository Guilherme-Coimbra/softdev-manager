import { describe, expect, it } from 'vitest'
import { DependencyChecker } from '../src/core/dependencies'
import type { GitHub } from '../src/core/github'
import type { IssueDependency } from '../src/core/status'

const ref = { owner: 'o', name: 'r' }

function github(
  result: { nodes: IssueDependency[]; truncated: boolean } | Error,
): { github: GitHub; calls: number[] } {
  const calls: number[] = []
  return {
    calls,
    github: {
      blockedBy: async () => {
        calls.push(1)
        if (result instanceof Error) throw result
        return result
      },
    } as unknown as GitHub,
  }
}

describe('native dependency checker', () => {
  it('names unresolved blockers and resolves closed or merged issues', async () => {
    const fake = github({
      nodes: [
        { ref: 'o/r#1', state: 'CLOSED', resolved: true },
        { ref: 'o/r#2', state: 'OPEN', resolved: true, mergedPullRequests: [20] },
        { ref: 'o/r#3', state: 'OPEN', resolved: false },
      ],
      truncated: false,
    })
    const checker = new DependencyChecker(fake.github)
    expect(await checker.check(ref, 42)).toEqual({
      at: expect.any(Number),
      dependencies: expect.any(Array),
      blockers: ['o/r#3'],
      unknown: false,
    })
  })

  it('caches a successful answer and honours maxAgeMs: 0', async () => {
    let now = 1_000
    const fake = github({ nodes: [], truncated: false })
    const checker = new DependencyChecker(fake.github, { successTtlMs: 60_000, now: () => now })
    await checker.check(ref, 42)
    now += 30_000
    await checker.check(ref, 42)
    expect(fake.calls).toHaveLength(1)
    await checker.check(ref, 42, { maxAgeMs: 0 })
    expect(fake.calls).toHaveLength(2)
  })

  it('fails closed on a GitHub error and retries after the failure TTL', async () => {
    let now = 1_000
    const fake = github(new Error('gh unavailable'))
    const checker = new DependencyChecker(fake.github, { failureTtlMs: 10_000, now: () => now })
    const first = await checker.check(ref, 42)
    expect(first.unknown).toBe(true)
    expect(first.error).toContain('gh unavailable')
    now += 5_000
    await checker.check(ref, 42)
    expect(fake.calls).toHaveLength(1)
    now += 6_000
    await checker.check(ref, 42)
    expect(fake.calls).toHaveLength(2)
  })

  it('stops calling GitHub for other issues after one failure, then retries', async () => {
    let now = 1_000
    const fake = github(new Error('gh timed out'))
    const checker = new DependencyChecker(fake.github, { failureTtlMs: 10_000, now: () => now })
    expect((await checker.check(ref, 42)).unknown).toBe(true)
    expect((await checker.check(ref, 43)).unknown).toBe(true)
    expect(fake.calls).toHaveLength(1)
    now += 11_000
    expect((await checker.check(ref, 44)).unknown).toBe(true)
    expect(fake.calls).toHaveLength(2)
  })

  it('treats a truncated dependency list as unknown', async () => {
    const fake = github({ nodes: [], truncated: true })
    const checker = new DependencyChecker(fake.github)
    const check = await checker.check(ref, 42)
    expect(check.unknown).toBe(true)
    expect(check.error).toContain('more than 100')
  })
})
