import { describe, expect, it } from 'vitest'
import { healthDue, healthLine } from '../src/core/health'

const now = Date.parse('2026-12-03T08:00:00Z')
const at = (hoursAgo: number) => new Date(now - hoursAgo * 3_600_000).toISOString()

describe('daily health line', () => {
  it('counts what went wrong in the last 24 hours only', () => {
    const line = healthLine(
      [
        { at: at(1), actor: 'owner', type: 'slack.slow' },
        { at: at(2), actor: 'owner', type: 'slack.slow' },
        { at: at(3), actor: 'owner', type: 'issue.loop-held' },
        { at: at(4), actor: 'owner', type: 'disk.cleaned' },
        { at: at(5), actor: 'owner', type: 'issue.woken' },
        { at: at(30), actor: 'owner', type: 'work.stalled' },
      ],
      now,
      1,
    )
    expect(line.problems).toBe(5)
    expect(line.text).toBe('Health, last 24 h: slow Slack messages 2 · loops held 1 · disk guard acted 1 · Slack requests waiting now 1. Comments delivered to waiting stages: 1.')
  })

  it('says nothing went wrong in one line', () => {
    expect(healthLine([], now).text).toBe('Health, last 24 h: nothing went wrong. Comments delivered to waiting stages: 0.')
  })

  it('is due once a day from the hour', () => {
    expect(healthDue(new Date('2026-12-03T07:59:00Z'), 8, '2026-12-02')).toBe(false)
    expect(healthDue(new Date('2026-12-03T08:00:00Z'), 8, '2026-12-02')).toBe(true)
    expect(healthDue(new Date('2026-12-03T15:00:00Z'), 8, '2026-12-03')).toBe(false)
  })
})
