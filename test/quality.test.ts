import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { assessQuality, lineStopped, readQuality, resumeLine, writeQuality, type MergedPull } from '../src/core/quality'

const since = '2026-11-18T00:00:00Z'
const pull = (number: number, title: string, lines: number, mergedAt = '2026-11-20T10:00:00Z'): MergedPull => ({ repo: 'o/r', number, title, url: `https://x/${number}`, additions: lines, deletions: 0, mergedAt })
const review = (issue: string, at = '2026-11-20T10:00:00Z') => ({ issue, at })

describe('the quality of a team\'s work', () => {
  it('a quiet week: no stop, large changes listed, older events ignored', () => {
    const report = assessQuality({ reviews: [review('o/r#1'), review('o/r#2'), review('o/r#3', '2026-11-01T00:00:00Z'), review('o/r#3', '2026-11-02T00:00:00Z')], broken: [], merged: [pull(10, 'Add widgets', 900), pull(11, 'Fix typo', 3), pull(9, 'Old', 10, '2026-11-01T00:00:00Z')], since })
    expect(report.stop).toBeUndefined()
    expect(report.returns).toEqual([])
    expect(report.merged.map((entry) => entry.number)).toEqual([10, 11])
    expect(report.big.map((entry) => entry.number)).toEqual([10])
  })

  it('stops on an item reviewed three times, on returns, on a revert, on broken sessions', () => {
    expect(assessQuality({ reviews: [review('o/r#1'), review('o/r#1'), review('o/r#1')], broken: [], merged: [], since }).stop).toBe('o/r#1 was reviewed 3 times')
    expect(assessQuality({ reviews: ['1', '1', '2', '2', '3', '3'].map((n) => review(`o/r#${n}`)), broken: [], merged: [], since }).stop).toBe('3 items came back from review')
    expect(assessQuality({ reviews: [], broken: [], merged: [pull(12, 'Revert "Add widgets"', 900)], since }).stop).toContain('reverted (o/r#12)')
    const broken = [1, 2, 3].map((n) => ({ issue: `o/r#${n}`, stage: 'Implement', at: '2026-11-20T10:00:00Z', outcome: 'failed' }))
    expect(assessQuality({ reviews: [], broken, merged: [], since }).stop).toBe('3 stage sessions broke (failed or ended without handing off)')
  })

  it('a stopped line stays stopped until a founder resumes it', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sdm-quality-'))
    expect(await lineStopped(root, 'p/t')).toBeUndefined()
    await writeQuality(root, { teams: { 'p/t': { line: { stoppedAt: '2026-11-25T10:00:00.000Z', reason: 'x' } } } })
    expect(await lineStopped(root, 'p/t')).toMatchObject({ reason: 'x' })
    await resumeLine(root, 'p/t', 'Alex', new Date('2026-11-25T11:00:00Z'))
    expect(await lineStopped(root, 'p/t')).toBeUndefined()
    expect((await readQuality(root)).teams['p/t'].line).toMatchObject({ resumedBy: 'Alex' })
  })
})

describe('broken stage sessions', () => {
  it('does not count a stage woken after it handed off, nor a dismissed one', async () => {
    const { brokenRuns, brokenId } = await import('../src/core/quality')
    const runs = [
      { runId: 'p1', kind: 'headless', stage: 'Prepare', outcome: 'handed-off', startedAt: '2026-11-24T21:22:33Z' },
      { runId: 'i1', kind: 'headless', stage: 'Implement', outcome: 'handed-off', startedAt: '2026-11-24T21:23:34Z' },
      { runId: 'p2', kind: 'headless', stage: 'Prepare', outcome: 'no-handoff', startedAt: '2026-11-24T21:25:31Z', resumeOf: 'p1' },
      { runId: 'r1', kind: 'headless', stage: 'Review', outcome: 'no-handoff', startedAt: '2026-11-24T22:00:00Z' },
      { runId: 'r2', kind: 'headless', stage: 'Review', outcome: 'failed', startedAt: '2026-11-24T23:00:00Z', resumeOf: 'r1' },
    ]
    const all = brokenRuns('o/r#237', runs)
    expect(all.map((entry) => entry.at)).toEqual(['2026-11-24T22:00:00Z', '2026-11-24T23:00:00Z'])
    expect(brokenRuns('o/r#237', runs, new Set([brokenId(all[0])])).map((entry) => entry.outcome)).toEqual(['failed'])
  })
})
