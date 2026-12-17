import { describe, expect, it } from 'vitest'
import { afterFiring, dailyNoteDue, findSignals, signalsDecision, takeBatch, type SignalIssue } from '../src/core/teamSignals'

const now = new Date('2026-11-25T12:00:00Z')
const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString()
const base = { repos: ['o/r'], stageLabels: new Set(['stage:prepare', 'stage:implement']), waitingLabels: new Set(['waiting']), now }
const issue = (number: number, labels: string[] = [], updatedAt = daysAgo(0)): SignalIssue => ({ repo: 'o/r', number, title: `#${number}`, labels, updatedAt })

describe('team signals', () => {
  it('a first look only records where each repository starts: nothing is new yet', () => {
    const found = findSignals({ ...base, issues: [issue(3), issue(7)] })
    expect(found.signals).toEqual([])
    expect(found.seenMax).toEqual({ 'o/r': 7 })
  })

  it('an issue above the last seen number is new, once', () => {
    const last = { seenMax: { 'o/r': 7 } }
    const found = findSignals({ ...base, issues: [issue(7), issue(8)], last })
    expect(found.signals.map((signal) => [signal.kind, signal.key])).toEqual([['new-issue', 'o/r#8']])
    const after = afterFiring(last, found.signals, found.seenMax, now)
    expect(findSignals({ ...base, issues: [issue(7), issue(8)], last: after }).signals).toEqual([])
  })

  it('an item in a stage with no change for three days is stuck; waiting for a day is a long wait; each once per state', () => {
    const last = { seenMax: { 'o/r': 9 } }
    const issues = [issue(1, ['stage:implement'], daysAgo(4)), issue(2, ['stage:implement'], daysAgo(1)), issue(3, ['stage:prepare', 'waiting'], daysAgo(2)), issue(4, [], daysAgo(30))]
    const found = findSignals({ ...base, issues, last })
    expect(found.signals.map((signal) => [signal.kind, signal.key])).toEqual([['stuck', 'o/r#1'], ['waiting-long', 'o/r#3']])
    const after = afterFiring(last, found.signals, found.seenMax, now)
    expect(findSignals({ ...base, issues, last: after }).signals).toEqual([])
    // a new change on the issue and three more quiet days: it is shown again
    const later = new Date(now.getTime() + 5 * 86_400_000)
    expect(findSignals({ ...base, now: later, issues: [issue(1, ['stage:implement'], daysAgo(-1))], last: after }).signals.map((signal) => signal.kind)).toEqual(['stuck'])
  })

  it('a waiting item nobody holds that changed and went quiet is shown once; a held one is not', () => {
    const minutesAgo = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString()
    const first = findSignals({ ...base, issues: [issue(5, ['waiting'], minutesAgo(60)), issue(6, ['waiting'], minutesAgo(60))], last: { seenMax: { 'o/r': 9 } } })
    expect(first.signals).toEqual([])
    const last = { seenMax: { 'o/r': 9 }, waitSeen: first.waitSeen }
    // both changed; #6 is held by a Contributor (woken by its comments)
    const changed = [issue(5, ['waiting'], minutesAgo(3)), issue(6, ['waiting'], minutesAgo(30))]
    const held = new Set(['o/r#6'])
    expect(findSignals({ ...base, issues: changed, last, held }).signals).toEqual([])
    const quiet = [issue(5, ['waiting'], minutesAgo(20)), issue(6, ['waiting'], minutesAgo(30))]
    const found = findSignals({ ...base, issues: quiet, last, held })
    expect(found.signals.map((signal) => [signal.kind, signal.key])).toEqual([['waiting-changed', 'o/r#5']])
    const after = afterFiring(last, found.signals, found.seenMax, now, found.waitSeen)
    expect(findSignals({ ...base, issues: quiet, last: after, held }).signals).toEqual([])
  })

  it('waits an hour between two looks and at most six a day', () => {
    const signals = findSignals({ ...base, issues: [issue(8)], last: { seenMax: { 'o/r': 7 } } }).signals
    expect(signalsDecision([], undefined, now)).toBe('none')
    expect(signalsDecision(signals, undefined, now)).toBe('fire')
    expect(signalsDecision(signals, { firedAt: daysAgo(1 / 48) }, now)).toBe('rest')
    expect(signalsDecision(signals, { firedAt: daysAgo(1 / 12), day: '2026-11-25', fired: 6 }, now)).toBe('rest')
  })

  it('a new issue not shown (deferred, or past the batch) stays new for the next look', () => {
    const last = { seenMax: { 'o/r': 7 } }
    const found = findSignals({ ...base, issues: [issue(8), issue(9), issue(10)], last })
    expect(takeBatch(found.signals, found.seenMax, last, 'rest').seenMax).toEqual({ 'o/r': 7 })
    const batch = takeBatch(found.signals, found.seenMax, last, 'fire', 2)
    expect(batch.shown.map((signal) => signal.key)).toEqual(['o/r#8', 'o/r#9'])
    const after = afterFiring(last, batch.shown, batch.seenMax, now)
    expect(findSignals({ ...base, issues: [issue(8), issue(9), issue(10)], last: after }).signals.map((signal) => signal.key)).toEqual(['o/r#10'])
  })

  it('the daily note is due once a day after the team hour, and can be off', () => {
    const at = new Date(2026, 10, 25, 9, 30)
    expect(dailyNoteDue('09:00', undefined, at)).toBe(true)
    expect(dailyNoteDue('10:00', undefined, at)).toBe(false)
    expect(dailyNoteDue('09:00', { dailyNote: '2026-11-25' }, at)).toBe(false)
    expect(dailyNoteDue(false, undefined, at)).toBe(false)
  })
})
