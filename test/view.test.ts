import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { IssueView } from '../src/core/orchestrator'
import { buildTimeline, type IssueStatus, type RunMeta } from '../src/core/status'
import { buildViewModel, notificationFor, type ViewNode } from '../src/core/view'

function status(over: Partial<IssueStatus> & { status: IssueStatus['status'] }): IssueStatus {
  return { color: 'green', ...over }
}

function issue(over: Partial<IssueView> & { status: IssueStatus }): IssueView {
  return {
    ref: { owner: 'o', repo: 'api', number: 42 },
    title: 'Add a settings page',
    tracked: true,
    timeline: [],
    ...over,
  }
}

function find(nodes: ViewNode[], predicate: (node: ViewNode) => boolean): ViewNode | undefined {
  for (const node of nodes) {
    if (predicate(node)) return node
    const found = node.children ? find(node.children, predicate) : undefined
    if (found) return found
  }
  return undefined
}

describe('S8.1 issue nodes', () => {
  it('S8.1 renders the label, description and colour of each status', () => {
    const statuses: IssueStatus[] = [
      status({ status: 'closed', color: 'grey' }),
      status({ status: 'invalid', color: 'red', message: 'two stage labels: agent:ready-to-test, agent:ready-to-implement' }),
      status({ status: 'human-review', color: 'blue' }),
      status({ status: 'blocked', color: 'red', stage: 'Test' }),
      status({ status: 'running', color: 'green', stage: 'Implement', attempt: 1 }),
      status({ status: 'paused', color: 'red', stage: 'Test' }),
      status({ status: 'deferred', color: 'yellow', stage: 'Test', reason: 'In progress is at its limit (2/2)' }),
      status({ status: 'awaiting-you', color: 'blue', stage: 'Prepare' }),
      status({ status: 'ready', color: 'green', stage: 'Test' }),
      status({ status: 'elsewhere', color: 'grey' }),
    ]
    const view = buildViewModel(
      statuses.map((entry, index) => issue({ status: entry, ref: { owner: 'o', repo: 'api', number: index + 1 } })),
      [],
    )
    const issues = view[0].children ?? []
    expect(issues).toHaveLength(10)
    expect(issues[0]).toMatchObject({ label: 'api#1 Add a settings page', description: 'closed', color: 'grey' })
    expect(issues[1].description).toContain('invalid: two stage labels')
    expect(issues[1].color).toBe('red')
    expect(issues[2]).toMatchObject({ description: 'human-review', color: 'blue' })
    expect(issues[3]).toMatchObject({ description: 'blocked: waiting', color: 'red' })
    expect(issues[4]).toMatchObject({ description: 'running: Implement', color: 'green' })
    expect(issues[5]).toMatchObject({ description: 'paused: Test', color: 'red' })
    expect(issues[6]).toMatchObject({ description: 'deferred: In progress is at its limit (2/2)', color: 'yellow' })
    expect(issues[7]).toMatchObject({ description: 'awaiting-you: Prepare', color: 'blue' })
    expect(issues[8]).toMatchObject({ description: 'ready: Test', color: 'green' })
    expect(issues[9]).toMatchObject({ description: 'elsewhere', color: 'grey' })
  })

  it('S8.1 shows the run number when attempt is 2 and yellow when quiet', () => {
    const view = buildViewModel(
      [
        issue({ status: status({ status: 'running', stage: 'Implement', attempt: 2, color: 'yellow' }) }),
        issue({
          status: status({ status: 'running', stage: 'Test', attempt: 1, quiet: true, color: 'yellow' }),
          ref: { owner: 'o', repo: 'widgets', number: 29 },
        }),
      ],
      [],
    )
    const issues = view[0].children ?? []
    expect(issues[0].description).toBe('running: Implement (2nd run)')
    expect(issues[0].color).toBe('yellow')
    expect(issues[1].color).toBe('yellow')
  })

  it('S8.1 the tooltip carries the warning and the last poll time', () => {
    const view = buildViewModel(
      [
        issue({
          status: status({ status: 'ready', stage: 'Test' }),
          warning: 'gh failed: rate limit',
          lastPollAt: '2026-11-11T10:00:00.000Z',
        }),
      ],
      [],
    )
    const tooltip = (view[0].children ?? [])[0].tooltip ?? ''
    expect(tooltip).toContain('gh failed: rate limit')
    expect(tooltip).toContain('2026-11-11T10:00:00.000Z')
  })
})

describe('S8.2 timeline children', () => {
  it('S8.2 children equal buildTimeline entries, oldest first, with profile and duration or by hand', () => {
    const pipeline = {
      version: 1 as const,
      labels: { done: 'ready-for-human-review', waiting: ['needs-human-action'], pmWaiting: [], repairWaiting: 'needs-human-action' },
      permissionMode: 'auto',
      stages: [
        { name: 'Test', label: 'agent:ready-to-test', prompt: 'Test', interactive: false },
        { name: 'Test review', label: 'agent:ready-to-test-review', prompt: 'Test review', interactive: false },
      ],
    }
    const runs: RunMeta[] = [
      {
        runId: '20261111T093000Z-test-review',
        kind: 'headless',
        stage: 'Test review',
        sessionId: 'sid-2',
        cwd: '/repo',
        name: 'api#42 Test review',
        profile: 'claude',
        startedAt: '2026-11-11T09:30:00.000Z',
        endedAt: '2026-11-11T09:36:00.000Z',
        outcome: 'handed-off',
      },
    ]
    const snapshot = {
      state: 'OPEN' as const,
      labels: [],
      comments: [
        { body: '## Test: done', createdAt: '2026-11-11T09:00:00.000Z' },
        { body: '## Test review: passed', createdAt: '2026-11-11T09:36:00.000Z' },
      ],
    }
    const timeline = buildTimeline(snapshot, runs, pipeline)
    const view = buildViewModel([issue({ status: status({ status: 'human-review' }), timeline })], [])
    const children = (view[0].children ?? [])[0].children ?? []
    expect(children).toHaveLength(timeline.length)
    expect(children.map((child) => `${child.label}|${child.description}`)).toEqual([
      'Test|done · by hand',
      'Test review|passed · claude · 6 min',
    ])
  })
})

describe('S8.3 context values', () => {
  function contexts(issueView: IssueView): string[] {
    const nodes = buildViewModel([issueView], []).flatMap((group) => group.children ?? [])
    const values: string[] = []
    for (const node of nodes) {
      values.push(node.contextValue)
      for (const child of node.children ?? []) values.push(child.contextValue)
    }
    return values
  }

  it('S8.3 awaiting-you, paused and deferred enable their commands', () => {
    expect(contexts(issue({ status: status({ status: 'awaiting-you', stage: 'Prepare' }) }))).toContain(
      'issue.tracked.awaiting-you',
    )
    expect(contexts(issue({ status: status({ status: 'paused', stage: 'Test' }) }))).toContain('issue.tracked.paused')
    expect(contexts(issue({ status: status({ status: 'deferred', stage: 'Test' }) }))).toContain(
      'issue.tracked.deferred',
    )
  })

  it('S8.3 a live headless run enables Stop run and a finished one Resume and Open transcript', () => {
    const live = contexts(
      issue({
        status: status({ status: 'running', stage: 'Test', runId: 'live' }),
        timeline: [
          {
            stage: 'Test',
            byHand: false,
            running: true,
            kind: 'headless',
            runId: 'live',
            sessionId: 'sid',
            startedAt: '2026-11-11T09:30:00.000Z',
            profile: 'claude',
            durationMinutes: 3,
          },
        ],
      }),
    )
    expect(live).toContain('run.headless.running')

    const ended = contexts(
      issue({
        status: status({ status: 'human-review' }),
        timeline: [
          {
            stage: 'Test',
            byHand: false,
            kind: 'headless',
            runId: 'done',
            sessionId: 'sid',
            startedAt: '2026-11-11T09:30:00.000Z',
            endedAt: '2026-11-11T09:36:00.000Z',
            durationMinutes: 6,
            verdict: 'passed',
          },
        ],
      }),
    )
    expect(ended).toContain('run.headless.ended')
  })

  it('S8.3 untracked issues and ended generic sessions enable Remove from list', () => {
    const nodes = buildViewModel(
      [issue({ status: status({ status: 'human-review' }), tracked: false })],
      [
        {
          runId: '20261111T093000Z-generic',
          kind: 'generic',
          sessionId: 'sid',
          cwd: '/repo',
          name: 'adr discussion',
          profile: 'claude',
          startedAt: '2026-11-11T09:30:00.000Z',
          endedAt: '2026-11-11T09:31:00.000Z',
        },
      ],
    )
    expect(find(nodes, (node) => node.contextValue === 'issue.untracked.human-review')).toBeDefined()
    expect(find(nodes, (node) => node.contextValue === 'generic.ended')).toBeDefined()
    const generic = find(nodes, (node) => node.type === 'generic')
    expect(generic?.description).toBe('claude · ended')
  })
})

describe('S8.4 notifications', () => {
  it('S8.4 notifies on a change into blocked, paused, invalid or human-review only', () => {
    expect(notificationFor(status({ status: 'ready' }), status({ status: 'blocked' }), 'api#42')?.message).toContain(
      'blocked',
    )
    expect(notificationFor(undefined, status({ status: 'paused', stage: 'Test' }))?.status).toBe('paused')
    expect(notificationFor(status({ status: 'ready' }), status({ status: 'invalid' }))?.status).toBe('invalid')
    expect(notificationFor(status({ status: 'running' }), status({ status: 'human-review' }))?.status).toBe(
      'human-review',
    )
  })

  it('S8.4 stays silent for a repeat of the same status and for other changes', () => {
    expect(notificationFor(status({ status: 'blocked' }), status({ status: 'blocked' }))).toBeUndefined()
    expect(notificationFor(status({ status: 'ready' }), status({ status: 'running', stage: 'Test' }))).toBeUndefined()
    expect(notificationFor(status({ status: 'running', stage: 'Test' }), status({ status: 'ready', stage: 'Test' }))).toBeUndefined()
  })
})

describe('S8.5 the extension has no pipeline logic of its own', () => {
  it('S8.5 the view model is pure and imports only core modules', () => {
    const file = join(process.cwd(), 'src', 'core', 'view.ts')
    const text = readFileSync(file, 'utf8')
    expect(text.includes('child_process')).toBe(false)
    for (const match of text.matchAll(/from\s+'([^']+)'/g)) {
      expect(match[1].startsWith('.')).toBe(true)
    }
  })
})
