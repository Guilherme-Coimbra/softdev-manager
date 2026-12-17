import { describe, expect, it } from 'vitest'
import type { PullRequestSummary } from '../src/core/github'
import {
  buildIssuePullsView,
  buildPullRequestView,
  checksSummary,
  latestChecks,
  linkedIssueKeys,
  parseFollowUps,
} from '../src/core/pullReadiness'

const repo = { owner: 'o', name: 'r' }

function pull(overrides: Partial<PullRequestSummary> = {}): PullRequestSummary {
  return {
    number: 7,
    title: 'A change',
    url: 'https://github.com/o/r/pull/7',
    state: 'OPEN',
    isDraft: false,
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    reviewDecision: 'APPROVED',
    baseRefName: 'dev',
    headRefName: '42-a-change',
    updatedAt: '2026-11-16T10:00:00.000Z',
    body: 'Closes #42\n\n## Follow-ups\nNone.',
    checks: [{ name: 'ci', state: 'success' }],
    ...overrides,
  }
}

function stateOf(overrides: Partial<PullRequestSummary> = {}): string {
  return buildPullRequestView(pull(overrides), repo).readiness.state
}

describe('Follow-ups parser', () => {
  it('reads None as a present, passed section', () => {
    const result = parseFollowUps('## Follow-ups\n\nNone.')
    expect(result).toMatchObject({ present: true, none: true, passed: true, unticked: 0, ticked: 0 })
    expect(result.label).toBe('none')
  })

  it('counts ticked and unticked checklist items', () => {
    const result = parseFollowUps('## Follow-ups\n\n- [ ] open one\n* [x] done\r\n- [X] done too')
    expect(result).toMatchObject({ present: true, unticked: 1, ticked: 2, passed: false })
    expect(result.items.map((item) => item.checked)).toEqual([false, true, true])
    expect(result.label).toBe('1 open')
  })

  it('stops at the next heading', () => {
    const result = parseFollowUps('## Follow-ups\n- [ ] inside\n\n## Next\n- [ ] outside')
    expect(result.unticked).toBe(1)
    expect(result.items[0].text).toBe('inside')
  })

  it('treats a missing section as missing rather than empty', () => {
    const result = parseFollowUps('Closes #42')
    expect(result).toMatchObject({ present: false, passed: false, unticked: 0 })
    expect(result.label).toBe('missing')
  })

  it('does not read another section checklist', () => {
    const result = parseFollowUps('## Other\n- [ ] not a follow-up')
    expect(result.present).toBe(false)
    expect(result.unticked).toBe(0)
  })

  it('reduces markdown links before truncating', () => {
    const result = parseFollowUps('## Follow-ups\n- [ ] see [handoff](https://github.com/o/r/issues/42#issuecomment-1) now')
    expect(result.items[0].text).toBe('see handoff now')
  })

  it('accepts a nested Follow-ups heading and ignores a differently cased heading', () => {
    expect(parseFollowUps('### Follow-ups\n- [ ] nested').unticked).toBe(1)
    expect(parseFollowUps('## follow-ups\n- [ ] lower case').present).toBe(false)
  })

  it('truncates item text and the list', () => {
    const long = 'x'.repeat(300)
    const many = Array.from({ length: 55 }, (_, index) => `- [ ] item ${index}`).join('\n')
    const result = parseFollowUps(`## Follow-ups\n- [ ] ${long}\n${many}`)
    expect(result.items).toHaveLength(50)
    expect(result.truncated).toBe(true)
    expect(result.items[0].text.length).toBe(240)
  })
})

describe('checks', () => {
  it('keeps the newest run of a repeated check name', () => {
    const checks = latestChecks([
      { name: 'ci', state: 'failure', updatedAt: '2026-11-16T10:00:00.000Z' },
      { name: 'ci', state: 'success', updatedAt: '2026-11-16T10:01:00.000Z' },
    ])
    expect(checks).toEqual([{ name: 'ci', state: 'success', updatedAt: '2026-11-16T10:01:00.000Z' }])
    expect(checksSummary([
      { name: 'ci', state: 'failure', updatedAt: '2026-11-16T10:00:00.000Z' },
      { name: 'ci', state: 'success', updatedAt: '2026-11-16T10:01:00.000Z' },
    ])).toMatchObject({ total: 1, passing: 1, failing: 0, pending: 0 })
  })

  it('summarizes passing, failing, pending and skipped checks', () => {
    const summary = checksSummary([
      { name: 'build', state: 'success' },
      { name: 'lint', state: 'neutral' },
      { name: 'test', state: 'pending' },
      { name: 'docs', state: 'skipped' },
      { name: 'security', state: 'failure' },
    ])
    expect(summary).toMatchObject({ total: 5, passing: 2, pending: 1, skipped: 1, failing: 1 })
    expect(summary.failingNames).toEqual(['security'])
    expect(summary.tone).toBe('bad')
  })
})

describe('readiness', () => {
  it('is ready when checks, review and follow-ups are clear', () => {
    expect(stateOf()).toBe('ready')
  })

  it('reports merged, closed, draft and unknown states', () => {
    expect(stateOf({ state: 'MERGED' })).toBe('merged')
    expect(stateOf({ state: 'CLOSED' })).toBe('closed')
    expect(stateOf({ state: 'UNKNOWN' })).toBe('unknown')
    expect(stateOf({ isDraft: true })).toBe('draft')
  })

  it('reports conflicts before checks', () => {
    expect(stateOf({ mergeable: 'CONFLICTING' })).toBe('conflict')
    expect(stateOf({ mergeStateStatus: 'DIRTY' })).toBe('conflict')
  })

  it('reports review, checks, base and ruleset blockers', () => {
    expect(stateOf({ reviewDecision: 'CHANGES_REQUESTED' })).toBe('changes-requested')
    expect(stateOf({ checks: [{ name: 'ci', state: 'failure' }] })).toBe('checks-failing')
    expect(stateOf({ checks: [{ name: 'ci', state: 'pending' }] })).toBe('checks-pending')
    expect(stateOf({ reviewDecision: 'REVIEW_REQUIRED' })).toBe('review-required')
    expect(stateOf({ mergeStateStatus: 'BEHIND' })).toBe('behind')
    expect(stateOf({ mergeStateStatus: 'BLOCKED' })).toBe('blocked')
    expect(stateOf({ mergeStateStatus: 'UNSTABLE' })).toBe('blocked')
    expect(stateOf({ mergeable: 'UNKNOWN' })).toBe('unknown')
  })

  it('blocks a missing Follow-ups section and open follow-ups', () => {
    expect(stateOf({ body: 'Closes #42' })).toBe('follow-ups-missing')
    expect(stateOf({ body: 'Closes #42\n\n## Follow-ups\n- [ ] later' })).toBe('follow-ups-open')
  })

  it('blocks when no checks were reported', () => {
    expect(stateOf({ checks: [] })).toBe('no-checks')
  })

  it('does not require Follow-ups on a merged PR', () => {
    expect(stateOf({ state: 'MERGED', body: 'Closes #42' })).toBe('merged')
  })

  it('uses the short labels and tones expected by the card', () => {
    expect(buildPullRequestView(pull({ checks: [{ name: 'ci', state: 'failure' }] }), repo).readiness).toMatchObject({
      shortLabel: 'failing',
      tone: 'bad',
      ready: false,
    })
    expect(buildPullRequestView(pull(), repo).readiness).toMatchObject({ shortLabel: 'ready', tone: 'ok', ready: true })
  })
})

describe('PR to issue mapping', () => {
  it('prefers normalized closing references', () => {
    expect(
      linkedIssueKeys(
        pull({ closes: [{ owner: 'o', repo: 'r', number: 42 }], body: 'Closes #99' }),
        repo,
      ),
    ).toEqual(['o/r#42'])
  })

  it('falls back to closing keywords, issue URLs and head refs', () => {
    expect(linkedIssueKeys(pull({ body: 'Closes #42' }), repo)).toEqual(['o/r#42'])
    expect(linkedIssueKeys(pull({ body: 'Fixes https://github.com/o/r/issues/43' }), repo)).toEqual(['o/r#43'])
    expect(linkedIssueKeys(pull({ body: 'No closing word', headRefName: '44-a-change' }), repo)).toEqual(['o/r#44'])
  })

  it('ignores cross-repo references and code blocks', () => {
    expect(
      linkedIssueKeys(
        pull({ closes: [{ owner: 'other', repo: 'r', number: 42 }], body: '```\nCloses #42\n```\nCloses other/r#42', headRefName: 'no-number' }),
        repo,
      ),
    ).toEqual([])
  })
})

describe('multiple pull requests', () => {
  it('orders open before merged and keeps the first as primary', () => {
    const view = buildIssuePullsView('o/r#42', [
      pull({ number: 8, state: 'MERGED', updatedAt: '2026-11-16T11:00:00.000Z' }),
      pull({ number: 9, state: 'OPEN', updatedAt: '2026-11-16T10:00:00.000Z' }),
    ], repo)
    expect(view.primary?.number).toBe(9)
    expect(view.multiple).toBe(true)
    expect(view.openCount).toBe(1)
    expect(view.pullRequests.map((pr) => pr.number)).toEqual([9, 8])
  })
})
