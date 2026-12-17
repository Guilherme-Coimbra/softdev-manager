import { describe, expect, it } from 'vitest'
import { effectiveScope, evaluateScope, parseScope, scopeKinds } from '../src/core/scope'
import { ancestorsOf, loadParentMembers } from '../src/core/scopeData'
import { parseWorkerConfig } from '../src/core/worker'

describe('worker scope', () => {
  it('SC1 matches when every rule has one of its values', () => {
    const rules = [
      { kind: 'type', values: ['Sprint 46', 'Sprint 47'] },
      { kind: 'label', values: ['backend'] },
    ]
    expect(evaluateScope(rules, { labels: ['backend'], type: 'Sprint 47' })).toEqual({ ok: true })
    expect(evaluateScope(rules, { labels: ['backend'], type: 'Sprint 48' })).toEqual({
      ok: false,
      detail: 'requires issue type Sprint 46 or Sprint 47',
    })
    expect(evaluateScope(rules, { labels: [], type: 'Sprint 46' })).toEqual({ ok: false, detail: 'requires backend' })
  })

  it('SC2 an empty scope lets every issue through', () => {
    expect(evaluateScope([], { labels: [] })).toEqual({ ok: true })
  })

  it('SC3 folds the older requiredLabels into one label rule each', () => {
    expect(effectiveScope({ requiredLabels: ['a', 'b'], scope: [{ kind: 'type', values: ['T'] }] })).toEqual([
      { kind: 'type', values: ['T'] },
      { kind: 'label', values: ['a'] },
      { kind: 'label', values: ['b'] },
    ])
    expect(scopeKinds(effectiveScope({ requiredLabels: ['a'] }))).toEqual(['label'])
  })

  it('SC5 a parent rule matches issues under the parent, any depth, and checks the ref format', () => {
    const rules = [{ kind: 'parent', values: ['o/r#44'] }]
    expect(evaluateScope(rules, { labels: [], ancestors: ['o/r#44'] })).toEqual({ ok: true })
    expect(evaluateScope(rules, { labels: [], ancestors: [] })).toEqual({ ok: false, detail: 'requires parent issue o/r#44' })
    expect(() => parseScope([{ kind: 'parent', values: ['44'] }])).toThrow(/owner\/repo#123/)
  })

  it('SC6 collects descendants through nested sub-issues across repositories', async () => {
    const tree: Record<string, string[]> = { 'o/r#44': ['o/r#1', 'o/other#7'], 'o/other#7': ['o/r#9'] }
    const github = { subIssues: async (ref: { owner: string; name: string }, n: number) => tree[`${ref.owner}/${ref.name}#${n}`] ?? [] }
    const members = await loadParentMembers(github, [{ kind: 'parent', values: ['o/r#44'] }], 1_000_000)
    expect([...members['o/r#44']].sort()).toEqual(['o/other#7', 'o/r#1', 'o/r#9'])
    expect(ancestorsOf(members, 'o/r#9')).toEqual(['o/r#44'])
    expect(ancestorsOf(members, 'o/r#2')).toEqual([])
  })

  it('SC4 validates scope rules in a worker config', () => {
    expect(parseScope([{ kind: 'label', values: [' x ', 'x'] }])).toEqual([{ kind: 'label', values: ['x'] }])
    expect(() => parseScope([{ kind: 'sprint', values: ['x'] }])).toThrow(/kind must be one of/)
    expect(() => parseScope([{ kind: 'label', values: [] }])).toThrow(/non-empty/)
    expect(() => parseScope('x')).toThrow(/array/)
    const config = parseWorkerConfig({
      version: 1,
      project: 'p',
      repos: ['o/r'],
      profile: 'claude',
      model: 'sonnet',
      scope: [{ kind: 'type', values: ['Sprint 47'] }],
    })
    expect(config.scope).toEqual([{ kind: 'type', values: ['Sprint 47'] }])
  })
})
