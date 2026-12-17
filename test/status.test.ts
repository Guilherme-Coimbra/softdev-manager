import { describe, expect, it } from 'vitest'
import { loadPipeline, type Pipeline, type Stage } from '../src/core/config'
import {
  buildTimeline,
  classifyOutcome,
  deriveStatus,
  isPassiveAssignment,
  isAuthFailure,
  isExpiredToken,
  isTransientFailure,
  parseHandoff,
  PASSIVE_ASSIGNMENT_STATUSES,
  type RunMeta,
  type Snapshot,
} from '../src/core/status'

const ACME = new URL('../examples/acme.pipeline.json', import.meta.url).pathname
const pipeline: Pipeline = loadPipeline(ACME)

const NOW = new Date('2026-11-11T10:00:00.000Z')
const QUIET = 10

function snapshot(over: Partial<Snapshot> = {}): Snapshot {
  return { state: 'OPEN', labels: [], comments: [], ...over }
}

function run(over: Partial<RunMeta> = {}): RunMeta {
  return {
    runId: '20261111T093000Z-test',
    kind: 'headless',
    stage: 'Test',
    label: 'agent:ready-to-test',
    sessionId: '11111111-1111-4111-8111-111111111111',
    cwd: '/repo',
    name: 'r#42 Test',
    startedAt: '2026-11-11T09:30:00.000Z',
    ...over
  }
}

function stage(name: string): Stage {
  const found = pipeline.stages.find((s) => s.name === name)
  if (!found) throw new Error(`no stage ${name}`)
  return found
}

describe('S3.1 parseHandoff', () => {
  it('S3.1 parses a handoff comment', () => {
    expect(parseHandoff('## Test review: passed', pipeline)).toEqual({ stage: 'Test review', verdict: 'passed' })
  })

  it('S3.1 is case-insensitive on stage and verdict', () => {
    expect(parseHandoff('## test REVIEW: PASSED', pipeline)).toEqual({ stage: 'Test review', verdict: 'passed' })
  })

  it('S3.1 recognises needs human action', () => {
    expect(parseHandoff('## Test: needs human action', pipeline)).toEqual({ stage: 'Test', verdict: 'needs human action' })
  })

  it('S3.1 only the first line counts', () => {
    expect(parseHandoff('Some text\n\n## Test: done', pipeline)).toBeNull()
  })

  it('S3.1 a stage name not in the pipeline is not a handoff', () => {
    expect(parseHandoff('## Deploy: done', pipeline)).toBeNull()
  })

  it('S3.1 three hashes are not a handoff', () => {
    expect(parseHandoff('### Test: done', pipeline)).toBeNull()
  })
})

describe('S3.2-S3.11 deriveStatus', () => {
  it('S3.2 closed beats every label', () => {
    const status = deriveStatus(
      snapshot({
        state: 'CLOSED',
        labels: ['agent:ready-to-test', 'agent:ready-to-implement', 'ready-for-human-review', 'needs-human-action'],
      }),
      pipeline,
      [],
      new Set(),
      NOW,
      QUIET,
    )
    expect(status.status).toBe('closed')
    expect(status.color).toBe('grey')
  })

  it('S3.3 two stage labels is invalid, naming both', () => {
    const status = deriveStatus(
      snapshot({ labels: ['agent:ready-to-test', 'agent:ready-to-test-review'] }),
      pipeline,
      [],
      new Set(),
      NOW,
      QUIET,
    )
    expect(status.status).toBe('invalid')
    expect(status.color).toBe('red')
    expect(status.message).toContain('agent:ready-to-test')
    expect(status.message).toContain('agent:ready-to-test-review')
  })

  it('S3.4 the done label is human-review, even with a stage label', () => {
    const status = deriveStatus(
      snapshot({ labels: ['ready-for-human-review', 'agent:ready-to-test'] }),
      pipeline,
      [],
      new Set(),
      NOW,
      QUIET,
    )
    expect(status.status).toBe('human-review')
    expect(status.color).toBe('blue')
  })

  it('S3.5 needs-human plus a stage label is blocked with that stage', () => {
    const status = deriveStatus(
      snapshot({ labels: ['needs-human-action', 'agent:ready-to-test'] }),
      pipeline,
      [],
      new Set(),
      NOW,
      QUIET,
    )
    expect(status.status).toBe('blocked')
    expect(status.color).toBe('red')
    expect(status.stage).toBe('Test')
  })

  it('S3.6 a live run is running with attempt 1 when there is no history', () => {
    const live = run({ runId: 'live' })
    const status = deriveStatus(snapshot(), pipeline, [live], new Set(['live']), NOW, QUIET, {
      streamLastWriteAt: { live: NOW.toISOString() },
    })
    expect(status.status).toBe('running')
    expect(status.attempt).toBe(1)
    expect(status.stage).toBe('Test')
    expect(status.color).toBe('green')
  })

  it('S3.6 attempt 2 after one done comment', () => {
    const live = run({ runId: 'live', stage: 'Implement', label: 'agent:ready-to-implement' })
    const status = deriveStatus(
      snapshot({ comments: [{ body: '## Implement: done', createdAt: '2026-11-11T09:00:00.000Z' }] }),
      pipeline,
      [live],
      new Set(['live']),
      NOW,
      QUIET,
    )
    expect(status.status).toBe('running')
    expect(status.attempt).toBe(2)
    expect(status.color).toBe('yellow')
  })

  it('S3.6 attempt 3 after two ended local runs and one comment (max, not sum)', () => {
    const live = run({
      runId: 'live',
      stage: 'Implement',
      label: 'agent:ready-to-implement',
    })
    const ended = (id: string): RunMeta =>
      run({
        runId: id,
        stage: 'Implement',
        label: 'agent:ready-to-implement',
        endedAt: '2026-11-11T09:20:00.000Z',
      })
    const status = deriveStatus(
      snapshot({ comments: [{ body: '## Implement: done', createdAt: '2026-11-11T09:00:00.000Z' }] }),
      pipeline,
      [live, ended('a'), ended('b')],
      new Set(['live']),
      NOW,
      QUIET,
    )
    expect(status.attempt).toBe(3)
  })

  it('S3.7 quiet is true when the stream has not grown for quietMinutes', () => {
    const live = run({ runId: 'live' })
    const quiet = deriveStatus(snapshot(), pipeline, [live], new Set(['live']), NOW, QUIET, {
      streamLastWriteAt: { live: '2026-11-11T09:50:00.000Z' },
    })
    expect(quiet.quiet).toBe(true)
    expect(quiet.color).toBe('yellow')

    const notQuiet = deriveStatus(snapshot(), pipeline, [live], new Set(['live']), NOW, QUIET, {
      streamLastWriteAt: { live: '2026-11-11T09:50:01.000Z' },
    })
    expect(notQuiet.quiet).toBe(false)
  })

  it('S3.8 paused beats a stage label, but a live run beats paused', () => {
    const paused = deriveStatus(snapshot({ labels: ['agent:ready-to-test'] }), pipeline, [], new Set(), NOW, QUIET, {
      paused: true,
    })
    expect(paused.status).toBe('paused')
    expect(paused.color).toBe('red')

    const live = run({ runId: 'live' })
    const running = deriveStatus(snapshot({ labels: ['agent:ready-to-test'] }), pipeline, [live], new Set(['live']), NOW, QUIET, {
      paused: true,
    })
    expect(running.status).toBe('running')
  })

  it('S3.9 a declined newest run for the labelled stage is deferred', () => {
    const status = deriveStatus(
      snapshot({ labels: ['agent:ready-to-test'] }),
      pipeline,
      [run({ outcome: 'declined', endedAt: '2026-11-11T09:40:00.000Z' })],
      new Set(),
      NOW,
      QUIET,
    )
    expect(status.status).toBe('deferred')
    expect(status.stage).toBe('Test')
    expect(status.color).toBe('yellow')
  })

  it('S3.9 a declined newest run for another stage leaves the issue ready', () => {
    const status = deriveStatus(
      snapshot({ labels: ['agent:ready-to-test'] }),
      pipeline,
      [run({ stage: 'Test review', outcome: 'declined', endedAt: '2026-11-11T09:40:00.000Z' })],
      new Set(),
      NOW,
      QUIET,
    )
    expect(status.status).toBe('ready')
  })

  it('S3.10 an interactive stage label is awaiting-you', () => {
    const status = deriveStatus(snapshot({ labels: ['agent:ready-to-prepare'] }), pipeline, [], new Set(), NOW, QUIET)
    expect(status.status).toBe('awaiting-you')
    expect(status.stage).toBe('Prepare')
    expect(status.color).toBe('blue')
  })

  it('S3.10 a headless stage label is ready', () => {
    const status = deriveStatus(snapshot({ labels: ['agent:ready-to-test-review'] }), pipeline, [], new Set(), NOW, QUIET)
    expect(status.status).toBe('ready')
    expect(status.stage).toBe('Test review')
    expect(status.color).toBe('green')
  })

  it('S3.11 an open issue with no label and no live run is elsewhere', () => {
    const status = deriveStatus(snapshot(), pipeline, [], new Set(), NOW, QUIET)
    expect(status.status).toBe('elsewhere')
    expect(status.color).toBe('grey')
  })

  it('S3.11c keeps the last stage after a session removes its label', () => {
    const ended = run({
      stage: 'Prepare',
      label: 'agent:ready-to-prepare',
      endedAt: '2026-11-11T09:40:00.000Z',
      outcome: 'needs-human',
    })
    const blocked = deriveStatus(
      snapshot({ labels: ['needs-human-action'] }),
      pipeline,
      [ended],
      new Set(),
      NOW,
      QUIET,
      { lastStage: 'Prepare' },
    )
    expect(blocked).toMatchObject({ status: 'blocked', stage: 'Prepare' })
    const withoutHint = deriveStatus(snapshot({ labels: ['needs-human-action'] }), pipeline, [ended], new Set(), NOW, QUIET)
    expect(withoutHint).toMatchObject({ status: 'blocked', stage: 'Prepare' })
  })

  it('S3.11b an interactive session that ended without a handoff is interrupted', () => {
    const interrupted = deriveStatus(
      snapshot(),
      pipeline,
      [
        run({
          kind: 'interactive',
          stage: 'Prepare',
          label: 'agent:ready-to-prepare',
          endedAt: '2026-11-12T18:59:08.000Z',
        }),
      ],
      new Set(),
      NOW,
      QUIET,
    )
    expect(interrupted.status).toBe('interrupted')
    expect(interrupted.runId).toBe('20261111T093000Z-test')
    expect(interrupted.reason).toContain('resume')

    const handedOff = deriveStatus(
      snapshot({ comments: [{ body: '## Prepare: done', createdAt: '2026-11-12T18:00:00.000Z' }] }),
      pipeline,
      [
        run({
          kind: 'interactive',
          stage: 'Prepare',
          label: 'agent:ready-to-prepare',
          endedAt: '2026-11-12T18:59:08.000Z',
        }),
      ],
      new Set(),
      NOW,
      QUIET,
    )
    expect(handedOff.status).not.toBe('interrupted')
  })
})

describe('S3.12-S3.16 classifyOutcome', () => {
  const startedAt = new Date('2026-11-11T09:30:00.000Z')

  it('S3.12 the next stage label is handed-off', () => {
    expect(classifyOutcome(snapshot({ labels: ['agent:ready-to-test-review'] }), stage('Test'), pipeline, startedAt)).toBe(
      'handed-off',
    )
  })

  it('S3.12 the done label is handed-off', () => {
    expect(classifyOutcome(snapshot({ labels: ['ready-for-human-review'] }), stage('Test'), pipeline, startedAt)).toBe(
      'handed-off',
    )
  })

  it('S3.12 closed is handed-off', () => {
    expect(classifyOutcome(snapshot({ state: 'CLOSED' }), stage('Test'), pipeline, startedAt)).toBe('handed-off')
  })

  it('S3.13 needs-human is needs-human', () => {
    expect(
      classifyOutcome(snapshot({ labels: ['needs-human-action', 'agent:ready-to-test'] }), stage('Test'), pipeline, startedAt),
    ).toBe('needs-human')
  })

  it('S3.14 the same stage label with no handoff comment is declined', () => {
    expect(classifyOutcome(snapshot({ labels: ['agent:ready-to-test'] }), stage('Test'), pipeline, startedAt)).toBe('declined')
  })

  it('S3.15 the same stage label with a handoff after the run started is handed-off', () => {
    expect(
      classifyOutcome(
        snapshot({
          labels: ['agent:ready-to-test'],
          comments: [{ body: '## Test: done', createdAt: '2026-11-11T09:31:00.000Z' }],
        }),
        stage('Test'),
        pipeline,
        startedAt,
      ),
    ).toBe('handed-off')
  })

  it('S3.15 the same stage label with only an older handoff comment is declined', () => {
    expect(
      classifyOutcome(
        snapshot({
          labels: ['agent:ready-to-test'],
          comments: [{ body: '## Test: done', createdAt: '2026-11-11T09:29:00.000Z' }],
        }),
        stage('Test'),
        pipeline,
        startedAt,
      ),
    ).toBe('declined')
  })

  it('S3.16 no pipeline label at all is no-handoff', () => {
    expect(classifyOutcome(snapshot(), stage('Test'), pipeline, startedAt)).toBe('no-handoff')
  })
})

describe('S3.17-S3.19 buildTimeline', () => {
  it('S3.17 comments only: one entry per handoff comment, oldest first, by hand', () => {
    const timeline = buildTimeline(
      snapshot({
        comments: [
          { body: '## Test: done', createdAt: '2026-11-11T09:00:00.000Z' },
          { body: 'just chatter', createdAt: '2026-11-11T09:10:00.000Z' },
          { body: '## Test review: passed', createdAt: '2026-11-11T10:00:00.000Z' },
        ],
      }),
      [],
      pipeline,
    )
    expect(timeline.map((entry) => `${entry.stage}:${entry.verdict}:${entry.byHand}`)).toEqual([
      'Test:done:true',
      'Test review:passed:true',
    ])
  })

  it('S3.18 a run and a same-stage comment inside [start, end + 60 s] are one entry', () => {
    const ended = run({ endedAt: '2026-11-11T09:40:00.000Z', outcome: 'handed-off' })
    const timeline = buildTimeline(
      snapshot({ comments: [{ body: '## Test: done', createdAt: '2026-11-11T09:41:00.000Z' }] }),
      [ended],
      pipeline,
    )
    expect(timeline).toHaveLength(1)
    expect(timeline[0]).toMatchObject({ stage: 'Test', verdict: 'done', outcome: 'handed-off', byHand: false })
    expect(timeline[0].runId).toBe(ended.runId)
    expect(timeline[0].durationMinutes).toBe(10)

    const later = buildTimeline(
      snapshot({ comments: [{ body: '## Test: done', createdAt: '2026-11-11T09:41:01.000Z' }] }),
      [ended],
      pipeline,
    )
    expect(later).toHaveLength(2)
    expect(later.filter((entry) => entry.byHand)).toHaveLength(1)
  })

  it('S3.19 a run with no comment shows its outcome, a live run shows running', () => {
    const timeline = buildTimeline(
      snapshot(),
      [
        run({ runId: 'a', stage: 'Test', outcome: 'declined', endedAt: '2026-11-11T09:40:00.000Z' }),
        run({ runId: 'b', stage: 'Test review', startedAt: '2026-11-11T09:50:00.000Z' }),
      ],
      pipeline,
      new Date('2026-11-11T09:52:00.000Z'),
    )
    expect(timeline).toHaveLength(2)
    expect(timeline[0]).toMatchObject({ stage: 'Test', outcome: 'declined', running: false })
    expect(timeline[1]).toMatchObject({ stage: 'Test review', running: true })
  })
})

describe('S3.17 transient network failures', () => {
  it('classifies network/provider outages as resumable and leaves limits and task errors alone', () => {
    const transient = run({ result: { subtype: 'error_during_execution', isError: true, numTurns: 1, durationMs: 1, costUsd: 0, text: 'fetch failed: ECONNRESET' } })
    expect(isTransientFailure(transient)).toBe(true)
    const limit = run({ result: { subtype: 'error_max_budget_usd', isError: true, numTurns: 1, durationMs: 1, costUsd: 0, text: 'usage limit reached' } })
    expect(isTransientFailure(limit)).toBe(false)
    const ordinary = run({ result: { subtype: 'success', isError: false, numTurns: 1, durationMs: 1, costUsd: 0 } })
    expect(isTransientFailure(ordinary)).toBe(false)
  })

  it('a provider that rejects the login (401/403, subscription ended) is an auth failure, never transient', () => {
    for (const text of ['API Error: 403 Forbidden · 503 upstream', 'Your subscription has ended', 'Please run /login · API Error: 401']) {
      const failed = run({ result: { subtype: 'error_during_execution', isError: true, numTurns: 1, durationMs: 1, costUsd: 0, text } })
      expect(isAuthFailure(failed)).toBe(true)
      expect(isTransientFailure(failed)).toBe(false)
      expect(isExpiredToken(failed)).toBe(false)
    }
  })

  it('an expired access token is recognised apart from an ended subscription', () => {
    const text = 'Failed to authenticate. API Error: 401 OAuth access token has expired. Re-authenticate to continue.'
    const expired = run({ result: { subtype: 'error_during_execution', isError: true, numTurns: 1, durationMs: 1, costUsd: 0, text } })
    expect(isExpiredToken(expired)).toBe(true)
    expect(isAuthFailure(expired)).toBe(true)
  })
})

describe('S3.19 native GitHub dependencies', () => {
  const v2 = loadPipeline(new URL('../examples/acme.pipeline.v2.json', import.meta.url).pathname)
  const held = {
    at: 0,
    dependencies: [
      { ref: 'o/r#67', state: 'OPEN' as const, resolved: false },
    ],
    blockers: ['o/r#67'],
    unknown: false,
  }

  it('holds a ready issue until every native blocker resolves', () => {
    expect(
      deriveStatus(snapshot({ labels: ['stage:test'] }), v2, [], new Set(), NOW, QUIET, {
        dependencies: held,
      }),
    ).toMatchObject({
      status: 'dependency',
      color: 'yellow',
      stage: 'Test',
      blockers: ['o/r#67'],
    })
  })

  it('an item with no stage label whose stage stopped on a blocker is blocked by it, not elsewhere', () => {
    expect(deriveStatus(snapshot({ labels: [] }), v2, [], new Set(), NOW, QUIET, { dependencies: held, lastStage: 'Prepare' })).toMatchObject({
      status: 'dependency',
      stage: 'Prepare',
      blockers: ['o/r#67'],
    })
    expect(deriveStatus(snapshot({ labels: [] }), v2, [], new Set(), NOW, QUIET, {}).status).toBe('elsewhere')
  })

  it('lets a manual pause win over a dependency hold', () => {
    expect(
      deriveStatus(snapshot({ labels: ['stage:test'] }), v2, [], new Set(), NOW, QUIET, {
        paused: true,
        dependencies: held,
      }).status,
    ).toBe('paused')
  })

  it('does not hold a human-review issue', () => {
    expect(
      deriveStatus(
        snapshot({ labels: ['stage:test', 'ready-for-review'] }),
        v2,
        [],
        new Set(),
        NOW,
        QUIET,
        { dependencies: held },
      ).status,
    ).toBe('human-review')
  })

  it('does not hold a live run', () => {
    const live = run()
    expect(
      deriveStatus(snapshot({ labels: ['stage:test'] }), v2, [live], new Set([live.runId]), NOW, QUIET, {
        dependencies: held,
      }).status,
    ).toBe('running')
  })

  it('fails closed when the check is unknown and ignores issues without a stage', () => {
    expect(
      deriveStatus(snapshot({ labels: ['stage:test'] }), v2, [], new Set(), NOW, QUIET, {
        dependencies: { at: 0, dependencies: [], blockers: [], unknown: true, error: 'gh down' },
      }),
    ).toMatchObject({ status: 'dependency', message: expect.stringContaining('gh down') })
    expect(
      deriveStatus(snapshot({ labels: [] }), v2, [], new Set(), NOW, QUIET, {
        dependencies: held,
      }).status,
    ).toBe('elsewhere')
  })
})

describe('S3.18 waiting labels', () => {
  const v2 = loadPipeline(new URL('../examples/acme.pipeline.v2.json', import.meta.url).pathname)

  it('recognises the waiting handoff and waiting:* labels', () => {
    expect(parseHandoff('## Test: waiting', v2)).toEqual({ stage: 'Test', verdict: 'waiting' })
    const blocked = deriveStatus(
      snapshot({ labels: ['stage:implement', 'waiting'] }),
      v2,
      [],
      new Set(),
      NOW,
      QUIET,
    )
    expect(blocked).toMatchObject({
      status: 'blocked',
      stage: 'Implement',
      waitingLabel: 'waiting',
    })
  })
})

describe('S3.20 passive assignments', () => {
  it('keeps waiting, blocked-by-dependency, stageless and broken assignments out of the working slots', () => {
    expect([...PASSIVE_ASSIGNMENT_STATUSES].sort()).toEqual(['blocked', 'dependency', 'elsewhere', 'interrupted', 'invalid', 'paused'])
    for (const status of PASSIVE_ASSIGNMENT_STATUSES) expect(isPassiveAssignment(status)).toBe(true)
    for (const status of ['running', 'ready', 'deferred', 'awaiting-you', 'human-review'] as const) {
      expect(isPassiveAssignment(status)).toBe(false)
    }
    expect(isPassiveAssignment(undefined)).toBe(false)
  })
})
