import { describe, expect, it } from 'vitest'
import { askDecider, decisionReadiness, summarizeDecisions, TIER_CHOICES, type DecisionRecord } from '../src/core/decisions'

const choices = [{ id: 'human-review', label: 'Review' }, { id: 'default', label: 'Default' }]
const answering = (body: unknown) => (async () => ({ json: async () => body })) as unknown as typeof fetch

describe('the decision model in shadow', () => {
  it('takes a choice it was offered, and counts anything else as unsure', async () => {
    expect(await askDecider('http://x', { task: 't', text: 'please review', choices }, answering({ choice: 'human-review', route: 'auto', confidence: 0.9 }))).toMatchObject({ choice: 'human-review', route: 'auto', confidence: 0.9 })
    expect(await askDecider('http://x', { task: 't', text: 'x', choices }, answering({ choice: 'merge', route: 'auto' }))).toMatchObject({ choice: null, route: 'review' })
    expect(await askDecider('http://x', { task: 't', text: 'x', choices }, answering({ choice: 'default', route: 'review' }))).toMatchObject({ choice: 'default', route: 'review' })
    const down = (async () => { throw new Error('connection refused') }) as unknown as typeof fetch
    expect(await askDecider('http://x', { task: 't', text: 'x', choices }, down)).toMatchObject({ choice: null, route: 'review', error: 'connection refused' })
  })

  it('reports how often it answered and agreed with the rule', () => {
    const record = (rule: string, model?: DecisionRecord['model']): DecisionRecord => ({ at: '2026-11-25T10:00:00Z', kind: 'slack-pipeline', text: 'please review o/r#1', choices, rule, ...(model ? { model } : {}) })
    const [summary] = summarizeDecisions([
      record('human-review'),
      record('human-review', { choice: 'human-review', route: 'auto' }),
      record('human-review', { choice: 'default', route: 'auto' }),
      record('default', { choice: null, route: 'review' }),
      record('default', { choice: null, route: 'review', error: 'down' }),
    ])
    expect(summary).toMatchObject({ kind: 'slack-pipeline', total: 5, asked: 3, answered: 2, agreed: 1 })
    expect(summary.disagreements).toEqual([{ at: '2026-11-25T10:00:00Z', text: 'please review o/r#1', rule: 'human-review', model: 'default' }])
  })

  it('measures the tier against what each job turned out to be', () => {
    const tier = (id: string, rule: string, model?: DecisionRecord['model']): DecisionRecord => ({ at: '2026-11-25T10:00:00Z', kind: 'tier', text: `job ${id}`, choices: TIER_CHOICES, rule, id, ...(model ? { model } : {}) })
    const outcome = (id: string, value: string, how: string) => ({ at: '2026-11-25T11:00:00Z', kind: 'outcome', id, outcome: value, how }) as unknown as DecisionRecord
    const [summary] = summarizeDecisions([
      tier('a', 'normal', { choice: 'cheap', route: 'auto' }),
      tier('b', 'normal', { choice: 'normal', route: 'auto' }),
      tier('c', 'cheap', { choice: 'normal', route: 'auto' }),
      tier('d', 'normal', { choice: null, route: 'review' }),
      tier('e', 'normal'),
      outcome('a', 'cheap', 'cost 0.05 USD on the normal model'),
      outcome('b', 'normal', 'cost 1.20 USD on the normal model'),
      outcome('c', 'cheap', 'the look found nothing to hand over'),
      outcome('c', 'normal', 'a second outcome does not count'),
      outcome('d', 'normal', 'cost 0.90 USD on the normal model'),
    ])
    expect(summary).toMatchObject({ kind: 'tier', total: 5, outcomes: { known: 4, ruleRight: 3, modelAnswered: 3, modelRight: 2 } })
    expect(summary.outcomes?.wrong).toEqual([{ at: '2026-11-25T10:00:00Z', text: 'job c', model: 'normal', outcome: 'cheap', how: 'the look found nothing to hand over' }])
  })

  it('says when the model is ready, from what it measured', () => {
    const tier = (i: number, model: string | null, outcome: string) => [
      { at: '2026-11-26T10:00:00Z', kind: 'tier', text: `job ${i}`, choices: TIER_CHOICES, rule: 'normal', id: `r${i}`, model: { choice: model, route: model ? 'auto' : 'review' } } as DecisionRecord,
      { at: '2026-11-26T11:00:00Z', kind: 'outcome', id: `r${i}`, outcome, how: 'test' } as unknown as DecisionRecord,
    ]
    const few = summarizeDecisions(tier(1, 'cheap', 'cheap'))[0]
    expect(decisionReadiness(few)).toMatchObject({ ready: false, missing: ['49 more jobs with a known outcome'] })
    const good = summarizeDecisions(Array.from({ length: 60 }, (_, i) => tier(i, i % 10 === 0 ? null : i < 30 ? 'cheap' : 'normal', i < 30 ? 'cheap' : 'normal')).flat())[0]
    expect(decisionReadiness(good).ready).toBe(true)
    const unsure = summarizeDecisions(Array.from({ length: 60 }, (_, i) => tier(i, null, 'cheap')).flat())[0]
    expect(decisionReadiness(unsure).ready).toBe(false)
  })
})
