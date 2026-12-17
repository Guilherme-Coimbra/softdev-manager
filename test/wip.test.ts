import { afterEach, describe, expect, it } from 'vitest'
import { GhGitHub } from '../src/core/github'
import { Journal, type IssueRef } from '../src/core/journal'
import { WipChecker } from '../src/core/wip'
import { makeOrchestrator, makeWorld, waitUntil, type TestOrchestrator, type World } from './helpers'

const ref: IssueRef = { owner: 'o', repo: 'r', number: 42 }
const other: IssueRef = { owner: 'o', repo: 'r', number: 43 }

const WIP = { org: 'acme-org', project: 1, statusField: 'Status', limitsVariable: 'WIP_LIMITS' }

let world: World
let harness: TestOrchestrator

afterEach(async () => {
  if (harness) await harness.orchestrator.stop()
  world?.cleanup()
  harness = undefined as unknown as TestOrchestrator
})

function stageOf(w: World, name: string) {
  const stage = w.pipeline().stages.find((candidate) => candidate.name === name)
  if (!stage) throw new Error(`no stage ${name}`)
  return stage
}

function apiCalls(w: World): string[][] {
  return w.calls().filter((argv) => argv[0] === 'api')
}

function limitsCalls(w: World): string[][] {
  return apiCalls(w).filter((argv) => typeof argv[1] === 'string' && argv[1].startsWith('orgs/'))
}

/** Dependency checks are not WIP pre-checks; these cases assert no WIP call. */
function nonDependencyApiCalls(w: World): string[][] {
  return apiCalls(w).filter((argv) => !argv.some((arg) => String(arg).includes('blockedBy')))
}

describe('S7.1-S7.5 the WIP pre-check', () => {
  it('S7.1 caches the limits for five minutes', async () => {
    world = makeWorld({ wip: true, variables: { WIP_LIMITS: '{"In progress":2}' } })
    let now = new Date('2026-11-11T10:00:00.000Z')
    const checker = new WipChecker(new GhGitHub(world.ghPath), () => now)
    const request = { wip: WIP, stage: stageOf(world, 'Test'), issue: ref, liveRuns: [] }
    expect((await checker.check(request)).allowed).toBe(true)
    await checker.check(request)
    expect(limitsCalls(world)).toHaveLength(1)
    now = new Date(now.getTime() + 5 * 60_000)
    await checker.check(request)
    expect(limitsCalls(world)).toHaveLength(2)
  })

  it('S7.2 an issue already in the column passes whatever the count', async () => {
    world = makeWorld({
      wip: true,
      variables: { WIP_LIMITS: '{"In progress":1}' },
      board: [
        { repo: 'o/r', number: 42, state: 'OPEN', column: 'In progress' },
        { repo: 'o/r', number: 43, state: 'OPEN', column: 'In progress' },
      ],
    })
    const checker = new WipChecker(new GhGitHub(world.ghPath))
    const result = await checker.check({ wip: WIP, stage: stageOf(world, 'Test'), issue: ref, liveRuns: [] })
    expect(result).toEqual({ allowed: true })
  })

  it('S7.3 passes below the limit, fails at it, ignores closed issues and columns without a limit', async () => {
    world = makeWorld({
      wip: true,
      variables: { WIP_LIMITS: '{"In progress":2}' },
      board: [{ repo: 'o/r', number: 99, state: 'OPEN', column: 'In progress' }],
    })
    const checker = new WipChecker(new GhGitHub(world.ghPath))
    const request = { wip: WIP, stage: stageOf(world, 'Test'), issue: ref, liveRuns: [] }
    expect((await checker.check(request)).allowed).toBe(true)

    world.writeState((state) => {
      state.board.push({ repo: 'o/r', number: 100, state: 'OPEN', column: 'In progress' })
    })
    const full = await checker.check(request)
    expect(full.allowed).toBe(false)
    expect(full.reason).toBe('In progress is at its limit (2/2)')

    world.writeState((state) => {
      state.board[1].state = 'CLOSED'
    })
    expect((await checker.check(request)).allowed).toBe(true)

    world.writeState((state) => {
      state.variables.WIP_LIMITS = '{"Other":0}'
    })
    const checker2 = new WipChecker(new GhGitHub(world.ghPath))
    expect((await checker2.check(request)).allowed).toBe(true)
  })

  it('S7.4 counts live runs heading for the column that are not there yet', async () => {
    world = makeWorld({
      wip: true,
      variables: { WIP_LIMITS: '{"In progress":2}' },
      board: [{ repo: 'o/r', number: 99, state: 'OPEN', column: 'In progress' }],
    })
    const checker = new WipChecker(new GhGitHub(world.ghPath))
    const result = await checker.check({
      wip: WIP,
      stage: stageOf(world, 'Test'),
      issue: ref,
      liveRuns: [{ issue: other, entersColumn: 'In progress' }],
    })
    expect(result.allowed).toBe(false)
    expect(result.reason).toBe('In progress is at its limit (2/2)')
  })

  it('S7.5 unreadable limits or board passes with a warning', async () => {
    world = makeWorld({ wip: true })
    const checker = new WipChecker(new GhGitHub(world.ghPath))
    const request = { wip: WIP, stage: stageOf(world, 'Test'), issue: ref, liveRuns: [] }
    const noLimits = await checker.check(request)
    expect(noLimits.allowed).toBe(true)
    expect(noLimits.warning).toContain('WIP limits unreadable')

    world.writeState((state) => {
      state.variables.WIP_LIMITS = '{"In progress":2}'
    })
    world.setFailNext(1, 'api graphql')
    const noBoard = await new WipChecker(new GhGitHub(world.ghPath)).check(request)
    expect(noBoard.allowed).toBe(true)
    expect(noBoard.warning).toContain('WIP board unreadable')
  })
})

describe('S7.6 no pre-check without a column or without wip', () => {
  it('S7.6 a stage without entersColumn makes no gh call', async () => {
    world = makeWorld({ wip: true, variables: { WIP_LIMITS: '{"In progress":2}' }, issueLabels: ['agent:ready-to-test-review'] })
    world.setScenario({ stepsByStage: { 'Test review': [] } })
    const checker = new WipChecker(new GhGitHub(world.ghPath))
    harness = makeOrchestrator(world, { preCheck: (request) => checker.check(request) })
    await harness.orchestrator.track(ref)
    await harness.orchestrator.start()
    await waitUntil(() => harness.orchestrator.getStatus(ref)?.status === 'deferred')
    expect(nonDependencyApiCalls(world)).toEqual([])
  })

  it('S7.6 a pipeline without wip makes no gh call', async () => {
    world = makeWorld()
    world.setScenario({ stepsByStage: { Test: [] } })
    const checker = new WipChecker(new GhGitHub(world.ghPath))
    harness = makeOrchestrator(world, { preCheck: (request) => checker.check(request) })
    await harness.orchestrator.track(ref)
    await harness.orchestrator.start()
    await waitUntil(() => harness.orchestrator.getStatus(ref)?.status === 'deferred')
    expect(nonDependencyApiCalls(world)).toEqual([])
  })
})

describe('S7.7 two issues, one free slot', () => {
  it('S7.7 starts one session, defers the other with the reason, and starts it when a slot frees', async () => {
    world = makeWorld({
      wip: true,
      variables: { WIP_LIMITS: '{"In progress":2}' },
      board: [{ repo: 'o/r', number: 99, state: 'OPEN', column: 'In progress' }],
      issues: { 43: { labels: ['agent:ready-to-test'] } },
    })
    world.setScenario({ hang: true, stepsByStage: { Test: [{ removeLabel: 'agent:ready-to-test' }] } })
    const checker = new WipChecker(new GhGitHub(world.ghPath))
    harness = makeOrchestrator(world, { preCheck: (request) => checker.check(request) })
    const journal = new Journal(world.journalRoot)
    await harness.orchestrator.track(ref)
    await harness.orchestrator.track(other)
    await harness.orchestrator.start()

    await waitUntil(async () => (await journal.listRuns(ref)).runs.length === 1)
    await waitUntil(() => harness.orchestrator.getStatus(other)?.status === 'deferred')
    expect(harness.orchestrator.getStatus(other)?.reason).toBe('In progress is at its limit (2/2)')
    expect((await journal.listRuns(other)).runs).toHaveLength(0)
    expect(world.records()).toHaveLength(1)

    world.writeState((state) => {
      state.board = []
    })
    await waitUntil(async () => (await journal.listRuns(other)).runs.length === 1)
    await waitUntil(() => world.records().length === 2)

    for (const run of [...(await journal.listRuns(ref)).runs, ...(await journal.listRuns(other)).runs]) {
      if (run.pid !== undefined) {
        try {
          process.kill(run.pid, 'SIGTERM')
        } catch {
          // already gone
        }
      }
    }
    await waitUntil(async () =>
      [...(await journal.listRuns(ref)).runs, ...(await journal.listRuns(other)).runs].every(
        (run) => run.endedAt !== undefined,
      ),
    )
  })
})

describe('S7.8 retrying a declined stage', () => {
  it('S7.8 a declined stage with entersColumn is retried when the pre-check passes', async () => {
    world = makeWorld({
      wip: true,
      variables: { WIP_LIMITS: '{"In progress":5}' },
      board: [],
    })
    world.setScenario({ stepsByStage: { Test: [] } })
    const checker = new WipChecker(new GhGitHub(world.ghPath))
    harness = makeOrchestrator(world, { preCheck: (request) => checker.check(request) })
    const journal = new Journal(world.journalRoot)
    await harness.orchestrator.track(ref)
    await harness.orchestrator.start()
    await waitUntil(async () => (await journal.listRuns(ref)).runs.length >= 2)
    expect((await journal.listRuns(ref)).runs.map((run) => run.outcome)).toContain('declined')
  })

  it('S7.8 a declined stage without entersColumn is not retried', async () => {
    world = makeWorld({ wip: true, variables: { WIP_LIMITS: '{"In progress":5}' }, issueLabels: ['agent:ready-to-test-review'] })
    world.setScenario({ stepsByStage: { 'Test review': [] } })
    const checker = new WipChecker(new GhGitHub(world.ghPath))
    harness = makeOrchestrator(world, { preCheck: (request) => checker.check(request) })
    const journal = new Journal(world.journalRoot)
    await harness.orchestrator.track(ref)
    await harness.orchestrator.start()
    await waitUntil(() => harness.orchestrator.getStatus(ref)?.status === 'deferred')
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect((await journal.listRuns(ref)).runs).toHaveLength(1)
  })
})

describe('S7.10 explicit starts respect WIP', () => {
  it('refuses Resume when the stage enters a full column', async () => {
    world = makeWorld({
      wip: true,
      variables: { WIP_LIMITS: '{"In progress":1}' },
      board: [{ repo: 'o/r', number: 99, state: 'OPEN', column: 'In progress' }],
    })
    const checker = new WipChecker(new GhGitHub(world.ghPath))
    harness = makeOrchestrator(world, { preCheck: (request) => checker.check(request) })
    const journal = new Journal(world.journalRoot)
    await journal.createRun(ref, {
      kind: 'headless',
      stage: 'Test',
      label: 'agent:ready-to-test',
      sessionId: 'wip-resume',
      cwd: world.repoPath,
      name: 'r#42 Test',
      startedAt: '2026-11-18T09:00:00.000Z',
      endedAt: '2026-11-18T09:01:00.000Z',
      outcome: 'stopped',
    })
    await expect(harness.orchestrator.resumeRun(ref)).rejects.toThrow(
      'In progress is at its limit (1/1); wait for a free In progress column',
    )
    expect((await journal.listRuns(ref)).runs).toHaveLength(1)
  })

  it('warns and still resumes when WIP cannot be read', async () => {
    world = makeWorld({ wip: true })
    const checker = new WipChecker(new GhGitHub(world.ghPath))
    harness = makeOrchestrator(world, { preCheck: (request) => checker.check(request) })
    const journal = new Journal(world.journalRoot)
    await journal.createRun(ref, {
      kind: 'headless',
      stage: 'Test',
      label: 'agent:ready-to-test',
      sessionId: 'wip-unreadable',
      cwd: world.repoPath,
      name: 'r#42 Test',
      startedAt: '2026-11-18T09:00:00.000Z',
      endedAt: '2026-11-18T09:01:00.000Z',
      outcome: 'stopped',
    })
    await harness.orchestrator.resumeRun(ref)
    await waitUntil(async () => (await journal.listRuns(ref)).runs.length === 2)
    expect(
      harness.events.some(
        (event) => event.type === 'warning' && (event.message ?? '').includes('WIP limits unreadable'),
      ),
    ).toBe(true)
  })

  it('refuses Open Prepare when Ready is full', async () => {
    world = makeWorld({
      wip: true,
      variables: { WIP_LIMITS: '{"Ready":1}' },
      board: [{ repo: 'o/r', number: 99, state: 'OPEN', column: 'Ready' }],
    })
    const checker = new WipChecker(new GhGitHub(world.ghPath))
    harness = makeOrchestrator(world, { preCheck: (request) => checker.check(request) })
    await expect(harness.orchestrator.openDetachedInteractive(ref, 'Prepare')).rejects.toThrow(
      'Ready is at its limit (1/1); wait for a free Ready column',
    )
    expect((await harness.journal.listRuns(ref)).runs).toHaveLength(0)
  })
})

describe('S7.9 two issues in different stages', () => {
  it('S7.9 both run at the same time with their own journal folders and reach the done label', async () => {
    world = makeWorld({
      wip: true,
      variables: { WIP_LIMITS: '{"In progress":5}' },
      board: [],
      issues: { 43: { labels: ['agent:ready-to-implement'] } },
    })
    world.setScenario({
      stepsByStage: {
        Test: [
          { removeLabel: 'agent:ready-to-test' },
          { sleep: 300 },
          { comment: '## Test: done' },
          { addLabel: 'ready-for-human-review' },
        ],
        Implement: [
          { removeLabel: 'agent:ready-to-implement' },
          { sleep: 300 },
          { comment: '## Implement: done' },
          { addLabel: 'ready-for-human-review' },
        ],
      },
    })
    const checker = new WipChecker(new GhGitHub(world.ghPath))
    harness = makeOrchestrator(world, { preCheck: (request) => checker.check(request) })
    const journal = new Journal(world.journalRoot)
    await harness.orchestrator.track(ref)
    await harness.orchestrator.track(other)
    await harness.orchestrator.start()

    await waitUntil(async () => {
      const [a, b] = [await journal.listRuns(ref), await journal.listRuns(other)]
      return a.runs.length === 1 && b.runs.length === 1
    })
    await waitUntil(() =>
      world
        .readState()
        .issues['42'].labels.includes('ready-for-human-review') &&
      world.readState().issues['43'].labels.includes('ready-for-human-review'),
    )
    await waitUntil(async () => {
      const [a, b] = [await journal.listRuns(ref), await journal.listRuns(other)]
      return a.runs[0].outcome === 'handed-off' && b.runs[0].outcome === 'handed-off'
    })

    const [first, second] = [(await journal.listRuns(ref)).runs[0], (await journal.listRuns(other)).runs[0]]
    const overlaps =
      Date.parse(second.startedAt) <= Date.parse(first.endedAt as string) &&
      Date.parse(first.startedAt) <= Date.parse(second.endedAt as string)
    expect(overlaps).toBe(true)

    expect((await journal.readIssue('o', 'r', 42))?.tracked).toBe(true)
    expect((await journal.readIssue('o', 'r', 43))?.tracked).toBe(true)
    expect((await journal.listRuns(ref)).runs[0].stage).toBe('Test')
    expect((await journal.listRuns(other)).runs[0].stage).toBe('Implement')
  })
})
