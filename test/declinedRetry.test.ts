import { describe, expect, it } from 'vitest'
import { declinedRetry } from '../src/core/orchestrator'
import type { RunMeta } from '../src/core/status'

const run = (startedAt: string, outcome: string, stage = 'Implementation review'): RunMeta =>
  ({ runId: startedAt, kind: 'headless', stage, startedAt, endedAt: startedAt, outcome }) as unknown as RunMeta

describe('a stage whose session ended without handing off', () => {
  const now = Date.parse('2026-12-01T12:00:00Z')
  it('DR1 runs again in a fresh session after 30 minutes', () => {
    expect(declinedRetry([run('2026-12-01T09:41:00Z', 'declined'), run('2026-12-01T09:35:00Z', 'handed-off')], 'Implementation review', now)).toBe('now')
    expect(declinedRetry([run('2026-12-01T11:45:00Z', 'declined')], 'Implementation review', now)).toBe('later')
  })
  it('DR2 waits for someone after three in a row', () => {
    expect(declinedRetry([run('2026-12-01T09:00:00Z', 'declined'), run('2026-12-01T08:00:00Z', 'declined'), run('2026-12-01T07:00:00Z', 'declined')], 'Implementation review', now)).toBe('given-up')
  })
  it('DR3 says nothing when the newest session of the stage handed off or another stage declined', () => {
    expect(declinedRetry([run('2026-12-01T09:00:00Z', 'handed-off'), run('2026-12-01T08:00:00Z', 'declined')], 'Implementation review', now)).toBeUndefined()
    expect(declinedRetry([run('2026-12-01T09:00:00Z', 'declined', 'Test')], 'Implementation review', now)).toBeUndefined()
  })
})
