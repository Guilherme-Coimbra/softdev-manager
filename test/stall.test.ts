import { describe, expect, it } from 'vitest'
import { stallReport, type StallView } from '../src/core/stall'

const now = Date.parse('2026-12-01T18:00:00Z')
const view = (key: string, status: Partial<StallView['status']>, timeline: StallView['timeline'] = [], tracked = true): StallView =>
  ({ key, status: { color: 'yellow', ...status } as StallView['status'], timeline, tracked })

describe('all work stopped', () => {
  it('ST1 lists what each open item waits on when no stage ran for two hours', () => {
    const lines = stallReport(
      [
        view('o/r#249', { status: 'deferred', stage: 'Test review' }, [{ stage: 'Test review', kind: 'headless', startedAt: '2026-12-01T02:36:00Z', endedAt: '2026-12-01T02:56:00Z' } as StallView['timeline'][number]]),
        view('o/r#108', { status: 'blocked', stage: 'Implement', waitingLabel: 'waiting' }),
        view('o/r#1', { status: 'closed' }),
      ],
      now,
    )
    expect(lines).toEqual(['o/r#249: deferred at Test review', 'o/r#108: blocked at Implement (label waiting)'])
  })
  it('ST2 says nothing while a session runs, after a recent start, or before any session ever ran', () => {
    const running = [{ stage: 'Test', kind: 'headless', startedAt: '2026-12-01T10:00:00Z', running: true }] as StallView['timeline']
    expect(stallReport([view('o/r#2', { status: 'running', stage: 'Test' }, running)], now)).toBeUndefined()
    const recent = [{ stage: 'Test', kind: 'headless', startedAt: '2026-12-01T17:00:00Z', endedAt: '2026-12-01T17:30:00Z' }] as StallView['timeline']
    expect(stallReport([view('o/r#2', { status: 'ready', stage: 'Test' }, recent)], now)).toBeUndefined()
    expect(stallReport([view('o/r#2', { status: 'ready', stage: 'Test' })], now)).toBeUndefined()
  })
})
