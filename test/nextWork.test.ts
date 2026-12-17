import { describe, expect, it } from 'vitest'
import { finalStageName, firedState, nextWorkDecision, poolFingerprint, restReason } from '../src/core/nextWork'

const now = new Date('2026-11-25T10:00:00Z')
const base = { unpicked: 0, contributorsOn: 2, fingerprint: 'a', now }

describe('next work', () => {
  it('asks when fewer items are marked and not picked than Contributors are on', () => {
    expect(nextWorkDecision(base)).toBe('fire')
    expect(nextWorkDecision({ ...base, unpicked: 1 })).toBe('fire')
    expect(nextWorkDecision({ ...base, unpicked: 2 })).toBe('enough')
    expect(nextWorkDecision({ ...base, contributorsOn: 0 })).toBe('enough')
  })

  it('does not ask again while the pool is unchanged, before the gap, or over the daily cap', () => {
    const last = firedState(undefined, 'a', new Date('2026-11-25T08:00:00Z'))
    expect(nextWorkDecision({ ...base, last })).toBe('rest')
    expect(nextWorkDecision({ ...base, fingerprint: 'b', last })).toBe('fire')
    expect(nextWorkDecision({ ...base, fingerprint: 'b', last: firedState(undefined, 'a', new Date('2026-11-25T09:30:00Z')) })).toBe('rest')
    expect(nextWorkDecision({ ...base, fingerprint: 'b', last: { ...last, fired: 12 } })).toBe('rest')
    expect(firedState(last, 'b', now).fired).toBe(2)
    expect(firedState(last, 'b', new Date('2026-11-26T01:00:00Z')).fired).toBe(1)
    // an unchanged pool is looked at again after a day
    expect(nextWorkDecision({ ...base, now: new Date('2026-11-26T09:00:00Z'), last })).toBe('fire')
  })

  it('an ask that gave work is never limited; only asks that gave nothing count', () => {
    const capped = { ...firedState(undefined, 'a', new Date('2026-11-25T09:50:00Z')), fired: 12 }
    expect(nextWorkDecision({ ...base, fingerprint: 'b', last: capped })).toBe('rest')
    expect(nextWorkDecision({ ...base, fingerprint: 'b', last: capped, gaveWork: true })).toBe('fire')
    // the pool unchanged still rests: nothing new to choose from
    expect(nextWorkDecision({ ...base, fingerprint: 'a', last: capped, gaveWork: true })).toBe('rest')
    expect(firedState(capped, 'b', now, true).fired).toBe(12)
    expect(firedState(capped, 'b', now, false).fired).toBe(13)
  })

  it('asks ahead when a Contributor is on the last stage of its last item, keeping about 2 marked per Contributor', () => {
    // enough for now (one each), but Ben is finishing: ask while fewer than 2 per Contributor are marked
    expect(nextWorkDecision({ ...base, unpicked: 2 })).toBe('enough')
    expect(nextWorkDecision({ ...base, unpicked: 2, finishing: 1 })).toBe('fire')
    expect(nextWorkDecision({ ...base, unpicked: 3, finishing: 1 })).toBe('fire')
    expect(nextWorkDecision({ ...base, unpicked: 4, finishing: 1 })).toBe('enough')
    // the team setting changes the queue
    expect(nextWorkDecision({ ...base, unpicked: 4, finishing: 1, perContributor: 3 })).toBe('fire')
    expect(nextWorkDecision({ ...base, unpicked: 2, finishing: 2, perContributor: 1 })).toBe('enough')
  })

  it('an ask ahead keeps the protections for asks that gave nothing', () => {
    const recent = firedState(undefined, 'a', new Date('2026-11-25T09:30:00Z'))
    // asked 30 minutes ago and nothing was given: the gap holds
    expect(nextWorkDecision({ ...base, unpicked: 2, finishing: 1, fingerprint: 'b', last: recent })).toBe('rest')
    // the work it could choose from is unchanged: it rests
    expect(nextWorkDecision({ ...base, unpicked: 2, finishing: 1, last: firedState(undefined, 'a', new Date('2026-11-25T08:00:00Z')) })).toBe('rest')
    expect(nextWorkDecision({ ...base, unpicked: 2, finishing: 1, fingerprint: 'b', last: { ...recent, fired: 12 } })).toBe('rest')
    expect(nextWorkDecision({ ...base, unpicked: 2, finishing: 1, fingerprint: 'b', last: recent, gaveWork: true })).toBe('fire')
  })

  it('the last stage before ready for review is the review that no other review covers and covers the most', () => {
    expect(finalStageName([
      { name: 'Prepare' }, { name: 'Test' }, { name: 'Test review', reviews: ['Test'] }, { name: 'Implement' },
      { name: 'Implementation review', reviews: ['Implement'] }, { name: 'Investigate' }, { name: 'Final review', reviews: ['Test', 'Implement', 'Investigate'] },
    ])).toBe('Final review')
    // no reviews declared: the pipeline's last stage
    expect(finalStageName([{ name: 'Prepare' }, { name: 'Implement' }, { name: 'Final review' }])).toBe('Final review')
    expect(finalStageName([])).toBeUndefined()
  })

  it('says why it holds back', () => {
    const last = { ...firedState(undefined, 'a', new Date('2026-11-25T08:00:00Z')), fired: 12 }
    expect(restReason({ ...base, last })).toMatch(/found nothing more/)
    expect(restReason({ ...base, fingerprint: 'b', last })).toMatch(/asked 12 times today without giving work/)
    expect(restReason({ ...base, fingerprint: 'b', last, gaveWork: true })).toBeUndefined()
  })

  it('the pool ignores items moving through the stages, but not issues opening or closing', () => {
    const inPipeline = (label: string) => label.startsWith('stage:') || label === 'waiting'
    const open = [
      { repo: 'r', number: 1, labels: [] },
      { repo: 'r', number: 2, labels: ['stage:test'] },
    ]
    const a = poolFingerprint(open, inPipeline)
    expect(poolFingerprint([open[0], { ...open[1], labels: ['stage:implement'] }], inPipeline)).toBe(a)
    expect(poolFingerprint([open[0]], inPipeline)).not.toBe(a)
    expect(poolFingerprint([...open, { repo: 'r', number: 3, labels: [] }], inPipeline)).not.toBe(a)
  })
})
