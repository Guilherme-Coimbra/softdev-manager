import { describe, expect, it } from 'vitest'
import {
  evaluateSelection,
  selectionCounts,
  type SelectionFacts,
  type SelectionSnapshot,
} from '../src/core/selection'
import type { Pipeline } from '../src/core/config'

const pipeline: Pipeline = {
  version: 1,
  labels: { done: 'done', waiting: ['waiting:human', 'waiting:merge'], pmWaiting: [], repairWaiting: 'waiting:human' },
  permissionMode: 'default',
  stages: [
    { name: 'Prepare', label: 'stage:prepare', prompt: '', interactive: false },
    { name: 'Test', label: 'stage:test', prompt: '', interactive: false },
  ],
}

function facts(patch: Partial<SelectionFacts> = {}): SelectionFacts {
  return {
    issue: 'o/r#1',
    title: 'An issue',
    labels: ['stage:test'],
    pipeline,
    parked: false,
    tracked: false,
    ...patch,
  }
}

describe('selection eligibility', () => {
  it('returns the one stage label and no reason for an eligible issue', () => {
    expect(evaluateSelection(facts())).toEqual({ eligible: true, stage: 'Test' })
  })

  it('excludes a parked issue first, even when other reasons apply', () => {
    expect(evaluateSelection(facts({ parked: true, tracked: true }))).toEqual({
      eligible: false,
      reason: 'parked',
    })
  })

  it('excludes an issue outside the worker required labels', () => {
    expect(
      evaluateSelection(facts({ labels: ['stage:test'], requiredLabels: ['sprint:2026-W47'] })),
    ).toEqual({ eligible: false, reason: 'label', detail: 'requires sprint:2026-W47' })
    expect(
      evaluateSelection(
        facts({ labels: ['stage:test', 'sprint:2026-W47'], requiredLabels: ['sprint:2026-W47'] }),
      ),
    ).toEqual({ eligible: true, stage: 'Test' })
  })

  it('excludes native GitHub blockers before planner dependencies and names them', () => {
    expect(
      evaluateSelection(
        facts({
          githubBlocked: ['o/r#67'],
          blockedDependencies: ['o/r#7'],
          tracked: true,
        }),
      ),
    ).toEqual({
      eligible: false,
      reason: 'github-blocked',
      detail: 'o/r#67',
      blockers: ['o/r#67'],
    })
  })

  it('fails closed when the native dependency check is unknown', () => {
    expect(evaluateSelection(facts({ githubBlockedUnknown: true }))).toEqual({
      eligible: false,
      reason: 'github-blocked',
      detail: 'dependency check failed',
    })
  })

  it('excludes dependency-blocked issues and names the refs', () => {
    expect(
      evaluateSelection(facts({ blockedDependencies: ['o/r#7', 'o/r#8'], tracked: true })),
    ).toEqual({
      eligible: false,
      reason: 'dependency-blocked',
      detail: 'o/r#7, o/r#8',
    })
  })

  it('excludes tracked issues', () => {
    expect(evaluateSelection(facts({ tracked: true, claimedBy: 'dev2' }))).toEqual({
      eligible: false,
      reason: 'tracked',
    })
  })

  it('excludes issues claimed by another worker and names it', () => {
    expect(evaluateSelection(facts({ claimedBy: 'dev2', labels: ['waiting:human'] }))).toEqual({
      eligible: false,
      reason: 'claimed',
      detail: 'dev2',
    })
  })

  it('excludes waiting labels before done and stage checks', () => {
    expect(
      evaluateSelection(facts({ labels: ['waiting:merge', 'done', 'stage:test'] })),
    ).toEqual({
      eligible: false,
      reason: 'waiting-label',
      detail: 'waiting:merge',
    })
  })

  it('excludes the done label and names it', () => {
    expect(evaluateSelection(facts({ labels: ['done'] }))).toEqual({
      eligible: false,
      reason: 'done-label',
      detail: 'done',
    })
  })

  it('excludes issues without a stage label', () => {
    expect(evaluateSelection(facts({ labels: ['ready-for-review'] }))).toEqual({
      eligible: false,
      reason: 'stage-missing',
    })
  })

  it('excludes issues with more than one stage label and names the stages', () => {
    expect(evaluateSelection(facts({ labels: ['stage:prepare', 'stage:test'] }))).toEqual({
      eligible: false,
      reason: 'stage-ambiguous',
      detail: 'Prepare, Test',
    })
  })
})

describe('selection counts', () => {
  it('counts open issues, eligible candidates and every exclusion reason', () => {
    const snapshot: SelectionSnapshot = {
      version: 1,
      at: '2026-11-17T10:00:00.000Z',
      open: 5,
      candidates: [{ issue: 'o/r#1', title: 'one', stage: 'Test' }],
      excluded: [
        { issue: 'o/r#2', title: 'two', reason: 'parked' },
        { issue: 'o/r#3', title: 'three', reason: 'tracked' },
        { issue: 'o/r#4', title: 'four', reason: 'claimed', detail: 'dev2' },
        { issue: 'o/r#5', title: 'five', reason: 'github-blocked', blockers: ['o/r#67'] },
      ],
    }
    const counts = selectionCounts(snapshot)
    expect(counts.open).toBe(5)
    expect(counts.eligible).toBe(1)
    expect(counts.byReason.tracked).toBe(1)
    expect(counts.byReason.parked).toBe(1)
    expect(counts.byReason['github-blocked']).toBe(1)
    expect(Object.values(counts.byReason).reduce((sum, value) => sum + value, 0)).toBe(4)
  })
})
