import { describe, expect, it } from 'vitest'
import type { PullRequestSummary } from '../src/core/github'
import { reviewWakeFor, threadNamesReview } from '../src/core/reviewWake'

function pull(overrides: Partial<PullRequestSummary> = {}): PullRequestSummary {
  return {
    number: 195,
    title: 'A change',
    state: 'OPEN',
    isDraft: false,
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    reviewDecision: 'APPROVED',
    baseRefName: 'dev',
    headRefName: '155-a-change',
    body: 'Closes #155\n\n## Follow-ups\nNone.',
    checks: [
      { name: 'pipeline', state: 'success' },
      { name: 'gitleaks', state: 'success' },
    ],
    ...overrides,
  }
}

describe('reviewWakeFor', () => {
  it('wakes once the checks are green and the branch is clean', () => {
    expect(reviewWakeFor(pull())).toMatchObject({ signal: '195:green', text: 'Required checks are green; merge.' })
  })

  it('says nothing while a check is still queued or running', () => {
    expect(reviewWakeFor(pull({ checks: [{ name: 'pipeline', state: 'pending' }, { name: 'gitleaks', state: 'success' }] }))).toBeUndefined()
  })

  it('wakes when the branch is only behind, even with checks still queued', () => {
    const wake = reviewWakeFor(pull({ mergeStateStatus: 'BEHIND', checks: [{ name: 'pipeline', state: 'pending' }] }))
    expect(wake).toMatchObject({ signal: '195:behind' })
    expect(wake?.text).toBe('The branch is behind dev; update it, then merge when green.')
  })

  it('wakes with the failure so the session can follow the rules for a red check', () => {
    const wake = reviewWakeFor(pull({ checks: [{ name: 'pipeline', state: 'failure' }, { name: 'gitleaks', state: 'success' }] }))
    expect(wake?.signal).toBe('195:failing:pipeline')
    expect(wake?.text).toContain('pipeline')
    expect(wake?.text).toMatch(/failed/)
  })

  it('has a different signal for a different set of failing checks', () => {
    const one = reviewWakeFor(pull({ checks: [{ name: 'pipeline', state: 'failure' }] }))
    const two = reviewWakeFor(pull({ checks: [{ name: 'pipeline', state: 'failure' }, { name: 'gitleaks', state: 'failure' }] }))
    expect(one?.signal).not.toBe(two?.signal)
  })

  it('ignores a draft, a conflict, a merged or closed pull request and one with no checks yet', () => {
    expect(reviewWakeFor(pull({ isDraft: true }))).toBeUndefined()
    expect(reviewWakeFor(pull({ mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' }))).toBeUndefined()
    expect(reviewWakeFor(pull({ state: 'MERGED' }))).toBeUndefined()
    expect(reviewWakeFor(pull({ state: 'CLOSED' }))).toBeUndefined()
    expect(reviewWakeFor(pull({ checks: [] }))).toBeUndefined()
  })

  it('does not name a provider, model or infrastructure in what it tells the worker', () => {
    for (const wake of [reviewWakeFor(pull()), reviewWakeFor(pull({ mergeStateStatus: 'BEHIND' })), reviewWakeFor(pull({ checks: [{ name: 'pipeline', state: 'failure' }] }))]) {
      expect(wake?.text).not.toMatch(/claude|gemini|model|provider|owner|app|quota|token|slack/i)
    }
  })
})

describe('threadNamesReview', () => {
  it('is true when a reply names the human-review stage', () => {
    expect(threadNamesReview('please do the human-review now')).toBe(true)
    expect(threadNamesReview('Human review is waiting on the checks')).toBe(true)
    expect(threadNamesReview('what about the sign-in?')).toBe(false)
  })
})
