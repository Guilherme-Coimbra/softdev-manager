import { describe, expect, it } from 'vitest'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { actorsOf, runActor, stageRunner, type RunnerCandidate } from '../src/core/reviewers'
import { declinedRetry } from '../src/core/orchestrator'
import { loadPipeline, type Stage } from '../src/core/config'
import type { RunMeta } from '../src/core/status'

let n = 0
const run = (stage: string, name: string | undefined, outcome: string, startedAt: string, extra: Partial<RunMeta> = {}): RunMeta =>
  ({ runId: `r${++n}`, kind: 'headless', stage, startedAt, endedAt: startedAt, outcome, ...(name ? { prompt: `Name: ${name}\nRole: Contributor\n\nImplement o/r#1` } : {}), ...extra }) as unknown as RunMeta

const stage = (name: string, reviews?: string[]): Stage => ({ name, label: `stage:${name}`, prompt: name, interactive: false, ...(reviews ? { reviews } : {}) })
const stages = [stage('Test'), stage('Test review', ['Test']), stage('Implement'), stage('Implementation review', ['Implement']), stage('Final review', ['Test', 'Implement'])]
const [, testReview, implement, implReview, finalReview] = stages
const alice: RunnerCandidate = { worker: 'acme', name: 'Alice', load: 2 }
const ben: RunnerCandidate = { worker: 'acme-2', name: 'Ben', load: 1 }

describe('who runs a stage (a reviewer other than the author)', () => {
  it('RV1 reads who a session worked as, through resumed sessions', () => {
    const first = run('Implement', 'Ben', 'needs-human', '2026-12-01T08:00:00Z')
    const resumed = run('Implement', undefined, 'handed-off', '2026-12-01T09:00:00Z', { resumeOf: first.runId })
    expect(runActor(resumed, [first, resumed])).toBe('Ben')
    expect(actorsOf(['Implement'], [first, resumed])).toEqual(['Ben'])
  })

  it('RV2 hands a review its holder authored to another Contributor', () => {
    const runs = [run('Implement', 'Ben', 'handed-off', '2026-12-03T08:00:00Z'), run('Implementation review', 'Ben', 'declined', '2026-12-03T09:00:00Z')]
    expect(stageRunner(implReview, stages, runs, 'Ben', [alice, ben])).toMatchObject({ to: { worker: 'acme' } })
  })

  it('RV3 lets a holder review work it did not do', () => {
    const runs = [run('Implement', 'Ben', 'handed-off', '2026-12-03T08:00:00Z')]
    expect(stageRunner(implReview, stages, runs, 'Alice', [alice, ben])).toBeUndefined()
  })

  it('RV4 a declined session is not authorship', () => {
    const runs = [run('Implement', 'Alice', 'declined', '2026-12-03T07:00:00Z'), run('Implement', 'Ben', 'handed-off', '2026-12-03T08:00:00Z')]
    expect(stageRunner(implReview, stages, runs, 'Alice', [alice, ben])).toBeUndefined()
  })

  it('RV5 waits for someone when every other Contributor did the work too', () => {
    const runs = [run('Test', 'Alice', 'handed-off', '2026-12-03T07:00:00Z'), run('Implement', 'Ben', 'handed-off', '2026-12-03T08:00:00Z')]
    expect(stageRunner(finalReview, stages, runs, 'Ben', [alice, ben])).toMatchObject({ nobody: expect.any(String) })
  })

  it('RV6 prefers who reviewed the item before, then the least loaded', () => {
    const carla: RunnerCandidate = { worker: 'acme-3', name: 'Carla', load: 0 }
    const before = [run('Test', 'Ben', 'handed-off', '2026-12-03T06:00:00Z'), run('Test review', 'Alice', 'handed-off', '2026-12-03T07:00:00Z'), run('Implement', 'Ben', 'handed-off', '2026-12-03T08:00:00Z')]
    expect(stageRunner(implReview, stages, before, 'Ben', [alice, ben, carla])).toMatchObject({ to: { name: 'Alice' } })
    expect(stageRunner(testReview, stages, [run('Test', 'Ben', 'handed-off', '2026-12-03T06:00:00Z')], 'Ben', [alice, ben, carla])).toMatchObject({ to: { name: 'Carla' } })
  })

  it('RV7 a stage a review sent back goes back to whoever did it', () => {
    const runs = [run('Implement', 'Ben', 'handed-off', '2026-12-03T08:00:00Z'), run('Implementation review', 'Alice', 'handed-off', '2026-12-03T09:00:00Z')]
    expect(stageRunner(implement, stages, runs, 'Alice', [alice, ben])).toMatchObject({ to: { name: 'Ben' } })
    expect(stageRunner(implement, stages, runs, 'Ben', [alice, ben])).toBeUndefined()
    // Nobody to give it back to: the holder does it.
    expect(stageRunner(implement, stages, runs, 'Alice', [alice])).toBeUndefined()
  })
})

describe('one author per item', () => {
  it('RV8 Implement goes back to who wrote the tests when the holder reviewed them, so the final review has a reviewer', () => {
    const runs = [run('Prepare', 'Ben', 'handed-off', '2026-12-09T20:10:00Z'), run('Test', 'Ben', 'handed-off', '2026-12-09T20:27:00Z'), run('Test review', 'Alice', 'handed-off', '2026-12-09T20:46:00Z')]
    expect(stageRunner(implement, stages, runs, 'Alice', [alice, ben])).toMatchObject({ to: { name: 'Ben' } })
    const later = [...runs, run('Implement', 'Ben', 'handed-off', '2026-12-09T20:51:00Z'), run('Implementation review', 'Alice', 'handed-off', '2026-12-09T21:39:00Z')]
    expect(stageRunner(finalReview, stages, later, 'Alice', [alice, ben])).toBeUndefined()
  })
  it('RV9 a holder who never reviewed the item keeps its work stages', () => {
    const runs = [run('Test', 'Ben', 'handed-off', '2026-12-09T20:27:00Z')]
    expect(stageRunner(implement, stages, runs, 'Ben', [alice, ben])).toBeUndefined()
  })
})

describe('declined sessions are counted for the holder', () => {
  const now = Date.parse('2026-12-04T23:00:00Z')
  const declined = (name: string, at: string) => run('Implementation review', name, 'declined', at)
  it('DR4 an item handed to someone else after three declines runs for them at once', () => {
    const runs = [declined('Ben', '2026-12-03T09:46:00Z'), declined('Ben', '2026-12-03T09:14:00Z'), declined('Ben', '2026-12-03T08:43:00Z')]
    expect(declinedRetry(runs, 'Implementation review', now)).toBe('given-up')
    expect(declinedRetry(runs, 'Implementation review', now, 'Ben')).toBe('given-up')
    expect(declinedRetry(runs, 'Implementation review', now, 'Alice')).toBe('now')
  })
})

describe('the pipeline file says which stages are reviews', () => {
  const file = (stagesJson: unknown[]) => {
    const path = join(mkdtempSync(join(tmpdir(), 'rv-')), 'pipeline.json')
    writeFileSync(path, JSON.stringify({ version: 1, labels: { done: 'ready-for-review', waiting: ['waiting'] }, stages: stagesJson }))
    return path
  }
  it('PF1 reads `reviews` and refuses an unknown or self-reviewing stage', () => {
    const ok = loadPipeline(file([{ name: 'Implement', label: 'stage:implement', prompt: 'x' }, { name: 'Implementation review', label: 'stage:implement-review', prompt: 'y', reviews: ['Implement'] }]))
    expect(ok.stages[1].reviews).toEqual(['Implement'])
    expect(() => loadPipeline(file([{ name: 'Review', label: 'stage:r', prompt: 'y', reviews: ['Nope'] }]))).toThrow(/unknown stage Nope/)
    expect(() => loadPipeline(file([{ name: 'Review', label: 'stage:r', prompt: 'y', reviews: ['Review'] }]))).toThrow(/cannot review itself/)
  })
  it('PF2 the company pipeline marks its three reviews, and Tasks get an implementation review', () => {
    const pipeline = loadPipeline(join(__dirname, '..', 'examples', 'acme.pipeline.v2.json'))
    const byName = (name: string) => pipeline.stages.find((entry) => entry.name === name)
    expect(byName('Test review')?.reviews).toEqual(['Test'])
    expect(byName('Implementation review')?.reviews).toEqual(['Implement'])
    expect(byName('Implementation review')?.types).toContain('Task')
    expect(byName('Final review')?.reviews).toEqual(['Test', 'Implement', 'Investigate'])
  })
})
