import { describe, expect, it } from 'vitest'
import { pmTriggerDecision, pmTriggerName, pmWaitingAllowed } from '../src/core/pmTriggers'
import { nextWake } from '../src/core/pmTriggers'
import type { IssueStatus } from '../src/core/status'

function status(value: string, waitingLabel?: string, stage?: string): IssueStatus {
  return {
    status: value,
    color: 'red',
    ...(waitingLabel ? { waitingLabel } : {}),
    ...(stage ? { stage } : {}),
  } as IssueStatus
}

describe('PM auto-start trigger decision', () => {
  it('starts for a new blocked waiting:decision even when an older blocked was recorded', () => {
    expect(pmTriggerDecision({ status: 'blocked' }, status('blocked', 'waiting:decision'))).toBe('trigger')
  })

  it('starts when the waiting reason changes while the status stays blocked', () => {
    expect(
      pmTriggerDecision(
        { status: 'blocked', waiting: 'waiting:human' },
        status('blocked', 'waiting:decision'),
      ),
    ).toBe('trigger')
  })

  it('skips a repeated observation of the same status and waiting label', () => {
    expect(
      pmTriggerDecision(
        { status: 'blocked', waiting: 'waiting:decision' },
        status('blocked', 'waiting:decision'),
      ),
    ).toBe('skip')
    expect(pmTriggerDecision({ status: 'human-review' }, status('human-review'))).toBe('skip')
  })

  it('starts again when the stage asked a new question from the same waiting state', () => {
    const previous = { status: 'blocked', waiting: 'waiting', stage: 'Prepare', at: '2026-11-29T20:37:36Z' }
    expect(pmTriggerDecision(previous, status('blocked', 'waiting', 'Prepare'), '2026-11-29T20:36:51Z')).toBe('skip')
    expect(pmTriggerDecision(previous, status('blocked', 'waiting', 'Prepare'), '2026-11-29T21:01:59Z')).toBe('trigger')
  })

  it('clears the record when the issue returns to work', () => {
    expect(pmTriggerDecision({ status: 'blocked', waiting: 'waiting:decision' }, status('ready'))).toBe('clear')
    expect(pmTriggerDecision({ status: 'blocked' }, status('paused'))).toBe('clear')
  })

  it('starts on the first human-action observation and clears a missing record for normal states', () => {
    expect(pmTriggerDecision(undefined, status('blocked', 'waiting:decision'))).toBe('trigger')
    expect(pmTriggerDecision(undefined, status('human-review'))).toBe('trigger')
    expect(pmTriggerDecision(undefined, status('ready'))).toBe('clear')
  })

  it('treats a new stage as a new intervention', () => {
    expect(
      pmTriggerDecision(
        { status: 'blocked', waiting: 'waiting:decision', stage: 'Test review' },
        status('blocked', 'waiting:decision', 'Implement'),
      ),
    ).toBe('trigger')
    expect(
      pmTriggerDecision(
        { status: 'blocked', waiting: 'waiting:decision', stage: 'Implement' },
        status('blocked', 'waiting:decision', 'Implement'),
      ),
    ).toBe('skip')
  })
})

describe('PM waiting-label policy', () => {
  it('delegates only waiting labels listed by the pipeline', () => {
    expect(pmWaitingAllowed(['waiting:decision'], status('blocked', 'waiting:decision'))).toBe(true)
    expect(pmWaitingAllowed(['waiting:decision'], status('blocked', 'waiting:human'))).toBe(false)
    expect(pmWaitingAllowed([], status('human-review'))).toBe(true)
  })

  it('builds a trigger-specific PM name', () => {
    expect(pmTriggerName({ owner: 'o', repo: 'r', number: 45 }, status('blocked', 'waiting:decision', 'Implement'))).toBe(
      'PM · r#45 · Implement · waiting:decision',
    )
    expect(pmTriggerName({ owner: 'o', repo: 'r', number: 45 }, status('human-review', undefined, 'Final review'))).toBe(
      'PM · r#45 · Final review · review',
    )
    expect(pmTriggerName({ owner: 'o', repo: 'r', number: 108 }, status('human-review'), 'manager')).toBe('TM · r#108 · review')
  })
})

describe('the wake loop breaker', () => {
  it('allows three wakes an hour, then holds until the oldest is an hour old', () => {
    let times: number[] = []
    for (const at of [0, 60_000, 120_000]) {
      const next = nextWake(times, at)
      expect(next.allowed).toBe(true)
      times = next.times
    }
    expect(nextWake(times, 180_000).allowed).toBe(false)
    expect(nextWake(times, 60 * 60_000 + 1).allowed).toBe(true)
  })
})

describe('a wait on the team is looked at again', () => {
  const at = '2026-11-30T10:31:00.000Z'
  const blocked = { status: 'blocked', color: 'red', stage: 'Implement', waitingLabel: 'waiting' } as Parameters<typeof pmTriggerDecision>[1]
  it('PT-R1 re-sends a wait handled 12 h ago and still open', () => {
    const previous = { status: 'blocked', waiting: 'waiting', stage: 'Implement', at }
    expect(pmTriggerDecision(previous, blocked, undefined, { afterMs: 12 * 3600_000, now: Date.parse(at) + 11 * 3600_000 })).toBe('skip')
    expect(pmTriggerDecision(previous, blocked, undefined, { afterMs: 12 * 3600_000, now: Date.parse(at) + 13 * 3600_000 })).toBe('trigger')
    expect(pmTriggerDecision(previous, blocked, undefined, undefined)).toBe('skip')
  })
})
