import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { loadPipeline } from '../src/core/config'
import type { RunMeta } from '../src/core/status'
import { restoreRefusal, staleStageLabel, type Snapshot } from '../src/core/status'

const pipeline = loadPipeline(new URL('../examples/acme.pipeline.v2.json', import.meta.url).pathname)
const stage = (name: string) => pipeline.stages.find((entry) => entry.name === name)!
const snap = (names: string[], comments: [string, string][]): Snapshot => ({
  state: 'OPEN',
  labels: names.map((name) => stage(name).label),
  comments: comments.map(([at, body]) => ({ createdAt: `2026-12-11T${at}Z`, body })),
} as Snapshot)
const run = (name: string, at: string) => ({ runId: `${at}-${name}`, kind: 'headless', stage: name, startedAt: `2026-12-11T${at}Z` }) as RunMeta

describe('which of two stage labels is stale', () => {
  it('a failed review handed back without claiming; the review label is stale, though Test handed off too', () => {
    const snapshot = snap(['Test', 'Test review'], [['21:33:06', '## Test: done'], ['21:57:35', '## Test review: failed']])
    expect(staleStageLabel(snapshot, pipeline, [run('Test', '21:32:08'), run('Test review', '21:57:12')])).toBe(stage('Test review').label)
  })

  it('an old stage labelled again while the next one ran; the old label is stale', () => {
    const snapshot = snap(['Prepare', 'Implementation review'], [['18:57:41', '## Prepare: done'], ['23:14:46', '## Implement: done']])
    expect(staleStageLabel(snapshot, pipeline, [run('Prepare', '18:57:17'), run('Implement', '22:58:49')])).toBe(stage('Prepare').label)
  })

  it('Prepare handed off without its label coming off', () => {
    const snapshot = snap(['Prepare', 'Implement'], [['20:04:50', '## Prepare: done']])
    expect(staleStageLabel(snapshot, pipeline, [run('Prepare', '20:04:11')])).toBe(stage('Prepare').label)
  })

  it('names none when no stage handed off since it last started, or with three labels', () => {
    const snapshot = snap(['Prepare', 'Implement'], [['18:00:00', '## Prepare: done'], ['18:30:00', '## Prepare: waiting']])
    expect(staleStageLabel(snapshot, pipeline, [run('Prepare', '19:00:00')])).toBeUndefined()
    expect(staleStageLabel(snap(['Prepare', 'Implement'], []), pipeline, [])).toBeUndefined()
    expect(staleStageLabel(snap(['Prepare', 'Test', 'Implement'], [['18:00:00', '## Prepare: done']]), pipeline, [])).toBeUndefined()
  })
})

describe('when a stage label may be put back', () => {
  it('not when the issue is at another stage', () => {
    expect(restoreRefusal(snap(['Test'], []), pipeline, stage('Test review'), '2026-12-11T21:33:47Z')).toContain(stage('Test').label)
  })

  it('not when the stage handed off since the run started', () => {
    expect(restoreRefusal(snap([], [['21:57:35', '## Test review: failed']]), pipeline, stage('Test review'), '2026-12-11T21:33:47Z')).toBe('Test review already handed off')
  })

  it('yes after an earlier round\'s hand-off or a wait', () => {
    const snapshot = snap([], [['10:00:00', '## Test review: failed'], ['21:40:00', '## Test review: waiting']])
    expect(restoreRefusal(snapshot, pipeline, stage('Test review'), '2026-12-11T21:33:47Z')).toBeUndefined()
  })
})

describe('every label the app writes is logged', () => {
  it('adds labels in one place only', () => {
    const source = readFileSync(new URL('../src/core/orchestrator.ts', import.meta.url), 'utf8')
    expect(source.match(/github\.addLabel\(/g)).toHaveLength(1)
    expect(source.match(/github\.removeLabel\(/g)).toHaveLength(1)
  })
})
