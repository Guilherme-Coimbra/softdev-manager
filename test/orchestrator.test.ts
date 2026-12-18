import { writeHandover } from '../src/core/looks'
import { spawn, type ChildProcess } from 'node:child_process'
import type { SlackApi } from '../src/core/slackCatchUp'
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Journal, type IssueRef } from '../src/core/journal'
import { readOwnerView } from '../src/core/ownerView'
import { writeBudget } from '../src/core/budget'
import { appendAudit, readAudit } from '../src/core/audit'
import { readNextWork, writeNextWork } from '../src/core/nextWork'
import { readNotifications } from '../src/core/notifications'
import { loadPipeline } from '../src/core/config'
import { mayHandOver, personComment, repairComment } from '../src/core/orchestrator'
import { handleRequest } from '../src/core/requests'
import { findSessionPid } from '../src/core/runner'
import { saveProject, saveTeam, saveTeamSettings } from '../src/core/factory'
import { closeInstance, listInstances, openInstance } from '../src/core/instances'
import { saveWorkerPipelines } from '../src/core/pipelines'
import { writeSlackBotToken, writeSlackToken } from '../src/core/slackConfig'
import { mutateWorkerState, readWorkerState, writeWorkerState } from '../src/core/worker'
import { acquireClaim } from '../src/core/claims'
import { encodeProjectDir, sessionLastActivity } from '../src/core/sessionUsage'
import { makeOrchestrator, makeWorld, TEST_MCP_SERVER, waitUntil, type TestOrchestrator, type World } from './helpers'

const ref: IssueRef = { owner: 'o', repo: 'r', number: 42 }

const happySteps = {
  Test: [
    { removeLabel: 'agent:ready-to-test' },
    { comment: '## Test: done' },
    { addLabel: 'agent:ready-to-test-review' },
  ],
  'Test review': [
    { removeLabel: 'agent:ready-to-test-review' },
    { comment: '## Test review: passed' },
    { addLabel: 'agent:ready-to-implement' },
  ],
  Implement: [
    { removeLabel: 'agent:ready-to-implement' },
    { comment: '## Implement: done' },
    { addLabel: 'agent:ready-to-implement-review' },
  ],
  'Implementation review': [
    { removeLabel: 'agent:ready-to-implement-review' },
    { comment: '## Implementation review: passed' },
    { addLabel: 'agent:ready-to-final-review' },
  ],
  'Final review': [
    { removeLabel: 'agent:ready-to-final-review' },
    { comment: '## Final review: passed' },
    { addLabel: 'ready-for-human-review' },
  ],
}

let world: World
let harness: TestOrchestrator

afterEach(async () => {
  if (harness) await harness.orchestrator.stop()
  world?.cleanup()
  harness = undefined as unknown as TestOrchestrator
})

function start(options: {
  scenario?: Parameters<World['setScenario']>[0]
  issueLabels?: string[]
  world?: World
  dependencies?: NonNullable<Parameters<typeof makeOrchestrator>[1]>['dependencies']
} = {}): TestOrchestrator {
  world = options.world ?? makeWorld({ issueLabels: options.issueLabels })
  if (options.scenario) world.setScenario(options.scenario)
  harness = makeOrchestrator(world, { dependencies: options.dependencies })
  return harness
}

async function startSession(
  options: {
    scenario?: Parameters<World['setScenario']>[0]
    issueLabels?: string[]
    world?: World
    dependencies?: NonNullable<Parameters<typeof makeOrchestrator>[1]>['dependencies']
  } = {},
): Promise<TestOrchestrator> {
  const t = start(options)
  await t.orchestrator.track(ref)
  await t.orchestrator.start()
  return t
}

async function waitForStatus(status: string, stage?: string): Promise<void> {
  await waitUntil(() => {
    const current = harness.orchestrator.getStatus(ref)
    return current?.status === status && (stage === undefined || current.stage === stage)
  })
}

async function runs(): Promise<Awaited<ReturnType<TestOrchestrator['journal']['listRuns']>>['runs']> {
  return (await harness.journal.listRuns(ref)).runs
}

async function waitForRunCount(count: number): Promise<void> {
  await waitUntil(async () => (await runs()).length >= count)
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

describe('S6.1 happy path', () => {
  it('S6.1 runs the whole pipeline to the done label without writing to GitHub', async () => {
    const t = await startSession({ scenario: { stepsByStage: happySteps } })
    await waitForStatus('human-review')
    await waitUntil(async () => {
      const current = await runs()
      return current.length === 5 && current.every((run) => run.outcome !== undefined)
    })

    const history = await runs()
    // These runs start within milliseconds of each other; the pipeline order is
    // proven by the handoff labels and outcomes, not by journal timestamp ties.
    expect(history.map((run) => run.stage).sort()).toEqual(
      ['Test', 'Test review', 'Implement', 'Implementation review', 'Final review'].sort(),
    )
    expect(history.map((run) => run.outcome)).toEqual([
      'handed-off',
      'handed-off',
      'handed-off',
      'handed-off',
      'handed-off',
    ])
    expect(world.writeCalls()).toEqual([])
    await waitUntil(async () => (await t.journal.readIssue('o', 'r', 42))?.labels?.includes('ready-for-human-review') === true)
    const cached = await t.journal.readIssue('o', 'r', 42)
    expect(cached?.state).toBe('OPEN')
    expect(cached?.labels).toContain('ready-for-human-review')
    // Human review stays tracked so a label change can resume work later.
    expect(cached?.tracked).toBe(true)
  })
})

describe('S6.26 notifications', () => {
  it('S6.26 records a human-review notification when the issue reaches the done label', async () => {
    await startSession({ scenario: { stepsByStage: happySteps } })
    await waitForStatus('human-review')
    await waitUntil(async () =>
      (await readNotifications(world.journalRoot)).items.some(
        (item) => item.kind === 'human-review' && item.issue === 'o/r#42',
      ),
    )
    const item = (await readNotifications(world.journalRoot)).items.find(
      (candidate) => candidate.kind === 'human-review',
    )
    expect(item).toMatchObject({
      issue: 'o/r#42',
      title: 'Add a settings page',
      read: false,
      url: 'https://github.com/o/r/issues/42',
    })
    expect(item?.message).toContain('human-review')
  })
})

describe('S6.21 per-issue stage settings', () => {
  it('reports every stage with its profile, model and effort without leaking profile env', async () => {
    const t = start()
    await t.orchestrator.setOverrides(ref, {
      Implement: { profile: 'deepseek', model: 'deepseek-pro', effort: 'high' },
    })
    const info = await t.orchestrator.settingsInfo(ref)
    expect(info.stages.find((stage) => stage.stage === 'Implement')).toMatchObject({
      profile: 'deepseek',
      model: 'deepseek-pro',
      effort: 'high',
      overridden: true,
    })
    expect(info.profiles.deepseek).toEqual({
      model: undefined,
      effort: 'medium',
      models: [],
    })
    expect(JSON.stringify(info)).not.toContain('ANTHROPIC')
  })
})

describe('S6.20 per-issue pause', () => {
  it('lets the current run finish and starts no further stage until continue', async () => {
    const t = await startSession({
      scenario: {
        stepsByStage: {
          Test: [
            { removeLabel: 'agent:ready-to-test' },
            { sleep: 200 },
            { comment: '## Test: done' },
            { addLabel: 'agent:ready-to-test-review' },
          ],
          'Test review': [
            { removeLabel: 'agent:ready-to-test-review' },
            { comment: '## Test review: passed' },
            { addLabel: 'agent:ready-to-implement' },
          ],
        },
      },
    })
    await waitForRunCount(1)
    await t.orchestrator.pauseIssue(ref)
    const during = await readOwnerView(world.journalRoot)
    expect(during?.issues.find((issue) => issue.issue === 'o/r#42')?.paused).toBe(true)
    await waitForStatus('paused', 'Test review')
    expect(await runs()).toHaveLength(1)

    await t.orchestrator.resumeOrContinue(ref)
    await waitForRunCount(2)
    expect((await runs()).map((run) => run.stage).sort()).toEqual(['Test', 'Test review'].sort())
  })
})

describe('S6.2 review bounce', () => {
  it('S6.2 a failed review sends the issue back to Test and the second attempt is visible', async () => {
    const t = await startSession({
      scenario: {
        stepsByStage: {
          Test: [
            { removeLabel: 'agent:ready-to-test' },
            { comment: '## Test: done' },
            { addLabel: 'agent:ready-to-test-review' },
          ],
          'Test review': [
            { removeLabel: 'agent:ready-to-test-review' },
            { comment: '## Test review: failed' },
            { addLabel: 'agent:ready-to-test' },
          ],
        },
      },
    })
    await waitUntil(() => {
      const current = t.orchestrator.getStatus(ref)
      return current?.status === 'running' && current.stage === 'Test' && current.attempt === 2
    })
    const history = await runs()
    const tests = history.filter((run) => run.stage === 'Test').sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt))
    const review = history.find((run) => run.stage === 'Test review')
    expect(tests).toHaveLength(2)
    expect(review).toBeDefined()
    if (!review) throw new Error('Test review run missing')
    expect(Date.parse(tests[1].startedAt)).toBeGreaterThanOrEqual(Date.parse(review.startedAt))
  })
})

describe('S6.3 a session asking for a person', () => {
  it('S6.3 needs-human is blocked and the tool writes nothing', async () => {
    await startSession({
      scenario: {
        stepsByStage: {
          Test: [
            { removeLabel: 'agent:ready-to-test' },
            { comment: '## Test: needs human action' },
            { addLabel: 'agent:ready-to-test' },
            { addLabel: 'needs-human-action' },
          ],
        },
      },
    })
    await waitForStatus('blocked')
    expect(world.writeCalls()).toEqual([])
    expect(await runs()).toHaveLength(1)
    await sleep(40)
    expect(await runs()).toHaveLength(1)

    // a label coming off does not continue it: only a message in Slack does
    world.setLabels(['agent:ready-to-test'])
    await sleep(600)
    expect(await runs()).toHaveLength(1)
    await waitForStatus('blocked')
  })
})

describe('an interactive stage session after the stage moved on', () => {
  const children: ChildProcess[] = []
  afterEach(() => {
    for (const child of children.splice(0)) child.kill('SIGKILL')
  })

  /** A live interactive Test session whose issue already carries the next stage's label. */
  async function movedOnSession(lastActivityAgoMs: number) {
    let now = new Date()
    // the issue carries the Test review label: Test is done, the session is still at its prompt
    world = makeWorld({ issueLabels: ['agent:ready-to-test-review'] })
    harness = makeOrchestrator(world, { clock: () => now })
    const sessionId = 'moved-on-session'
    const transcript = join(process.env.CLAUDE_CONFIG_DIR as string, 'projects', encodeProjectDir(world.repoPath), `${sessionId}.jsonl`)
    mkdirSync(join(transcript, '..'), { recursive: true })
    writeFileSync(transcript, `${JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), message: { content: [{ type: 'text', text: 'Handed off.' }] } })}\n`)
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)', sessionId], { stdio: 'ignore' })
    children.push(child)
    await waitUntil(async () => (await findSessionPid(sessionId)) !== undefined)
    const ref = { owner: 'o', repo: 'r', number: 42 }
    await harness.orchestrator.track(ref)
    const run = await harness.journal.createRun(ref, {
      kind: 'interactive',
      stage: 'Test',
      label: 'agent:ready-to-test',
      sessionId,
      pid: child.pid,
      profile: 'claude',
      cwd: world.repoPath,
      name: 'Test o/r#42',
      startedAt: new Date(Date.now() - 30 * 60_000).toISOString(),
    } as never)
    const stamp = new Date(Date.now() - lastActivityAgoMs)
    utimesSync(transcript, stamp, stamp)
    await harness.orchestrator.reconcile()
    await harness.orchestrator.pollAll()
    return { ref, run, advance: (ms: number) => void (now = new Date(now.getTime() + ms)) }
  }

  it('S6.51 closes the idle session so the next stage is not blocked by it', async () => {
    const { ref, run, advance } = await movedOnSession(60 * 60_000)
    expect(harness.orchestrator.getStatus(ref)?.status).toBe('running') // still held by the live session
    expect((await harness.journal.listRuns(ref)).runs.find((r) => r.runId === run.runId)?.outcome).toBeUndefined()
    advance(6 * 60_000)
    await harness.orchestrator.pollAll()
    const closed = (await harness.journal.listRuns(ref)).runs.find((r) => r.runId === run.runId)
    expect(closed?.outcome).toBe('handed-off')
    expect((await readAudit(world.journalRoot)).some((event) => event.type === 'run.interactive-closed')).toBe(true)
  })

  it('S6.53 ends a headless session that keeps running long after its handoff', async () => {
    let now = new Date()
    world = makeWorld({ issueLabels: ['agent:ready-to-test-review'] })
    harness = makeOrchestrator(world, { clock: () => now })
    const sessionId = 'lingering-headless'
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)', sessionId], { stdio: 'ignore' })
    children.push(child)
    await waitUntil(async () => (await findSessionPid(sessionId)) !== undefined)
    const ref = { owner: 'o', repo: 'r', number: 42 }
    await harness.orchestrator.track(ref)
    const run = await harness.journal.createRun(ref, {
      kind: 'headless',
      stage: 'Test',
      label: 'agent:ready-to-test',
      sessionId,
      pid: child.pid,
      profile: 'claude',
      cwd: world.repoPath,
      name: 'Test o/r#42',
      startedAt: new Date(Date.now() - 30 * 60_000).toISOString(),
    } as never)
    await harness.orchestrator.reconcile()
    await harness.orchestrator.pollAll()
    expect(child.exitCode).toBeNull()
    now = new Date(now.getTime() + 11 * 60_000)
    await harness.orchestrator.pollAll()
    await waitUntil(() => child.exitCode !== null || child.signalCode !== null)
    expect(child.signalCode).toBe('SIGTERM')
    const audit = await readAudit(world.journalRoot)
    expect(audit.some((event) => event.type === 'run.closed-after-handoff')).toBe(true)
    expect((await harness.journal.listRuns(ref)).runs.find((r) => r.runId === run.runId)?.stoppedByUser).toBeUndefined()
  })

  it('S6.52 leaves a session alone while it is still being used', async () => {
    const { ref, run, advance } = await movedOnSession(5_000)
    advance(60_000)
    await harness.orchestrator.pollAll()
    const same = (await harness.journal.listRuns(ref)).runs.find((r) => r.runId === run.runId)
    expect(same?.outcome).toBeUndefined()
    expect((await readAudit(world.journalRoot)).some((event) => event.type === 'run.interactive-closed')).toBe(false)
  })
})

describe('turning an issue on while it waits for a person', () => {
  it('S6.50 explains that a waiting label has to be resolved first instead of silently doing nothing', async () => {
    const { orchestrator } = start({ issueLabels: ['needs-human-action'] })
    const ref = { owner: 'o', repo: 'r', number: 42 }
    await expect(handleRequest(orchestrator, { id: 'r1', action: 'advance', ref, at: new Date().toISOString() } as never)).rejects.toThrow(
      /waiting for a person \(needs-human-action\).*remove that label/,
    )
  })
})

describe('S6.4/S6.5 repair', () => {
  it('S6.4 no handoff is repaired: comment, stage label, needs-human label', async () => {
    await startSession({
      scenario: {
        result: { permissionDenials: [{ tool_name: 'Bash', tool_use_id: 't1', tool_input: { command: 'rm -rf /tmp/x' } }] },
        stepsByStage: { Test: [{ removeLabel: 'agent:ready-to-test' }] },
      },
    })
    await waitForStatus('blocked')

    const writes = world.writeCalls()
    expect(writes).toEqual([
      ['issue', 'comment', '42', '-R', 'o/r', '--body-file', '-'],
      ['issue', 'edit', '42', '-R', 'o/r', '--add-label', 'agent:ready-to-test'],
      ['issue', 'edit', '42', '-R', 'o/r', '--add-label', 'needs-human-action'],
    ])
    const comments = world.readState().issues['42'].comments
    expect(comments).toHaveLength(1)
    const body = comments[0].body
    expect(body.startsWith('## Test: waiting')).toBe(true)
    expect(body).toContain('rm -rf /tmp/x')
    const sessionId = (await runs())[0].sessionId
    expect(body).toContain(sessionId)
    expect(world.readState().issues['42'].labels.sort()).toEqual(['agent:ready-to-test', 'needs-human-action'])
    expect((await runs())[0].outcome).toBe('no-handoff')
  })

  it('S6.5 a session that dies without a result line is interrupted, not repaired', async () => {
    await startSession({
      scenario: { result: null, exitCode: 1, stepsByStage: { Test: [{ removeLabel: 'agent:ready-to-test' }] } },
    })
    await waitForStatus('interrupted', 'Test')
    await sleep(40)
    expect(world.writeCalls()).toEqual([])
    expect((await runs())[0].outcome).toBe('interrupted')
    expect(await runs()).toHaveLength(1)
  })

  it('S6.6 a failed repair call retries at the next poll and comments once', async () => {
    await startSession({
      scenario: { stepsByStage: { Test: [{ removeLabel: 'agent:ready-to-test' }] } },
    })
    world.setFailNext(1, 'issue comment')
    await waitForStatus('blocked')

    expect(harness.events.some((event) => event.type === 'error')).toBe(true)
    // One rejected attempt followed by the three writes of §7.4.
    expect(world.writeCalls()).toHaveLength(4)
    expect(world.readState().issues['42'].comments).toHaveLength(1)
    expect(world.readState().issues['42'].labels.sort()).toEqual(['agent:ready-to-test', 'needs-human-action'])
  })
})

describe('S6.7 a declined run', () => {
  it('S6.7 a session that leaves its label untouched is deferred and not restarted', async () => {
    await startSession({ scenario: { stepsByStage: { Test: [] } } })
    await waitForStatus('deferred')
    expect((await runs())[0].outcome).toBe('declined')
    expect(world.writeCalls()).toEqual([])
    await sleep(40)
    expect(await runs()).toHaveLength(1)
  })
})

describe('S6.22 owner view for read-only consumers', () => {
  it('S6.22 publishes the effective WIP-deferred status and reason after a poll', async () => {
    world = makeWorld({ wip: true, issueLabels: ['agent:ready-to-test'] })
    world.setScenario({ stepsByStage: { Test: [] } })
    harness = makeOrchestrator(world, {
      preCheck: async () => ({ allowed: false, reason: 'In review is at its limit (4/4)' }),
    })
    await harness.orchestrator.track(ref)
    await harness.orchestrator.start()
    await waitForStatus('deferred')
    await waitUntil(async () => (await readOwnerView(world.journalRoot)) !== undefined)


    const view = await readOwnerView(world.journalRoot)
    expect(view?.pid).toBe(process.pid)
    expect(view?.issues).toEqual([
      expect.objectContaining({
        issue: 'o/r#42',
        tracked: true,
        status: 'deferred',
        color: 'yellow',
        stage: 'Test',
        reason: 'In review is at its limit (4/4)',
      }),
    ])
  })
})

describe('S6.23 human review and explicit untracking', () => {
  it('S6.23 a human-review issue resumes by itself when its label changes', async () => {
    const t = await startSession({ issueLabels: ['ready-for-human-review'] })
    await waitUntil(async () => (await t.journal.readIssue('o', 'r', 42))?.labels?.includes('ready-for-human-review') === true)
    expect((await t.journal.readIssue('o', 'r', 42))?.tracked).toBe(true)

    world.setLabels(['agent:ready-to-test'])
    world.setScenario({ stepsByStage: { Test: DONE_TEST } })
    await waitUntil(async () => (await runs()).length === 1)
    expect((await runs())[0].stage).toBe('Test')
  })

  it('S6.23 continue re-tracks an explicitly untracked issue whose label changed', async () => {
    const t = await startSession({ issueLabels: ['ready-for-human-review'] })
    await waitUntil(async () => (await t.journal.readIssue('o', 'r', 42))?.tracked === true)
    await t.orchestrator.untrack(ref)

    world.setLabels(['agent:ready-to-test'])
    world.setScenario({ stepsByStage: { Test: DONE_TEST } })
    await t.orchestrator.continue(ref)

    await waitUntil(async () => (await runs()).length === 1)
    expect((await runs())[0].stage).toBe('Test')
    expect((await t.journal.readIssue('o', 'r', 42))?.tracked).toBe(true)
  })
})

describe('S6.25 archive refresh', () => {
  it('full-polls untracked issues so a close reaches the archive', async () => {
    world = makeWorld({ issueLabels: ['ready-for-human-review'] })
    harness = makeOrchestrator(world, { archivePollMs: 20 })
    await harness.orchestrator.track(ref)
    await harness.orchestrator.start()
    await waitUntil(async () => (await harness.journal.readIssue('o', 'r', 42))?.labels?.includes('ready-for-human-review') === true)
    await harness.orchestrator.untrack(ref)

    world.writeState((state) => {
      state.issues['42'].state = 'CLOSED'
      state.issues['42'].labels = []
    })
    await waitUntil(async () => (await harness.journal.readIssue('o', 'r', 42))?.state === 'CLOSED')
  })
})

describe('S6.8 no SoftDevry run cap', () => {
  it('S6.8 lets a stage run again after a waiting handoff instead of pausing at three runs', async () => {
    const t = await startSession({ scenario: { stepsByStage: { Test: [{ removeLabel: 'agent:ready-to-test' }] } } })

    for (let i = 1; i <= 3; i++) {
      await waitUntil(async () => {
        const history = await runs()
        return history.length === i && history[i - 1].endedAt !== undefined
      })
      await waitForStatus('blocked')
      world.setLabels(['agent:ready-to-test'])
      await sleep(20)
    }

    await waitUntil(async () => (await runs()).length === 4)
    expect((await runs())[3].stage).toBe('Test')
    expect(t.orchestrator.getStatus(ref)?.status).not.toBe('paused')
    // The old setting is still accepted for compatibility but is not enforced.
    expect(t.config.maxRunsPerStage).toBe(3)
  })
})

describe('S6.27 waiting handoff resume', () => {
  it('does not resume a waiting headless session when the label comes off or the stage label returns (a Slack message does)', async () => {
    await startSession({
      scenario: {
        stepsByStage: {
          Test: [
            { removeLabel: 'agent:ready-to-test' },
            { addLabel: 'needs-human-action' },
          ],
        },
      },
    })
    await waitUntil(async () => {
      const history = await runs()
      return history.length === 1 && history[0].endedAt !== undefined && history[0].outcome === 'needs-human'
    })
    await waitForStatus('blocked')
    expect((await runs())[0].sessionId).toBeTruthy()

    world.setLabels(['agent:ready-to-test'])
    await sleep(800)
    expect(await runs()).toHaveLength(1)
    expect(world.records().some((record) => record.argv.includes('--resume'))).toBe(false)
  })
})

describe('S6.27e a stage a worker holds starts with its brief', () => {
  it('names the holder even when the issue was not tracked as autonomous', async () => {
    const t = start()
    const workers = join(dirname(world.configPath), 'workers')
    mkdirSync(workers, { recursive: true })
    writeFileSync(join(workers, 'acme-2.json'), JSON.stringify({ version: 1, project: 'Acme', projectId: 'acme', role: 'issues', repos: ['r'], profile: 'claude', model: 'sonnet', pollSeconds: 30, maxActive: 1, maxWorking: 1, persona: { name: 'Ben', handle: 'ben' } }))
    // Its own pipeline replaces the stage's prompt (the case that lost the brief).
    mkdirSync(join(workers, 'acme-2'), { recursive: true })
    writeFileSync(join(workers, 'acme-2', 'pipelines.json'), JSON.stringify({ version: 1, pipelines: [{ id: 'p', name: 'P', enabled: true, maxInstances: 1, nodes: [{ id: 'e', type: 'event', kind: 'start', source: 'github.issue', filter: {} }, { id: 's', type: 'step', kind: 'test', name: 'Test', prompt: 'Own step {repo}#{number}', resume: false }], edges: [{ from: 'e', to: 's' }] }] }))
    await writeWorkerState(world.journalRoot, { name: 'acme-2', project: 'Acme', projectId: 'acme', role: 'issues', status: 'running', pid: process.pid, active: [ref], parked: [], blocked: {}, updatedAt: new Date().toISOString() })
    await t.orchestrator.track(ref)
    await t.orchestrator.start()
    await waitUntil(() => world.records().length > 0)
    const line = world.records()[0].argv.join(' ')
    expect(line).toContain('Own step r#42')
    expect(line).toContain('Name: Ben')
    expect(line).toContain('Role: Contributor')
  })
})

describe('S6.27b a worker\'s waiting issue woken by a comment', () => {
  it('resumes the waiting session once with a comment written after it stopped, not with its own waiting comment', async () => {
    const t = start({
      scenario: {
        stepsByStage: { Test: [{ comment: '## Test: waiting' }, { removeLabel: 'agent:ready-to-test' }, { addLabel: 'agent:ready-to-test' }, { addLabel: 'needs-human-action' }] },
      },
    })
    await t.orchestrator.trackAutonomous(ref)
    await t.orchestrator.start()
    await waitUntil(async () => {
      const history = await runs()
      return history.length === 1 && history[0].outcome === 'needs-human'
    })
    await waitForStatus('blocked')
    await sleep(300)
    expect(world.records().some((record) => record.argv.includes('--resume'))).toBe(false)
    world.addComment('Decision: use PostgreSQL.', new Date(Date.now() + 1000).toISOString())
    await t.orchestrator.refresh()
    await waitUntil(() => world.records().some((record) => record.argv.includes('--resume')))
    const resumed = world.records().find((record) => record.argv.includes('--resume'))!.argv.join(' ')
    expect(resumed).toContain('Decision: use PostgreSQL.')
    const count = world.records().length
    await t.orchestrator.refresh()
    await sleep(500)
    expect(world.records().filter((record) => record.argv.includes('--resume')).length).toBe(1)
    expect(world.records().length).toBeGreaterThanOrEqual(count)
  })
})

describe('a waiting session whose provider is out is not resumed there', () => {
  const WAIT = [{ comment: '## Test: waiting' }, { removeLabel: 'agent:ready-to-test' }, { addLabel: 'agent:ready-to-test' }, { addLabel: 'needs-human-action' }]
  const HOUR = 3_600_000

  /** A Test stage on claude, falling back to deepseek and back, that stopped to wait; then `out` is remembered as out. */
  async function waitingStage(out: (now: number) => Record<string, { retryAt: number; kind?: 'auth' }>) {
    let offset = 0
    world = makeWorld({
      configPatch: (config) => {
        config.fallbacks = [
          { from: { profile: 'claude' }, to: { profile: 'deepseek', model: 'deepseek-pro' } },
          { from: { profile: 'deepseek' }, to: { profile: 'claude', model: 'sonnet' } },
        ]
      },
    })
    world.setScenario({ stepsByStage: { Test: WAIT } })
    const t = makeOrchestrator(world, { clock: () => new Date(Date.now() + offset) })
    harness = t
    await t.orchestrator.trackAutonomous(ref)
    await t.orchestrator.start()
    await waitUntil(async () => (await runs()).some((run) => run.outcome === 'needs-human'))
    await waitForStatus('blocked')
    const quota = (t.orchestrator as unknown as { providerQuota: Map<string, object> }).providerQuota
    for (const [key, outage] of Object.entries(out(Date.now()))) quota.set(key, outage)
    return { t, advance: (ms: number) => { offset += ms } }
  }

  it('an answer starts the stage fresh on the first link that is not out, with the answer and the read-the-state note', async () => {
    const { t } = await waitingStage((now) => ({ '["claude",null]': { retryAt: now + 57 * HOUR, kind: 'auth' } }))
    const before = world.records().length
    world.addComment('Decision: use PostgreSQL.', new Date(Date.now() + 1000).toISOString())
    await t.orchestrator.refresh()
    await waitUntil(() => world.records().length > before)
    const started = world.records()[world.records().length - 1].argv
    expect(started).not.toContain('--resume')
    const prompt = started.join(' ')
    expect(prompt).toContain('Decision: use PostgreSQL.')
    expect(prompt).toContain('stopped before it finished')
    expect(prompt).toContain('Waiting rules')
    await waitUntil(async () => (await runs()).length === 2)
    expect((await runs())[1]).toMatchObject({ profile: 'deepseek', model: 'deepseek-pro' })
    expect((await runs())[1].resumeOf).toBeUndefined()
  })

  it('with every link out, the answer waits with the stage (one notice) and wakes it after the earliest reset', async () => {
    const { t, advance } = await waitingStage((now) => ({
      '["claude",null]': { retryAt: now + HOUR, kind: 'auth' },
      '["deepseek","deepseek-pro"]': { retryAt: now + 57 * HOUR },
    }))
    const before = world.records().length
    world.addComment('Decision: use PostgreSQL.', new Date(Date.now() + 1000).toISOString())
    for (let i = 0; i < 3; i += 1) await t.orchestrator.refresh()
    await sleep(300)
    expect(world.records()).toHaveLength(before)
    const notices = (await readNotifications(world.journalRoot)).items.filter((item) => item.title?.includes('every model'))
    expect(notices).toHaveLength(1)
    advance(HOUR + 60_000) // past claude's reset
    await t.orchestrator.refresh()
    await waitUntil(() => world.records().length > before)
    expect(world.records()[world.records().length - 1].argv.join(' ')).toContain('Decision: use PostgreSQL.')
  })

  it('Resume run from the console starts afresh on the fallback when the run\'s provider is out', async () => {
    world = makeWorld({ configPatch: (config) => { config.fallbacks = [{ from: { profile: 'claude' }, to: { profile: 'deepseek', model: 'deepseek-pro' } }]; config.autoResume = false } })
    world.setScenario({ result: null, exitCode: 1 })
    const t = makeOrchestrator(world)
    harness = t
    await t.orchestrator.track(ref)
    await t.orchestrator.start()
    await waitUntil(async () => (await runs()).length === 1 && (await runs())[0].endedAt !== undefined)
    await t.orchestrator.pollIssue(ref)
    ;(t.orchestrator as unknown as { providerQuota: Map<string, object> }).providerQuota.set('["claude",null]', { retryAt: Date.now() + 57 * HOUR, kind: 'auth' })
    world.setScenario({ stepsByStage: { Test: [] } })
    await t.orchestrator.resumeRun(ref)
    await waitUntil(() => world.records().length === 2)
    expect(world.records()[1].argv).not.toContain('--resume')
    expect(world.records()[1].argv.join(' ')).toContain('stopped before it finished')
    expect((await runs())[1]).toMatchObject({ profile: 'deepseek', model: 'deepseek-pro' })
  })

  const QUOTA = 'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 57h22m49s.'
  /** The waiting stage is answered, and its resume ends at once on a usage limit nobody knew of yet. */
  async function answeredOnALimit() {
    const { t } = await waitingStage(() => ({}))
    world.setScenario({ exitCode: 1, result: { isError: true, text: QUOTA }, stepsByStage: { Test: [] } })
    world.addComment('Decision: use PostgreSQL.', new Date(Date.now() + 1000).toISOString())
    await t.orchestrator.refresh()
    await waitUntil(async () => (await runs()).length === 2 && (await runs())[1].outcome !== undefined)
    return t
  }

  it('a resume that ends at once on a usage limit while the waiting label is still on failed: it did not ask anything', async () => {
    await answeredOnALimit()
    expect((await runs())[1].outcome).toBe('failed')
  })

  it('a stage whose last run ended on a provider error starts fresh on a model with room once its waiting label is off', async () => {
    const { t } = await waitingStage(() => ({}))
    await t.orchestrator.stop()
    const [asked] = await runs()
    // The resume that carried the answer, refused at once, as it was recorded before this fix: the waiting label was
    // still on, so it looked like a new question.
    const startedAt = new Date(Date.now() + 1000).toISOString()
    const { runId: _asked, outcome: _outcome, endedAt: _ended, result: _result, ...meta } = asked
    const created = await t.journal.createRun(ref, { ...meta, startedAt, resumeOf: asked.runId })
    const refused = await t.journal.updateRun(ref, created.runId, { outcome: 'needs-human', endedAt: startedAt, result: { subtype: 'error_error', isError: true, numTurns: 1, durationMs: 0, costUsd: 0, text: QUOTA } })
    world.setScenario({ stepsByStage: { Test: [] } })
    world.setLabels(['agent:ready-to-test'])
    const again = makeOrchestrator(world)
    harness = again
    ;(again.orchestrator as unknown as { providerQuota: Map<string, object> }).providerQuota.set(JSON.stringify([refused.profile, refused.model ?? null]), { retryAt: Date.now() + 57 * HOUR })
    const before = world.records().length
    await again.orchestrator.start()
    await waitUntil(async () => (await runs()).length >= 3 && world.records().length > before, 20_000)
    expect(world.records().length).toBeGreaterThan(before)
    expect(world.records()[before].argv).not.toContain('--resume')
    const fresh = (await runs()).find((run) => run.profile === 'deepseek')
    expect(fresh).toMatchObject({ profile: 'deepseek', model: 'deepseek-pro' })
    expect(fresh?.resumeOf).toBeUndefined()
  }, 40_000)
})

describe('S6.27d a worker set to person', () => {
  it('a comment does not resume the waiting session of an item it holds, right after the app starts', async () => {
    const t = start({
      scenario: {
        stepsByStage: { Test: [{ comment: '## Test: waiting' }, { removeLabel: 'agent:ready-to-test' }, { addLabel: 'agent:ready-to-test' }, { addLabel: 'needs-human-action' }] },
      },
    })
    await t.orchestrator.trackAutonomous(ref)
    await t.orchestrator.start()
    await waitUntil(async () => {
      const history = await runs()
      return history.length === 1 && history[0].outcome === 'needs-human'
    })
    await waitForStatus('blocked')
    await writeWorkerState(world.journalRoot, { name: 'acme', project: 'Acme', projectId: 'acme', role: 'issues', driver: 'person', status: 'running', pid: process.pid, active: [ref], parked: [], blocked: {}, updatedAt: new Date().toISOString() })
    world.addComment('Back in the sprint; the Founders run the check.', new Date(Date.now() + 1000).toISOString())
    await t.orchestrator.refresh()
    await sleep(800)
    expect(world.records().some((record) => record.argv.includes('--resume'))).toBe(false)
  })
})

describe('S6.27c an answer on the issue after the label came off', () => {
  it('still resumes the waiting session with the comment', async () => {
    const t = start({
      scenario: {
        stepsByStage: { Test: [{ comment: '## Test: waiting' }, { removeLabel: 'agent:ready-to-test' }, { addLabel: 'agent:ready-to-test' }, { addLabel: 'needs-human-action' }] },
      },
    })
    await t.orchestrator.trackAutonomous(ref)
    await t.orchestrator.start()
    await waitUntil(async () => (await runs()).some((run) => run.outcome === 'needs-human'))
    await waitForStatus('blocked')
    // the answerer comments and takes the waiting label off themselves
    world.setLabels(['agent:ready-to-test'])
    world.addComment('Outcome: go with the default order.', new Date(Date.now() + 1000).toISOString())
    await t.orchestrator.refresh()
    await waitUntil(() => world.records().some((record) => record.argv.includes('--resume')))
    expect(world.records().find((record) => record.argv.includes('--resume'))!.argv.join(' ')).toContain('Outcome: go with the default order.')
  })
})

describe('S6.27d an answer headed like the waiting comment', () => {
  it('"## Test: waiting answered" is an answer, not the stage\'s own waiting comment', async () => {
    const t = start({
      scenario: {
        stepsByStage: { Test: [{ comment: '## Test: waiting' }, { removeLabel: 'agent:ready-to-test' }, { addLabel: 'agent:ready-to-test' }, { addLabel: 'needs-human-action' }] },
      },
    })
    await t.orchestrator.trackAutonomous(ref)
    await t.orchestrator.start()
    await waitUntil(async () => (await runs()).some((run) => run.outcome === 'needs-human'))
    await waitForStatus('blocked')
    world.addComment('## Test: waiting answered (Team Manager)\n\nOption A.', new Date(Date.now() + 1000).toISOString())
    await t.orchestrator.refresh()
    await waitUntil(() => world.records().some((record) => record.argv.includes('--resume')))
    expect(world.records().find((record) => record.argv.includes('--resume'))!.argv.join(' ')).toContain('Option A.')
  })
})

describe('S6.27f comments the session did not read', () => {
  const WAIT = [{ comment: '## Test: waiting' }, { removeLabel: 'agent:ready-to-test' }, { addLabel: 'agent:ready-to-test' }, { addLabel: 'needs-human-action' }]

  it('a comment on the item\'s pull request wakes the waiting session', async () => {
    const t = start({ scenario: { stepsByStage: { Test: WAIT } } })
    await t.orchestrator.trackAutonomous(ref)
    await t.orchestrator.start()
    await waitUntil(async () => (await runs()).some((run) => run.outcome === 'needs-human'))
    await waitForStatus('blocked')
    world.writeState((state) => {
      state.issues['42'].prComments = [{ pr: 7, body: 'Rename the endpoint to /status.', createdAt: new Date(Date.now() + 1000).toISOString() }]
    })
    await t.orchestrator.refresh()
    await waitUntil(() => world.records().some((record) => record.argv.includes('--resume')))
    expect(world.records().find((record) => record.argv.includes('--resume'))!.argv.join(' ')).toContain('(on pull request #7) Rename the endpoint to /status.')
  })

  it('a person\'s comment written while the session ran wakes it after it waits', async () => {
    const t = start({ scenario: { stepsByStage: { Test: WAIT } } })
    await t.orchestrator.trackAutonomous(ref)
    await t.orchestrator.start()
    await waitUntil(async () => (await runs()).some((run) => run.outcome === 'needs-human'))
    await waitForStatus('blocked')
    const run = (await runs())[0]
    world.addComment('Use the staging broker.', new Date(Date.parse(run.startedAt) + 1).toISOString())
    world.addComment('## Test: notes', new Date(Date.parse(run.startedAt) + 2).toISOString())
    await t.orchestrator.refresh()
    await waitUntil(() => world.records().some((record) => record.argv.includes('--resume')))
    const resumed = world.records().find((record) => record.argv.includes('--resume'))!.argv.join(' ')
    expect(resumed).toContain('Use the staging broker.')
    expect(resumed).not.toContain('## Test: notes')
  })

  it('a person\'s comment written while a stage ran that then handed off goes to the next stage\'s start', async () => {
    const t = start({
      scenario: {
        stepsByStage: {
          Test: [{ removeLabel: 'agent:ready-to-test' }, { comment: 'Please also test the offline case.' }, { comment: '## Test: done' }, { addLabel: 'agent:ready-to-test-review' }],
          'Test review': [{ removeLabel: 'agent:ready-to-test-review' }, { comment: '## Test review: passed' }, { addLabel: 'ready-for-human-review' }],
        },
      },
    })
    await t.orchestrator.trackAutonomous(ref)
    await t.orchestrator.start()
    await waitUntil(() => world.records().length >= 2)
    const review = world.records().map((record) => record.argv.join(' ')).find((line) => line.includes('People wrote about'))
    expect(review).toContain('Please also test the offline case.')
  })

  it('a Slack message hands over only an item with a stage to run', () => {
    for (const status of ['human-review', 'closed', 'dependency', 'elsewhere', 'paused']) expect(mayHandOver(status)).toBe(false)
    for (const status of ['ready', 'interrupted', 'blocked', undefined]) expect(mayHandOver(status)).toBe(true)
  })

  it('tells a person\'s comment by its form', () => {
    expect(personComment('Use the staging broker.')).toBe(true)
    expect(personComment('## Implement: waiting')).toBe(false)
    expect(personComment('Picked by Alice')).toBe(false)
    expect(personComment('Message from Slack (Gui) to Ray: hi')).toBe(false)
  })
})

describe('S6.27g an item whose stage stopped on a blocker', () => {
  it('shows the blocker, and gets its stage label back when the blocker closes', async () => {
    let blockers = ['o/r#7']
    const t = start({
      issueLabels: [],
      dependencies: {
        check: async () => ({ at: Date.now(), dependencies: blockers.map((ref) => ({ ref, state: 'OPEN' as const, resolved: false })), blockers, unknown: false }),
      },
    })
    await t.orchestrator.track(ref)
    const entry = (await t.journal.readIssue('o', 'r', 42))!
    await t.journal.writeIssue('o', 'r', 42, { ...entry, lastStage: 'Test' })
    await t.orchestrator.start()
    await waitForStatus('dependency', 'Test')
    await waitUntil(async () => (await t.journal.readIssue('o', 'r', 42))?.heldWithoutStage === 'Test')
    blockers = []
    await t.orchestrator.refresh()
    await waitUntil(() => world.readState().issues['42'].labels.includes('agent:ready-to-test'))
    expect((await t.journal.readIssue('o', 'r', 42))?.heldWithoutStage).toBeUndefined()
  })
})

describe('S6.28 paused issue label change', () => {
  it('clears a latent pause when a waiting label is replaced by a stage label', async () => {
    const t = start({ world: makeWorld({ issueLabels: ['needs-human-action', 'agent:ready-to-test'] }) })
    await t.orchestrator.track(ref)
    await t.orchestrator.pauseIssue(ref)
    expect((await t.journal.readIssue('o', 'r', 42))?.paused).toBe(true)
    await t.orchestrator.start()

    world.setScenario({ stepsByStage: { Test: DONE_TEST } })
    world.setLabels(['agent:ready-to-test'])
    await waitForRunCount(1)
    expect((await t.journal.readIssue('o', 'r', 42))?.paused).toBe(false)
    expect((await runs())[0].stage).toBe('Test')
  })
})

describe('S6.9 interactive stage', () => {
  it('S6.9 an interactive stage is awaiting-you and nothing is spawned', async () => {
    await startSession({ issueLabels: ['agent:ready-to-prepare'] })
    await waitForStatus('awaiting-you', 'Prepare')
    expect(world.records()).toEqual([])
  })
})

describe('S6.10 a stage done by hand', () => {
  it('S6.10 the next stage runs and the timeline shows the hand entry', async () => {
    const t = await startSession({
      issueLabels: ['agent:ready-to-test', 'needs-human-action'],
      scenario: {
        stepsByStage: {
          'Test review': [
            { removeLabel: 'agent:ready-to-test-review' },
            { comment: '## Test review: passed' },
            { addLabel: 'ready-for-human-review' },
          ],
        },
      },
    })
    await waitForStatus('blocked')
    expect(await runs()).toHaveLength(0)

    world.setLabels(['agent:ready-to-test-review'])
    world.addComment('## Test: done')
    await waitForStatus('human-review')

    const history = await runs()
    expect(history.map((run) => run.stage)).toEqual(['Test review'])
    const timeline = t.orchestrator.viewState()[0].timeline
    expect(timeline.map((entry) => `${entry.stage}:${entry.byHand ? 'by hand' : 'local'}`)).toEqual([
      'Test:by hand',
      'Test review:local',
    ])
  })
})

const DONE_TEST = [
  { removeLabel: 'agent:ready-to-test' },
  { comment: '## Test: done' },
  { addLabel: 'agent:ready-to-test-review' },
]

describe('S6.11 stopping a run', () => {
  it('S6.11 stop writes nothing to GitHub and leaves the issue interrupted', async () => {
    const t = await startSession({ scenario: { hang: true, stepsByStage: { Test: [{ removeLabel: 'agent:ready-to-test' }] } } })
    await waitForStatus('running')
    await waitUntil(() => !world.readState().issues['42'].labels.includes('agent:ready-to-test'))

    await t.orchestrator.stopRun(ref)
    await waitForStatus('interrupted', 'Test')
    await sleep(40)

    expect(world.readState().issues['42'].labels).toEqual([])
    expect(world.writeCalls()).toEqual([])
    const history = await runs()
    expect(history).toHaveLength(1)
    expect(history[0].outcome).toBe('stopped')
  })

  it('R1 stop before the claim is interrupted too, and the stage does not start again by itself', async () => {
    const t = await startSession({ scenario: { hang: true, stepsByStage: { Test: [] } } })
    await waitForStatus('running')
    await t.orchestrator.stopRun(ref)
    await waitForStatus('interrupted', 'Test')
    await sleep(40)
    expect(world.readState().issues['42'].labels).toEqual(['agent:ready-to-test'])
    expect(await runs()).toHaveLength(1)
  })

  it('R4 resume continues the same session with the same provider and the stage hands off', async () => {
    const t = await startSession({ scenario: { hang: true, stepsByStage: { Test: [{ removeLabel: 'agent:ready-to-test' }] } } })
    await waitForStatus('running')
    await waitUntil(() => !world.readState().issues['42'].labels.includes('agent:ready-to-test'))
    await t.orchestrator.stopRun(ref)
    await waitForStatus('interrupted')

    world.setScenario({ stepsByStage: { 'Test review': [], Test: DONE_TEST.slice(1) } })
    await t.orchestrator.resumeRun(ref)
    await waitUntil(async () => (await runs()).some((run) => run.resumeOf !== undefined && run.outcome === 'handed-off'))

    const history = await runs()
    const [first, second] = history
    expect(second.resumeOf).toBe(first.runId)
    expect(second.sessionId).toBe(first.sessionId)
    expect(second.profile).toBe(first.profile)
    const argv = world.records()[1].argv
    expect(argv[argv.indexOf('--resume') + 1]).toBe(first.sessionId)
    expect(argv).not.toContain('--session-id')
    expect(world.writeCalls()).toEqual([])
    expect(world.readState().issues['42'].labels).toEqual(['agent:ready-to-test-review'])
  })

  it('R5 restart puts the label back and runs the stage in a fresh session', async () => {
    const t = await startSession({ scenario: { hang: true, stepsByStage: { Test: [{ removeLabel: 'agent:ready-to-test' }] } } })
    await waitForStatus('running')
    await waitUntil(() => !world.readState().issues['42'].labels.includes('agent:ready-to-test'))
    await t.orchestrator.stopRun(ref)
    await waitForStatus('interrupted')

    world.setScenario({ stepsByStage: { 'Test review': [], Test: DONE_TEST } })
    await t.orchestrator.restartStage(ref)
    await waitUntil(async () => (await runs()).filter((run) => run.stage === 'Test').some((run) => run.outcome === 'handed-off'))

    const [first, second] = await runs()
    expect(second.resumeOf).toBeUndefined()
    expect(second.sessionId).not.toBe(first.sessionId)
    expect(world.writeCalls()).toEqual([['issue', 'edit', '42', '-R', 'o/r', '--add-label', 'agent:ready-to-test']])
  })
})

describe('R6 a session that reports an error (a usage limit)', () => {
  it('R6 is interrupted with the reason, is not run again by itself, and can be resumed', async () => {
    const limit = "You've hit your 5-hour limit · resets 5:10pm (Europe/London)"
    const t = await startSession({
      world: makeWorld({ wip: true }),
      scenario: { exitCode: 1, result: { isError: true, text: limit }, stepsByStage: { Test: [] } },
    })
    await waitForStatus('interrupted', 'Test')
    await sleep(60)
    expect(await runs()).toHaveLength(1)
    expect((await runs())[0].outcome).toBe('failed')
    expect(t.orchestrator.getStatus(ref)?.reason).toBe(limit)
    expect((await t.journal.readIssue('o', 'r', 42))?.paused).toBe(true)
    expect(world.writeCalls()).toEqual([])

    world.setScenario({ stepsByStage: { 'Test review': [], Test: DONE_TEST } })
    await t.orchestrator.resumeRun(ref)
    expect((await t.journal.readIssue('o', 'r', 42))?.paused).toBe(false)
    await waitUntil(() => world.readState().issues['42'].labels.includes('agent:ready-to-test-review'))
    expect(world.records()[1].argv).toContain('--resume')
  })
})

describe('R6b a usage limit with several accounts', () => {
  const limit = 'API Error: Request rejected (429) · you have reached your session usage limit'
  const twoAccounts = (extra: Record<string, unknown> = {}) => (config: Record<string, unknown>): void => {
    const profiles = config.profiles as Record<string, Record<string, unknown>>
    profiles.deepseek = {
      ...profiles.deepseek,
      ...extra,
      accounts: { a: { env: { ANTHROPIC_AUTH_TOKEN: 'key-a' } }, b: { env: { ANTHROPIC_AUTH_TOKEN: 'key-b' } } },
    }
    config.defaultProfile = 'deepseek'
  }

  it('R6b switches to the other account and continues the issue with its key', async () => {
    const t = await startSession({
      world: makeWorld({ wip: true, configPatch: twoAccounts() }),
      scenario: { exitCode: 1, result: { isError: true, text: limit }, stepsByStage: { Test: [] } },
    })
    await waitUntil(async () => (await readAudit(world.journalRoot)).some((event) => event.type === 'account.failover'))
    world.setScenario({ stepsByStage: { 'Test review': [], Test: DONE_TEST } })
    await waitUntil(async () => (await runs()).length === 2)
    const [first, second] = await runs()
    expect(first.account).toBe('a')
    expect(second.account).toBe('b')
    await waitUntil(() => world.records().length >= 2)
    expect(world.records()[0].env.ANTHROPIC_AUTH_TOKEN).toBe('key-a')
    expect(world.records()[1].env.ANTHROPIC_AUTH_TOKEN).toBe('key-b')
    expect((await t.journal.readIssue('o', 'r', 42))?.paused).toBe(false)
  })

  it('R6b a person can resume the failed issue on another account from its own screen', async () => {
    const t = await startSession({
      world: makeWorld({ wip: true, configPatch: twoAccounts({ autoSwitch: false }) }),
      scenario: { exitCode: 1, result: { isError: true, text: limit }, stepsByStage: { Test: [] } },
    })
    await waitForStatus('interrupted', 'Test')
    world.setScenario({ stepsByStage: { 'Test review': [], Test: DONE_TEST } })
    await expect(t.orchestrator.recoverSession({ ref })).resolves.toContain('resumed on account b')
    await waitUntil(async () => (await runs()).length === 2)
    expect((await runs())[1].account).toBe('b')
  })

  it('R6b keeps a manual pause through automatic account failover', async () => {
    const t = await startSession({
      world: makeWorld({ wip: true, configPatch: twoAccounts() }),
      scenario: { exitCode: 1, result: { isError: true, text: limit }, stepsByStage: { Test: [] } },
    })
    await waitUntil(async () => (await readAudit(world.journalRoot)).some((event) => event.type === 'account.failover'))
    await t.orchestrator.pauseIssue(ref)
    world.setScenario({ stepsByStage: { Test: DONE_TEST, 'Test review': [] } })
    await waitUntil(async () => (await runs()).some((run) => run.account === 'b' && run.outcome === 'handed-off'))
    await t.orchestrator.pollIssue(ref)

    expect((await t.journal.readIssue('o', 'r', 42))?.paused).toBe(true)
    expect(t.orchestrator.getStatus(ref)).toMatchObject({ status: 'paused', stage: 'Test review' })
  })

  it('R6b leaves the issue paused when autoSwitch is off', async () => {
    const t = await startSession({
      world: makeWorld({ wip: true, configPatch: twoAccounts({ autoSwitch: false }) }),
      scenario: { exitCode: 1, result: { isError: true, text: limit }, stepsByStage: { Test: [] } },
    })
    await waitForStatus('interrupted', 'Test')
    await sleep(1300)
    expect(await runs()).toHaveLength(1)
    expect((await t.journal.readIssue('o', 'r', 42))?.paused).toBe(true)
    expect((await readAudit(world.journalRoot)).some((event) => event.type === 'account.failover')).toBe(false)
  })
})

describe('S6.23 usage budget', () => {
  it('S6.23 finishes the running stage, then defers the next one with the budget reason', async () => {
    world = makeWorld()
    await writeBudget(world.journalRoot, { dailyUsd: 1 })
    const t = makeOrchestrator(world)
    harness = t
    // a budget is for a provider paid per token
    t.config.profiles.claude!.billing = 'payg'
    world.setScenario({
      stepsByStage: {
        Test: [
          { removeLabel: 'agent:ready-to-test' },
          { comment: '## Test: done' },
          { addLabel: 'agent:ready-to-test-review' },
        ],
      },
      result: {
        costUsd: 2,
        usage: { input_tokens: 1200, output_tokens: 300, cache_read_input_tokens: 4000, cache_creation_input_tokens: 500 },
      },
    })
    await t.orchestrator.track(ref)
    await t.orchestrator.start()
    await waitUntil(() => t.orchestrator.getStatus(ref)?.status === 'deferred')
    const status = t.orchestrator.getStatus(ref)
    expect(status?.stage).toBe('Test review')
    expect(status?.reason).toContain('daily cost budget reached')
    await waitUntil(async () =>
      (await readNotifications(world.journalRoot)).items.some((item) => item.kind === 'budget'),
    )
    await sleep(60)
    expect(await runs()).toHaveLength(1)
    expect(world.readState().issues['42'].labels).toEqual(['agent:ready-to-test-review'])
  })
})

describe('R2 issues that are no longer tracked', () => {
  it('R2 the timer does not poll an untracked issue, a refresh does', async () => {
    const t = start({ scenario: { stepsByStage: {} } })
    await t.orchestrator.track(ref)
    await t.orchestrator.untrack(ref)
    await t.orchestrator.start()
    await sleep(30)
    const before = world.calls().length
    await sleep(45)
    expect(world.calls().length).toBe(before)
    // a refresh that collides with a timer tick is dropped, so ask until one lands
    await waitUntil(async () => {
      await t.orchestrator.refresh()
      return world.calls().length > before
    })
  })
})

describe('S6.12 a failing gh call during a poll', () => {
  it('S6.12 warns, starts nothing, and the next poll proceeds', async () => {
    const t = start({ scenario: { stepsByStage: { Test: [] } } })
    world.setFailNext(1)
    await t.orchestrator.track(ref)
    await t.orchestrator.start()
    await waitUntil(() => harness.events.some((event) => event.type === 'warning'))
    await waitForRunCount(1)
  })
})

describe('S6.13/S6.14 reconciliation', () => {
  it('S6.13 a second orchestrator adopts a live run and starts nothing', async () => {
    const t = await startSession({ scenario: { hang: true, stepsByStage: { Test: [{ removeLabel: 'agent:ready-to-test' }] } } })
    await waitForStatus('running')
    await t.orchestrator.stop()

    const second = makeOrchestrator(world)
    await second.orchestrator.start()
    await waitUntil(() => second.orchestrator.getStatus(ref)?.status === 'running')
    expect((await second.journal.listRuns(ref)).runs).toHaveLength(1)
    expect(world.records()).toHaveLength(1)

    await second.orchestrator.stopRun(ref)
    await waitUntil(async () =>
      (await second.journal.listRuns(ref)).runs.every((run) => run.endedAt !== undefined),
    )
    await second.orchestrator.stop()
    harness = second
  })

  it('starts a stage again after its earlier wait was answered by sending the work back to an earlier stage', async () => {
    world = makeWorld({ issueLabels: ['agent:ready-to-test-review'] })
    world.setScenario({ stepsByStage: { 'Test review': [] } })
    const journal = new Journal(world.journalRoot)
    const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString()
    // the review waited for an answer, then the work went back to Test, which handed off to the review again
    await journal.createRun(ref, { kind: 'headless', stage: 'Test review', label: 'agent:ready-to-test-review', sessionId: 'review-1', pid: 999999, cwd: world.repoPath, name: 'r#42 Test review', startedAt: minutesAgo(60), endedAt: minutesAgo(55), outcome: 'needs-human' })
    await journal.createRun(ref, { kind: 'headless', stage: 'Test', label: 'agent:ready-to-test', sessionId: 'test-2', pid: 999999, cwd: world.repoPath, name: 'r#42 Test', startedAt: minutesAgo(30), endedAt: minutesAgo(20), outcome: 'handed-off' })
    const t = makeOrchestrator(world)
    harness = t
    await t.orchestrator.track(ref)
    await t.orchestrator.start()
    // before, every poll set it back to "waiting for a reply in Slack" and the review never started
    await waitUntil(() => world.records().length > 0, 20_000)
  })

  it('S6.14 a run found dead at start-up (a shutdown) is interrupted and can be resumed', async () => {
    world = makeWorld({ issueLabels: [] })
    const journal = new Journal(world.journalRoot)
    await journal.createRun(ref, {
      kind: 'headless',
      stage: 'Test',
      label: 'agent:ready-to-test',
      sessionId: 'dead-session',
      pid: process.pid,
      cwd: world.repoPath,
      name: 'r#42 Test',
      startedAt: new Date(Date.now() - 60_000).toISOString(),
    })
    const t = makeOrchestrator(world)
    harness = t
    await t.orchestrator.track(ref)
    await t.orchestrator.start()
    await waitForStatus('interrupted', 'Test')
    expect(world.writeCalls()).toEqual([])

    world.setScenario({ stepsByStage: { 'Test review': [], Test: DONE_TEST.slice(1) } })
    await t.orchestrator.resumeRun(ref)
    await waitUntil(() => world.readState().issues['42'].labels.includes('agent:ready-to-test-review'))
    expect(world.records()[0].argv).toContain('dead-session')
  })

  it('S6.14 a run that ended by itself without a handoff while the tool was down is repaired', async () => {
    world = makeWorld({ issueLabels: [] })
    const journal = new Journal(world.journalRoot)
    const meta = await journal.createRun(ref, {
      kind: 'headless',
      stage: 'Test',
      label: 'agent:ready-to-test',
      sessionId: 'dead-session',
      pid: process.pid,
      cwd: world.repoPath,
      name: 'r#42 Test',
      startedAt: new Date(Date.now() - 60_000).toISOString(),
    })
    writeFileSync(
      journal.streamPath(ref.owner, ref.repo, ref.number, meta.runId),
      JSON.stringify({ type: 'result', subtype: 'success', is_error: false, permission_denials: [] }) + '\n',
    )
    const t = makeOrchestrator(world)
    harness = t
    await t.orchestrator.start()
    await waitForStatus('blocked')
    expect(world.readState().issues['42'].comments).toHaveLength(1)
    expect(world.readState().issues['42'].labels.sort()).toEqual(['agent:ready-to-test', 'needs-human-action'])
  })

  it('S6.14 a dead run with a handoff comment since is not repaired', async () => {
    world = makeWorld({ issueLabels: [] })
    const journal = new Journal(world.journalRoot)
    const startedAt = new Date(Date.now() - 60_000).toISOString()
    await journal.createRun(ref, {
      kind: 'headless',
      stage: 'Test',
      label: 'agent:ready-to-test',
      sessionId: 'dead-session',
      pid: process.pid,
      cwd: world.repoPath,
      name: 'r#42 Test',
      startedAt,
    })
    world.addComment('## Test: done', new Date().toISOString())
    const t = makeOrchestrator(world)
    harness = t
    await t.orchestrator.start()
    await waitUntil(() => t.orchestrator.getStatus(ref)?.status === 'elsewhere')
    expect(world.writeCalls()).toEqual([])
    expect(world.readState().issues['42'].comments).toHaveLength(1)
  })
})

describe('S6.15 two stage labels', () => {
  it('S6.15 is invalid and nothing is spawned', async () => {
    await startSession({ issueLabels: ['agent:ready-to-test', 'agent:ready-to-implement'] })
    await waitForStatus('invalid')
    expect(world.records()).toEqual([])
    expect((await runs()).length).toBe(0)
  })
})

describe('S6.18 interactive resume', () => {
  it('S6.18 resumes an ended interactive session with --resume', async () => {
    world = makeWorld({ issueLabels: [] })
    const journal = new Journal(world.journalRoot)
    const sessionId = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'
    await journal.writeIssue('o', 'r', 42, {
      tracked: true,
      paused: false,
      title: 'Interactive resume',
      overrides: {},
      state: 'OPEN',
      labels: [],
    })
    await journal.createRun(ref, {
      kind: 'interactive',
      stage: 'Prepare',
      label: 'agent:ready-to-prepare',
      sessionId,
      cwd: world.repoPath,
      name: 'r#42 Prepare',
      startedAt: '2026-11-12T17:56:51.000Z',
      endedAt: '2026-11-12T18:59:08.000Z',
    })
    world.setScenario({ hang: true })
    const t = makeOrchestrator(world)
    harness = t
    await t.orchestrator.start()
    await waitUntil(() => t.orchestrator.getStatus(ref)?.status === 'interrupted')
    await t.orchestrator.resumeRun(ref)
    await waitUntil(() => world.records().length === 1)
    expect(world.records()[0].argv.slice(0, 2)).toEqual(['--resume', sessionId])
    const { runs: resumedRuns } = await journal.listRuns(ref)
    const resumed = resumedRuns.find((run) => run.resumeOf !== undefined)
    expect(resumed).toMatchObject({ kind: 'interactive', stage: 'Prepare', sessionId })
    await t.orchestrator.stopRun(ref)
  })

  it('S6.19 does not resume when the issue has no stage label; the board must choose the next step', async () => {
    world = makeWorld({ issueLabels: [] })
    const journal = new Journal(world.journalRoot)
    await journal.writeIssue('o', 'r', 42, {
      tracked: true,
      paused: false,
      title: 'No label',
      overrides: {},
      state: 'OPEN',
      labels: [],
    })
    await journal.createRun(ref, {
      kind: 'interactive',
      stage: 'Prepare',
      label: 'agent:ready-to-prepare',
      sessionId: '22222222-2222-4222-8222-222222222222',
      cwd: world.repoPath,
      name: 'r#42 Prepare',
      startedAt: '2026-11-12T17:56:51.000Z',
      endedAt: '2026-11-12T18:59:08.000Z',
    })
    const t = makeOrchestrator(world)
    harness = t
    await t.orchestrator.start()
    await waitUntil(() => t.orchestrator.getStatus(ref)?.status === 'interrupted')
    await t.orchestrator.resumeOrContinue(ref)
    expect(world.records()).toHaveLength(0)
  })
})

describe('owner start', () => {
  it('runs its after-recovery step before the first full poll ends (a slow GitHub after a boot must not hold requests or workers)', async () => {
    const t = start()
    let release: () => void = () => {}
    const blocked = new Promise<void>((resolve) => { release = resolve })
    const pollAll = vi.spyOn(t.orchestrator, 'pollAll').mockImplementation(() => blocked)
    let ready = false
    const started = t.orchestrator.start(() => { ready = true })
    await waitUntil(() => pollAll.mock.calls.length === 1)
    expect(ready).toBe(true)
    release()
    await started
  })
})

describe('S6.19 board-authoritative continue', () => {
  it('S6.19 follows the current stage label instead of resuming an older interrupted session', async () => {
    world = makeWorld({ issueLabels: ['agent:ready-to-test-review'] })
    const journal = new Journal(world.journalRoot)
    await journal.writeIssue('o', 'r', 42, {
      tracked: false,
      paused: false,
      title: 'Board moved on',
      overrides: {},
      state: 'OPEN',
      labels: ['agent:ready-to-test-review'],
    })
    await journal.createRun(ref, {
      kind: 'headless',
      stage: 'Test',
      label: 'agent:ready-to-test',
      sessionId: '11111111-1111-4111-8111-111111111111',
      cwd: world.repoPath,
      name: 'r#42 Test',
      startedAt: '2026-11-13T08:00:00.000Z',
      endedAt: '2026-11-13T08:10:00.000Z',
      outcome: 'interrupted',
    })
    world.setScenario({ hang: true })
    const t = makeOrchestrator(world)
    harness = t
    await t.orchestrator.start()
    await waitUntil(() => t.orchestrator.getStatus(ref)?.status === 'ready')
    await t.orchestrator.resumeOrContinue(ref)
    await waitUntil(() => world.records().length === 1)
    const started = world.records()[0]
    expect(started.argv).not.toContain('--resume')
    expect(started.argv[started.argv.indexOf('-n') + 1]).toBe('r#42 Test review')
    await t.orchestrator.stopRun(ref)
  })
})

describe('S6.21 transient network recovery', () => {
  it('resumes a session killed by a network error once the retry delay passes', async () => {
    let now = new Date('2026-11-13T09:00:00.000Z')
    world = makeWorld({ issueLabels: ['agent:ready-to-test'] })
    world.setScenario({
      result: {
        subtype: 'error_during_execution',
        isError: true,
        text: 'fetch failed: ECONNRESET',
        numTurns: 1,
        durationMs: 10,
        costUsd: 0,
      },
    })
    const t = makeOrchestrator(world, { clock: () => now })
    harness = t
    await t.orchestrator.track(ref)
    await t.orchestrator.start()
    await waitUntil(async () => {
      const { runs } = await t.journal.listRuns(ref)
      return runs.length === 1 && runs[0].outcome === 'interrupted'
    }, 60_000)
    await t.orchestrator.pollIssue(ref)
    expect(t.orchestrator.getStatus(ref)?.status).toBe('interrupted')

    now = new Date(now.getTime() + 61_000)
    await t.orchestrator.pollIssue(ref)
    await waitUntil(() => world.records().length === 2, 60_000)
    const resumed = world.records()[1]
    expect(resumed.argv).toContain('--resume')
  })
})

describe('S6.36 automatic resume of interrupted issue stages', () => {
  const lost = { result: null, exitCode: 1 } as const
  async function interruptedStage(options: Parameters<typeof makeWorld>[0], scenario: Parameters<World['setScenario']>[0]) {
    let now = new Date('2026-11-13T09:00:00.000Z')
    world = makeWorld({ issueLabels: ['agent:ready-to-test'], ...options })
    world.setScenario(scenario)
    const t = makeOrchestrator(world, { clock: () => now })
    harness = t
    await t.orchestrator.track(ref)
    await t.orchestrator.start()
    await waitUntil(async () => {
      const { runs } = await t.journal.listRuns(ref)
      return runs.length === 1 && runs[0].endedAt !== undefined
    }, 60_000)
    await t.orchestrator.pollIssue(ref)
    expect(t.orchestrator.getStatus(ref)?.status).toBe('interrupted')
    return { t, later: async (ms: number) => { now = new Date(now.getTime() + ms); await t.orchestrator.pollIssue(ref) } }
  }

  it('S6.36 resumes a session whose process vanished, once the delay passes', async () => {
    const { later } = await interruptedStage({}, lost)
    await later(61_000)
    await waitUntil(() => world.records().length === 2, 60_000)
    expect(world.records()[1].argv).toContain('--resume')
  })

  it('S6.36 does not resume it when auto-resume is off', async () => {
    const { later } = await interruptedStage({ configPatch: (config) => { config.autoResume = false } }, lost)
    await later(61_000)
    await sleep(300)
    expect(world.records()).toHaveLength(1)
  })

  it('S6.36 a limit on a profile without accounts is retried after the wait, not given up on', async () => {
    const limit = 'API Error: Request rejected (429) · you have reached your session usage limit'
    const { later } = await interruptedStage({}, { exitCode: 1, result: { isError: true, text: limit }, stepsByStage: { Test: [] } })
    await later(61_000)
    await sleep(200)
    expect(world.records()).toHaveLength(1) // no account to move to: it waits for the reset
    world.setScenario({ stepsByStage: { 'Test review': [], Test: DONE_TEST } })
    await later(21 * 60_000)
    await waitUntil(() => world.records().length === 2, 60_000)
    expect(world.records()[1].argv).toContain('--resume')
  })

  it('S6.36 resumes a run that was refused on a limit as soon as an account can take it', async () => {
    const limit = 'API Error: Request rejected (429) · you have reached your session usage limit'
    const { t, later } = await interruptedStage({}, { exitCode: 1, result: { isError: true, text: limit }, stepsByStage: { Test: [] } })
    // no accounts yet: nothing can be done, so it stays put
    await later(61_000)
    await sleep(200)
    expect(world.records()).toHaveLength(1)
    // the profile gains accounts (as after a Settings save): the next retry moves the run onto one
    const profile = t.config.profiles.claude!
    profile.accounts = { a: { env: { ANTHROPIC_AUTH_TOKEN: 'key-a' } }, b: { env: { ANTHROPIC_AUTH_TOKEN: 'key-b' } } }
    world.setScenario({ stepsByStage: { 'Test review': [], Test: DONE_TEST } })
    await later(1_000) // the poll notices the run can now be retried
    await later(61_000) // and the retry is due
    await waitUntil(() => world.records().length === 2, 60_000)
    expect(world.records()[1].argv).toContain('--resume')
    expect(world.records()[1].env.ANTHROPIC_AUTH_TOKEN).toBe('key-a')
  })
})

describe('provider fallback', () => {
  it('routes new stages around an exhausted model and allows one probe at its reported reset', async () => {
    let now = new Date('2026-12-10T09:00:00Z')
    world = makeWorld({
      issueLabels: ['agent:ready-to-test'],
      issues: Object.fromEntries([43, 44, 45, 46].map((number) =>
        [number, { title: `Issue ${number}`, labels: ['agent:ready-to-test'] }],
      )),
    })
    harness = makeOrchestrator(world, { clock: () => now })
    harness.config.fallbacks = [{ from: { profile: 'claude', model: 'sonnet' }, to: { profile: 'deepseek', model: 'deepseek-pro' } }]
    const startIssue = async (number: number) => {
      const item = { ...ref, number }
      await harness.orchestrator.track(item, { Test: { profile: 'claude', model: 'sonnet' } })
      await harness.orchestrator.pollIssue(item)
      return (await harness.journal.listRuns(item)).runs[0]
    }
    world.setScenario({ exitCode: 1, result: { isError: true, text: '429: reached your monthly usage limit · resets Dec 11 at 9am (UTC)' } })
    const first = await startIssue(42)
    await waitUntil(async () => !(await harness.runner.isAlive(first)))
    world.setScenario({ hang: true })
    await harness.orchestrator.checkLiveness()

    now = new Date('2026-12-10T10:00:00Z')
    harness = makeOrchestrator(world, { clock: () => now, config: harness.config })
    await harness.orchestrator.reconcile()
    expect(await startIssue(43)).toMatchObject({ profile: 'deepseek', model: 'deepseek-pro' })
    expect((await harness.journal.readIssue('o', 'r', 43))?.paused).toBe(false)
    now = new Date('2026-12-11T09:01:00Z')
    world.setScenario({ stepsByStage: { Test: [{ sleep: 700 }, ...DONE_TEST], 'Test review': [] } })
    const probe = await startIssue(44)
    expect(probe).toMatchObject({ profile: 'claude', model: 'sonnet' })
    harness = makeOrchestrator(world, { clock: () => now, config: harness.config })
    await harness.orchestrator.reconcile()
    expect(await startIssue(45)).toMatchObject({ profile: 'deepseek', model: 'deepseek-pro' })
    await waitUntil(async () => !(await harness.runner.isAlive(probe)))
    await waitUntil(async () => {
      await harness.orchestrator.checkLiveness()
      return (await readAudit(world.journalRoot)).some((event) => event.type === 'provider.recovered')
    })
    expect(await startIssue(46)).toMatchObject({ profile: 'claude', model: 'sonnet' })
    const audit = await readAudit(world.journalRoot)
    expect(audit.filter((event) => event.type === 'provider.fallback')).toHaveLength(1)
    expect(audit.filter((event) => event.type === 'provider.recovered')).toHaveLength(1)
    const notifications = (await readNotifications(world.journalRoot)).items
    expect(notifications.filter((item) => item.title === 'claude · sonnet is out of quota')).toHaveLength(1)
    expect(notifications.filter((item) => item.title === 'claude · sonnet is back')).toHaveLength(1)
  })

  it.each([false, true])('hands off after a limit with a manual pause of %s', async (manualPause) => {
    let now = new Date('2026-11-13T09:00:00.000Z')
    world = makeWorld()
    const limit = 'API Error: Request rejected (429) · you have reached your session usage limit'
    world.setScenario({ exitCode: 1, result: { isError: true, text: limit }, stepsByStage: { Test: [] } })
    const t = makeOrchestrator(world, { clock: () => now })
    harness = t
    t.config.fallbacks = [{ from: { profile: 'claude' }, to: { profile: 'claude', model: 'sonnet' } }]
    await t.orchestrator.track(ref)
    await t.orchestrator.pollIssue(ref)
    const [first] = await runs()
    if (manualPause) await t.orchestrator.pauseIssue(ref)
    await waitUntil(async () => !(await t.runner.isAlive(first)))

    world.setScenario({ stepsByStage: { Test: DONE_TEST, 'Test review': [] } })
    now = new Date(now.getTime() + 1_000)
    await t.orchestrator.checkLiveness()
    await waitUntil(async () => {
      await t.orchestrator.checkLiveness()
      return (await runs()).some((run) => run.model === 'sonnet' && run.stage === 'Test' && run.outcome === 'handed-off')
    })
    await t.orchestrator.pollIssue(ref)

    expect((await t.journal.readIssue('o', 'r', 42))?.paused).toBe(manualPause)
    if (manualPause) {
      expect(t.orchestrator.getStatus(ref)).toMatchObject({ status: 'paused', stage: 'Test review' })
      expect((await runs()).some((run) => run.stage === 'Test review')).toBe(false)
    } else {
      expect((await runs()).some((run) => run.stage === 'Test review')).toBe(true)
    }
  })

  it('a provider that rejects the login is out for all its models: the stage continues on the fallback, the app is told once', async () => {
    let now = new Date('2026-12-10T09:00:00Z')
    world = makeWorld({ issues: { '43': { title: 'Issue 43', labels: ['agent:ready-to-test'] } } })
    const t = makeOrchestrator(world, { clock: () => now })
    harness = t
    t.config.fallbacks = [{ from: { profile: 'claude' }, to: { profile: 'deepseek', model: 'deepseek-pro' } }]
    world.setScenario({ exitCode: 1, result: { isError: true, text: 'API Error: 403 · Your subscription has ended. Please run /login' }, stepsByStage: { Test: [] } })
    await t.orchestrator.track(ref, { Test: { profile: 'claude', model: 'sonnet' } })
    await t.orchestrator.pollIssue(ref)
    const [first] = await runs()
    await waitUntil(async () => !(await t.runner.isAlive(first)))
    world.setScenario({ stepsByStage: { Test: DONE_TEST, 'Test review': [] } })
    await waitUntil(async () => {
      now = new Date(now.getTime() + 1_000)
      await t.orchestrator.checkLiveness()
      return (await runs()).some((run) => run.profile === 'deepseek' && run.stage === 'Test')
    })
    expect((await t.journal.readIssue('o', 'r', 42))?.paused).toBe(false)
    // another model of the same provider goes straight to the fallback
    const other = { ...ref, number: 43 }
    await t.orchestrator.track(other, { Test: { profile: 'claude', model: 'opus' } })
    await t.orchestrator.pollIssue(other)
    expect((await t.journal.listRuns(other)).runs[0]).toMatchObject({ profile: 'deepseek', model: 'deepseek-pro' })
    const told = (await readNotifications(world.journalRoot)).items.filter((item) => (item.title ?? '').startsWith('claude'))
    expect(told).toHaveLength(1)
    expect(told[0].message).toMatch(/claude.*rejected/)
    expect((await readAudit(world.journalRoot)).filter((event) => event.type === 'provider.fallback')).toHaveLength(1)
  })

  const EXPIRED = 'Failed to authenticate. API Error: 401 OAuth access token has expired. Re-authenticate to continue.'
  const GEMINI_OUT = 'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 66h7m54s.'

  /** A Test stage configured on claude · sonnet, falling back to deepseek and back. */
  async function configuredStage(first: object, quota?: Record<string, object>) {
    let now = new Date('2026-12-11T00:00:00Z')
    world = makeWorld({
      configPatch: (config) => {
        config.fallbacks = [
          { from: { profile: 'claude' }, to: { profile: 'deepseek', model: 'deepseek-pro' } },
          { from: { profile: 'deepseek' }, to: { profile: 'claude', model: 'sonnet' } },
        ]
      },
    })
    if (quota) {
      mkdirSync(world.journalRoot, { recursive: true })
      writeFileSync(join(world.journalRoot, 'provider-quota.json'), JSON.stringify(quota))
    }
    world.setScenario({ ...first, stepsByStage: { Test: [] } })
    const t = makeOrchestrator(world, { clock: () => now })
    harness = t
    await t.orchestrator.track(ref, { Test: { profile: 'claude', model: 'sonnet' } })
    await t.orchestrator.pollIssue(ref)
    const [run] = await runs()
    await waitUntil(async () => !(await t.runner.isAlive(run)))
    await t.orchestrator.checkLiveness()
    await t.orchestrator.pollIssue(ref)
    const later = async (ms: number) => {
      now = new Date(now.getTime() + ms)
      await t.orchestrator.pollIssue(ref)
    }
    return { t, later, now: () => now.getTime() }
  }

  const quotaFile = () => JSON.parse(readFileSync(join(world.journalRoot, 'provider-quota.json'), 'utf8')) as Record<string, { retryAt: number; kind?: string }>

  it('an expired access token retries the stage once on the same provider, which is not marked out', async () => {
    const { later } = await configuredStage({ exitCode: 1, result: { isError: true, text: EXPIRED } })
    world.setScenario({ stepsByStage: { Test: DONE_TEST, 'Test review': [] } })
    await later(61_000)
    await waitUntil(async () => (await runs()).length === 2)
    const [, retried] = await runs()
    expect(retried).toMatchObject({ profile: 'claude', model: 'sonnet' })
    expect(world.records()[1].argv).toContain('--resume')
    expect(existsSync(join(world.journalRoot, 'provider-quota.json')) ? quotaFile()['["claude",null]'] : undefined).toBeUndefined()
    expect((await readAudit(world.journalRoot)).some((event) => event.type === 'provider.fallback')).toBe(false)
  })

  it('an expired access token refused again on the retry is a rejected login: the stage moves to the fallback', async () => {
    const { t, later } = await configuredStage({ exitCode: 1, result: { isError: true, text: EXPIRED } })
    await later(61_000)
    await waitUntil(async () => (await runs()).length === 2)
    const [, retried] = await runs()
    await waitUntil(async () => !(await t.runner.isAlive(retried)))
    world.setScenario({ stepsByStage: { Test: DONE_TEST, 'Test review': [] } })
    await waitUntil(async () => {
      await later(1_000)
      await t.orchestrator.checkLiveness()
      return (await runs()).some((run) => run.profile === 'deepseek')
    })
    expect(quotaFile()['["claude",null]']).toMatchObject({ kind: 'auth' })
  })

  it('remembers a Gemini-style "Resets in 66h7m54s" until that reset', async () => {
    const { now } = await configuredStage({ exitCode: 1, result: { isError: true, text: GEMINI_OUT } })
    const [run] = await runs()
    const retryAt = quotaFile()['["claude","sonnet"]']?.retryAt ?? 0
    const ended = Date.parse(run.endedAt ?? '')
    expect(retryAt).toBeGreaterThanOrEqual(ended + (66 * 3600 + 7 * 60 + 54) * 1000)
    expect(retryAt).toBeLessThan(now() + 67 * 3_600_000)
  })

  it('a retry whose fallback is out returns to the configured provider once its outage is over', async () => {
    const start = Date.parse('2026-12-11T00:00:00Z')
    // claude rejected its login an hour ago and is probed again at 01:00; the stage starts on deepseek, which is out for 66h
    const { t, later } = await configuredStage(
      { exitCode: 1, result: { isError: true, text: GEMINI_OUT } },
      { '["claude",null]': { retryAt: start + 3_600_000, kind: 'auth' } },
    )
    const [first] = await runs()
    expect(first).toMatchObject({ profile: 'deepseek', model: 'deepseek-pro' })
    await later(61_000)
    await later(20 * 60_000)
    await sleep(200)
    expect(await runs()).toHaveLength(1) // every link is out: no session that fails at once
    world.setScenario({ stepsByStage: { Test: DONE_TEST, 'Test review': [] } })
    await later(40 * 60_000) // past 01:00: claude's outage is over
    await later(1_000)
    await waitUntil(async () => (await runs()).length === 2)
    const [, back] = await runs()
    expect(back).toMatchObject({ profile: 'claude', model: 'sonnet' })
    await waitUntil(async () => !(await t.runner.isAlive(back)))
    await waitUntil(async () => {
      await t.orchestrator.checkLiveness()
      return (await readAudit(world.journalRoot)).some((event) => event.type === 'provider.recovered')
    })
    expect(quotaFile()['["claude",null]']).toBeUndefined()
  })

  it('a retry with every link of its chain out waits for the earliest reset without launching, with one notice', async () => {
    const start = Date.parse('2026-12-11T00:00:00Z')
    const { later } = await configuredStage(
      { exitCode: 1, result: { isError: true, text: GEMINI_OUT } },
      { '["claude",null]': { retryAt: start + 5 * 3_600_000, kind: 'auth' } },
    )
    for (let i = 0; i < 12; i += 1) await later(20 * 60_000) // four hours of polls
    await sleep(200)
    expect(await runs()).toHaveLength(1)
    const audit = await readAudit(world.journalRoot)
    expect(audit.filter((event) => event.type === 'run.transient-retry')).toHaveLength(0)
    const waiting = (await readNotifications(world.journalRoot)).items.filter((item) => item.title?.includes('every model'))
    expect(waiting).toHaveLength(1)
    expect(waiting[0].message).toMatch(/claude/)
    world.setScenario({ stepsByStage: { Test: DONE_TEST, 'Test review': [] } })
    await later(61 * 60_000) // past the earliest reset (claude's, 05:00)
    await later(1_000)
    await waitUntil(async () => (await runs()).length === 2)
    expect((await runs())[1]).toMatchObject({ profile: 'claude', model: 'sonnet' })
  })

  it('continues a stage on the fallback model when its own is out of quota', async () => {
    const FAKE_AGY = new URL('./fakes/agy.mjs', import.meta.url).pathname
    let now = new Date('2026-11-13T09:00:00.000Z')
    world = makeWorld({ issueLabels: ['agent:ready-to-test'] })
    const limit = 'API Error: Request rejected (429) · you have reached your session usage limit'
    world.setScenario({ exitCode: 1, result: { isError: true, text: limit }, stepsByStage: { Test: [] } })
    const t = makeOrchestrator(world, { clock: () => now })
    harness = t
    t.config.fallbacks = [
      { from: { profile: 'claude', model: 'opus' }, to: { profile: 'ollama', model: 'kimi' } },
      { from: { profile: 'claude' }, to: { profile: 'google', model: 'gemini-4-argon', effort: 'high' } },
    ]
    t.config.profiles.google = { env: {}, name: 'google', harness: 'agy', command: FAKE_AGY }
    process.env.FAKE_AGY_RECORD = join(world.root, 'agy-record.json')
    await t.orchestrator.track(ref)
    await t.orchestrator.start()
    await waitUntil(async () => {
      const { runs } = await t.journal.listRuns(ref)
      return runs.length === 1 && runs[0].endedAt !== undefined
    }, 60_000)
    await t.orchestrator.pollIssue(ref)
    for (const step of [1_000, 61_000]) {
      now = new Date(now.getTime() + step)
      await t.orchestrator.pollIssue(ref)
    }
    await waitUntil(async () => (await t.journal.listRuns(ref)).runs.length === 2, 60_000)
    const next = (await t.journal.listRuns(ref)).runs.find((run) => run.profile === 'google')
    expect(next).toMatchObject({ harness: 'agy', model: 'gemini-4-argon', effort: 'high' })
    expect(next?.prompt).toContain('Continue the Test stage')
    await waitUntil(async () => (await t.journal.readStream(ref, next!.runId)).includes('"event":"result"'), 30_000)
    expect((await readAudit(world.journalRoot)).some((event) => event.type === 'provider.fallback')).toBe(true)
    delete process.env.FAKE_AGY_RECORD
  }, 90_000)
})

describe('S6.37 a stage that took its own label off and was interrupted', () => {
  const startOfClock = '2026-11-13T09:00:00.000Z'
  async function orphaned(eventAt: string) {
    let now = new Date(startOfClock)
    world = makeWorld({ issueLabels: ['agent:ready-to-test'] })
    // the Test stage's first move is to take its label off; then its process vanishes
    world.setScenario({ result: null, exitCode: 1, stepsByStage: { Test: [{ removeLabel: 'agent:ready-to-test' }] } })
    world.writeState((state) => {
      state.issues['42'].labelEvents = [{ at: eventAt, event: 'unlabeled', label: 'agent:ready-to-test' }]
    })
    const t = makeOrchestrator(world, { clock: () => now })
    harness = t
    await t.orchestrator.track(ref)
    await t.orchestrator.start()
    await waitUntil(async () => {
      const { runs } = await t.journal.listRuns(ref)
      return runs.length === 1 && runs[0].endedAt !== undefined
    }, 60_000)
    world.setScenario({ stepsByStage: { 'Test review': [], Test: DONE_TEST } })
    await t.orchestrator.pollIssue(ref)
    const later = async (ms: number): Promise<void> => {
      now = new Date(now.getTime() + ms)
      await t.orchestrator.pollIssue(ref)
    }
    return { t, later }
  }

  it('S6.37 puts the stage label back and resumes when the run itself took it off', async () => {
    const { later } = await orphaned('2026-11-13T09:00:00.500Z')
    expect(world.readState().issues['42'].labels).toEqual([])
    await later(1_000) // notices the run can be retried
    await later(61_000) // and the retry is due
    await waitUntil(() => world.records().length === 2, 60_000)
    expect(world.records()[1].argv).toContain('--resume')
    expect(world.writeCalls()).toContainEqual(['issue', 'edit', '42', '-R', 'o/r', '--add-label', 'agent:ready-to-test'])
    expect((await readAudit(world.journalRoot)).some((event) => event.type === 'run.label-restored')).toBe(true)
  })

  it('S6.37 leaves the issue alone when the label came off after the run ended', async () => {
    const { later } = await orphaned('2026-11-13T12:00:00.000Z')
    await later(1_000)
    await later(61_000)
    await sleep(300)
    expect(world.records()).toHaveLength(1)
    expect(world.writeCalls()).toEqual([])
  })
})

describe('a stage label is not put back on an item that handed off', () => {
  it('refuses to put the label back for a restart, and says why', async () => {
    world = makeWorld({ issueLabels: ['agent:ready-to-test'] })
    world.setScenario({ result: null, exitCode: 1, stepsByStage: { Test: [{ removeLabel: 'agent:ready-to-test' }] } })
    const t = makeOrchestrator(world)
    harness = t
    await t.orchestrator.track(ref)
    await t.orchestrator.start()
    await waitUntil(async () => (await runs())[0]?.endedAt !== undefined, 60_000)
    // the hand-off comment is there, its next label not (yet)
    world.writeState((state) => {
      state.issues['42'].comments = [{ body: '## Test: done', createdAt: new Date().toISOString() }]
    })
    await expect(t.orchestrator.restartStage(ref)).rejects.toThrow('already handed off')
    expect(world.writeCalls()).toEqual([])
    expect(world.records()).toHaveLength(1)
    const audit = await readAudit(world.journalRoot)
    expect(audit.find((event) => event.type === 'label.restore-skipped')?.message).toContain('already handed off')
  })
})

describe('two stage labels, one left behind', () => {
  it('takes off the label of the stage that handed off without claiming, and the item goes on', async () => {
    // A failed review adds the earlier stage and never removes its own label
    await startSession({
      issueLabels: ['agent:ready-to-test-review'],
      scenario: { stepsByStage: { 'Test review': [{ comment: '## Test review: failed' }, { addLabel: 'agent:ready-to-test' }], Test: [{ removeLabel: 'agent:ready-to-test' }, { sleep: 2000 }] } },
    })
    await waitForRunCount(2)
    expect((await runs()).map((run) => run.stage).sort()).toEqual(['Test', 'Test review'])
    expect(world.writeCalls()).toContainEqual(['issue', 'edit', '42', '-R', 'o/r', '--remove-label', 'agent:ready-to-test-review'])
    expect((await readAudit(world.journalRoot)).some((event) => event.type === 'label.stale-removed')).toBe(true)
  })
})

describe('S6.24 waiting repair', () => {
  it('uses the waiting handoff and the configured repair label', () => {
    const v2 = loadPipeline(new URL('../examples/acme.pipeline.v2.json', import.meta.url).pathname)
    const stage = v2.stages.find((candidate) => candidate.name === 'Test')
    if (!stage) throw new Error('no Test stage')
    const body = repairComment(
      {
        runId: 'run-1',
        kind: 'headless',
        stage: 'Test',
        sessionId: '11111111-1111-4111-8111-111111111111',
        cwd: '/repo',
        name: 'r#42 Test',
        startedAt: '2026-11-13T09:00:00.000Z',
        endedAt: '2026-11-13T09:10:00.000Z',
        result: { subtype: 'success', isError: false, numTurns: 1, durationMs: 1, costUsd: 0 },
      },
      stage,
      v2,
    )
    expect(body.startsWith('## Test: waiting')).toBe(true)
    expect(body).toContain('Remove `waiting`')
    expect(body).toContain('/resume')
  })
})

describe('S6.29 native GitHub dependencies', () => {
  function checker(initial: { blocked: boolean; unknown?: boolean; error?: string }) {
    const state = { ...initial }
    return {
      state,
      source: {
        check: async () => ({
          at: Date.now(),
          dependencies: [
            { ref: 'o/r#43', state: state.blocked ? ('OPEN' as const) : ('CLOSED' as const), resolved: !state.blocked },
          ],
          blockers: state.blocked ? ['o/r#43'] : [],
          unknown: state.unknown === true,
          ...(state.error ? { error: state.error } : {}),
        }),
      },
    }
  }

  it('holds a ready issue and starts it on the poll after its blocker closes', async () => {
    const mock = checker({ blocked: true })
    await startSession({
      issueLabels: ['agent:ready-to-test'],
      scenario: { stepsByStage: { Test: DONE_TEST } },
      dependencies: mock.source,
    })
    await waitForStatus('dependency', 'Test')
    expect(await runs()).toHaveLength(0)
    const view = await readOwnerView(world.journalRoot)
    expect(view?.issues.find((issue) => issue.issue === 'o/r#42')).toMatchObject({
      status: 'dependency',
      blockers: ['o/r#43'],
    })

    mock.state.blocked = false
    await waitUntil(async () => (await runs()).length === 1)
    expect((await runs())[0].stage).toBe('Test')
  })

  it('never clears a manual pause when the blockers resolve', async () => {
    const mock = checker({ blocked: true })
    const t = await startSession({
      issueLabels: ['agent:ready-to-test'],
      dependencies: mock.source,
    })
    await waitForStatus('dependency', 'Test')
    await t.orchestrator.pauseIssue(ref)
    await waitForStatus('paused', 'Test')
    mock.state.blocked = false
    await sleep(100)
    expect(await runs()).toHaveLength(0)
    expect(t.orchestrator.getStatus(ref)?.status).toBe('paused')
  })

  it('fails closed when the native check is unknown', async () => {
    const mock = checker({ blocked: false, unknown: true, error: 'gh unavailable' })
    await startSession({
      issueLabels: ['agent:ready-to-test'],
      dependencies: mock.source,
    })
    await waitForStatus('dependency', 'Test')
    expect(await runs()).toHaveLength(0)
    expect(await readOwnerView(world.journalRoot)).toMatchObject({
      issues: [
        expect.objectContaining({
          issue: 'o/r#42',
          status: 'dependency',
          message: expect.stringContaining('gh unavailable'),
        }),
      ],
    })
  })

  it('re-checks fresh at the start gate and stops a race', async () => {
    let calls = 0
    const source = {
      check: async () => {
        calls += 1
        const blocked = calls > 1
        return {
          at: Date.now(),
          dependencies: [],
          blockers: blocked ? ['o/r#43'] : [],
          unknown: false,
        }
      },
    }
    await startSession({
      issueLabels: ['agent:ready-to-test'],
      scenario: { stepsByStage: { Test: DONE_TEST } },
      dependencies: source,
    })
    await waitUntil(() => harness.orchestrator.getStatus(ref)?.status === 'dependency')
    expect(calls).toBeGreaterThan(1)
    expect(await runs()).toHaveLength(0)
  })
})

describe('S6.30 worker-owned autonomy after an owner restart', () => {
  it('runs an interactive Prepare headlessly when the worker still owns the issue', async () => {
    const v2 = loadPipeline(new URL('../examples/acme.pipeline.v2.json', import.meta.url).pathname)
    world = makeWorld({ issueLabels: ['stage:prepare'] })
    harness = makeOrchestrator(world, { pipeline: v2 })
    await writeWorkerState(world.journalRoot, {
      name: 'acme',
      project: 'Acme',
      status: 'running',
      pid: 0,
      active: [ref],
      parked: [],
      blocked: {},
      updatedAt: new Date().toISOString(),
    })
    await harness.orchestrator.track(ref)
    await harness.orchestrator.start()
    await waitUntil(async () => (await runs()).length === 1)
    expect((await runs())[0].stage).toBe('Prepare')
  })
})

describe('pipeline instances (phase 1)', () => {
  it('records the issue a collaborator holds as an issue-lifecycle instance and closes it when released', async () => {
    world = makeWorld({ issueLabels: ['agent:ready-to-test'] })
    harness = makeOrchestrator(world)
    const state = (active: IssueRef[]) => ({
      name: 'acme',
      project: 'Acme',
      role: 'issues' as const,
      status: 'running' as const,
      pid: 0,
      active,
      parked: [],
      blocked: {},
      updatedAt: new Date().toISOString(),
    })
    await writeWorkerState(world.journalRoot, state([ref]))
    await harness.orchestrator.track(ref)
    await harness.orchestrator.start()
    await waitUntil(async () => (await listInstances(world.journalRoot)).some((instance) => instance.key === 'o/r#42'))
    const [instance] = await listInstances(world.journalRoot)
    expect(instance).toMatchObject({ worker: 'acme', pipeline: 'issue-lifecycle', key: 'o/r#42' })
    expect(instance.state).not.toBe('done')
    await writeWorkerState(world.journalRoot, state([]))
    await waitUntil(async () => (await listInstances(world.journalRoot))[0]?.state === 'done', 20_000)
  }, 40_000)
})

describe('Team Manager triggers', () => {
  const waitingLabels = (pipeline: any) => {
    pipeline.labels = { waiting: ['waiting:human', 'waiting:decision'], pmWaiting: ['waiting:decision'], done: 'ready-for-human-review' }
  }
  async function teamWorld(labels: string[], prompts?: { humanReview?: string }, before?: () => Promise<void>): Promise<void> {
    world = makeWorld({ issueLabels: labels, pipelinePatch: waitingLabels })
    harness = makeOrchestrator(world)
    const workers = join(dirname(world.configPath), 'workers')
    mkdirSync(workers, { recursive: true })
    const base = { version: 1, project: 'Acme', projectId: 'acme', teamId: 'development', repos: ['r'], profile: 'claude', model: 'sonnet', pollSeconds: 30 }
    writeFileSync(join(workers, 'acme.json'), JSON.stringify({ ...base, maxActive: 1, maxWorking: 1 }))
    writeFileSync(join(workers, 'acme-manager.json'), JSON.stringify({ ...base, role: 'manager', maxActive: 1, maxWorking: 1 }))
    await saveProject(world.journalRoot, { name: 'Acme', owner: 'o', repos: ['r'] })
    await saveTeam(world.journalRoot, 'acme', { name: 'Development' })
    if (prompts) await saveTeamSettings(world.journalRoot, 'acme', 'development', { manager: { prompts } })
    const state = (name: string, role: 'issues' | 'manager', active: IssueRef[]) => ({
      name,
      project: 'Acme',
      projectId: 'acme',
      teamId: 'development',
      role,
      status: 'running' as const,
      pid: process.pid,
      active,
      parked: [],
      blocked: {},
      updatedAt: new Date().toISOString(),
    })
    await writeWorkerState(world.journalRoot, state('acme', 'issues', [ref]))
    await writeWorkerState(world.journalRoot, state('acme-manager', 'manager', []))
    if (before) await before()
    await harness.orchestrator.track(ref)
    await harness.orchestrator.start()
  }

  it('starts the review when the Contributor already let go of the item, with a Project Manager and a stopped team on the project', async () => {
    await teamWorld(['ready-for-human-review'], { humanReview: 'Team review of {issue}' }, async () => {
      const base = { project: 'Acme', projectId: 'acme', status: 'running' as const, pid: process.pid, parked: [], blocked: {}, updatedAt: new Date().toISOString() }
      await writeWorkerState(world.journalRoot, { ...base, name: 'acme', role: 'issues', teamId: 'development', active: [] } as any)
      await writeWorkerState(world.journalRoot, { ...base, name: 'acme-pm', role: 'pm', teamId: 'management', active: [] } as any)
      // another team's Contributor, stopped: not a candidate
      await writeWorkerState(world.journalRoot, { ...base, name: 'joao', role: 'issues', teamId: 'design', status: 'stopped', active: [] } as any)
    })
    const journal = new Journal(world.journalRoot)
    await waitUntil(async () => (await listInstances(world.journalRoot)).some((entry) => entry.pipeline === 'human-review'), 30_000)
    const instance = (await listInstances(world.journalRoot)).find((entry) => entry.pipeline === 'human-review')
    expect(instance).toMatchObject({ worker: 'acme-manager', key: 'o/r#42' })
    expect((await journal.listGenericRuns()).runs.length).toBe(1)
  }, 40_000)

  it('starts a full-auto session of the team for an issue in human review, with the team prompt', async () => {
    await teamWorld(['ready-for-human-review'], { humanReview: 'Team review of {issue}' })
    const journal = new Journal(world.journalRoot)
    await waitUntil(async () => (await journal.listGenericRuns()).runs.length === 1, 30_000)
    const [run] = (await journal.listGenericRuns()).runs
    expect(run.name).toMatch(/^TM · r#42 · review/)
    expect(run.team).toBe('development')
    expect(run.permissionMode).toBe('bypassPermissions')
    await waitUntil(() => world.records().length > 0)
    const argv = world.records()[0].argv
    expect(argv.join(' ')).toContain('Team review of o/r#42')
    expect(argv).toContain('bypassPermissions')
    const instance = (await listInstances(world.journalRoot)).find((entry) => entry.pipeline === 'human-review')
    expect(instance).toMatchObject({ worker: 'acme-manager', key: 'o/r#42' })
  }, 40_000)

  describe('on a provider that is out ', () => {
    const FAKE_AGY = new URL('./fakes/agy.mjs', import.meta.url).pathname
    const HOUR = 3_600_000
    const QUOTA = 'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 57h22m49s.'
    const quotaOf = () => (harness.orchestrator as unknown as { providerQuota: Map<string, { retryAt: number }> }).providerQuota
    /** The Team Manager runs on google · gemini-4-neon (agy), falling back to claude · sonnet. */
    const onGoogle = (out: boolean) => async () => {
      const workers = join(dirname(world.configPath), 'workers')
      const base = { version: 1, project: 'Acme', projectId: 'acme', teamId: 'development', repos: ['r'], pollSeconds: 30, role: 'manager', maxActive: 1, maxWorking: 1 }
      writeFileSync(join(workers, 'acme-manager.json'), JSON.stringify({ ...base, profile: 'google', model: 'gemini-4-neon' }))
      harness.config.profiles.google = { env: {}, name: 'google', harness: 'agy', command: FAKE_AGY }
      harness.config.fallbacks = [{ from: { profile: 'google' }, to: { profile: 'claude', model: 'sonnet' } }]
      if (out) quotaOf().set('["google","gemini-4-neon"]', { retryAt: Date.now() + 57 * HOUR })
    }
    afterEach(() => {
      delete process.env.FAKE_AGY_ERROR
      delete process.env.FAKE_AGY_RECORD
    })

    it('starts the review on the first link of the fallback chain that is not out', async () => {
      await teamWorld(['ready-for-human-review'], undefined, onGoogle(true))
      const journal = new Journal(world.journalRoot)
      await waitUntil(async () => (await journal.listGenericRuns()).runs.length === 1, 30_000)
      expect((await journal.listGenericRuns()).runs[0]).toMatchObject({ profile: 'claude', model: 'sonnet' })
    }, 40_000)

    it('a review that ends at once on a usage limit is not the item handled: it starts again on a model with room', async () => {
      process.env.FAKE_AGY_ERROR = QUOTA
      await teamWorld(['ready-for-human-review'], undefined, onGoogle(false))
      const journal = new Journal(world.journalRoot)
      await waitUntil(async () => (await journal.listGenericRuns()).runs.length === 2, 40_000)
      const runs = (await journal.listGenericRuns()).runs.sort((a, b) => a.startedAt.localeCompare(b.startedAt))
      expect(runs[0]).toMatchObject({ profile: 'google', model: 'gemini-4-neon', outcome: 'failed' })
      expect(runs[1]).toMatchObject({ profile: 'claude', model: 'sonnet', name: runs[0].name })
      expect(quotaOf().get('["google","gemini-4-neon"]')?.retryAt).toBeGreaterThan(Date.now() + 50 * HOUR)
      // The second run is the review's instance now, and the trigger is the second start's.
      await waitUntil(async () => (await listInstances(world.journalRoot)).some((entry) => entry.pipeline === 'human-review' && entry.runId === runs[1].runId), 10_000)
      expect((await readAudit(world.journalRoot)).filter((event) => event.type === 'pm.auto-started')).toHaveLength(2)
    }, 60_000)

    it('a reply to a review whose model is out starts it fresh on the fallback, with its prompt and the reply', async () => {
      await teamWorld(['ready-for-human-review'], { humanReview: 'Team review of {issue}' }, onGoogle(false))
      const journal = new Journal(world.journalRoot)
      await waitUntil(async () => (await journal.listGenericRuns()).runs.some((run) => run.endedAt !== undefined), 30_000)
      const [first] = (await journal.listGenericRuns()).runs
      quotaOf().set('["google","gemini-4-neon"]', { retryAt: Date.now() + 57 * HOUR })
      const before = world.records().length
      await (harness.orchestrator as unknown as { resumeGenericRun(runId: string, message?: string): Promise<unknown> }).resumeGenericRun(first.runId, 'The founders said yes.')
      await waitUntil(() => world.records().length > before, 30_000)
      const argv = world.records()[world.records().length - 1].argv
      expect(argv).not.toContain('--resume')
      const prompt = argv.join(' ')
      expect(prompt).toContain('Team review of o/r#42')
      expect(prompt).toContain('The founders said yes.')
      expect(prompt).toContain('stopped before it finished')
      const second = (await journal.listGenericRuns()).runs.find((run) => run.runId !== first.runId)
      expect(second).toMatchObject({ profile: 'claude', model: 'sonnet' })
    }, 60_000)
  })

  it('starts a decision session for a waiting label the pipeline lets a manager handle', async () => {
    await teamWorld(['waiting:decision'])
    const journal = new Journal(world.journalRoot)
    await waitUntil(async () => (await journal.listGenericRuns()).runs.length === 1, 30_000)
    await waitUntil(() => world.records().length > 0)
    expect(world.records()[0].argv.join(' ')).toMatch(/o\/r#42 .* is waiting at/)
    expect((await listInstances(world.journalRoot)).some((entry) => entry.pipeline === 'decide')).toBe(true)
  }, 40_000)

  const ownPipelines = (patch: { enabled?: boolean; prompt?: string; model?: string; maxInstances?: number; busy?: boolean }) => async () => {
    await saveWorkerPipelines('acme-manager', {
      version: 1,
      pipelines: [
        {
          id: 'review-mine',
          name: 'My review',
          enabled: patch.enabled ?? true,
          maxInstances: patch.maxInstances ?? 1,
          nodes: [
            { id: 'e', type: 'event', kind: 'start', source: 'github.status', filter: { status: 'human-review' } },
            { id: 's', type: 'step', kind: 'custom', name: 'My review', prompt: patch.prompt ?? 'x', resume: false, ...(patch.model ? { model: patch.model } : {}) },
          ],
          edges: [{ from: 'e', to: 's' }],
        },
      ],
    })
    if (patch.busy) {
      await openInstance(world.journalRoot, { worker: 'acme-manager', pipeline: 'review-mine', key: 'o/r#7', state: 'running', sessionName: 'PM · r#7 · human-review' })
    }
  }

  it('runs the step of the Team Manager\'s own pipeline: its prompt and its model', async () => {
    await teamWorld(['ready-for-human-review'], undefined, ownPipelines({ prompt: 'My own review of {issue}', model: 'custom-model-9' }))
    const journal = new Journal(world.journalRoot)
    await waitUntil(async () => (await journal.listGenericRuns()).runs.length === 1, 30_000)
    await waitUntil(() => world.records().length > 0)
    const line = world.records()[0].argv.join(' ')
    expect(line).toContain('My own review of o/r#42')
    expect(line).toContain('custom-model-9')
    expect((await listInstances(world.journalRoot)).find((entry) => entry.pipeline === 'review-mine')).toMatchObject({ key: 'o/r#42', node: 's' })
  }, 40_000)

  it('queues the issue, visibly, when the pipeline already runs as many sessions as it may', async () => {
    await teamWorld(['ready-for-human-review'], undefined, ownPipelines({ maxInstances: 1, busy: true }))
    await waitUntil(async () => (await listInstances(world.journalRoot)).some((entry) => entry.key === 'o/r#42' && entry.pipeline === 'review-mine'), 30_000)
    const queued = (await listInstances(world.journalRoot)).find((entry) => entry.key === 'o/r#42' && entry.pipeline === 'review-mine')
    expect(queued).toMatchObject({ state: 'waiting' })
    expect(queued?.waitingFor).toMatch(/queued: 1 of 1/)
    expect((await new Journal(world.journalRoot).listGenericRuns()).runs).toHaveLength(0)
  }, 40_000)

  it('starts nothing when the pipeline that would handle the state is switched off', async () => {
    await teamWorld(['ready-for-human-review'], undefined, ownPipelines({ enabled: false }))
    await waitUntil(async () => (await listInstances(world.journalRoot)).some((entry) => entry.pipeline === 'issue-lifecycle'), 30_000)
    expect((await new Journal(world.journalRoot).listGenericRuns()).runs).toHaveLength(0)
  }, 40_000)

  it('starts nothing for a wait only a human can answer', async () => {
    await teamWorld(['waiting:human'])
    await waitUntil(async () => (await listInstances(world.journalRoot)).some((entry) => entry.pipeline === 'issue-lifecycle'), 30_000)
    expect((await new Journal(world.journalRoot).listGenericRuns()).runs).toHaveLength(0)
  }, 40_000)
})

describe('Collaborator pipelines', () => {
  async function collaboratorRun(saved: boolean, bot = false): Promise<string> {
    world = makeWorld({ issueLabels: ['agent:ready-to-test'] })
    if (bot) writeSlackBotToken('xoxb-test-bot-token')
    harness = makeOrchestrator(world)
    const workers = join(dirname(world.configPath), 'workers')
    mkdirSync(workers, { recursive: true })
    writeFileSync(join(workers, 'acme.json'), JSON.stringify({ version: 1, project: 'Acme', repos: ['r'], profile: 'claude', model: 'sonnet', maxActive: 1, maxWorking: 1, pollSeconds: 30 }))
    if (saved) {
      await saveWorkerPipelines('acme', {
        version: 1,
        pipelines: [
          {
            id: 'mine',
            name: 'Mine',
            enabled: true,
            maxInstances: 1,
            nodes: [
              { id: 'e', type: 'event', kind: 'start', source: 'github.label', filter: { label: 'agent:ready-to-test' } },
              { id: 's', type: 'step', kind: 'test', name: 'Test', prompt: 'My own test step for {repo}#{number} at {stage}', resume: false, model: 'step-model-7' },
            ],
            edges: [{ from: 'e', to: 's' }],
          },
        ],
      })
    }
    await writeWorkerState(world.journalRoot, {
      name: 'acme',
      project: 'Acme',
      role: 'issues',
      status: 'running',
      pid: 0,
      active: [ref],
      parked: [],
      blocked: {},
      updatedAt: new Date().toISOString(),
    })
    await harness.orchestrator.track(ref)
    await harness.orchestrator.start()
    await waitUntil(() => world.records().length > 0, 30_000)
    return world.records()[0].argv.join(' ')
  }

  it('runs a stage with the prompt and model of the collaborator\'s own pipeline step', async () => {
    const line = await collaboratorRun(true)
    expect(line).toContain('My own test step for r#42 at Test')
    expect(line).toContain('step-model-7')
  }, 40_000)

  it('gives a collaborator\'s stage session the Slack tool when the bot token is saved, and not otherwise', async () => {
    const without = await collaboratorRun(false)
    expect(without).not.toContain('--mcp-config')
    await harness.orchestrator.stop()
    world.cleanup()
    const line = await collaboratorRun(false, true)
    expect(line).toContain('--mcp-config')
    const file = line.split(' ')[line.split(' ').indexOf('--mcp-config') + 1]
    const servers = JSON.parse(readFileSync(file, 'utf8')).mcpServers
    expect(servers['softdev-slack'].env.SOFTDEV_WORKER).toBe('acme')
    expect(line).not.toContain('--strict-mcp-config')
  }, 60_000)

  it('keeps the repo stage when the collaborator has no pipeline of its own', async () => {
    const line = await collaboratorRun(false)
    expect(line).not.toContain('My own test step')
    expect(line).not.toContain('step-model-7')
  }, 40_000)
})

describe('Slack requests to a Team Manager', () => {
  class FakeSlackSocket {
    onopen?: () => void
    onmessage?: (event: { data: unknown }) => void
    onclose?: () => void
    onerror?: () => void
    sent: string[] = []
    send(data: string): void {
      this.sent.push(data)
    }
    close(): void {
      this.onclose?.()
    }
    message(event: Record<string, unknown>): void {
      const id = `Ev${Math.random().toString(36).slice(2)}`
      this.onmessage?.({
        data: JSON.stringify({ type: 'events_api', envelope_id: id, payload: { event_id: id, event: { type: 'message', channel: 'CTEAMDEV001', ts: '500.1', user: 'U1', ...event } } }),
      })
    }
  }

  const saved = { ready: process.env.FAKE_TMUX_READY, log: process.env.FAKE_TMUX_LOG }
  let socket: FakeSlackSocket | undefined

  async function slackWorld(options: { reviewWakeIntervalMs?: number; managerRunning?: boolean; label?: string; issues?: Record<string, { title: string; labels: string[] }>; nextWorkIntervalMs?: number; signalsIntervalMs?: number; teamSettings?: Record<string, unknown>; decisionFetch?: typeof fetch; slackApi?: SlackApi; prepare?: () => Promise<void>; pipelinePatch?: (pipeline: any) => void; configPatch?: (config: Record<string, unknown>) => void } = {}): Promise<void> {
    socket = undefined
    world = makeWorld({ issueLabels: options.label ? [options.label] : [], ...(options.issues ? { issues: options.issues } : {}), ...(options.configPatch ? { configPatch: options.configPatch } : {}), pipelinePatch: (pipeline: any) => {
      pipeline.labels = { waiting: ['waiting:human', 'waiting:decision'], pmWaiting: ['waiting:decision'], done: 'ready-for-human-review' }
      options.pipelinePatch?.(pipeline)
    } })
    harness = makeOrchestrator(world, {
      ...(options.nextWorkIntervalMs !== undefined ? { nextWorkIntervalMs: options.nextWorkIntervalMs } : {}),
      ...(options.reviewWakeIntervalMs !== undefined ? { reviewWakeIntervalMs: options.reviewWakeIntervalMs } : {}),
      ...(options.signalsIntervalMs !== undefined ? { signalsIntervalMs: options.signalsIntervalMs } : {}),
      ...(options.decisionFetch ? { decisionFetch: options.decisionFetch } : {}),
      ...(options.slackApi ? { slackApi: options.slackApi } : {}),
      slack: {
        openConnection: async () => 'wss://fake',
        socket: () => {
          socket = new FakeSlackSocket()
          queueMicrotask(() => socket?.onopen?.())
          return socket as never
        },
        backoffMs: [1],
      },
    })
    const workers = join(dirname(world.configPath), 'workers')
    mkdirSync(workers, { recursive: true })
    const base = { version: 1, project: 'Acme', projectId: 'acme', teamId: 'development', repos: ['r'], profile: 'claude', model: 'sonnet', pollSeconds: 30, maxActive: 1, maxWorking: 1 }
    writeFileSync(join(workers, 'acme.json'), JSON.stringify(base))
    writeFileSync(join(workers, 'acme-manager.json'), JSON.stringify({ ...base, role: 'manager' }))
    await saveProject(world.journalRoot, { name: 'Acme', owner: 'o', repos: ['r'], slackChannel: 'CPROJECT001' })
    await saveTeam(world.journalRoot, 'acme', { name: 'Development' })
    await saveTeamSettings(world.journalRoot, 'acme', 'development', { slackChannel: 'CTEAMDEV001', ...(options.teamSettings ?? {}) })
    const state = (name: string, role: 'issues' | 'manager', active: IssueRef[], status: 'running' | 'paused') => ({
      name, project: 'Acme', projectId: 'acme', teamId: 'development', role, status, pid: process.pid, active, parked: [], blocked: {}, updatedAt: new Date().toISOString(),
    })
    await writeWorkerState(world.journalRoot, state('acme', 'issues', [ref], 'running'))
    await writeWorkerState(world.journalRoot, state('acme-manager', 'manager', [], options.managerRunning === false ? 'paused' : 'running'))
    writeSlackToken('xapp-test-token')
    if (options.prepare) await options.prepare()
    await harness.orchestrator.track(ref)
    await harness.orchestrator.start()
    await waitUntil(() => socket?.onmessage !== undefined, 30_000)
  }

  afterEach(() => {
    for (const [key, value] of Object.entries({ FAKE_TMUX_READY: saved.ready, FAKE_TMUX_LOG: saved.log })) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })

  it('tells the Team Manager in the item\'s thread, once, about two stage labels it cannot settle', async () => {
    const posts: Record<string, unknown>[] = []
    const slackApi: SlackApi = async (method, params) => {
      if (method === 'chat.postMessage') posts.push(params as Record<string, unknown>)
      return { ok: true, ts: '900.1' } as never
    }
    await slackWorld({ slackApi, prepare: async () => {
      writeSlackBotToken('xoxb-test-bot-token')
      world.writeState((state) => { state.issues['42'].labels = ['agent:ready-to-test', 'agent:ready-to-implement'] })
    } })
    const said = () => posts.filter((post) => String(post.text).includes('two stage labels'))
    await waitUntil(() => said().length === 1, 30_000)
    expect(said()[0].channel).toBe('CTEAMDEV001')
    await waitUntil(async () => (await new Journal(world.journalRoot).listGenericRuns()).runs.length === 1, 30_000)
    await harness.orchestrator.pollIssue(ref)
    expect(said()).toHaveLength(1)
    expect(harness.orchestrator.getStatus(ref)?.status).toBe('invalid')
    expect(world.writeCalls()).toEqual([])
  }, 60_000)

  it('starts the Team Manager\'s request pipeline for "@TM <issue> <question>" in the team channel, and records the thread', async () => {
    await slackWorld()
    socket!.message({ text: '@TM o/r#42 should we split this?', ts: '500.1' })
    const journal = new Journal(world.journalRoot)
    await waitUntil(async () => (await journal.listGenericRuns()).runs.length === 1, 30_000)
    await waitUntil(() => world.records().length > 0)
    const line = world.records()[0].argv.join(' ')
    expect(line).toContain('should we split this?')
    expect(line).toContain('thread 500.1')
    const [run] = (await journal.listGenericRuns()).runs
    expect(run.name).toBe('TM · r#42 · request')
    expect(run.team).toBe('development')
    const instance = (await listInstances(world.journalRoot)).find((entry) => entry.pipeline === 'default' && entry.key === 'o/r#42')
    expect(instance).toMatchObject({ worker: 'acme-manager', key: 'o/r#42', state: 'running', slack: { channel: 'CTEAMDEV001', threadTs: '500.1' }, runId: run.runId })
  }, 60_000)

  it('routes a plain reply in a thread a collaborator started to that collaborator, with the Team Manager off', async () => {
    await slackWorld({ label: 'agent:ready-to-test', managerRunning: false })
    world.setScenario({
      stepsByStage: { Test: [{ comment: '## Test: blocked, asked in Slack' }, { removeLabel: 'agent:ready-to-test' }, { addLabel: 'waiting:human' }] },
      result: { text: 'waiting' },
    })
    const journal = new Journal(world.journalRoot)
    await waitUntil(async () => (await journal.listRuns(ref)).runs.some((run) => run.endedAt !== undefined), 30_000)
    const before = world.records().length
    // the collaborator asks the (absent) TM in the team channel; nobody addresses the reply to anyone
    socket!.message({ text: '@TM o/r#42 I am blocked, which option?', ts: '900.1', bot_id: 'B1', username: 'acme', user: undefined })
    socket!.message({ text: 'go with option B', ts: '900.2', thread_ts: '900.1', user: 'U9' })
    await waitUntil(() => world.records().length > before, 30_000)
    const resumed = world.records()[world.records().length - 1].argv.join(' ')
    expect(resumed).toContain('go with option B')
    expect(resumed).toContain('<@U9>')
    // the collaborator's own follow-up in its thread is not delivered back to it
    const after = world.records().length
    socket!.message({ text: 'thanks, continuing', ts: '900.3', thread_ts: '900.1', bot_id: 'B1', username: 'acme', user: undefined })
    await new Promise((resolve) => setTimeout(resolve, 600))
    expect(world.records().length).toBe(after)
  }, 60_000)

  it('routes a plain reply in a thread the Team Manager started (asking the PM) to the Team Manager\'s session', async () => {
    process.env.FAKE_TMUX_READY = '1'
    await slackWorld()
    process.env.FAKE_TMUX_LOG = join(world.journalRoot, 'tmux.log')
    socket!.message({ text: '@TM o/r#42 need a decision', ts: '950.1', user: 'U1' })
    await waitUntil(async () => (await new Journal(world.journalRoot).listGenericRuns()).runs.length === 1, 30_000)
    // the Team Manager escalates in a thread of its own; the PM answers without addressing anyone
    socket!.message({ text: '@pm o/r#42 should we split it?', ts: '960.1', bot_id: 'B1', username: 'acme-manager', user: undefined })
    socket!.message({ text: 'yes, split it in two', ts: '960.2', thread_ts: '960.1', user: 'UPM' })
    await waitUntil(() => existsSync(process.env.FAKE_TMUX_LOG as string) && readFileSync(process.env.FAKE_TMUX_LOG as string, 'utf8').includes('yes, split it in two'), 30_000)
    expect(readFileSync(process.env.FAKE_TMUX_LOG as string, 'utf8')).toContain('<@UPM>')
  }, 60_000)

  it('gives a reply to the session that asked even when that session was started by another thread', async () => {
    process.env.FAKE_TMUX_READY = '1'
    await slackWorld()
    process.env.FAKE_TMUX_LOG = join(world.journalRoot, 'tmux.log')
    // the Team Manager's session comes from a request with no issue (its own thread) ...
    socket!.message({ text: '@TM pls select more issues to be addressed', ts: '955.1', user: 'U1' })
    await waitUntil(async () => (await new Journal(world.journalRoot).listGenericRuns()).runs.length === 1, 30_000)
    // ... and asks the PM in a new thread about an issue; the PM answers there without addressing anyone
    socket!.message({ text: '@pm o/r#42 do you agree with this list?', ts: '965.1', bot_id: 'B1', username: 'acme-manager', user: undefined })
    socket!.message({ text: 'Agreed, with one correction', ts: '965.2', thread_ts: '965.1', user: 'UPM' })
    await waitUntil(() => existsSync(process.env.FAKE_TMUX_LOG as string) && readFileSync(process.env.FAKE_TMUX_LOG as string, 'utf8').includes('Agreed, with one correction'), 30_000)
    expect((await readAudit(world.journalRoot)).some((event) => event.type === 'slack.noted')).toBe(false)
  }, 60_000)

  it('types a reply into the conversation resumed under a newer run, instead of starting it twice', async () => {
    process.env.FAKE_TMUX_READY = '1'
    await slackWorld()
    process.env.FAKE_TMUX_LOG = join(world.journalRoot, 'tmux.log')
    socket!.message({ text: '@TM pls select more issues to be addressed', ts: '956.1', user: 'U1' })
    const journal = new Journal(world.journalRoot)
    await waitUntil(async () => (await journal.listGenericRuns()).runs.length === 1, 30_000)
    const [first] = (await journal.listGenericRuns()).runs
    // resumed from the console: a new run of the same conversation; the thread's record still names the first run
    await journal.updateGenericRun(first.runId, { endedAt: new Date().toISOString() })
    harness.orchestrator['liveGeneric'].delete(first.runId)
    await harness.orchestrator['resumeGenericRun'](first.runId)
    await waitUntil(async () => (await journal.listGenericRuns()).runs.length === 2, 30_000)
    socket!.message({ text: 'one more thing for you', ts: '956.2', thread_ts: '956.1', user: 'U1' })
    await waitUntil(() => existsSync(process.env.FAKE_TMUX_LOG as string) && readFileSync(process.env.FAKE_TMUX_LOG as string, 'utf8').includes('one more thing for you'), 30_000)
    expect((await journal.listGenericRuns()).runs).toHaveLength(2)
    expect((await readAudit(world.journalRoot)).some((event) => event.type === 'slack.error')).toBe(false)
  }, 60_000)

  it('continues the conversation of a thread even after the issue moved on and its record was closed', async () => {
    process.env.FAKE_TMUX_READY = '1'
    await slackWorld()
    process.env.FAKE_TMUX_LOG = join(world.journalRoot, 'tmux.log')
    socket!.message({ text: '@TM o/r#42 please break this down', ts: '957.1', user: 'U1' })
    const journal = new Journal(world.journalRoot)
    await waitUntil(async () => (await journal.listGenericRuns()).runs.length === 1, 30_000)
    await waitUntil(async () => (await listInstances(world.journalRoot)).some((entry) => entry.worker === 'acme-manager' && entry.key === 'o/r#42' && entry.runId), 30_000)
    const record = (await listInstances(world.journalRoot)).find((entry) => entry.worker === 'acme-manager' && entry.key === 'o/r#42' && entry.runId)
    await closeInstance(world.journalRoot, record!.id)
    socket!.message({ text: '@TM o/r#42 thanks, and one more check', ts: '957.2', thread_ts: '957.1', user: 'U1' })
    await waitUntil(() => existsSync(process.env.FAKE_TMUX_LOG as string) && readFileSync(process.env.FAKE_TMUX_LOG as string, 'utf8').includes('one more check'), 30_000)
    expect((await journal.listGenericRuns()).runs).toHaveLength(1)
  }, 60_000)

  it('gives a reply in a thread a manager started without an issue to that manager\'s session', async () => {
    process.env.FAKE_TMUX_READY = '1'
    await slackWorld()
    process.env.FAKE_TMUX_LOG = join(world.journalRoot, 'tmux.log')
    socket!.message({ text: '@TM pls select more issues to be addressed', ts: '958.1', user: 'U1' })
    await waitUntil(async () => (await new Journal(world.journalRoot).listGenericRuns()).runs.length === 1, 30_000)
    socket!.message({ text: '@pm which of these should come first?', ts: '968.1', bot_id: 'B1', username: 'acme-manager', user: undefined })
    socket!.message({ text: 'the sign-in first', ts: '968.2', thread_ts: '968.1', user: 'UPM' })
    await waitUntil(() => existsSync(process.env.FAKE_TMUX_LOG as string) && readFileSync(process.env.FAKE_TMUX_LOG as string, 'utf8').includes('the sign-in first'), 30_000)
    expect((await readAudit(world.journalRoot)).some((event) => event.type === 'slack.ignored')).toBe(false)
  }, 60_000)

  describe('a human-review session that stopped before the checks were green', () => {
    const green = (extra: Record<string, unknown> = {}) => ({
      number: 7, title: 'A change', state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', reviewDecision: 'APPROVED',
      baseRefName: 'dev', headRefName: '42-a-change', updatedAt: '2026-12-11T10:00:00Z', body: 'Closes #42\n\n## Follow-ups\nNone.',
      statusCheckRollup: [{ name: 'pipeline', status: 'COMPLETED', conclusion: 'SUCCESS' }, { name: 'gitleaks', status: 'COMPLETED', conclusion: 'SUCCESS' }],
      ...extra,
    })
    const queued = { name: 'pipeline', status: 'QUEUED', conclusion: '' }

    async function endedReview(checks: unknown[]): Promise<{ journal: Journal; instanceId: string }> {
      process.env.FAKE_TMUX_READY = '1'
      await slackWorld({
        label: 'ready-for-human-review',
        reviewWakeIntervalMs: 1,
        prepare: async () => {
          world.writeState((state) => {
            state.issues['42'].linkedPrs = [7]
            state.pullRequests = { '7': green({ statusCheckRollup: checks }) as never }
          })
        },
      })
      process.env.FAKE_TMUX_LOG = join(world.journalRoot, 'tmux.log')
      const journal = new Journal(world.journalRoot)
      await waitUntil(async () => (await journal.listGenericRuns()).runs.length === 1, 30_000)
      const [run] = (await journal.listGenericRuns()).runs
      await waitUntil(async () => (await listInstances(world.journalRoot)).some((entry) => entry.pipeline === 'human-review' && entry.runId === run.runId), 30_000)
      // the session ends on "checks not finished"; the instance stays waiting
      await journal.updateGenericRun(run.runId, { endedAt: new Date().toISOString() })
      harness.orchestrator['liveGeneric'].delete(run.runId)
      const instance = (await listInstances(world.journalRoot)).find((entry) => entry.pipeline === 'human-review' && entry.runId === run.runId)!
      return { journal, instanceId: instance.id }
    }
    const wakes = async () => (await readAudit(world.journalRoot)).filter((event) => event.type === 'review.woken')

    it('is not woken while the checks are still queued', async () => {
      await endedReview([queued, { name: 'gitleaks', status: 'COMPLETED', conclusion: 'SUCCESS' }])
      await harness.orchestrator['checkPmTriggers']()
      await new Promise((resolve) => setTimeout(resolve, 800))
      expect(await wakes()).toHaveLength(0)
    }, 60_000)

    it('is resumed once when the checks turn green, and not again on the next polls', async () => {
      const { journal } = await endedReview([queued, { name: 'gitleaks', status: 'COMPLETED', conclusion: 'SUCCESS' }])
      await harness.orchestrator['checkPmTriggers']()
      world.writeState((state) => {
        state.pullRequests = { '7': green() as never }
      })
      await harness.orchestrator['checkPmTriggers']()
      await waitUntil(() => existsSync(process.env.FAKE_TMUX_LOG as string) && readFileSync(process.env.FAKE_TMUX_LOG as string, 'utf8').includes('Required checks are green; merge.'), 30_000)
      const [event] = await wakes()
      expect(event).toMatchObject({ actor: 'owner', worker: 'acme-manager', issue: 'o/r#42' })
      expect(event.message).toContain('Required checks are green; merge.')
      await harness.orchestrator['checkPmTriggers']()
      await harness.orchestrator['checkPmTriggers']()
      expect(await wakes()).toHaveLength(1)
      expect((await journal.listGenericRuns()).runs.length).toBeGreaterThanOrEqual(1)
    }, 90_000)

    it('is woken again when what it must do changes (behind, then a failed check)', async () => {
      await endedReview([queued, { name: 'gitleaks', status: 'COMPLETED', conclusion: 'SUCCESS' }])
      world.writeState((state) => {
        state.pullRequests = { '7': green({ mergeStateStatus: 'BEHIND' }) as never }
      })
      await harness.orchestrator['checkPmTriggers']()
      await waitUntil(async () => (await wakes()).length === 1, 30_000)
      expect((await wakes())[0].message).toContain('behind dev')
      // it ends again (the fake session is short); a check fails
      await waitUntil(async () => {
        await harness.orchestrator['checkPmTriggers']()
        return (await listInstances(world.journalRoot)).some((entry) => entry.pipeline === 'human-review' && entry.state === 'waiting')
      }, 30_000)
      world.writeState((state) => {
        state.pullRequests = { '7': green({ statusCheckRollup: [{ name: 'pipeline', status: 'COMPLETED', conclusion: 'FAILURE' }] }) as never }
      })
      await harness.orchestrator['checkPmTriggers']()
      await waitUntil(async () => (await wakes()).length === 2, 30_000)
      expect((await wakes())[1].message).toContain('A check failed: pipeline')
    }, 90_000)

    it('receives a reply in the item\'s thread whoever opened it, while it waits', async () => {
      await endedReview([queued])
      await harness.orchestrator['checkPmTriggers']()
      // the Contributor opened the thread about the item and asked; a person answers without naming the stage
      socket!.message({ text: 'o/r#42 Waiting on the review: which option?', ts: '700.1', bot_id: 'B1', username: 'acme', user: undefined })
      socket!.message({ text: 'merge it when the checks are done', ts: '700.2', thread_ts: '700.1', user: 'U9' })
      await waitUntil(async () => (await readAudit(world.journalRoot)).some((event) => event.type === 'review.reply-delivered'), 30_000)
      await waitUntil(() => existsSync(process.env.FAKE_TMUX_LOG as string) && readFileSync(process.env.FAKE_TMUX_LOG as string, 'utf8').includes('merge it when the checks are done'), 30_000)
      expect((await new Journal(world.journalRoot).listGenericRuns()).runs.every((run) => !run.name.endsWith('· request'))).toBe(true)
    }, 90_000)
  })

  it('logs which pipeline a Slack request started by the rule, and the decision model answer in shadow', async () => {
    const asked: unknown[] = []
    const decisionFetch = (async (_url: string, init: { body: string }) => {
      asked.push(JSON.parse(init.body))
      return { json: async () => ({ choice: 'select-batch', route: 'auto', confidence: 0.8 }) }
    }) as unknown as typeof fetch
    await slackWorld({ decisionFetch })
    harness.orchestrator['deps'].config.deciderUrl = 'http://decider.test/decide'
    socket!.message({ text: '@TM choose the next work for the sprint', ts: '985.1', user: 'U1' })
    const { readDecisions } = await import('../src/core/decisions')
    await waitUntil(async () => (await readDecisions(world.journalRoot)).length === 1, 30_000)
    const [decision] = await readDecisions(world.journalRoot)
    expect(decision).toMatchObject({ kind: 'slack-pipeline', worker: 'acme-manager', rule: 'select-batch', model: { choice: 'select-batch', route: 'auto' } })
    expect(decision.choices.map((choice) => choice.id)).toContain('human-review')
    expect(asked).toHaveLength(1)
  }, 60_000)

  for (const mode of ['shadow', 'use'] as const) {
    it(`asks the decision model whether a Slack request is a small job (${mode})`, async () => {
      const decisionFetch = (async (_url: string, init: { body: string }) => {
        const question = JSON.parse(init.body) as { choices: { id: string }[] }
        const tier = question.choices.some((choice) => choice.id === 'cheap')
        return { json: async () => (tier ? { choice: 'cheap', route: 'auto', confidence: 0.9 } : { choice: null, route: 'review' }) }
      }) as unknown as typeof fetch
      await slackWorld({
        decisionFetch,
        prepare: async () => {
          const workers = join(dirname(world.configPath), 'workers')
          const config = JSON.parse(readFileSync(join(workers, 'acme-manager.json'), 'utf8'))
          writeFileSync(join(workers, 'acme-manager.json'), JSON.stringify({ ...config, light: { profile: 'claude', model: 'haiku' } }))
        },
      })
      harness.orchestrator['deps'].config.deciderUrl = 'http://decider.test/decide'
      if (mode === 'use') harness.orchestrator['deps'].config.tierDecider = 'use'
      socket!.message({ text: '@TM is the sprint issue still open?', ts: '986.1', user: 'U1' })
      const { readDecisions } = await import('../src/core/decisions')
      await waitUntil(async () => (await readDecisions(world.journalRoot)).some((record) => record.kind === 'tier'), 30_000)
      const tier = (await readDecisions(world.journalRoot)).find((record) => record.kind === 'tier')
      expect(tier).toMatchObject({ worker: 'acme-manager', rule: 'normal', model: { choice: 'cheap', route: 'auto' } })
      expect(Boolean(tier?.used)).toBe(mode === 'use')
      await waitUntil(() => world.records().length > 0)
      const argv = world.records()[0].argv
      expect(argv[argv.indexOf('--model') + 1]).toContain(mode === 'use' ? 'haiku' : 'sonnet')
      expect(argv.join(' ').includes('This session is a quick look')).toBe(mode === 'use')
    }, 60_000)
  }

  it('ends a session it started for an AI-driven worker once it answered and stayed quiet for ten minutes', async () => {
    await slackWorld()
    const journal = new Journal(world.journalRoot)
    const make = (name: string, worker: string) => journal.createGenericRun({ kind: 'generic', name, sessionId: `sid-${name}`, cwd: world.repoPath, startedAt: new Date().toISOString(), launch: { worker } } as never)
    const quiet = await make('TM request', 'acme-manager')
    const recent = await make('TM other', 'acme-manager')
    const orchestrator = harness.orchestrator as unknown as { liveGeneric: Map<string, unknown>; closeIdleAutomatedSessions(): Promise<void> }
    orchestrator.liveGeneric.set(quiet.runId, quiet)
    orchestrator.liveGeneric.set(recent.runId, recent)
    const dir = join(process.env.CLAUDE_CONFIG_DIR as string, 'projects', 'any')
    mkdirSync(dir, { recursive: true })
    const answered = `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Done.' }] } })}\n`
    for (const run of [quiet, recent]) writeFileSync(join(dir, `${run.sessionId}.jsonl`), answered)
    const old = (Date.now() - 20 * 60_000) / 1000
    utimesSync(join(dir, `${quiet.sessionId}.jsonl`), old, old)
    await orchestrator.closeIdleAutomatedSessions()
    expect((await journal.readGenericRun(quiet.runId))).toMatchObject({ outcome: 'completed' })
    expect((await journal.readGenericRun(quiet.runId)).endedAt).toBeDefined()
    expect((await journal.readGenericRun(recent.runId)).endedAt).toBeUndefined()
    expect((await readAudit(world.journalRoot)).some((event) => event.type === 'session.idle-closed')).toBe(true)
  }, 60_000)

  it('records a Project Manager question in the escalations channel and brings a founder answer back to it', async () => {
    await slackWorld()
    const workers = join(dirname(world.configPath), 'workers')
    writeFileSync(join(workers, 'acme-pm.json'), JSON.stringify({ version: 1, role: 'pm', project: 'Acme', projectId: 'acme', teamId: 'management', repos: ['r'], profile: 'claude', model: 'sonnet', persona: { name: 'Nova', handle: 'elon' } }))
    await writeWorkerState(world.journalRoot, { name: 'acme-pm', displayName: 'Nova', project: 'Acme', projectId: 'acme', teamId: 'management', role: 'pm', status: 'running', pid: process.pid, active: [], parked: [], blocked: {}, updatedAt: new Date().toISOString() })
    const { savePeople, readEscalations } = await import('../src/core/people')
    await savePeople(world.journalRoot, { escalationsChannel: 'CESC0000001', people: [{ name: 'Alex', slackUserId: 'U0ALEXDOE', role: 'Founder' }] })
    socket!.message({ channel: 'CESC0000001', text: '<@U0ALEXDOE> o/r#42 may the sprint take this new dependency?', ts: '997.1', bot_id: 'B1', username: 'Nova', user: undefined })
    await waitUntil(async () => (await readEscalations(world.journalRoot)).length === 1, 30_000)
    expect((await readEscalations(world.journalRoot))[0]).toMatchObject({ worker: 'acme-pm', issue: 'o/r#42', text: 'o/r#42 may the sprint take this new dependency?' })
    expect((await readNotifications(world.journalRoot)).items.some((item) => item.kind === 'escalation' && /Nova asks you/.test(item.title ?? ''))).toBe(true)
    // the founder answers in the thread: a session of the Project Manager starts with the answer
    socket!.message({ channel: 'CESC0000001', text: 'No, keep it for Sprint 3.', ts: '997.2', thread_ts: '997.1', user: 'U0ALEXDOE' })
    const journal = new Journal(world.journalRoot)
    await waitUntil(async () => (await journal.listGenericRuns()).runs.length === 1, 30_000)
    await waitUntil(() => world.records().length > 0)
    const line = world.records()[0].argv.join(' ')
    expect(line).toContain('No, keep it for Sprint 3.')
    expect(line).toContain('may the sprint take this new dependency?')
    expect((await readEscalations(world.journalRoot))[0].answeredBy).toBe('<@U0ALEXDOE>')
  }, 60_000)

  it('holds a review whose pull request changes what is decided above the team until a founder answers, then reviews with the answer', async () => {
    const posted: Record<string, string>[] = []
    const slackApi: SlackApi = async (method, params) => {
      if (method === 'chat.postMessage') posted.push(params)
      return method === 'chat.postMessage' ? { ok: true, ts: '998.1', channel: params.channel } : { ok: true, messages: [] }
    }
    const savedBot = process.env.SOFTDEV_SLACK_BOT_TOKEN
    process.env.SOFTDEV_SLACK_BOT_TOKEN = 'xoxb-test'
    try {
      await slackWorld({
        label: 'ready-for-human-review',
        slackApi,
        prepare: async () => {
          const { savePeople } = await import('../src/core/people')
          await savePeople(world.journalRoot, { escalationsChannel: 'CESC0000001', people: [{ name: 'Alex', slackUserId: 'U0ALEXDOE', role: 'Founder' }] })
          world.writeState((state) => {
            state.issues['42'].linkedPrs = [7]
            state.pullRequests = { '7': { number: 7, title: 'Add an ADR', state: 'OPEN', files: [{ path: 'CONTRIBUTING.md' }, { path: 'docs/adr/0018-queue.md' }, { path: 'src/a.ts' }] } as never }
          })
        },
      })
      const { readEscalations } = await import('../src/core/people')
      await waitUntil(async () => (await readEscalations(world.journalRoot)).some((entry) => entry.kind === 'gate'), 30_000)
      expect(posted[0]).toMatchObject({ channel: 'CESC0000001' })
      expect(posted[0].text).toContain('<@U0ALEXDOE> Approve or refuse a change')
      expect(posted[0].text).toContain('o/r#42')
      expect(posted[0].text).toContain('Answer in this thread')
      expect(posted[0].text).toContain('CONTRIBUTING.md')
      // a team's own technical decisions (its ADRs) and code are the Team Manager's: not held
      expect(posted[0].text).not.toContain('docs/adr')
      expect(posted[0].text).not.toContain('src/a.ts')
      // posted by the app itself, not in a role's name
      expect(posted[0].username).toBeUndefined()
      const journal = new Journal(world.journalRoot)
      await new Promise((resolve) => setTimeout(resolve, 1500))
      expect((await journal.listGenericRuns()).runs).toHaveLength(0)
      expect(posted).toHaveLength(1)
      // GitHub now answers differently (no rule file in the pull request): asked and unanswered, it stays held
      world.writeState((state) => {
        state.pullRequests = { '7': { number: 7, title: 'Add an ADR', state: 'OPEN', files: [{ path: 'src/a.ts' }] } as never }
      })
      await harness.orchestrator.refresh()
      await new Promise((resolve) => setTimeout(resolve, 1500))
      expect((await journal.listGenericRuns()).runs).toHaveLength(0)
      // the founder answers in the thread: the review starts with the answer
      socket!.message({ channel: 'CESC0000001', text: 'Yes, the ADR is agreed.', ts: '998.2', thread_ts: '998.1', user: 'U0ALEXDOE' })
      await waitUntil(async () => (await journal.listGenericRuns()).runs.length === 1, 30_000)
      await waitUntil(() => world.records().length > 0)
      expect(world.records()[0].argv.join(' ')).toContain('answered: "Yes, the ADR is agreed."')
    } finally {
      if (savedBot === undefined) delete process.env.SOFTDEV_SLACK_BOT_TOKEN
      else process.env.SOFTDEV_SLACK_BOT_TOKEN = savedBot
    }
  }, 60_000)

  it('takes a founder\'s answer to a rule-change gate sent through the app\'s user token (user and bot id) as the answer', async () => {
    const posted: Record<string, string>[] = []
    const slackApi: SlackApi = async (method, params) => {
      if (method === 'chat.postMessage') posted.push(params)
      return method === 'chat.postMessage' ? { ok: true, ts: '998.1', channel: params.channel } : { ok: true, messages: [] }
    }
    const savedBot = process.env.SOFTDEV_SLACK_BOT_TOKEN
    process.env.SOFTDEV_SLACK_BOT_TOKEN = 'xoxb-test'
    try {
      await slackWorld({
        label: 'ready-for-human-review',
        slackApi,
        prepare: async () => {
          const { savePeople } = await import('../src/core/people')
          await savePeople(world.journalRoot, { escalationsChannel: 'CESC0000001', people: [{ name: 'Alex', slackUserId: 'U0ALEXDOE', role: 'Founder' }] })
          world.writeState((state) => {
            state.issues['42'].linkedPrs = [7]
            state.pullRequests = { '7': { number: 7, title: 'Add an ADR', state: 'OPEN', files: [{ path: 'CONTRIBUTING.md' }, { path: 'docs/adr/0018-queue.md' }, { path: 'src/a.ts' }] } as never }
          })
        },
      })
      const { readEscalations } = await import('../src/core/people')
      await waitUntil(async () => (await readEscalations(world.journalRoot)).some((entry) => entry.kind === 'gate'), 30_000)
      expect(posted[0]).toMatchObject({ channel: 'CESC0000001' })
      expect(posted[0].text).toContain('<@U0ALEXDOE> Approve or refuse a change')
      expect(posted[0].text).toContain('o/r#42')
      expect(posted[0].text).toContain('Answer in this thread')
      expect(posted[0].text).toContain('CONTRIBUTING.md')
      // a team's own technical decisions (its ADRs) and code are the Team Manager's: not held
      expect(posted[0].text).not.toContain('docs/adr')
      expect(posted[0].text).not.toContain('src/a.ts')
      // posted by the app itself, not in a role's name
      expect(posted[0].username).toBeUndefined()
      const journal = new Journal(world.journalRoot)
      await new Promise((resolve) => setTimeout(resolve, 1500))
      expect((await journal.listGenericRuns()).runs).toHaveLength(0)
      expect(posted).toHaveLength(1)
      // GitHub now answers differently (no rule file in the pull request): asked and unanswered, it stays held
      world.writeState((state) => {
        state.pullRequests = { '7': { number: 7, title: 'Add an ADR', state: 'OPEN', files: [{ path: 'src/a.ts' }] } as never }
      })
      await harness.orchestrator.refresh()
      await new Promise((resolve) => setTimeout(resolve, 1500))
      expect((await journal.listGenericRuns()).runs).toHaveLength(0)
      // the founder answers in the thread: the review starts with the answer
      socket!.message({ channel: 'CESC0000001', text: 'Yes, the ADR is agreed.', ts: '998.2', thread_ts: '998.1', user: 'U0ALEXDOE', bot_id: 'B0APPBOT001' })
      await waitUntil(async () => (await journal.listGenericRuns()).runs.length === 1, 30_000)
      await waitUntil(() => world.records().length > 0)
      expect(world.records()[0].argv.join(' ')).toContain('answered: "Yes, the ADR is agreed."')
    } finally {
      if (savedBot === undefined) delete process.env.SOFTDEV_SLACK_BOT_TOKEN
      else process.env.SOFTDEV_SLACK_BOT_TOKEN = savedBot
    }
  }, 60_000)

  it('delivers a known person\'s reply sent through the user token to the waiting session, and never a worker\'s own post', async () => {
    await slackWorld({ label: 'agent:ready-to-test', managerRunning: false, prepare: async () => {
      const { savePeople } = await import('../src/core/people')
      await savePeople(world.journalRoot, { escalationsChannel: 'CESC0000001', people: [{ name: 'Alex', slackUserId: 'U0ALEXDOE', role: 'Founder' }] })
    } })
    world.setScenario({
      stepsByStage: { Test: [{ comment: '## Test: blocked, asked in Slack' }, { removeLabel: 'agent:ready-to-test' }, { addLabel: 'waiting:human' }] },
      result: { text: 'waiting' },
    })
    const journal = new Journal(world.journalRoot)
    await waitUntil(async () => (await journal.listRuns(ref)).runs.some((run) => run.endedAt !== undefined), 30_000)
    const before = world.records().length
    socket!.message({ text: '@TM o/r#42 I am blocked, which option?', ts: '910.1', bot_id: 'B0APPBOT002', username: 'acme', user: undefined })
    socket!.message({ text: 'go with option B', ts: '910.2', thread_ts: '910.1', user: 'U0ALEXDOE', bot_id: 'B0APPBOT001' })
    await waitUntil(() => world.records().length > before, 30_000)
    const resumed = world.records()[world.records().length - 1].argv.join(' ')
    expect(resumed).toContain('go with option B')
    expect(resumed).toContain('<@U0ALEXDOE>')
    const after = world.records().length
    // the worker's own post (a bot id, no user) never comes back, and is no event
    socket!.message({ text: 'thanks, continuing', ts: '910.4', thread_ts: '910.1', bot_id: 'B0APPBOT002', username: 'acme', user: undefined })
    await new Promise((resolve) => setTimeout(resolve, 600))
    expect(world.records().length).toBe(after)
    expect((await readAudit(world.journalRoot)).filter((event) => event.type === 'slack.dropped')).toHaveLength(0)
  }, 60_000)

  it('writes an event, with why, for a message in an open question\'s thread that is dropped (a user the app does not know, through the user token)', async () => {
    await slackWorld()
    const workers = join(dirname(world.configPath), 'workers')
    writeFileSync(join(workers, 'acme-pm.json'), JSON.stringify({ version: 1, role: 'pm', project: 'Acme', projectId: 'acme', teamId: 'management', repos: ['r'], profile: 'claude', model: 'sonnet', persona: { name: 'Nova', handle: 'elon' } }))
    await writeWorkerState(world.journalRoot, { name: 'acme-pm', displayName: 'Nova', project: 'Acme', projectId: 'acme', teamId: 'management', role: 'pm', status: 'running', pid: process.pid, active: [], parked: [], blocked: {}, updatedAt: new Date().toISOString() })
    const { savePeople, readEscalations } = await import('../src/core/people')
    await savePeople(world.journalRoot, { escalationsChannel: 'CESC0000001', people: [{ name: 'Alex', slackUserId: 'U0ALEXDOE', role: 'Founder' }] })
    socket!.message({ channel: 'CESC0000001', text: '<@U0ALEXDOE> o/r#42 may it go ahead?', ts: '920.1', bot_id: 'B0APPBOT002', username: 'Nova', user: undefined })
    await waitUntil(async () => (await readEscalations(world.journalRoot)).length === 1, 30_000)
    socket!.message({ channel: 'CESC0000001', text: 'yes', ts: '920.2', thread_ts: '920.1', user: 'U0UNKNOWN01', bot_id: 'B0APPBOT001' })
    await waitUntil(async () => (await readAudit(world.journalRoot)).some((event) => event.type === 'slack.dropped'), 30_000)
    const dropped = (await readAudit(world.journalRoot)).find((event) => event.type === 'slack.dropped')
    expect(dropped).toMatchObject({ issue: 'o/r#42' })
    expect(String(dropped?.message)).toContain('920.2')
    expect(String(dropped?.message)).toContain('U0UNKNOWN01')
    expect(String(dropped?.message)).toContain('not one of the known people')
    expect((await readEscalations(world.journalRoot))[0].answeredAt).toBeUndefined()
    expect((await new Journal(world.journalRoot).listGenericRuns()).runs).toHaveLength(0)
  }, 60_000)

  it('a founder\'s own message in the escalations channel starts a session of the worker it names', async () => {
    await slackWorld()
    const workers = join(dirname(world.configPath), 'workers')
    writeFileSync(join(workers, 'acme-pm.json'), JSON.stringify({ version: 1, role: 'pm', project: 'Acme', projectId: 'acme', teamId: 'management', repos: ['r'], profile: 'claude', model: 'sonnet', persona: { name: 'Nova', handle: 'elon' } }))
    await writeWorkerState(world.journalRoot, { name: 'acme-pm', displayName: 'Nova', project: 'Acme', projectId: 'acme', teamId: 'management', role: 'pm', status: 'running', pid: process.pid, active: [], parked: [], blocked: {}, updatedAt: new Date().toISOString() })
    const { savePeople, readEscalations } = await import('../src/core/people')
    await savePeople(world.journalRoot, { escalationsChannel: 'CESC0000001', people: [{ name: 'Alex', slackUserId: 'U0ALEXDOE', role: 'Founder' }] })
    socket!.message({ channel: 'CESC0000001', text: '@Nova why is r#42 still in progress?', ts: '994.1', user: 'U0ALEXDOE' })
    const journal = new Journal(world.journalRoot)
    await waitUntil(async () => (await journal.listGenericRuns()).runs.length === 1, 30_000)
    await waitUntil(() => world.records().length > 0)
    expect(world.records()[0].argv.join(' ')).toContain('why is r#42 still in progress?')
    expect((await readEscalations(world.journalRoot))[0]).toMatchObject({ ts: '994.1', worker: 'acme-pm' })
  }, 60_000)

  it('a founder\'s reply in a thread the app did not record goes to the worker who wrote in it last', async () => {
    const slackApi: SlackApi = async (method, params) => {
      if (method === 'conversations.replies' && params.ts === '993.1') {
        return { ok: true, messages: [{ ts: '993.1', bot_id: 'B1', username: 'Nova', text: 'list' }, { ts: '993.2', bot_id: 'B1', username: 'Nova', text: 'Sign in as the second demo user for o/r#42.' }, { ts: '993.3', user: 'U0ALEXDOE', text: 'Done, no changes needed.' }] }
      }
      return method === 'chat.postMessage' ? { ok: true, ts: '993.9', channel: params.channel } : { ok: true, messages: [] }
    }
    const savedBot = process.env.SOFTDEV_SLACK_BOT_TOKEN
    process.env.SOFTDEV_SLACK_BOT_TOKEN = 'xoxb-test'
    try {
      await slackWorld({ slackApi })
      const workers = join(dirname(world.configPath), 'workers')
      writeFileSync(join(workers, 'acme-pm.json'), JSON.stringify({ version: 1, role: 'pm', project: 'Acme', projectId: 'acme', teamId: 'management', repos: ['r'], profile: 'claude', model: 'sonnet', persona: { name: 'Nova', handle: 'elon' } }))
      await writeWorkerState(world.journalRoot, { name: 'acme-pm', displayName: 'Nova', project: 'Acme', projectId: 'acme', teamId: 'management', role: 'pm', status: 'running', pid: process.pid, active: [], parked: [], blocked: {}, updatedAt: new Date().toISOString() })
      const { savePeople, readEscalations } = await import('../src/core/people')
      await savePeople(world.journalRoot, { escalationsChannel: 'CESC0000001', people: [{ name: 'Alex', slackUserId: 'U0ALEXDOE', role: 'Founder' }] })
      socket!.message({ channel: 'CESC0000001', text: 'Done, no changes needed.', ts: '993.3', thread_ts: '993.1', user: 'U0ALEXDOE' })
      const journal = new Journal(world.journalRoot)
      await waitUntil(async () => (await journal.listGenericRuns()).runs.length === 1, 30_000)
      await waitUntil(() => world.records().length > 0)
      const line = world.records()[0].argv.join(' ')
      expect(line).toContain('Done, no changes needed.')
      expect(line).toContain('Sign in as the second demo user')
      expect((await readEscalations(world.journalRoot))[0]).toMatchObject({ ts: '993.1', worker: 'acme-pm' })
    } finally {
      if (savedBot === undefined) delete process.env.SOFTDEV_SLACK_BOT_TOKEN
      else process.env.SOFTDEV_SLACK_BOT_TOKEN = savedBot
    }
  }, 60_000)

  it('a yes by reaction about an item nobody waits on is only recorded: no session', async () => {
    await slackWorld()
    const workers = join(dirname(world.configPath), 'workers')
    writeFileSync(join(workers, 'acme-pm.json'), JSON.stringify({ version: 1, role: 'pm', project: 'Acme', projectId: 'acme', teamId: 'management', repos: ['r'], profile: 'claude', model: 'sonnet', persona: { name: 'Nova', handle: 'elon' } }))
    await writeWorkerState(world.journalRoot, { name: 'acme-pm', displayName: 'Nova', project: 'Acme', projectId: 'acme', teamId: 'management', role: 'pm', status: 'running', pid: process.pid, active: [], parked: [], blocked: {}, updatedAt: new Date().toISOString() })
    const { savePeople, readEscalations } = await import('../src/core/people')
    await savePeople(world.journalRoot, { escalationsChannel: 'CESC0000001', people: [{ name: 'Alex', slackUserId: 'U0ALEXDOE', role: 'Founder' }] })
    socket!.message({ channel: 'CESC0000001', text: '<@U0ALEXDOE> o/r#42 is ready for your review', ts: '995.5', bot_id: 'B1', username: 'Nova', user: undefined })
    await waitUntil(async () => (await readEscalations(world.journalRoot)).length === 1, 30_000)
    socket!.message({ type: 'reaction_added', user: 'U0ALEXDOE', reaction: 'white_check_mark', item: { type: 'message', channel: 'CESC0000001', ts: '995.5' }, event_ts: '995.6' })
    await waitUntil(async () => (await readAudit(world.journalRoot)).some((event) => event.type === 'escalation.acknowledged'), 30_000)
    expect((await readEscalations(world.journalRoot))[0].answeredAt).toBeDefined()
    expect((await new Journal(world.journalRoot).listGenericRuns()).runs).toHaveLength(0)
  }, 60_000)

  it('a founder answers an escalation by reacting: yes goes back to who asked, other reactions are nothing', async () => {
    await slackWorld()
    const workers = join(dirname(world.configPath), 'workers')
    writeFileSync(join(workers, 'acme-pm.json'), JSON.stringify({ version: 1, role: 'pm', project: 'Acme', projectId: 'acme', teamId: 'management', repos: ['r'], profile: 'claude', model: 'sonnet', persona: { name: 'Nova', handle: 'elon' } }))
    await writeWorkerState(world.journalRoot, { name: 'acme-pm', displayName: 'Nova', project: 'Acme', projectId: 'acme', teamId: 'management', role: 'pm', status: 'running', pid: process.pid, active: [], parked: [], blocked: {}, updatedAt: new Date().toISOString() })
    const { savePeople, readEscalations } = await import('../src/core/people')
    await savePeople(world.journalRoot, { escalationsChannel: 'CESC0000001', people: [{ name: 'Alex', slackUserId: 'U0ALEXDOE', role: 'Founder' }] })
    socket!.message({ channel: 'CESC0000001', text: '<@U0ALEXDOE> the changes are ready for your review', ts: '996.5', bot_id: 'B1', username: 'Nova', user: undefined })
    await waitUntil(async () => (await readEscalations(world.journalRoot)).length === 1, 30_000)
    socket!.message({ type: 'reaction_added', user: 'U0ALEXDOE', reaction: 'eyes', item: { type: 'message', channel: 'CESC0000001', ts: '996.5' }, event_ts: '996.6' })
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect((await readEscalations(world.journalRoot))[0].answeredAt).toBeUndefined()
    socket!.message({ type: 'reaction_added', user: 'U0ALEXDOE', reaction: 'white_check_mark', item: { type: 'message', channel: 'CESC0000001', ts: '996.5' }, event_ts: '996.7' })
    const journal = new Journal(world.journalRoot)
    await waitUntil(async () => (await journal.listGenericRuns()).runs.length === 1, 30_000)
    await waitUntil(() => world.records().length > 0)
    expect(world.records()[0].argv.join(' ')).toContain('yes (reacted :white_check_mark:)')
    expect((await readEscalations(world.journalRoot))[0].answer).toBe('yes (reacted :white_check_mark:)')
  }, 60_000)

  it('a collaborator answers a request addressed to it that names no issue, whatever its pipelines say', async () => {
    await slackWorld()
    await saveWorkerPipelines('acme', { version: 1, pipelines: [] })
    socket!.message({ text: '@acme what are you working on right now?', ts: '840.1', user: 'U2' })
    await waitUntil(() => world.records().length > 0, 30_000)
    const line = world.records()[0].argv.join(' ')
    expect(line).toContain('what are you working on right now?')
    expect(line).toContain('From: <@U2>, in Slack')
    const instance = (await listInstances(world.journalRoot)).find((entry) => entry.key === 'slack:CTEAMDEV001:840.1')
    expect(instance).toMatchObject({ worker: 'acme', pipeline: 'default' })
  }, 60_000)

  it('a known person\'s message that names nobody, sent through the user token, goes to the Team Manager too', async () => {
    await slackWorld({ prepare: async () => {
      const { savePeople } = await import('../src/core/people')
      await savePeople(world.journalRoot, { escalationsChannel: 'CESC0000001', people: [{ name: 'Alex', slackUserId: 'U0ALEXDOE', role: 'Founder' }] })
    } })
    socket!.message({ text: 'Is anything stuck today?', ts: '851.1', user: 'U0ALEXDOE', bot_id: 'B0APPBOT001' })
    await waitUntil(() => world.records().length > 0, 30_000)
    expect(world.records()[0].argv.join(' ')).toContain('Is anything stuck today?')
    expect((await listInstances(world.journalRoot)).find((entry) => entry.key === 'slack:CTEAMDEV001:851.1')).toMatchObject({ worker: 'acme-manager' })
  }, 60_000)

  it('a person\'s message that names nobody goes to the team\'s Team Manager', async () => {
    await slackWorld()
    socket!.message({ text: 'Is anything stuck today?', ts: '850.1', user: 'U2' })
    await waitUntil(() => world.records().length > 0, 30_000)
    expect(world.records()[0].argv.join(' ')).toContain('Is anything stuck today?')
    expect((await listInstances(world.journalRoot)).find((entry) => entry.key === 'slack:CTEAMDEV001:850.1')).toMatchObject({ worker: 'acme-manager' })
    expect((await readAudit(world.journalRoot)).some((event) => event.type === 'slack.fallback')).toBe(true)
  }, 60_000)

  it('when nobody can take a person\'s message, the app says so in its thread', async () => {
    const posted: Record<string, string>[] = []
    const slackApi: SlackApi = async (method, params) => {
      if (method === 'chat.postMessage') posted.push(params)
      return method === 'chat.postMessage' ? { ok: true, ts: '851.9', channel: params.channel } : { ok: true, messages: [] }
    }
    const savedBot = process.env.SOFTDEV_SLACK_BOT_TOKEN
    process.env.SOFTDEV_SLACK_BOT_TOKEN = 'xoxb-test'
    try {
      await slackWorld({ managerRunning: false, slackApi })
      socket!.message({ text: 'Is anything stuck today?', ts: '851.1', user: 'U2' })
      await waitUntil(() => posted.some((entry) => entry.thread_ts === '851.1' && /Nobody received this/.test(entry.text ?? '')), 30_000)
      expect(world.records()).toHaveLength(0)
    } finally {
      if (savedBot === undefined) delete process.env.SOFTDEV_SLACK_BOT_TOKEN
      else process.env.SOFTDEV_SLACK_BOT_TOKEN = savedBot
    }
  }, 60_000)

  it('a message to a Contributor whose stage runs is kept for its next session', async () => {
    await slackWorld({ label: 'agent:ready-to-test' })
    world.setScenario({ hang: true, stepsByStage: { Test: [] } })
    await harness.orchestrator.refresh()
    await waitUntil(async () => (await new Journal(world.journalRoot).listRuns(ref)).runs.some((run) => run.endedAt === undefined), 30_000)
    socket!.message({ text: '@acme o/r#42 also check the offline case', ts: '852.1', user: 'U2' })
    await waitUntil(async () => ((await new Journal(world.journalRoot).readIssue('o', 'r', 42))?.slackNotes ?? []).length === 1, 30_000)
    expect((await new Journal(world.journalRoot).readIssue('o', 'r', 42))?.slackNotes?.[0]).toMatchObject({ from: '<@U2>', text: 'also check the offline case' })
    expect((await readAudit(world.journalRoot)).some((event) => event.type === 'slack.fallback')).toBe(false)
  }, 60_000)

  it('hands an issue to the collaborator a message addresses when it does not hold it, writing the text on the issue', async () => {
    await slackWorld({ issues: { '43': { title: 'Free issue', labels: ['stage:implement'] } } })
    socket!.message({ text: '@acme o/r#43 please address this one', ts: '820.1', user: 'U2' })
    await waitUntil(async () => ((await readWorkerState(world.journalRoot, 'acme'))?.requested ?? []).length === 1, 30_000)
    expect((await readWorkerState(world.journalRoot, 'acme'))?.requested?.[0]).toMatchObject({ number: 43 })
    expect(JSON.stringify(world.readState().issues['43'])).toContain('please address this one')
  }, 60_000)

  it('never hands a Contributor an issue of a repository it has no pipeline for (a process repository)', async () => {
    await slackWorld()
    socket!.message({ text: '@acme tools#3 please address this one', ts: '825.1', user: 'U2' })
    await waitUntil(async () => (await readNotifications(world.journalRoot)).items.some((entry) => /o\/tools#3 is not in a repository/.test(entry.message ?? '')), 30_000)
    expect((await readWorkerState(world.journalRoot, 'acme'))?.requested ?? []).toHaveLength(0)
  }, 60_000)

  it('takes an issue from a collaborator that is off, but not from one that is running', async () => {
    await slackWorld({ issues: { '43': { title: 'Held issue', labels: ['stage:implement'] } } })
    const ref43 = { owner: 'o', repo: 'r', number: 43 }
    const other = (status: 'running' | 'paused') => ({ name: 'acme-2', project: 'Acme', projectId: 'acme', teamId: 'development', role: 'issues' as const, status, pid: process.pid, active: [ref43], parked: [], blocked: {}, updatedAt: new Date().toISOString() })
    await writeWorkerState(world.journalRoot, other('running'))
    await acquireClaim(world.journalRoot, ref43, { worker: 'acme-2', role: 'issues', project: 'Acme' }, 3_600_000)
    socket!.message({ text: '@acme o/r#43 please continue it', ts: '830.1', user: 'U2' })
    await waitUntil(async () => (await readNotifications(world.journalRoot)).items.some((entry) => /held by acme-2/.test(entry.message ?? '')), 30_000)
    expect((await readWorkerState(world.journalRoot, 'acme'))?.requested ?? []).toHaveLength(0)
    // once it is off (crashed, sick), the same message takes the issue
    await writeWorkerState(world.journalRoot, other('paused'))
    socket!.message({ text: '@acme o/r#43 please continue it', ts: '830.2', user: 'U2' })
    await waitUntil(async () => ((await readWorkerState(world.journalRoot, 'acme'))?.requested ?? []).length === 1, 30_000)
    expect((await readWorkerState(world.journalRoot, 'acme-2'))?.active ?? []).toHaveLength(0)
  }, 60_000)

  it('ignores "<issue> I am working on this" (a note, no tag, no session), but a reply in its thread reaches the collaborator', async () => {
    await slackWorld({ label: 'agent:ready-to-test' })
    world.setScenario({
      stepsByStage: { Test: [{ comment: '## Test: waiting' }, { removeLabel: 'agent:ready-to-test' }, { addLabel: 'waiting' }] },
      result: { text: 'waiting' },
    })
    const journal = new Journal(world.journalRoot)
    await waitUntil(async () => (await journal.listRuns(ref)).runs.some((run) => run.endedAt !== undefined), 30_000)
    const before = world.records().length
    socket!.message({ text: 'o/r#42 I am working on this', ts: '870.1', bot_id: 'B1', username: 'acme', user: undefined })
    socket!.message({ text: 'thanks, note the DB migration too', ts: '870.2', thread_ts: '870.1', user: 'U9' })
    await waitUntil(() => world.records().length > before, 30_000)
    const line = world.records()[world.records().length - 1].argv.join(' ')
    expect(line).toContain('note the DB migration too')
    expect((await journal.listGenericRuns()).runs).toHaveLength(0)
  }, 60_000)

  it('takes "@TM ..." inside a work item\'s thread as a request about that item, answered in the same thread', async () => {
    await slackWorld()
    // the collaborator's "Picked" note starts the item's thread; its question to the TM comes later in that thread
    socket!.message({ text: 'o/r#42 Picked by acme', ts: '880.1', bot_id: 'B1', username: 'acme', user: undefined })
    socket!.message({ text: '@TM which database should I use?', ts: '880.2', thread_ts: '880.1', bot_id: 'B1', username: 'acme', user: undefined })
    const journal = new Journal(world.journalRoot)
    await waitUntil(async () => (await journal.listGenericRuns()).runs.length === 1, 30_000)
    await waitUntil(() => world.records().length > 0)
    const line = world.records()[world.records().length - 1].argv.join(' ')
    expect(line).toContain('which database should I use?')
    expect(line).toContain('thread 880.1')
    const instance = (await listInstances(world.journalRoot)).find((entry) => entry.worker === 'acme-manager' && entry.key === 'o/r#42')
    expect(instance).toMatchObject({ slack: { channel: 'CTEAMDEV001', threadTs: '880.1' } })
  }, 60_000)

  it('sends a plain reply in a work item\'s thread to whoever asked last, not to who started the thread', async () => {
    process.env.FAKE_TMUX_READY = '1'
    await slackWorld()
    process.env.FAKE_TMUX_LOG = join(world.journalRoot, 'tmux.log')
    // a person started the thread; the Team Manager asks the PM in it; the PM's plain answer goes to the TM
    socket!.message({ text: '@TM o/r#42 please look at this', ts: '990.1', user: 'U1' })
    await waitUntil(async () => (await new Journal(world.journalRoot).listGenericRuns()).runs.length === 1, 30_000)
    socket!.message({ text: '@pm should we split it?', ts: '990.2', thread_ts: '990.1', bot_id: 'B1', username: 'acme-manager', user: undefined })
    socket!.message({ text: 'yes, split it', ts: '990.3', thread_ts: '990.1', user: 'UPM' })
    await waitUntil(() => existsSync(process.env.FAKE_TMUX_LOG as string) && readFileSync(process.env.FAKE_TMUX_LOG as string, 'utf8').includes('yes, split it'), 30_000)
    expect(readFileSync(process.env.FAKE_TMUX_LOG as string, 'utf8')).toContain('<@UPM>')
  }, 60_000)

  it('never hands an issue to a Team Manager or Project Manager a reply in a thread is for', async () => {
    await slackWorld()
    // the TM posts about an item with no session of its own open (a person typing as it, a script); the reply is noted
    socket!.message({ text: '@acme o/r#42 a check: please reply ok', ts: '995.1', bot_id: 'B1', username: 'acme-manager', user: undefined })
    socket!.message({ text: 'ok', ts: '995.2', thread_ts: '995.1', bot_id: 'B1', username: 'acme', user: undefined })
    await waitUntil(async () => (await readAudit(world.journalRoot)).some((event) => event.type === 'slack.noted' && event.worker === 'acme-manager'), 30_000)
    expect((await readWorkerState(world.journalRoot, 'acme-manager'))?.requested ?? []).toHaveLength(0)
    expect(JSON.stringify(world.readState().issues['42'] ?? {})).not.toContain('to acme-manager')
  }, 60_000)

  it('wakes the Team Manager once to choose the next work when fewer items are marked than Contributors are on', async () => {
    await slackWorld({ nextWorkIntervalMs: 50 })
    const journal = new Journal(world.journalRoot)
    await waitUntil(async () => (await journal.listGenericRuns()).runs.length === 1, 30_000)
    const [run] = (await journal.listGenericRuns()).runs
    expect(run.name).toContain('next work')
    await waitUntil(() => world.records().length > 0)
    expect(world.records()[0].argv.join(' ')).toContain("Next work rule")
    expect((await readAudit(world.journalRoot)).some((event) => event.type === 'team.next-work')).toBe(true)
    // nothing changed in the work it could choose from: it is not asked again
    await new Promise((resolve) => setTimeout(resolve, 1500))
    expect((await journal.listGenericRuns()).runs).toHaveLength(1)
  }, 60_000)

  it.each([true, false])('an ask whose item a Contributor then started through Slack gave work: not held by the gap (marked after the ask: %s)', async (markedAfter) => {
    const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
    await slackWorld({
      nextWorkIntervalMs: 50,
      issues: { '43': { title: 'Taken through Slack', labels: [] } },
      prepare: async () => {
        world.writeState((state) => {
          state.issues['43'].labelEvents = [{ at: markedAfter ? ago(8) : ago(90), event: 'labeled', label: 'agent:ready-to-prepare' }]
        })
        // asked 10 minutes ago (the Contributors took the items in Slack)
        await writeNextWork(world.journalRoot, { 'acme/development': { firedAt: ago(10), fingerprint: 'before', day: ago(10).slice(0, 10), fired: 1 } })
        await appendAudit(world.journalRoot, { actor: 'owner', worker: 'acme', type: 'slack.assigned', issue: 'o/r#43', message: 'acme', at: ago(5) })
        await appendAudit(world.journalRoot, { actor: 'user', worker: 'acme', type: 'assignment.started', issue: 'o/r#43', message: 'assigned by you', at: ago(5) })
      },
    })
    const asked = async () => (await readAudit(world.journalRoot)).some((event) => event.type === 'team.next-work')
    if (markedAfter) {
      await waitUntil(asked, 30_000)
      // it gave work, so it does not count toward the daily cap
      expect((await readNextWork(world.journalRoot))['acme/development']?.fired).toBe(1)
    } else {
      await new Promise((resolve) => setTimeout(resolve, 1500))
      expect(await asked()).toBe(false)
    }
  }, 60_000)

  it.each([
    ['agent:ready-to-final-review', true],
    ['agent:ready-to-implement', false],
  ])('asks ahead for about 2 items per Contributor when the last item reaches the last stage (%s)', async (label, asks) => {
    await slackWorld({
      nextWorkIntervalMs: 50,
      label,
      issues: { '43': { title: 'Marked next', labels: ['agent:ready-to-prepare'] } },
      pipelinePatch: (pipeline) => {
        for (const stage of pipeline.stages) if (stage.name === 'Final review') stage.reviews = ['Test', 'Implement', 'Investigate']
      },
      prepare: async () => world.setScenario({ hang: true }),
    })
    const asked = async () => (await readAudit(world.journalRoot)).find((event) => event.type === 'team.next-work')
    if (asks) {
      await waitUntil(async () => (await asked()) !== undefined, 30_000)
      const message = (await asked())?.message ?? ''
      expect(message).toContain('1 item(s) are marked as next work')
      expect(message).toContain('about 2 item(s) per Contributor')
    } else {
      // one marked item for one Contributor who is not finishing: enough
      await new Promise((resolve) => setTimeout(resolve, 1500))
      expect(await asked()).toBeUndefined()
    }
  }, 60_000)

  it('an item marked as next work but blocked by an open issue is not work: the Team Manager is asked', async () => {
    await slackWorld({
      nextWorkIntervalMs: 50,
      issues: { '43': { title: 'Blocked next work', labels: ['agent:ready-to-prepare'] }, '44': { title: 'The blocker', labels: [] } },
      prepare: async () => {
        world.writeState((state) => {
          state.issues['43'].blockedBy = ['44']
        })
      },
    })
    await waitUntil(async () => (await readAudit(world.journalRoot)).some((event) => event.type === 'team.next-work'), 30_000)
    expect((await readAudit(world.journalRoot)).find((event) => event.type === 'team.next-work')?.message).toContain('0 item(s) are marked as next work')
  }, 60_000)

  it('a stage its holder declined three times wakes the Team Manager with the last session\'s words, and can be handed on', async () => {
    await slackWorld({
      label: 'agent:ready-to-test-review',
      prepare: async () => {
        const journal = new Journal(world.journalRoot)
        await journal.writeIssue('o', 'r', 42, { tracked: true, paused: false, title: 'Add a settings page', overrides: {} })
        for (let i = 3; i >= 1; i -= 1) {
          await journal.createRun(ref, {
            kind: 'headless', stage: 'Test review', label: 'agent:ready-to-test-review', sessionId: `s${i}`, profile: 'claude', cwd: world.repoPath, name: 'Test review o/r#42',
            startedAt: new Date(Date.now() - i * 3_600_000).toISOString(), endedAt: new Date(Date.now() - i * 3_600_000 + 60_000).toISOString(), outcome: 'declined',
            result: { subtype: 'success', isError: false, numTurns: 3, durationMs: 1, costUsd: 0, text: 'I wrote this change, so I may not review it. Waiting on: another Contributor.' },
          } as never)
        }
        const base = { version: 1, project: 'Acme', projectId: 'acme', teamId: 'development', repos: ['r'], profile: 'claude', model: 'sonnet', pollSeconds: 30, maxActive: 1, maxWorking: 1 }
        writeFileSync(join(dirname(world.configPath), 'workers', 'acme-2.json'), JSON.stringify({ ...base, persona: { name: 'Ben', handle: 'ben' } }))
        await writeWorkerState(world.journalRoot, { name: 'acme-2', displayName: 'Ben', project: 'Acme', projectId: 'acme', teamId: 'development', role: 'issues', status: 'running', pid: process.pid, active: [], parked: [], blocked: {}, updatedAt: new Date().toISOString() })
        const { acquireClaim } = await import('../src/core/claims')
        await acquireClaim(world.journalRoot, ref, { worker: 'acme', role: 'issues', project: 'Acme' }, 3_600_000)
      },
    })
    const journal = new Journal(world.journalRoot)
    await waitUntil(async () => (await journal.listGenericRuns()).runs.some((run) => run.name.includes('stuck')), 30_000)
    await waitUntil(() => world.records().length > 0)
    expect(world.records().map((record) => record.argv.join(' ')).join(' ')).toContain('Waiting on: another Contributor.')
    // the Team Manager hands it on: taken from its running holder, whose sessions decline it
    socket!.message({ text: '@ben o/r#42 please review this', ts: '860.1', user: 'U2' })
    await waitUntil(async () => ((await readWorkerState(world.journalRoot, 'acme-2'))?.requested ?? []).length === 1, 30_000)
    expect((await readAudit(world.journalRoot)).find((event) => event.type === 'slack.assigned')?.message).toContain('taken from acme')
  }, 60_000)

  it('wakes the Team Manager once when an issue is opened, with the issue in its prompt', async () => {
    await slackWorld({ signalsIntervalMs: 50, teamSettings: { dailyNoteAt: false } })
    // the first look only records where the repository starts
    await waitUntil(async () => existsSync(join(world.journalRoot, 'connectors', 'team-signals.json')), 30_000)
    world.writeState((state) => {
      state.issues['50'] = { title: 'Login fails on Safari', labels: [], state: 'OPEN' } as never
    })
    const journal = new Journal(world.journalRoot)
    await waitUntil(async () => (await journal.listGenericRuns()).runs.length === 1, 30_000)
    expect((await journal.listGenericRuns()).runs[0].name).toContain('attention')
    await waitUntil(() => world.records().length > 0)
    expect(world.records()[0].argv.join(' ')).toContain('o/r#50 "Login fails on Safari": opened since the last look')
    await new Promise((resolve) => setTimeout(resolve, 1000))
    expect((await journal.listGenericRuns()).runs).toHaveLength(1)
  }, 60_000)

  it('wakes the Project Manager once a day for its look at the sprints, on its cheaper model', async () => {
    await slackWorld({ signalsIntervalMs: 50, teamSettings: { dailyNoteAt: false, signals: false } })
    const workers = join(dirname(world.configPath), 'workers')
    writeFileSync(join(workers, 'acme-pm.json'), JSON.stringify({ version: 1, role: 'pm', project: 'Acme', projectId: 'acme', teamId: 'management', repos: ['r'], profile: 'claude', model: 'sonnet', light: { profile: 'claude', model: 'haiku' }, persona: { name: 'Nova', handle: 'elon' } }))
    await writeWorkerState(world.journalRoot, { name: 'acme-pm', displayName: 'Nova', project: 'Acme', projectId: 'acme', teamId: 'management', role: 'pm', status: 'running', pid: process.pid, active: [], parked: [], blocked: {}, updatedAt: new Date().toISOString() })
    const factoryFile = join(world.journalRoot, 'factory.json')
    const factory = JSON.parse(readFileSync(factoryFile, 'utf8'))
    writeSlackBotToken('xoxb-test-bot-token')
    factory.projects[0].dailyLookAt = '00:00'
    writeFileSync(factoryFile, JSON.stringify(factory))
    const journal = new Journal(world.journalRoot)
    await waitUntil(async () => (await journal.listGenericRuns()).runs.length === 1, 30_000)
    expect((await journal.listGenericRuns()).runs[0].name).toContain('daily look')
    await waitUntil(() => world.records().length > 0)
    const argv = world.records()[0].argv
    expect(argv[argv.indexOf('--model') + 1]).toContain('haiku')
    expect(argv.join(' ')).toContain('If nothing is due, end without posting anything.')
    expect(argv.join(' ')).toContain('This session is a quick look')
    await new Promise((resolve) => setTimeout(resolve, 1000))
    expect((await journal.listGenericRuns()).runs).toHaveLength(1)
    // the look's Slack tool hands over instead of posting, and the work starts on the normal model
    const mcpFile = argv[argv.indexOf('--mcp-config') + 1]
    const token = JSON.parse(readFileSync(mcpFile, 'utf8')).mcpServers['softdev-slack'].env.SOFTDEV_LOOK as string
    expect(token).toMatch(/^[a-z0-9]+$/)
    expect(JSON.parse(readFileSync(mcpFile, 'utf8')).mcpServers['softdev-meeting']).toBeUndefined()
    expect(await writeHandover(world.journalRoot, token, 'Sprint 2 is not Prepared: ask the Founders')).toBe('written')
    await waitUntil(async () => (await journal.listGenericRuns()).runs.length === 2, 30_000)
    await waitUntil(() => world.records().length > 1)
    const work = world.records()[1].argv
    expect(work[work.indexOf('--model') + 1]).toContain('sonnet')
    expect(work.join(' ')).toContain('Sprint 2 is not Prepared: ask the Founders')
    expect(work.join(' ')).not.toContain('This session is a quick look')
    const runs = (await journal.listGenericRuns()).runs
    expect(runs.find((run) => run.name.endsWith('daily look'))?.endedAt).toBeDefined()
    expect(runs.find((run) => run.name.endsWith('· work'))?.endedAt).toBeUndefined()
    expect((await readAudit(world.journalRoot)).some((event) => event.type === 'look.handed-over')).toBe(true)
  }, 60_000)

  it('starts the daily look once even when the team signals check fails right after it (GitHub unreachable)', async () => {
    await slackWorld({ signalsIntervalMs: 50, teamSettings: { dailyNoteAt: false } })
    world.setFailNext(100_000, 'issue list')
    const workers = join(dirname(world.configPath), 'workers')
    writeFileSync(join(workers, 'acme-pm.json'), JSON.stringify({ version: 1, role: 'pm', project: 'Acme', projectId: 'acme', teamId: 'management', repos: ['r'], profile: 'claude', model: 'sonnet', persona: { name: 'Nova', handle: 'elon' } }))
    await writeWorkerState(world.journalRoot, { name: 'acme-pm', displayName: 'Nova', project: 'Acme', projectId: 'acme', teamId: 'management', role: 'pm', status: 'running', pid: process.pid, active: [], parked: [], blocked: {}, updatedAt: new Date().toISOString() })
    const factoryFile = join(world.journalRoot, 'factory.json')
    const factory = JSON.parse(readFileSync(factoryFile, 'utf8'))
    factory.projects[0].dailyLookAt = '00:00'
    writeFileSync(factoryFile, JSON.stringify(factory))
    const journal = new Journal(world.journalRoot)
    await waitUntil(async () => (await journal.listGenericRuns()).runs.length === 1, 30_000)
    // a few more checks, each failing at the listing after the look
    const failures = () => harness.events.filter((event) => event.type === 'warning' && event.message.startsWith('team signals check failed')).length
    const seen = failures()
    await waitUntil(() => failures() >= seen + 2, 45_000)
    expect((await journal.listGenericRuns()).runs.filter((run) => run.name.endsWith('daily look'))).toHaveLength(1)
  }, 60_000)

  it('asks the Team Manager for the daily note once a day at the team hour', async () => {
    await slackWorld({ signalsIntervalMs: 50, teamSettings: { dailyNoteAt: '00:00', signals: false } })
    const journal = new Journal(world.journalRoot)
    await waitUntil(async () => (await journal.listGenericRuns()).runs.length === 1, 30_000)
    expect((await journal.listGenericRuns()).runs[0].name).toContain('daily note')
    await waitUntil(() => world.records().length > 0)
    expect(world.records()[0].argv.join(' ')).toContain('Daily notes')
    await new Promise((resolve) => setTimeout(resolve, 1000))
    expect((await journal.listGenericRuns()).runs).toHaveLength(1)
  }, 60_000)

  it('meetings: opening wakes the AI chair with the meeting tool, and an entry asking a participant gives it the turn', async () => {
    await slackWorld()
    const { createMeeting, appendEntry } = await import('../src/core/meetings')
    const meeting = await createMeeting(world.journalRoot, {
      title: 'Sprint 2 preparation',
      chair: 'acme-manager',
      participants: [
        { id: 'acme-manager', name: 'TM', kind: 'ai', worker: 'acme-manager' },
        { id: 'acme', name: 'Dev', kind: 'ai', worker: 'acme' },
        { id: 'person:me', name: 'Me', kind: 'person', you: true },
      ],
      agenda: 'Plan',
    })
    await harness.orchestrator.openMeeting(meeting.id)
    const journal = new Journal(world.journalRoot)
    await waitUntil(async () => (await journal.listGenericRuns()).runs.length === 1, 30_000)
    await waitUntil(() => world.records().length > 0)
    const line = world.records()[0].argv.join(' ')
    expect(line).toContain('You chair the meeting "Sprint 2 preparation"')
    const config = world.records()[0].argv[world.records()[0].argv.indexOf('--mcp-config') + 1]
    expect(readFileSync(config, 'utf8')).toContain('softdev-meeting')
    await appendEntry(world.journalRoot, meeting.id, { from: 'person:me', to: ['acme'], text: 'Dev, what can you take?' })
    await (harness.orchestrator as unknown as { routeMeetings(): Promise<void> }).routeMeetings()
    await waitUntil(async () => (await journal.listGenericRuns()).runs.length === 2, 30_000)
    expect((await journal.listGenericRuns()).runs.map((run) => run.name).sort()[0]).toContain('Dev')
  }, 60_000)

  it('meetings: an AI Advisor speaks from the project advisor folder with the web and Notion, no Slack and its own brief', async () => {
    await slackWorld()
    const workers = join(dirname(world.configPath), 'workers')
    writeFileSync(join(process.env.CLAUDE_CONFIG_DIR as string, '.claude.json'), JSON.stringify({ projects: {}, mcpServers: { 'notion-local': TEST_MCP_SERVER } }))
    writeFileSync(join(workers, 'acme-advisor-mary.json'), JSON.stringify({ version: 1, role: 'advisor', project: 'Acme', projectId: 'acme', teamId: 'advisory', repos: [], profile: 'claude', model: 'sonnet', persona: { name: 'Mary' } }))
    const { createMeeting, appendEntry } = await import('../src/core/meetings')
    const meeting = await createMeeting(world.journalRoot, {
      title: 'Planning',
      chair: 'person:me',
      participants: [
        { id: 'person:me', name: 'Me', kind: 'person', you: true },
        { id: 'acme-advisor-mary', name: 'Mary', kind: 'ai', worker: 'acme-advisor-mary' },
      ],
      agenda: 'Release scope',
    })
    await harness.orchestrator.openMeeting(meeting.id)
    await appendEntry(world.journalRoot, meeting.id, { from: 'person:me', to: ['acme-advisor-mary'], text: 'Mary, what would teams pay?' })
    await (harness.orchestrator as unknown as { routeMeetings(): Promise<void> }).routeMeetings()
    await waitUntil(() => world.records().length > 0, 30_000)
    const record = world.records()[0]
    // no file, shell or code tools: only the web ones and Notion (both on by default for an Advisor)
    expect(record.argv[record.argv.indexOf('--tools') + 1]).toBe('WebSearch,WebFetch')
    expect(record.cwd).toBe(join(world.journalRoot, 'advisors', 'acme'))
    const claudeJson = JSON.parse(readFileSync(join(process.env.CLAUDE_CONFIG_DIR as string, '.claude.json'), 'utf8'))
    expect(claudeJson.projects[join(world.journalRoot, 'advisors', 'acme')].hasTrustDialogAccepted).toBe(true)
    const servers = Object.keys(JSON.parse(readFileSync(record.argv[record.argv.indexOf('--mcp-config') + 1], 'utf8')).mcpServers)
    expect(servers).toEqual(['notion-local', 'softdev-meeting'])
    expect(record.argv.join(' ')).toContain('Role: Advisor to the founders of Acme')
  }, 60_000)

  it('meetings: a person is invited in Slack, the AI chair cannot open it before they are ready, "ready" in the thread opens it', async () => {
    const posted: Record<string, string>[] = []
    const slackApi: SlackApi = async (method, params) => {
      if (method === 'chat.postMessage') posted.push(params)
      return method === 'chat.postMessage' ? { ok: true, ts: '999.1', channel: params.channel } : { ok: true, messages: [] }
    }
    const savedBot = process.env.SOFTDEV_SLACK_BOT_TOKEN
    process.env.SOFTDEV_SLACK_BOT_TOKEN = 'xoxb-test'
    try {
      await slackWorld({
        slackApi,
        prepare: async () => {
          const { savePeople } = await import('../src/core/people')
          await savePeople(world.journalRoot, { escalationsChannel: 'CESC0000001', people: [{ name: 'Alex', slackUserId: 'U0ALEXDOE', role: 'Founder' }] })
        },
      })
      const { createMeeting, readMeeting } = await import('../src/core/meetings')
      const { MeetingMcp } = await import('../src/core/meetingMcp')
      const meeting = await createMeeting(world.journalRoot, {
        title: 'Sprint 2 planning',
        chair: 'acme-manager',
        participants: [
          { id: 'acme-manager', name: 'TM', kind: 'ai', worker: 'acme-manager' },
          { id: 'person:alex', name: 'Alex', kind: 'person', you: true },
        ],
        agenda: 'Plan',
        organizer: 'Nova',
      })
      await (harness.orchestrator as unknown as { routeMeetings(): Promise<void> }).routeMeetings()
      await waitUntil(() => posted.length === 1, 30_000)
      expect(posted[0]).toMatchObject({ channel: 'CESC0000001' })
      expect(posted[0].text).toContain('<@U0ALEXDOE> Nova invites you to the meeting "Sprint 2 planning"')
      expect(posted[0].text).toContain('react to this message')
      const chair = new MeetingMcp({ root: world.journalRoot, meeting: meeting.id, participant: 'acme-manager' })
      const refused = (await chair.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'meeting_open', arguments: {} } })) as { result: { isError?: boolean; content: { text: string }[] } }
      expect(refused.result.isError).toBe(true)
      expect(refused.result.content[0].text).toContain('Alex')
      expect((await readMeeting(world.journalRoot, meeting.id)).state).toBe('open')
      // someone else's reaction does not answer for them; theirs does
      socket!.message({ type: 'reaction_added', user: 'U0SOMEONE', reaction: 'thumbsup', item: { type: 'message', channel: 'CESC0000001', ts: '999.1' }, event_ts: '999.2' })
      await new Promise((resolve) => setTimeout(resolve, 500))
      expect((await readMeeting(world.journalRoot, meeting.id)).state).toBe('open')
      socket!.message({ type: 'reaction_added', user: 'U0ALEXDOE', reaction: 'thumbsup', item: { type: 'message', channel: 'CESC0000001', ts: '999.1' }, event_ts: '999.3' })
      await waitUntil(async () => (await readMeeting(world.journalRoot, meeting.id)).state === 'running', 30_000)
    } finally {
      if (savedBot === undefined) delete process.env.SOFTDEV_SLACK_BOT_TOKEN
      else process.env.SOFTDEV_SLACK_BOT_TOKEN = savedBot
    }
  }, 60_000)

  it('meetings: AI participants are ready at once (no session), a person is marked ready, and it opens when due', async () => {
    await slackWorld()
    const { createMeeting, markReady, readMeeting } = await import('../src/core/meetings')
    const meeting = await createMeeting(world.journalRoot, {
      title: 'Sprint 2 planning',
      chair: 'acme-manager',
      participants: [
        { id: 'acme-manager', name: 'Ray', kind: 'ai', worker: 'acme-manager' },
        { id: 'person:me', name: 'Me', kind: 'person', you: true },
      ],
      agenda: 'Plan',
      scheduledAt: new Date(Date.now() + 1500).toISOString(),
    })
    const route = () => (harness.orchestrator as unknown as { routeMeetings(): Promise<void> }).routeMeetings()
    await route()
    expect((await readMeeting(world.journalRoot, meeting.id)).ready).toEqual(['acme-manager'])
    expect((await new Journal(world.journalRoot).listGenericRuns()).runs).toHaveLength(0)
    await markReady(world.journalRoot, meeting.id, 'person:me')
    await new Promise((resolve) => setTimeout(resolve, 1600))
    await route()
    expect((await readMeeting(world.journalRoot, meeting.id)).state).toBe('running')
  }, 60_000)

  for (const from of ['person', 'worker'] as const) {
    it(`uses the Project Manager's strong model for planning only when a ${from === 'person' ? 'person asks (yes)' : 'worker asks (no)'}`, async () => {
      await slackWorld()
      const workers = join(dirname(world.configPath), 'workers')
      writeFileSync(join(workers, 'acme-pm.json'), JSON.stringify({ version: 1, project: 'Acme', projectId: 'acme', teamId: 'management', role: 'pm', repos: ['r'], profile: 'claude', model: 'sonnet', strong: { profile: 'claude', model: 'opus' }, pollSeconds: 30, maxActive: 1, maxWorking: 1, persona: { name: 'Nova', handle: 'elon' } }))
      await writeWorkerState(world.journalRoot, { name: 'acme-pm', project: 'Acme', projectId: 'acme', teamId: 'management', role: 'pm', status: 'running', pid: process.pid, active: [], parked: [], blocked: {}, updatedAt: new Date().toISOString() })
      socket!.message({ text: '@elon please plan Sprint 2 with its scope', ts: '1210.1', channel: 'CPROJECT001', ...(from === 'person' ? { user: 'U1' } : { bot_id: 'B1', username: 'acme-manager', user: undefined }) })
      await waitUntil(() => world.records().length > 0, 30_000)
      const argv = world.records()[world.records().length - 1].argv
      expect(argv[argv.indexOf('--model') + 1]).toContain(from === 'person' ? 'opus' : 'sonnet')
    }, 60_000)
  }

  it('a request from the Team Manager to the Project Manager about an issue starts the PM\'s session', async () => {
    await slackWorld()
    const workers = join(dirname(world.configPath), 'workers')
    writeFileSync(join(workers, 'acme-pm.json'), JSON.stringify({ version: 1, project: 'Acme', projectId: 'acme', teamId: 'management', role: 'pm', repos: ['r'], profile: 'claude', model: 'sonnet', pollSeconds: 30, maxActive: 1, maxWorking: 1, persona: { name: 'Nova', handle: 'elon' } }))
    await writeWorkerState(world.journalRoot, { name: 'acme-pm', project: 'Acme', projectId: 'acme', teamId: 'management', role: 'pm', status: 'running', pid: process.pid, active: [], parked: [], blocked: {}, updatedAt: new Date().toISOString() })
    socket!.message({ text: '@elon o/r#42 Implementation review needs a person at the bench: can you arrange it?', ts: '1205.1', channel: 'CPROJECT001', bot_id: 'B1', username: 'Ray', user: undefined })
    await waitUntil(async () => (await new Journal(world.journalRoot).listGenericRuns()).runs.length === 1, 30_000)
  }, 60_000)

  it('a request to the Project Manager in the project channel starts its session, with its brief', async () => {
    await slackWorld()
    const workers = join(dirname(world.configPath), 'workers')
    writeFileSync(join(workers, 'acme-pm.json'), JSON.stringify({ version: 1, project: 'Acme', projectId: 'acme', teamId: 'management', role: 'pm', repos: ['r'], profile: 'claude', model: 'sonnet', pollSeconds: 30, maxActive: 1, maxWorking: 1, persona: { name: 'Nova', handle: 'elon' } }))
    await writeWorkerState(world.journalRoot, { name: 'acme-pm', project: 'Acme', projectId: 'acme', teamId: 'management', role: 'pm', status: 'running', pid: process.pid, active: [], parked: [], blocked: {}, updatedAt: new Date().toISOString() })
    socket!.message({ text: '@elon please schedule the Sprint 2 planning meeting', ts: '1200.1', user: 'U1', channel: 'CPROJECT001' })
    const journal = new Journal(world.journalRoot)
    await waitUntil(async () => (await journal.listGenericRuns()).runs.length === 1, 30_000)
    await waitUntil(() => world.records().length > 0)
    const line = world.records()[world.records().length - 1].argv.join(' ')
    expect(line).toContain('Name: Nova')
    expect(line).toContain('Role: Project Manager')
    expect(line).toContain('schedule the Sprint 2 planning meeting')
  }, 60_000)

  it('waits for the issue to show ready-for-review before starting the review session, then starts it', async () => {
    await slackWorld()
    socket!.message({ text: '@TM o/r#42 I completed it, please review', ts: '750.1', bot_id: 'B1', username: 'developer', user: undefined })
    const journal = new Journal(world.journalRoot)
    await waitUntil(async () => (await readAudit(world.journalRoot)).some((event) => event.type === 'slack.waiting-for-state'), 30_000)
    expect((await journal.listGenericRuns()).runs).toHaveLength(0)
    world.setLabels(['ready-for-human-review'])
    await harness.orchestrator.refresh()
    await waitUntil(async () => (await journal.listGenericRuns()).runs.length === 1, 40_000)
    await waitUntil(() => world.records().length > 0)
    // the label and the request are two triggers of one review: one session, whichever came first
    const line = world.records()[0].argv.join(' ')
    expect(line).toContain('Review and acceptance rules')
    expect(line).not.toContain('did not show')
    const instance = (await listInstances(world.journalRoot)).find((entry) => entry.key === 'o/r#42' && entry.worker === 'acme-manager')
    expect(instance?.pipeline).toBe('human-review')
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect((await journal.listGenericRuns()).runs).toHaveLength(1)
  }, 90_000)

  it('starts the review session anyway when the label never comes, and tells it so', async () => {
    await slackWorld()
    const base = { id: 'review-completed', name: 'Review completed work', enabled: true, maxInstances: 3 }
    await saveWorkerPipelines('acme-manager', {
      version: 1,
      pipelines: [
        {
          ...base,
          nodes: [
            { id: 'e', type: 'event', kind: 'start', source: 'slack.message', filter: { channel: 'team', contains: ['please review'], waitForStatus: 'human-review', waitSeconds: 1 } },
            { id: 's', type: 'step', kind: 'review', name: 'Review', prompt: 'Review {issue}: {message}', resume: false },
          ],
          edges: [{ from: 'e', to: 's' }],
        },
      ],
    })
    socket!.message({ text: '@TM o/r#42 done, please review', ts: '751.1', user: 'U3' })
    await waitUntil(async () => (await new Journal(world.journalRoot).listGenericRuns()).runs.length === 1, 40_000)
    await waitUntil(() => world.records().length > 0)
    expect(world.records()[0].argv.join(' ')).toContain('did not show human-review')
  }, 90_000)

  it('starts the "select the next batch" pipeline for "@TM <text>" with no issue, passing the text as {message}', async () => {
    await slackWorld()
    socket!.message({ text: '@TM pls select more issues to be addressed', ts: '700.1' })
    const journal = new Journal(world.journalRoot)
    await waitUntil(async () => (await journal.listGenericRuns()).runs.length === 1, 30_000)
    await waitUntil(() => world.records().length > 0)
    const line = world.records()[0].argv.join(' ')
    expect(line).toContain('pls select more issues to be addressed')
    expect(line).toContain('thread 700.1')
    const [run] = (await journal.listGenericRuns()).runs
    expect(run.name).toContain('TM · request · pls select more issues')
    const instance = (await listInstances(world.journalRoot)).find((entry) => entry.pipeline === 'select-batch')
    expect(instance).toMatchObject({ worker: 'acme-manager', key: 'slack:CTEAMDEV001:700.1', state: 'running', slack: { channel: 'CTEAMDEV001', threadTs: '700.1' } })
  }, 60_000)

  it('gives a second request to the same worker to its open request session, not to a new one', async () => {
    await slackWorld()
    process.env.FAKE_TMUX_READY = '1'
    process.env.FAKE_TMUX_LOG = join(world.journalRoot, 'tmux.log')
    socket!.message({ text: '@TM break the Sprint 2 plan into issues', ts: '701.1' })
    const journal = new Journal(world.journalRoot)
    await waitUntil(async () => (await journal.listGenericRuns()).runs.length === 1, 30_000)
    socket!.message({ text: '@TM Sprint 2 issue is open, please break it down', ts: '702.1' })
    const log = process.env.FAKE_TMUX_LOG
    await waitUntil(() => existsSync(log) && readFileSync(log, 'utf8').includes('Sprint 2 issue is open, please break it down'), 30_000)
    expect(readFileSync(log, 'utf8')).toContain('thread 702.1')
    expect((await journal.listGenericRuns()).runs).toHaveLength(1)
  }, 60_000)

  it('does not resume a contributor whose last stage handed off: the message stays in the thread', async () => {
    await slackWorld({ label: 'agent:ready-to-test' })
    world.setScenario({ stepsByStage: { Test: [{ removeLabel: 'agent:ready-to-test' }, { addLabel: 'ready-for-human-review' }] }, result: { text: 'done' } })
    const journal = new Journal(world.journalRoot)
    await waitUntil(async () => (await journal.listRuns(ref)).runs.some((run) => run.outcome !== undefined), 30_000)
    const before = world.records().length
    socket!.message({ text: '@acme o/r#42 thanks, nice work', ts: '810.1', user: 'U2' })
    await waitUntil(async () => (await readAudit(world.journalRoot)).some((event) => event.type === 'slack.noted'), 30_000)
    expect(world.records().length).toBe(before)
  }, 60_000)

  it('delivers "@<collaborator> <issue> <text>" to the collaborator\'s session by resuming it, and never to its own post', async () => {
    await slackWorld({ label: 'agent:ready-to-test' })
    world.setScenario({
      stepsByStage: { Test: [{ comment: '## Test: asked the TM for a review' }, { removeLabel: 'agent:ready-to-test' }, { addLabel: 'waiting:human' }] },
      result: { text: 'waiting' },
    })
    const journal = new Journal(world.journalRoot)
    await waitUntil(async () => (await journal.listRuns(ref)).runs.some((run) => run.endedAt !== undefined), 30_000)
    const before = world.records().length
    // the collaborator's own post (shown under its name) is not delivered back to it
    socket!.message({ text: '@acme o/r#42 my own words', ts: '800.1', bot_id: 'B1', username: 'acme', user: undefined })
    socket!.message({ text: '@acme o/r#42 approved, please wrap up', ts: '800.2', user: 'U2' })
    await waitUntil(() => world.records().length > before, 30_000)
    const resumed = world.records()[world.records().length - 1].argv.join(' ')
    expect(resumed).toContain('approved, please wrap up')
    expect(resumed).not.toContain('my own words')
    expect((await journal.listRuns(ref)).runs.length).toBe(2)
  }, 60_000)

  it('a reply to a waiting collaborator whose provider is out starts its stage fresh on the fallback', async () => {
    await slackWorld({
      label: 'agent:ready-to-test',
      configPatch: (config) => { config.fallbacks = [{ from: { profile: 'claude' }, to: { profile: 'deepseek', model: 'deepseek-pro' } }] },
    })
    world.setScenario({
      stepsByStage: { Test: [{ comment: '## Test: asked the TM for a review' }, { removeLabel: 'agent:ready-to-test' }, { addLabel: 'waiting:human' }] },
      result: { text: 'waiting' },
    })
    const journal = new Journal(world.journalRoot)
    await waitUntil(async () => (await journal.listRuns(ref)).runs.some((run) => run.endedAt !== undefined), 30_000)
    ;(harness.orchestrator as unknown as { providerQuota: Map<string, object> }).providerQuota.set('["claude",null]', { retryAt: Date.now() + 57 * 3_600_000, kind: 'auth' })
    const before = world.records().length
    socket!.message({ text: '@acme o/r#42 approved, please wrap up', ts: '800.3', user: 'U2' })
    await waitUntil(() => world.records().length > before, 30_000)
    const started = world.records()[world.records().length - 1].argv
    expect(started).not.toContain('--resume')
    expect(started.join(' ')).toContain('approved, please wrap up')
    expect(started.join(' ')).toContain('stopped before it finished')
    await waitUntil(async () => (await journal.listRuns(ref)).runs.length === 2, 30_000)
    expect((await journal.listRuns(ref)).runs.find((run) => run.profile === 'deepseek')).toMatchObject({ model: 'deepseek-pro' })
  }, 60_000)

  it('types a person\'s reply in the thread into the live session, but not the session\'s own bot message', async () => {
    process.env.FAKE_TMUX_READY = '1'
    await slackWorld()
    process.env.FAKE_TMUX_LOG = join(world.journalRoot, 'tmux.log')
    socket!.message({ text: '@TM o/r#42 question?', ts: '600.1' })
    await waitUntil(async () => (await new Journal(world.journalRoot).listGenericRuns()).runs.length === 1, 30_000)
    socket!.message({ text: 'my own answer', ts: '600.2', thread_ts: '600.1', bot_id: 'B1', user: undefined })
    socket!.message({ text: 'go ahead, split it', ts: '600.3', thread_ts: '600.1', user: 'U2' })
    await waitUntil(() => existsSync(process.env.FAKE_TMUX_LOG as string) && readFileSync(process.env.FAKE_TMUX_LOG as string, 'utf8').includes('go ahead, split it'), 30_000)
    const typed = readFileSync(process.env.FAKE_TMUX_LOG as string, 'utf8')
    expect(typed).not.toContain('my own answer')
  }, 60_000)

  it('joins the label and the Slack message into one session for the issue', async () => {
    process.env.FAKE_TMUX_READY = '1'
    await slackWorld({ label: 'waiting:decision' })
    process.env.FAKE_TMUX_LOG = join(world.journalRoot, 'tmux.log')
    const journal = new Journal(world.journalRoot)
    await waitUntil(async () => (await journal.listGenericRuns()).runs.length === 1, 30_000)
    socket!.message({ text: '@TM o/r#42 also asking in Slack', ts: '800.1' })
    await waitUntil(() => existsSync(process.env.FAKE_TMUX_LOG as string) && readFileSync(process.env.FAKE_TMUX_LOG as string, 'utf8').includes('also asking in Slack'), 30_000)
    // the label's session had already ended in this test, so the message resumed it: still one session of its own
    const runs = (await journal.listGenericRuns()).runs
    expect(runs.filter((run) => !run.resumeOf)).toHaveLength(1)
    expect((await listInstances(world.journalRoot)).filter((entry) => entry.pipeline === 'decide' && entry.state !== 'done')).toHaveLength(1)
  }, 60_000)

  it('gives the Team Manager\'s session the Slack tool, signed as that worker', async () => {
    await slackWorld()
    writeSlackBotToken('xoxb-test-bot-token')
    socket!.message({ text: '@TM o/r#42 tool please', ts: '910.1' })
    await waitUntil(async () => (await new Journal(world.journalRoot).listGenericRuns()).runs.length === 1, 30_000)
    await waitUntil(() => world.records().length > 0)
    const argv = world.records()[0].argv
    const file = argv[argv.indexOf('--mcp-config') + 1]
    const servers = JSON.parse(readFileSync(file, 'utf8')).mcpServers
    expect(servers['softdev-slack'].args.at(-1)).toBe('slack-mcp')
    expect(servers['softdev-slack'].env.SOFTDEV_WORKER).toBe('acme-manager')
    expect(JSON.stringify(servers)).not.toContain('xoxb-test-bot-token')
  }, 60_000)

  it('answers to the handle of the Team Manager\'s persona', async () => {
    await slackWorld()
    const file = join(dirname(world.configPath), 'workers', 'acme-manager.json')
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), persona: { name: 'TM - Paul', handle: 'paul' } }))
    socket!.message({ text: '@paul o/r#42 are you there?', ts: '900.1' })
    await waitUntil(async () => (await new Journal(world.journalRoot).listGenericRuns()).runs.length === 1, 30_000)
    await waitUntil(() => world.records().length > 0)
    expect(world.records()[0].argv.join(' ')).toContain('are you there?')
  }, 60_000)

  it('starts nothing for a Team Manager held by a person, and says the request waits for them', async () => {
    await slackWorld()
    await mutateWorkerState(world.journalRoot, 'acme-manager', (state) => ({ ...state, driver: 'person' }))
    socket!.message({ text: '@TM o/r#42 should we split this?', ts: '1100.1', user: 'U1' })
    await waitUntil(async () => (await readAudit(world.journalRoot)).some((event) => event.type === 'slack.ignored' && String(event.message).includes('held by a person')), 30_000)
    expect((await new Journal(world.journalRoot).listGenericRuns()).runs).toHaveLength(0)
  }, 60_000)

  it('says so, and starts nothing, when the Team Manager is not on', async () => {
    await slackWorld({ managerRunning: false })
    socket!.message({ text: '@TM o/r#42 anyone there?', ts: '700.1' })
    await waitUntil(async () => (await readAudit(world.journalRoot)).some((event) => event.type === 'slack.ignored'), 30_000)
    expect((await new Journal(world.journalRoot).listGenericRuns()).runs).toHaveLength(0)
  }, 60_000)

  it('says so when the issue in the message is not one of the project', async () => {
    await slackWorld()
    socket!.message({ text: '@TM elsewhere/nowhere#9 hello', ts: '710.1' })
    await waitUntil(async () => (await readAudit(world.journalRoot)).some((event) => event.type === 'slack.unresolved'), 30_000)
    expect((await new Journal(world.journalRoot).listGenericRuns()).runs).toHaveLength(0)
  }, 60_000)

  it('ignores channels nobody here listens to; a person\'s message in a team channel always reaches its Team Manager', async () => {
    await slackWorld()
    socket!.message({ text: '@TM o/r#42 hello', ts: '720.2', channel: 'CSOMEWHERE01' })
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(world.records()).toHaveLength(0)
    socket!.message({ text: '@someone-else o/r#42 hello', ts: '720.3' })
    await waitUntil(async () => (await new Journal(world.journalRoot).listGenericRuns()).runs.length === 1, 30_000)
    await waitUntil(() => world.records().length > 0)
    expect(world.records()[0].argv.join(' ')).toContain('@someone-else o/r#42 hello')
    expect((await readAudit(world.journalRoot)).some((event) => event.type === 'slack.fallback')).toBe(true)
  }, 60_000)
})

describe('S6.32 worker session cap', () => {
  const second: IssueRef = { owner: 'o', repo: 'r', number: 43 }

  function addWorkerConfig(target: World): void {
    const dir = join(dirname(target.configPath), 'workers')
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, 'acme.json'),
      JSON.stringify({
        version: 1,
        role: 'issues',
        project: 'Acme',
        repos: ['r'],
        profile: 'claude',
        model: 'fable',
        pollSeconds: 0.02,
        maxActive: 2,
        maxWorking: 1,
      }),
    )
  }

  it('gives a quota continuation the next worker slot ahead of queued new work', async () => {
    world = makeWorld({ issues: { '43': { title: 'Second issue', labels: ['agent:ready-to-test'] } } })
    addWorkerConfig(world)
    await writeWorkerState(world.journalRoot, {
      name: 'acme', project: 'Acme', role: 'issues', status: 'running', pid: 0,
      active: [ref, second], parked: [], blocked: {}, updatedAt: new Date().toISOString(),
    })
    harness = makeOrchestrator(world)
    harness.config.fallbacks = [{ from: { profile: 'claude' }, to: { profile: 'deepseek', model: 'deepseek-pro' } }]
    world.setScenario({
      stepsByStage: { Test: [{ sleep: 400 }] },
      result: { isError: true, text: '429: reached your monthly usage limit' },
    })
    await harness.orchestrator.track(ref)
    await harness.orchestrator.track(second)
    await harness.orchestrator.pollIssue(ref)
    await harness.orchestrator.pollIssue(second)
    expect(harness.orchestrator.getStatus(second)?.status).toBe('queued')
    const [first] = await runs()
    await waitUntil(async () => !(await harness.runner.isAlive(first)))
    world.setScenario({ hang: true })
    await harness.orchestrator.checkLiveness()
    // Under load the continuation can start a moment after the liveness check returns.
    await waitUntil(async () => (await runs()).length > 1)
    expect((await runs())[1]).toMatchObject({ profile: 'deepseek', model: 'deepseek-pro' })
    expect((await harness.journal.listRuns(second)).runs).toHaveLength(0)
  })

  it('publishes the fallback while an in-progress stage waits for a slot', async () => {
    let now = new Date()
    world = makeWorld({ issues: {
      '43': { title: 'Second issue', labels: ['agent:ready-to-test'] },
      '44': { title: 'New pick', labels: ['agent:ready-to-test'] },
    } })
    harness = makeOrchestrator(world, { clock: () => now })
    harness.config.fallbacks = [{ from: { profile: 'claude' }, to: { profile: 'deepseek', model: 'deepseek-pro' } }]
    world.setScenario({ hang: true })
    await harness.orchestrator.track(second)
    await harness.orchestrator.pollIssue(second)
    const [running] = (await harness.journal.listRuns(second)).runs
    await waitUntil(async () => (await harness.journal.readStream(second, running.runId)).includes('"subtype":"init"'))

    world.setScenario({ result: { isError: true, text: '429: reached your monthly usage limit' } })
    await harness.orchestrator.track(ref)
    await harness.orchestrator.pollIssue(ref)
    const [first] = await runs()
    addWorkerConfig(world)
    await writeWorkerState(world.journalRoot, {
      name: 'acme', project: 'Acme', role: 'issues', status: 'running', pid: 0,
      active: [ref, second], parked: [], blocked: {}, updatedAt: new Date().toISOString(),
    })
    now = new Date(now.getTime() + 11_000)
    await waitUntil(async () => !(await harness.runner.isAlive(first)))
    await harness.orchestrator.checkLiveness()
    expect((await readOwnerView(world.journalRoot))?.issues.find((issue) => issue.issue === 'o/r#42'))
      .toMatchObject({ status: 'continuing', reason: 'continuing on deepseek · deepseek-pro', runId: first.runId })
    expect(await runs()).toHaveLength(1)

    // The controller claims a pick before asking the owner to start it, and
    // only adds the pick to its active list after the request returns.
    const newPick = { ...ref, number: 44 }
    await acquireClaim(world.journalRoot, newPick, { worker: 'acme', role: 'issues', project: 'Acme' }, 60_000)
    await harness.orchestrator.trackAutonomous(newPick)
    await harness.orchestrator.pollIssue(newPick)
    expect(harness.orchestrator.getStatus(newPick)?.status).toBe('queued')
    expect((await harness.journal.listRuns(newPick)).runs).toHaveLength(0)
  })

  describe('runs a restart cut off', () => {
    const third: IssueRef = { owner: 'o', repo: 'r', number: 44 }
    const tracked = (title: string) => ({ tracked: true, paused: false, title, overrides: {}, state: 'OPEN' as const, labels: ['agent:ready-to-test'] })
    const cutOff = (number: number, startedAt: string, extra: Record<string, unknown> = {}) => ({
      kind: 'headless' as const,
      stage: 'Test',
      label: 'agent:ready-to-test',
      sessionId: `00000000-0000-4000-8000-0000000000${number}`,
      cwd: world.repoPath,
      name: `r#${number} Test`,
      startedAt,
      ...extra,
    })
    async function restartWorld(): Promise<Journal> {
      world = makeWorld({ issues: { '43': { title: 'Second issue' }, '44': { title: 'New pick' } } })
      addWorkerConfig(world)
      await writeWorkerState(world.journalRoot, {
        name: 'acme', project: 'Acme', role: 'issues', status: 'running', pid: 0,
        active: [ref, second, third], parked: [], blocked: {}, updatedAt: new Date().toISOString(),
      })
      const journal = new Journal(world.journalRoot)
      for (const issue of [ref, second, third]) await journal.writeIssue('o', 'r', issue.number, tracked(`Issue ${issue.number}`))
      world.setScenario({ hang: true })
      return journal
    }

    it('resumes them before new work takes their worker\'s slot, oldest first, without waiting for a retry delay', async () => {
      const journal = await restartWorld()
      // Both ended mid-turn when the machine stopped; 43 started first. 44 is new work for the same worker.
      await journal.createRun(ref, cutOff(42, '2026-12-11T12:25:00.000Z', { endedAt: '2026-12-11T12:45:20.000Z', outcome: 'interrupted' }))
      const older = await journal.createRun(second, cutOff(43, '2026-12-11T12:17:00.000Z', { endedAt: '2026-12-11T12:45:19.000Z', outcome: 'interrupted' }))
      harness = makeOrchestrator(world)
      await harness.orchestrator.start()
      await waitUntil(() => world.records().length === 1)
      expect(world.records()[0].argv).toContain('--resume')
      expect(world.records()[0].argv).toContain(older.sessionId)
      expect(harness.orchestrator.getStatus(third)?.status).toBe('queued')
      expect(harness.orchestrator.getStatus(ref)?.status).toBe('interrupted')
      await harness.orchestrator.pollIssue(third)
      await harness.orchestrator.pollIssue(ref)
      expect(world.records()).toHaveLength(1)
      expect((await harness.journal.listRuns(third)).runs).toHaveLength(0)
      expect((await readAudit(world.journalRoot)).some((event) => event.type === 'session.resumed-after-restart' && event.issue === 'o/r#43')).toBe(true)
    })

    it('a run that finished its turn without handing off waits for its turn too, instead of taking the slot at once', async () => {
      const journal = await restartWorld()
      const older = await journal.createRun(second, cutOff(43, '2026-12-11T12:17:00.000Z', { endedAt: '2026-12-11T12:45:19.000Z', outcome: 'interrupted' }))
      // Still open in the journal: its process ended with the machine after a turn that had finished.
      const newer = await journal.createRun(ref, cutOff(42, '2026-12-11T13:24:00.000Z', { pid: 999_999 }))
      writeFileSync(
        journal.streamPath('o', 'r', 42, newer.runId),
        `${JSON.stringify({ type: 'system', subtype: 'init', session_id: newer.sessionId })}\n${JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'paused here', num_turns: 3, duration_ms: 10, total_cost_usd: 0 })}\n`,
      )
      world.setLabels([]) // the stage takes its own label off when it starts
      harness = makeOrchestrator(world)
      harness.config.resumeAfterRestart = true
      await harness.orchestrator.start()
      await waitUntil(() => world.records().length === 1)
      expect(world.records()[0].argv).toContain(older.sessionId)
      await harness.orchestrator.pollIssue(ref)
      expect(world.records()).toHaveLength(1)
      expect((await harness.journal.listRuns(ref)).runs.map((run) => run.outcome)).toEqual(['interrupted'])
    })
  })

  it('queues a second worker issue at maxWorking and starts it when the first session ends', async () => {
    world = makeWorld({
      issueLabels: ['agent:ready-to-test'],
      issues: { '43': { title: 'Second issue', labels: ['agent:ready-to-test'] } },
    })
    addWorkerConfig(world)
    await writeWorkerState(world.journalRoot, {
      name: 'acme',
      project: 'Acme',
      role: 'issues',
      status: 'running',
      pid: 0,
      active: [ref, second],
      parked: [],
      blocked: {},
      updatedAt: new Date().toISOString(),
    })
    world.setScenario({
      stepsByStage: {
        Test: [
          { sleep: 300 },
          { removeLabel: 'agent:ready-to-test' },
          { comment: '## Test: done' },
          { addLabel: 'agent:ready-to-test-review' },
        ],
      },
    })
    harness = makeOrchestrator(world)
    await harness.orchestrator.track(ref)
    await harness.orchestrator.track(second)
    // Start #42 first so the slot is deterministic; the poll loop then sees it live.
    await harness.orchestrator.pollIssue(ref)
    await harness.orchestrator.start()

    await waitUntil(async () => (await harness.journal.listRuns(ref)).runs.length === 1)
    await waitUntil(() => harness.orchestrator.getStatus(second)?.status === 'queued')
    expect((await harness.journal.listRuns(second)).runs).toHaveLength(0)
    expect(harness.orchestrator.getStatus(second)?.reason).toContain('1/1 running')
    expect(
      (await readAudit(world.journalRoot)).some(
        (event) => event.type === 'issue.queued' && event.issue === 'o/r#43',
      ),
    ).toBe(true)

    // The first session hands off and ends; the queued issue starts on a later poll.
    await waitUntil(async () => (await harness.journal.listRuns(second)).runs.length === 1)
    await waitUntil(() => harness.orchestrator.getStatus(second)?.status === 'running')
    expect((await harness.journal.listRuns(second)).runs[0].stage).toBe('Test')
    expect(
      (await readAudit(world.journalRoot)).some(
        (event) => event.type === 'issue.queue-released' && event.issue === 'o/r#43',
      ),
    ).toBe(true)
  })
})

describe('S6.33 MCP reconnect', () => {
  it('restarts an idle session and resumes the same Claude conversation', async () => {
    world = makeWorld()
    harness = makeOrchestrator(world)
    const journal = harness.journal
    const startedAt = new Date(Date.now() - 10 * 60_000).toISOString()
    const run = await journal.createGenericRun({
      kind: 'generic',
      sessionId: 'reconnect-session',
      cwd: world.repoPath,
      name: 'PM · o/r#42',
      project: 'Acme',
      startedAt,
    })
    const message = await harness.orchestrator.reconnectGeneric(run.runId)
    expect(message).toContain('reconnected')
    const runs = (await journal.listGenericRuns()).runs
    const old = runs.find((candidate) => candidate.runId === run.runId)
    const resumed = runs.find((candidate) => candidate.resumeOf === run.runId)
    expect(old).toMatchObject({ endedAt: expect.any(String), outcome: 'stopped' })
    expect(resumed).toMatchObject({ sessionId: 'reconnect-session' })
    expect(resumed?.endedAt).toBeUndefined()
    expect(
      (await readAudit(world.journalRoot)).some(
        (event) => event.type === 'mcp.session-reconnected' && (event.message ?? '').includes('reconnect-session'),
      ),
    ).toBe(true)
  })

  it('refuses to restart a live session that was active moments ago', async () => {
    world = makeWorld()
    harness = makeOrchestrator(world)
    const journal = harness.journal
    const transcript = join(
      process.env.CLAUDE_CONFIG_DIR as string,
      'projects',
      encodeProjectDir(world.repoPath),
      'busy-session.jsonl',
    )
    mkdirSync(join(transcript, '..'), { recursive: true })
    writeFileSync(transcript, `${JSON.stringify({ type: 'assistant' })}\n`)
    const run = await journal.createGenericRun({
      kind: 'generic',
      sessionId: 'busy-session',
      pid: process.pid,
      cwd: world.repoPath,
      name: 'PM · o/r#42',
      startedAt: new Date().toISOString(),
    })
    await expect(harness.orchestrator.reconnectGeneric(run.runId)).rejects.toThrow('was active')
    expect((await journal.listGenericRuns()).runs).toHaveLength(1)
  })
})

describe('S6.34 a live PM session that hits an API error', () => {
  const accountsConfig = (config: Record<string, unknown>): void => {
    const profiles = config.profiles as Record<string, Record<string, unknown>>
    profiles.deepseek = {
      ...profiles.deepseek,
      accounts: { a: { env: { ANTHROPIC_AUTH_TOKEN: 'key-a' } }, b: { env: { ANTHROPIC_AUTH_TOKEN: 'key-b' } } },
    }
    config.defaultProfile = 'deepseek'
  }

  const children: ChildProcess[] = []
  let tmuxLog = ''
  afterEach(() => {
    for (const child of children.splice(0)) child.kill('SIGKILL')
    delete process.env.FAKE_TMUX_LOG
    delete process.env.FAKE_TMUX_READY
  })

  async function liveSession(
    rows: object[],
    account?: string,
    options: { clock?: () => Date; configPatch?: (config: Record<string, unknown>) => void; profile?: string; startedAt?: string; networkUp?: () => Promise<boolean> } = {},
  ) {
    world = makeWorld({ configPatch: options.configPatch ?? accountsConfig })
    tmuxLog = join(world.journalRoot, 'tmux-keys.log')
    process.env.FAKE_TMUX_LOG = tmuxLog
    process.env.FAKE_TMUX_READY = '1'
    harness = makeOrchestrator(world, { ...(options.clock ? { clock: options.clock } : {}), ...(options.networkUp ? { networkUp: options.networkUp } : {}) })
    const sessionId = 'pm-error-session'
    const transcript = join(process.env.CLAUDE_CONFIG_DIR as string, 'projects', encodeProjectDir(world.repoPath), `${sessionId}.jsonl`)
    mkdirSync(join(transcript, '..'), { recursive: true })
    writeFileSync(transcript, rows.map((row) => JSON.stringify(row)).join('\n') + '\n')
    // reconcile() only adopts a session whose process command line carries its id.
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)', sessionId], { stdio: 'ignore' })
    children.push(child)
    await waitUntil(async () => (await findSessionPid(sessionId)) !== undefined)
    const run = await harness.journal.createGenericRun({
      kind: 'generic',
      sessionId,
      pid: child.pid,
      cwd: world.repoPath,
      name: 'PM · o/r#42',
      profile: options.profile ?? 'deepseek',
      ...(account ? { account } : {}),
      startedAt: options.startedAt ?? new Date(Date.now() - 10 * 60_000).toISOString(),
    })
    await harness.orchestrator.reconcile()
    return run
  }

  const apiError = (text: string, error?: string) => ({
    type: 'assistant',
    isApiErrorMessage: true,
    ...(error ? { error } : {}),
    timestamp: new Date().toISOString(),
    message: { content: [{ type: 'text', text }] },
  })
  const resumedRun = async (runId: string) => (await harness.journal.listGenericRuns()).runs.find((r) => r.resumeOf === runId)

  it('S6.34 switches off a limited account and restarts the session on the next one', async () => {
    const run = await liveSession([apiError('API Error: Request rejected (429) · you have reached your session usage limit')], 'a')
    await harness.orchestrator.pollAll()
    expect((await resumedRun(run.runId))?.account).toBe('b')
    const audit = await readAudit(world.journalRoot)
    expect(audit.some((event) => event.type === 'account.failover' && (event.message ?? '').includes('now using b'))).toBe(true)
    // the resumed conversation is told to carry on, not left at an empty prompt
    await waitUntil(() => existsSync(tmuxLog) && readFileSync(tmuxLog, 'utf8').includes('Please continue exactly where you left off'), 8_000)
  })

  it('S6.34 a person can resume a stuck session from its own screen, even with autoSwitch off', async () => {
    const run = await liveSession([apiError('API Error: Request rejected (429) · usage limit')], 'a')
    const profile = harness.config.profiles.deepseek!
    profile.autoSwitch = false
    await expect(harness.orchestrator.recoverSession({ runId: run.runId })).resolves.toContain('resumed on account b')
    expect((await resumedRun(run.runId))?.account).toBe('b')
  })

  it('S6.34 restarts a session started before the account change on the active account', async () => {
    const run = await liveSession([apiError('Please run /login · API Error: 401 Unauthorized', 'authentication_failed')])
    await harness.orchestrator.pollAll()
    expect((await resumedRun(run.runId))?.account).toBe('a')
  })

  it('S6.34 a session whose provider rejects the login and has no other account starts again on the fallback', async () => {
    const run = await liveSession([apiError('API Error: 403 · Your subscription has ended. Please run /login', 'authentication_failed')], undefined, {
      configPatch: (config) => {
        config.defaultProfile = 'claude'
        config.fallbacks = [{ from: { profile: 'claude' }, to: { profile: 'deepseek', model: 'deepseek-pro' } }]
      },
      profile: 'claude',
    })
    await harness.orchestrator.pollAll()
    const runs = (await harness.journal.listGenericRuns()).runs
    expect(runs.find((entry) => entry.runId === run.runId)?.endedAt).toBeDefined()
    expect(runs.find((entry) => entry.runId !== run.runId && entry.name === run.name)).toMatchObject({ profile: 'deepseek', model: 'deepseek-pro' })
    expect((await readNotifications(world.journalRoot)).items.filter((item) => (item.title ?? '').startsWith('claude'))).toHaveLength(1)
  })

  it('S6.34 waits for an account to have room instead of failing, and carries on when one does', async () => {
    let now = new Date()
    const oneAccount = (config: Record<string, unknown>): void => {
      const profiles = config.profiles as Record<string, Record<string, unknown>>
      profiles.deepseek = { ...profiles.deepseek, accounts: { a: { env: { ANTHROPIC_AUTH_TOKEN: 'key-a' } } } }
      config.defaultProfile = 'deepseek'
    }
    const run = await liveSession([apiError('API Error: Request rejected (429) · usage limit')], 'a', { clock: () => now, configPatch: oneAccount })
    await harness.orchestrator.pollAll()
    // nothing else to move to: it waits (and says so), it does not throw or restart
    expect(await resumedRun(run.runId)).toBeUndefined()
    expect(harness.events.filter((event) => event.type === 'error')).toEqual([])
    expect((await readAudit(world.journalRoot)).some((event) => event.type === 'session.waiting')).toBe(true)
    // a second account appears (a Settings save); after the wait it is used
    harness.config.profiles.deepseek!.accounts!.b = { env: { ANTHROPIC_AUTH_TOKEN: 'key-b' } }
    await harness.orchestrator.pollAll()
    expect(await resumedRun(run.runId)).toBeUndefined() // still inside the wait
    now = new Date(now.getTime() + 21 * 60_000)
    await harness.orchestrator.pollAll()
    expect((await resumedRun(run.runId))?.account).toBe('b')
  })

  it('S6.34 a session whose profile has no accounts waits out the limit and is then told to carry on', async () => {
    let now = new Date()
    const run = await liveSession([apiError('API Error: Request rejected (429) · usage limit')], undefined, {
      clock: () => now,
      configPatch: (config) => {
        config.defaultProfile = 'claude'
      },
      profile: 'claude',
    })
    await harness.orchestrator.pollAll()
    expect((await readAudit(world.journalRoot)).some((event) => event.type === 'session.waiting')).toBe(true)
    expect(existsSync(tmuxLog) && readFileSync(tmuxLog, 'utf8').includes('Please continue')).toBe(false)
    now = new Date(now.getTime() + 21 * 60_000)
    await harness.orchestrator.pollAll()
    await waitUntil(() => existsSync(tmuxLog) && readFileSync(tmuxLog, 'utf8').includes('Please continue exactly where you left off'), 8_000)
    expect(await resumedRun(run.runId)).toBeUndefined() // same process, just nudged
  })

  it('S6.34 a look that could not reach the API (a network error) is told to carry on once the network is back, not left working', async () => {
    let now = new Date()
    let online = false
    const run = await liveSession([apiError("API Error: Can't reach the API server — check your internet or DNS (EAI_AGAIN)", 'server_error')], undefined, {
      clock: () => now,
      configPatch: (config) => {
        config.defaultProfile = 'claude'
        config.fallbacks = [{ from: { profile: 'claude' }, to: { profile: 'deepseek', model: 'deepseek-pro' } }]
      },
      profile: 'claude',
      networkUp: async () => online,
    })
    const nudge = vi.spyOn(harness.runner, 'nudgeDetached').mockResolvedValue(undefined)
    await harness.orchestrator.pollAll()
    expect(nudge).not.toHaveBeenCalled() // a short wait first
    now = new Date(now.getTime() + 61_000)
    await harness.orchestrator.pollAll()
    expect(nudge).not.toHaveBeenCalled() // the network is still out
    online = true
    now = new Date(now.getTime() + 31_000)
    await harness.orchestrator.pollAll()
    await waitUntil(() => nudge.mock.calls.length === 1)
    expect(nudge).toHaveBeenCalledWith(run.sessionId, expect.stringContaining('Please continue exactly where you left off'))
    expect(await resumedRun(run.runId)).toBeUndefined() // the same session, on the same provider
    expect((await harness.journal.listGenericRuns()).runs.some((entry) => entry.profile === 'deepseek')).toBe(false)
    expect(existsSync(join(world.journalRoot, 'provider-quota.json'))).toBe(false)
  })

  it('S6.34 a session whose access token expired is told to carry on once, on the same provider, not moved', async () => {
    let now = new Date()
    await liveSession([apiError('Failed to authenticate. API Error: 401 OAuth access token has expired. Re-authenticate to continue.', 'authentication_failed')], undefined, {
      clock: () => now,
      configPatch: (config) => {
        config.defaultProfile = 'claude'
        config.fallbacks = [{ from: { profile: 'claude' }, to: { profile: 'deepseek', model: 'deepseek-pro' } }]
      },
      profile: 'claude',
    })
    const nudge = vi.spyOn(harness.runner, 'nudgeDetached').mockResolvedValue(undefined)
    await harness.orchestrator.pollAll()
    expect(nudge).not.toHaveBeenCalled()
    now = new Date(now.getTime() + 61_000)
    await harness.orchestrator.pollAll()
    await waitUntil(() => nudge.mock.calls.length === 1)
    expect((await harness.journal.listGenericRuns()).runs.some((run) => run.profile === 'deepseek')).toBe(false)
    expect(existsSync(join(world.journalRoot, 'provider-quota.json'))).toBe(false)
  })

  it.each([
    ['before', '2026-12-10T11:05:45Z', '2026-12-10T11:10:30Z', '5 minutes'],
    ['after', '2026-12-10T11:31:00Z', '2026-12-10T11:31:20Z', '0 minutes'],
  ])('S6.34 recovers a Claude 5-hour limit noticed %s its reset', async (_, observedAt, retryAt, wait) => {
    let now = new Date(observedAt)
    const error = {
      ...apiError("You've hit your 5-hour limit · resets 11:10am (Europe/London)", 'rate_limit'),
      timestamp: '2026-12-10T11:05:44.150Z',
    }
    const run = await liveSession([error], undefined, {
      clock: () => now, configPatch: () => {}, profile: 'claude', startedAt: '2026-12-10T10:55:45Z',
    })
    const nudge = vi.spyOn(harness.runner, 'nudgeDetached').mockResolvedValue(undefined)

    await harness.orchestrator.pollAll()
    expect(await readAudit(world.journalRoot)).toContainEqual(expect.objectContaining({
      type: 'session.waiting',
      message: expect.stringContaining(`trying again in ${wait}`),
    }))
    if (observedAt < '2026-12-10T11:10:00Z') {
      now = new Date('2026-12-10T11:10:00Z')
      await harness.orchestrator.pollAll()
    }
    expect(nudge).not.toHaveBeenCalled()

    now = new Date(retryAt)
    await harness.orchestrator.pollAll()
    expect(nudge).toHaveBeenCalledTimes(1)
    expect(nudge).toHaveBeenCalledWith(run.sessionId, expect.stringContaining('Please continue exactly where you left off'))
    expect(await resumedRun(run.runId)).toBeUndefined()
  })

  it('S6.34 also restarts a live interactive stage session on the next account', async () => {
    world = makeWorld({ wip: true, configPatch: accountsConfig })
    harness = makeOrchestrator(world)
    process.env.FAKE_TMUX_LOG = join(world.journalRoot, 'tmux-keys.log')
    const sessionId = 'stage-error-session'
    const transcript = join(process.env.CLAUDE_CONFIG_DIR as string, 'projects', encodeProjectDir(world.repoPath), `${sessionId}.jsonl`)
    mkdirSync(join(transcript, '..'), { recursive: true })
    writeFileSync(transcript, `${JSON.stringify(apiError('API Error: Request rejected (429) · usage limit'))}\n`)
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)', sessionId], { stdio: 'ignore' })
    children.push(child)
    await waitUntil(async () => (await findSessionPid(sessionId)) !== undefined)
    await harness.orchestrator.track(ref)
    await harness.journal.createRun(ref, {
      kind: 'interactive',
      stage: 'Test',
      label: 'agent:ready-to-test',
      sessionId,
      pid: child.pid,
      profile: 'deepseek',
      account: 'a',
      cwd: world.repoPath,
      name: 'Test o/r#42',
      startedAt: new Date(Date.now() - 10 * 60_000).toISOString(),
    } as never)
    await harness.orchestrator.reconcile()
    await harness.orchestrator.pollAll()
    await waitUntil(async () => (await harness.journal.listRuns(ref)).runs.length === 2)
    const [old, resumed] = (await harness.journal.listRuns(ref)).runs
    expect(old).toMatchObject({ kind: 'interactive', endedAt: expect.any(String) })
    expect(resumed).toMatchObject({ kind: 'interactive', account: 'b', sessionId })
  })

  /** A Contributor's Test stage running in tmux whose transcript ends on `error`; `retryAt` remembers claude · sonnet as out. */
  async function interactiveStage(error: object, options: { profile?: string; account?: string; configPatch?: (config: Record<string, unknown>) => void; retryAt?: number; busySlot?: boolean } = {}) {
    world = makeWorld({
      ...(options.busySlot ? { issues: { '43': { title: 'Second issue', labels: ['agent:ready-to-test'] } } } : {}),
      configPatch: options.configPatch ?? ((config) => {
        config.fallbacks = [{ from: { profile: 'claude' }, to: { profile: 'deepseek', model: 'deepseek-pro' } }]
      }),
    })
    if (options.retryAt !== undefined) {
      mkdirSync(world.journalRoot, { recursive: true })
      writeFileSync(join(world.journalRoot, 'provider-quota.json'), JSON.stringify({ '["claude","sonnet"]': { retryAt: options.retryAt } }))
    }
    harness = makeOrchestrator(world)
    process.env.FAKE_TMUX_LOG = join(world.journalRoot, 'tmux-keys.log')
    process.env.FAKE_TMUX_READY = '1'
    const sessionId = 'stage-auth-session'
    const transcript = join(process.env.CLAUDE_CONFIG_DIR as string, 'projects', encodeProjectDir(world.repoPath), `${sessionId}.jsonl`)
    mkdirSync(join(transcript, '..'), { recursive: true })
    writeFileSync(transcript, `${JSON.stringify(error)}\n`)
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)', sessionId], { stdio: 'ignore' })
    children.push(child)
    await waitUntil(async () => (await findSessionPid(sessionId)) !== undefined)
    const second = { ...ref, number: 43 }
    if (options.busySlot) {
      // the Contributor's one session slot is taken by another item: the stage waits for it, continuing on the fallback
      addWorker(world)
      await writeWorkerState(world.journalRoot, {
        name: 'acme', project: 'Acme', role: 'issues', status: 'running', pid: 0,
        active: [ref, second], parked: [], blocked: {}, updatedAt: new Date().toISOString(),
      })
      world.setScenario({ hang: true })
      await harness.orchestrator.track(second)
      await harness.orchestrator.pollIssue(second)
    }
    await harness.orchestrator.track(ref)
    const run = await harness.journal.createRun(ref, {
      kind: 'interactive',
      stage: 'Test',
      label: 'agent:ready-to-test',
      sessionId,
      pid: child.pid,
      profile: options.profile ?? 'claude',
      model: 'sonnet',
      ...(options.account ? { account: options.account } : {}),
      cwd: world.repoPath,
      name: 'Test o/r#42',
      startedAt: new Date(Date.now() - 10 * 60_000).toISOString(),
    } as never)
    await harness.orchestrator.reconcile()
    return run
  }

  function addWorker(target: World): void {
    const dir = join(dirname(target.configPath), 'workers')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'acme.json'), JSON.stringify({ version: 1, role: 'issues', project: 'Acme', repos: ['r'], profile: 'claude', model: 'sonnet', pollSeconds: 0.02, maxActive: 2, maxWorking: 1 }))
  }

  const subscriptionEnded = () => apiError('API Error: 403 · Your subscription has ended. Please run /login', 'authentication_failed')

  it('S6.34 an interactive stage whose provider rejects the login continues on the fallback, label and work kept', async () => {
    const run = await interactiveStage(subscriptionEnded())
    world.setScenario({ hang: true })
    await harness.orchestrator.pollAll()
    await waitUntil(async () => (await harness.journal.listRuns(ref)).runs.some((entry) => entry.profile === 'deepseek'), 30_000)
    const all = (await harness.journal.listRuns(ref)).runs
    expect(all.find((entry) => entry.runId === run.runId)).toMatchObject({ endedAt: expect.any(String), fallbackFor: 'auth' })
    const next = all.find((entry) => entry.profile === 'deepseek')
    expect(next).toMatchObject({ kind: 'headless', stage: 'Test', model: 'deepseek-pro' })
    // a fresh start on another provider: told to read the state first, the earlier work is kept
    expect(next?.prompt).toContain('First read the issue')
    expect(next?.prompt).toContain('uncommitted changes')
    expect(world.readState().issues['42'].labels).toContain('agent:ready-to-test')
    expect((await harness.journal.readIssue('o', 'r', 42))?.paused).toBe(false)
    expect((await readAudit(world.journalRoot)).some((event) => event.type === 'issue.usage-limit')).toBe(false)
    expect((await readNotifications(world.journalRoot)).items.filter((item) => (item.title ?? '').startsWith('claude rejected'))).toHaveLength(1)
  })

  it('S6.34 an interactive stage moved to the fallback shows "continuing on" while it waits for a slot, and keeps its holder', async () => {
    await interactiveStage(subscriptionEnded(), { busySlot: true })
    await harness.orchestrator.pollAll()
    await waitUntil(() => harness.orchestrator.getStatus(ref)?.status === 'continuing', 30_000)
    expect(harness.orchestrator.getStatus(ref)).toMatchObject({ status: 'continuing', reason: 'continuing on deepseek · deepseek-pro' })
    expect((await readWorkerState(world.journalRoot, 'acme'))?.active.map((entry) => entry.number)).toContain(42)
    expect((await harness.journal.listRuns(ref)).runs.some((entry) => entry.profile === 'deepseek')).toBe(false)
  })

  it('S6.34 an interactive stage whose provider rejects the login moves to another working account first', async () => {
    const run = await interactiveStage(subscriptionEnded(), {
      profile: 'deepseek',
      account: 'a',
      configPatch: (config) => {
        accountsConfig(config)
        config.fallbacks = [{ from: { profile: 'deepseek' }, to: { profile: 'claude', model: 'sonnet' } }]
      },
    })
    await harness.orchestrator.pollAll()
    await waitUntil(async () => (await harness.journal.listRuns(ref)).runs.length === 2)
    const resumed = (await harness.journal.listRuns(ref)).runs.find((entry) => entry.runId !== run.runId)
    expect(resumed).toMatchObject({ kind: 'interactive', account: 'b', profile: 'deepseek' })
  })

  it.each([
    ['far away', 3 * 3_600_000, true],
    ['close', 5 * 60_000, false],
  ])('S6.34 an interactive stage on a limit whose remembered reset is %s (in %s ms) moves to the fallback: %s', async (_, inMs, moves) => {
    await interactiveStage(apiError('API Error: Request rejected (429) · usage limit'), { retryAt: Date.now() + (inMs as number) })
    world.setScenario({ hang: true })
    await harness.orchestrator.pollAll()
    if (moves) {
      await waitUntil(async () => (await harness.journal.listRuns(ref)).runs.some((entry) => entry.profile === 'deepseek'), 30_000)
      expect((await readAudit(world.journalRoot)).some((event) => event.type === 'session.waiting')).toBe(false)
    } else {
      expect((await readAudit(world.journalRoot)).some((event) => event.type === 'session.waiting')).toBe(true)
      expect((await harness.journal.listRuns(ref)).runs).toHaveLength(1)
    }
  })

  it('S6.34 leaves a session alone once it answered normally after the error', async () => {
    const run = await liveSession([
      apiError('API Error: Request rejected (429) · usage limit'),
      { type: 'assistant', timestamp: new Date().toISOString(), message: { content: [{ type: 'text', text: 'Done.' }] } },
    ], 'a')
    await harness.orchestrator.pollAll()
    expect(await resumedRun(run.runId)).toBeUndefined()
  })
})

describe('S6.35 an interrupted PM session', () => {
  const children: ChildProcess[] = []
  afterEach(() => {
    for (const child of children.splice(0)) child.kill('SIGKILL')
    delete process.env.FAKE_TMUX_LOG
    delete process.env.FAKE_TMUX_READY
  })

  const row = (kind: 'user' | 'text' | 'tool' | 'error') => {
    const base = { timestamp: new Date().toISOString() }
    if (kind === 'user') return { ...base, type: 'user', message: { content: 'please continue the review' } }
    if (kind === 'error') return { ...base, type: 'assistant', isApiErrorMessage: true, message: { content: [{ type: 'text', text: 'API Error: 529 overloaded' }] } }
    return { ...base, type: 'assistant', message: { content: [kind === 'tool' ? { type: 'tool_use', name: 'Bash', input: {} } : { type: 'text', text: 'Done.' }] } }
  }

  /** A live PM whose process is then killed, as a crash or a reboot would. */
  async function lostSession(last: 'user' | 'text' | 'tool' | 'error', configPatch?: (config: Record<string, unknown>) => void) {
    world = makeWorld({ ...(configPatch ? { configPatch } : {}) })
    harness = makeOrchestrator(world)
    process.env.FAKE_TMUX_LOG = join(world.journalRoot, 'tmux-keys.log')
    process.env.FAKE_TMUX_READY = '1'
    const sessionId = `lost-session-${last}`
    const transcript = join(process.env.CLAUDE_CONFIG_DIR as string, 'projects', encodeProjectDir(world.repoPath), `${sessionId}.jsonl`)
    mkdirSync(join(transcript, '..'), { recursive: true })
    writeFileSync(transcript, `${JSON.stringify(row(last))}\n`)
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)', sessionId], { stdio: 'ignore' })
    children.push(child)
    await waitUntil(async () => (await findSessionPid(sessionId)) !== undefined)
    const run = await harness.journal.createGenericRun({
      kind: 'generic',
      sessionId,
      pid: child.pid,
      cwd: world.repoPath,
      name: 'PM · o/r#42',
      startedAt: new Date(Date.now() - 10 * 60_000).toISOString(),
    })
    await harness.orchestrator.reconcile()
    child.kill('SIGKILL')
    await waitUntil(async () => (await findSessionPid(sessionId)) === undefined)
    await harness.orchestrator.checkLiveness()
    return run
  }
  const generic = async () => (await harness.journal.listGenericRuns()).runs

  it('S6.35 records a session cut off mid-turn as interrupted and resumes it, telling it to carry on', async () => {
    const run = await lostSession('tool')
    const runs = await generic()
    expect(runs.find((r) => r.runId === run.runId)).toMatchObject({ outcome: 'interrupted' })
    const resumed = runs.find((r) => r.resumeOf === run.runId)
    expect(resumed).toBeDefined()
    expect((await readAudit(world.journalRoot)).some((event) => event.type === 'session.interrupted')).toBe(true)
    // the watcher tells the resumed conversation to carry on, once
    await harness.orchestrator.pollAll()
    await waitUntil(() => existsSync(process.env.FAKE_TMUX_LOG as string) && readFileSync(process.env.FAKE_TMUX_LOG as string, 'utf8').includes('Please continue exactly where you left off'), 8_000)
    expect((await generic()).find((r) => r.runId === resumed?.runId)?.continuedAt).toBeDefined()
  })

  it('S6.35 treats a provider error and an unanswered prompt the same way', async () => {
    for (const last of ['error', 'user'] as const) {
      const run = await lostSession(last)
      expect((await generic()).some((r) => r.resumeOf === run.runId)).toBe(true)
      world.cleanup()
    }
  })

  it('S6.35 leaves a conversation that had finished answering alone', async () => {
    const run = await lostSession('text')
    const runs = await generic()
    expect(runs.find((r) => r.runId === run.runId)?.outcome).toBeUndefined()
    expect(runs.some((r) => r.resumeOf === run.runId)).toBe(false)
  })

  it('S6.35 only records the interruption when auto-resume is off', async () => {
    const run = await lostSession('tool', (config) => {
      config.autoResume = false
    })
    const runs = await generic()
    expect(runs.find((r) => r.runId === run.runId)).toMatchObject({ outcome: 'interrupted' })
    expect(runs.some((r) => r.resumeOf === run.runId)).toBe(false)
  })
})

describe('S6.31 PM auto-completion', () => {
  it('completes an ended triggered PM once the issue moves past its trigger state', async () => {
    world = makeWorld({ issueLabels: ['agent:ready-to-test'] })
    harness = makeOrchestrator(world)
    const journal = new Journal(world.journalRoot)
    await journal.createGenericRun({
      kind: 'generic',
      sessionId: 'pm-session',
      cwd: '/repo',
      name: 'PM · o/r#42 · Test · waiting:merge',
      project: 'Acme',
      startedAt: '2026-11-17T09:00:00.000Z',
      endedAt: '2026-11-17T09:10:00.000Z',
      pmTrigger: { issue: 'o/r#42', status: 'blocked', waiting: 'waiting:merge', stage: 'Test', at: '2026-11-17T09:00:00.000Z' },
    })
    await harness.orchestrator.track(ref)
    await harness.orchestrator.start()
    await waitUntil(async () => (await journal.listGenericRuns()).runs[0]?.outcome === 'completed')
    expect((await readAudit(world.journalRoot)).some((event) => event.type === 'pm.auto-completed' && event.issue === 'o/r#42')).toBe(true)
  })

  it('completes a live triggered PM after its transcript has been quiet', async () => {
    world = makeWorld({ issueLabels: ['agent:ready-to-test'] })
    harness = makeOrchestrator(world)
    const journal = new Journal(world.journalRoot)
    const transcript = join(
      process.env.CLAUDE_CONFIG_DIR as string,
      'projects',
      encodeProjectDir('/repo'),
      'node.jsonl',
    )
    mkdirSync(join(transcript, '..'), { recursive: true })
    writeFileSync(transcript, `${JSON.stringify({ type: 'assistant' })}
`)
    const old = new Date(Date.now() - 10 * 60_000)
    utimesSync(transcript, old, old)
    expect(await sessionLastActivity({ cwd: '/repo', sessionId: 'node' })).toBeLessThan(Date.now() - 5 * 60_000)
    await journal.createGenericRun({
      kind: 'generic',
      sessionId: 'node',
      pid: process.pid,
      cwd: '/repo',
      name: 'PM · o/r#42 · Test · waiting:merge',
      project: 'Acme',
      startedAt: '2026-11-17T09:00:00.000Z',
      pmTrigger: { issue: 'o/r#42', status: 'blocked', waiting: 'waiting:merge', stage: 'Test', at: '2026-11-17T09:00:00.000Z' },
    })
    await harness.orchestrator.track(ref)
    await harness.orchestrator.start()
    await waitUntil(async () => (await journal.listGenericRuns()).runs[0]?.outcome === 'completed')
  })

  it('completes a live triggered PM one quiet minute after the issue closes', async () => {
    world = makeWorld({ issues: { '42': { state: 'CLOSED' } } })
    harness = makeOrchestrator(world)
    const journal = new Journal(world.journalRoot)
    const transcript = join(
      process.env.CLAUDE_CONFIG_DIR as string,
      'projects',
      encodeProjectDir('/repo'),
      'node.jsonl',
    )
    mkdirSync(join(transcript, '..'), { recursive: true })
    writeFileSync(transcript, `${JSON.stringify({ type: 'assistant' })}\n`)
    const twoMinutes = new Date(Date.now() - 2 * 60_000)
    utimesSync(transcript, twoMinutes, twoMinutes)
    await journal.createGenericRun({
      kind: 'generic',
      sessionId: 'node',
      pid: process.pid,
      cwd: '/repo',
      name: 'PM · o/r#42 · human-review',
      project: 'Acme',
      startedAt: new Date(Date.now() - 10 * 60_000).toISOString(),
      pmTrigger: { issue: 'o/r#42', status: 'human-review', at: '2026-11-18T10:00:00.000Z' },
    })
    await harness.orchestrator.track(ref)
    await harness.orchestrator.start()
    await waitUntil(async () => (await journal.listGenericRuns()).runs[0]?.outcome === 'completed')
  })

  it('does not complete a live triggered PM', async () => {
    world = makeWorld({ issueLabels: ['agent:ready-to-test'] })
    harness = makeOrchestrator(world)
    const journal = new Journal(world.journalRoot)
    await journal.createGenericRun({
      kind: 'generic',
      sessionId: 'node',
      pid: process.pid,
      cwd: '/repo',
      name: 'PM · o/r#42 · Test · waiting:merge',
      project: 'Acme',
      startedAt: '2026-11-17T09:00:00.000Z',
      pmTrigger: { issue: 'o/r#42', status: 'blocked', waiting: 'waiting:merge', stage: 'Test', at: '2026-11-17T09:00:00.000Z' },
    })
    await harness.orchestrator.track(ref)
    await harness.orchestrator.start()
    await sleep(150)
    expect((await journal.listGenericRuns()).runs[0]?.outcome).toBeUndefined()
  })
})

describe('S6.34 handoff visibility', () => {
  async function ownerIssue() {
    return (await readOwnerView(world.journalRoot))?.issues.find((entry) => entry.issue === 'o/r#42')
  }

  it('marks a live run as handed off once the next label appears, and keeps the first-seen time', async () => {
    const t = await startSession({
      scenario: { hang: true, stepsByStage: { Test: [{ removeLabel: 'agent:ready-to-test' }] } },
    })
    await waitForStatus('running')
    expect((await ownerIssue())?.handoff).toBeUndefined()

    world.setLabels(['agent:ready-to-test-review'])
    await waitUntil(async () => (await ownerIssue())?.handoff?.to === 'Test review')
    const issue = await ownerIssue()
    expect(issue?.status).toBe('running')
    const first = issue?.handoff?.at
    expect(typeof first).toBe('string')
    expect((await t.journal.listRuns(ref)).runs[0]?.handoffAt).toBe(first)

    world.setLabels(['ready-for-human-review'])
    await waitUntil(async () => (await ownerIssue())?.handoff?.to === 'ready for review')
    expect((await ownerIssue())?.handoff?.at).toBe(first)

    await t.orchestrator.stopRun(ref)
    await waitUntil(async () => (await ownerIssue())?.handoff === undefined)
  })
})

describe('downtime', () => {
  it('tells, once back, how long the app was down while AI workers were on', async () => {
    const now = new Date('2026-11-26T08:00:00.000Z')
    world = makeWorld({})
    const { writeHeartbeat } = await import('../src/core/heartbeat')
    await writeHeartbeat(world.journalRoot, new Date('2026-11-26T05:30:00.000Z'))
    await writeWorkerState(world.journalRoot, { name: 'acme', project: 'Acme', role: 'issues', status: 'running', pid: process.pid, active: [], parked: [], blocked: {}, updatedAt: now.toISOString() } as never)
    const t = makeOrchestrator(world, { clock: () => now })
    harness = t
    await t.orchestrator.start()
    const events = await readAudit(world.journalRoot)
    expect(events.find((event) => event.type === 'owner.downtime')?.message).toContain('about 2.5 h')
    expect(events.some((event) => event.type === 'notification.created' && String(event.message).includes('was not running'))).toBe(true)
  }, 30_000)
})
