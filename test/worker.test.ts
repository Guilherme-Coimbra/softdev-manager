import { afterEach, describe, expect, it } from 'vitest'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { makeWorld, waitUntil, type World } from './helpers'
import { readWorkerState, requestAssignment, writeWorkerState } from '../src/core/worker'
import { Journal } from '../src/core/journal'

const CLI = join(process.cwd(), 'dist', 'cli.js')
let world: World | undefined
let server: ChildProcess | undefined

function cli(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(process.execPath, [CLI, ...args], { timeout: 30000 }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 1) : 0
      resolve({ code, stdout, stderr })
    })
  })
}

async function stopServer(): Promise<void> {
  if (!server || server.exitCode !== null) return
  const exited = new Promise<void>((resolve) => server?.once('exit', () => resolve()))
  server.kill('SIGTERM')
  await exited
  server = undefined
}

afterEach(async () => {
  for (const name of ['acme', 'dev1', 'dev2', 'boss', 'advisor']) {
    await cli(['worker', 'stop', name])
  }
  await stopServer()
  world?.cleanup()
  world = undefined
})

function addWorker(world: World, name: string, config: Record<string, unknown> = {}): void {
  const dir = join(dirname(world.configPath), 'workers')
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, `${name}.json`),
    JSON.stringify({
      version: 1,
      role: 'issues',
      project: 'Acme',
      repos: ['r'],
      profile: 'claude',
      model: 'fable',
      pollSeconds: 0.02,
      ...config,
    }),
  )
}

async function startWorker(world: World, config: Record<string, unknown> = {}): Promise<void> {
  const dir = join(dirname(world.configPath), 'workers')
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, 'acme.json'),
    JSON.stringify({
      version: 1,
      project: 'Acme',
      repos: ['r'],
      profile: 'claude',
      model: 'fable',
      pollSeconds: 0.02,
      ...config,
    }),
  )
  server = spawn(process.execPath, [CLI, 'serve'], { stdio: ['ignore', 'pipe', 'pipe'] })
  await waitUntil(async () => (await cli(['list'])).stdout.includes('softdev-manager is running (serve'))
  expect((await cli(['worker', 'start', 'acme'])).code).toBe(0)
}

interface WorkerEvent {
  type: string
  issue?: string
  message?: string
  data?: Record<string, unknown>
}

async function workerEvents(): Promise<WorkerEvent[]> {
  return JSON.parse((await cli(['worker', 'events', 'acme', '--json'])).stdout) as WorkerEvent[]
}

describe('autonomous project worker', () => {
  it('W1 selects an issue, drives it to human review, and records the assignment', async () => {
    world = makeWorld({ configPatch: (config) => void (config.pollSeconds = 0.02) })
    world.setScenario({
      stepsByStage: {
        Test: [
          { removeLabel: 'agent:ready-to-test' },
          { comment: '## Test: done' },
          { addLabel: 'ready-for-human-review' },
        ],
      },
      result: { text: '{"issue":"o/r#42","reason":"highest priority eligible issue","dependencies":[]}' },
    })
    const workerDir = join(dirname(world.configPath), 'workers')
    mkdirSync(workerDir, { recursive: true })
    writeFileSync(
      join(workerDir, 'acme.json'),
      JSON.stringify({
        version: 1,
        project: 'Acme',
        repos: ['r'],
        profile: 'claude',
        model: 'fable',
        effort: 'medium',
        pollSeconds: 0.02,
      }),
    )

    server = spawn(process.execPath, [CLI, 'serve'], { stdio: ['ignore', 'pipe', 'pipe'] })
    await waitUntil(async () => (await cli(['list'])).stdout.includes('softdev-manager is running (serve'))
    const started = await cli(['worker', 'start', 'acme'])
    expect(started.stderr).toBe('')
    expect(started.code).toBe(0)

    const selectionFile = join(world.journalRoot, 'workers', 'acme', 'selection.json')
    let firstSelection: { open: number; candidates: { issue: string; stage: string }[] } | undefined
    await waitUntil(() => {
      try {
        const parsed = JSON.parse(readFileSync(selectionFile, 'utf8')) as typeof firstSelection
        if (parsed && parsed.candidates && parsed.candidates.length > 0) {
          firstSelection = parsed
          return true
        }
      } catch {
        // not written yet
      }
      return false
    })
    expect(firstSelection).toMatchObject({
      open: 1,
      candidates: [{ issue: 'o/r#42', stage: 'Test' }],
    })

    const decisionFile = join(world.journalRoot, 'workers', 'acme', 'planner-decision.json')
    let decision: Record<string, unknown> | undefined
    await waitUntil(() => {
      try {
        const parsed = JSON.parse(readFileSync(decisionFile, 'utf8')) as Record<string, unknown>
        if (parsed.status === 'selected') {
          decision = parsed
          return true
        }
      } catch {
        // not written yet
      }
      return false
    })
    expect(decision).toMatchObject({
      status: 'selected',
      issue: 'o/r#42',
      profile: 'claude',
      model: 'fable',
      effort: 'medium',
      promptSource: 'default',
      reason: 'highest priority eligible issue',
    })
    expect(String(decision?.prompt)).toContain('Candidates already passing local state and native GitHub dependency checks')

    await waitUntil(async () => (await cli(['show', 'r#42'])).code === 0)
    await waitUntil(async () => {
      const status = await cli(['worker', 'status', 'acme', '--json'])
      return status.code === 0 && (JSON.parse(status.stdout) as { lastAssignment?: string }).lastAssignment === 'o/r#42'
    })
    expect(world.records()).toHaveLength(2)
    expect(world.records()[0].argv[0]).toBe('-p')
    expect(world.records()[0].argv[world.records()[0].argv.indexOf('--permission-mode') + 1]).toBe('plan')
    expect(world.records()[1].argv).toContain('--session-id')

    // lastAssignment is written just before the completed audit event; wait for
    // both so a loaded machine cannot observe the state between the two writes.
    await waitUntil(async () => {
      const result = await cli(['worker', 'events', 'acme', '--json'])
      if (result.code !== 0) return false
      return (JSON.parse(result.stdout) as { type: string }[]).some(
        (event) => event.type === 'assignment.completed',
      )
    })
    const events = JSON.parse((await cli(['worker', 'events', 'acme', '--json'])).stdout) as {
      type: string
      actor: string
      issue?: string
      data?: { reason?: string; dependencies?: string[] }
    }[]
    expect(events.map((event) => event.type)).toEqual(expect.arrayContaining([
      'worker.started',
      'planner.selected',
      'assignment.started',
      'assignment.completed',
    ]))
    const selected = events.find((event) => event.type === 'planner.selected')
    expect(selected).toMatchObject({
      actor: 'planner',
      issue: 'o/r#42',
      data: { reason: 'highest priority eligible issue', dependencies: [] },
    })

    const listed = JSON.parse((await cli(['worker', 'list', '--json'])).stdout) as {
      name: string
      status: string
      lastAssignment?: string
    }[]
    expect(listed).toEqual([
      expect.objectContaining({ name: 'acme', status: 'running', lastAssignment: 'o/r#42' }),
    ])
  })

  it('W11 waits outside working hours and reloads an edited schedule without a restart', async () => {
    world = makeWorld({ configPatch: (config) => void (config.pollSeconds = 0.02) })
    world.setScenario({
      stepsByStage: {
        Test: [
          { removeLabel: 'agent:ready-to-test' },
          { comment: '## Test: done' },
          { addLabel: 'ready-for-human-review' },
        ],
      },
      result: { text: '{"issue":"o/r#42","reason":"only candidate","dependencies":[]}' },
    })
    const dir = join(dirname(world.configPath), 'workers')
    mkdirSync(dir, { recursive: true })
    const config = {
      version: 1,
      project: 'Acme',
      repos: ['r'],
      profile: 'claude',
      model: 'fable',
      pollSeconds: 0.02,
      activeHours: {
        from: '00:00',
        to: '23:59',
        timezone: 'UTC',
        days: [(new Date().getUTCDay() + 1) % 7],
      },
    }
    writeFileSync(join(dir, 'acme.json'), JSON.stringify(config))

    server = spawn(process.execPath, [CLI, 'serve'], { stdio: ['ignore', 'pipe', 'pipe'] })
    await waitUntil(async () => (await cli(['list'])).stdout.includes('softdev-manager is running (serve'))
    await cli(['worker', 'start', 'acme'])

    await waitUntil(async () => {
      const status = await cli(['worker', 'status', 'acme', '--json'])
      return status.code === 0 && (JSON.parse(status.stdout) as { waiting?: string }).waiting?.includes('outside working hours') === true
    })
    await new Promise((resolve) => setTimeout(resolve, 150))
    expect(world.records()).toHaveLength(0)

    config.activeHours.days = [0, 1, 2, 3, 4, 5, 6]
    writeFileSync(join(dir, 'acme.json'), JSON.stringify(config))
    await waitUntil(async () => {
      const status = await cli(['worker', 'status', 'acme', '--json'])
      return status.code === 0 && (JSON.parse(status.stdout) as { lastAssignment?: string }).lastAssignment === 'o/r#42'
    })
  })

  it('W12 two workers in one project cannot claim the same issue', async () => {
    world = makeWorld({ configPatch: (config) => void (config.pollSeconds = 0.02) })
    world.setScenario({
      stepsByStage: {
        Test: [
          { removeLabel: 'agent:ready-to-test' },
          { comment: '## Test: done' },
          { addLabel: 'ready-for-human-review' },
        ],
      },
      result: { text: '{"issue":"o/r#42","reason":"only candidate","dependencies":[]}' },
    })
    const dir = join(dirname(world.configPath), 'workers')
    mkdirSync(dir, { recursive: true })
    for (const name of ['dev1', 'dev2']) {
      writeFileSync(
        join(dir, `${name}.json`),
        JSON.stringify({
          version: 1,
          role: 'issues',
          project: 'Acme',
          repos: ['r'],
          profile: 'claude',
          model: 'fable',
          pollSeconds: 0.02,
        }),
      )
    }

    server = spawn(process.execPath, [CLI, 'serve'], { stdio: ['ignore', 'pipe', 'pipe'] })
    await waitUntil(async () => (await cli(['list'])).stdout.includes('softdev-manager is running (serve'))
    await cli(['worker', 'start', 'dev1'])
    await cli(['worker', 'start', 'dev2'])

    await waitUntil(async () => {
      for (const name of ['dev1', 'dev2']) {
        const status = await cli(['worker', 'status', name, '--json'])
        if (status.code === 0 && (JSON.parse(status.stdout) as { lastAssignment?: string }).lastAssignment === 'o/r#42') {
          return true
        }
      }
      return false
    })
    await new Promise((resolve) => setTimeout(resolve, 200))
    const stageRuns = world.records().filter((record) => record.argv.includes('r#42 Test'))
    expect(stageRuns).toHaveLength(1)
  })

  it('W19 a controller that another one took over stops, and leaves the state to the new one', async () => {
    world = makeWorld({ configPatch: (config) => void (config.pollSeconds = 0.02) })
    const dir = join(dirname(world.configPath), 'workers')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'acme.json'), JSON.stringify({ version: 1, project: 'Acme', repos: ['r'], profile: 'claude', model: 'fable', pollSeconds: 0.05 }))
    server = spawn(process.execPath, [CLI, 'serve'], { stdio: ['ignore', 'pipe', 'pipe'] })
    await waitUntil(async () => (await cli(['list'])).stdout.includes('softdev-manager is running (serve'))
    await cli(['worker', 'start', 'acme'])
    await waitUntil(async () => Boolean((await readWorkerState(world!.journalRoot, 'acme'))?.pid))
    const old = (await readWorkerState(world!.journalRoot, 'acme'))!
    // a newer controller registered itself (this test process stands in for it)
    await writeWorkerState(world!.journalRoot, { ...old, pid: process.pid })
    await waitUntil(() => { try { process.kill(old.pid!, 0); return false } catch { return true } }, 20_000)
    const after = await readWorkerState(world!.journalRoot, 'acme')
    expect(after).toMatchObject({ pid: process.pid, status: 'running' })
    // cleanup stops the worker by its pid: point it at the controller that already exited
    await writeWorkerState(world!.journalRoot, { ...after!, pid: old.pid, status: 'stopped' })
  })

  it('W17 worker clone creates a stopped second worker', async () => {
    world = makeWorld()
    addWorker(world, 'advisor', { role: 'issues' })
    const cloned = await cli(['worker', 'clone', 'advisor', 'dev2'])
    expect(cloned.code).toBe(0)
    expect(existsSync(join(dirname(world.configPath), 'workers', 'dev2.json'))).toBe(true)
    const status = await cli(['worker', 'status', 'dev2', '--json'])
    expect(status.code).toBe(0)
    expect(JSON.parse(status.stdout)).toMatchObject({ name: 'dev2', status: 'stopped', role: 'issues' })
  })

  it('W18 maxActive lets one worker drive two issues without selecting the same one twice', async () => {
    world = makeWorld({
      issues: { '43': { title: 'Second issue', labels: ['agent:ready-to-test'] } },
      configPatch: (config) => void (config.pollSeconds = 0.02),
    })
    world.setScenario({
      stepsByStage: {
        Test: [
          { removeLabel: 'agent:ready-to-test' },
          { comment: '## Test: done' },
          { addLabel: 'ready-for-human-review' },
        ],
      },
      plannerResults: [
        { text: '{"issue":"o/r#42","reason":"first","dependencies":[]}' },
        { text: '{"issue":"o/r#43","reason":"second","dependencies":[]}' },
      ],
    })
    addWorker(world, 'acme', { role: 'issues', maxActive: 2 })

    server = spawn(process.execPath, [CLI, 'serve'], { stdio: ['ignore', 'pipe', 'pipe'] })
    await waitUntil(async () => (await cli(['list'])).stdout.includes('softdev-manager is running (serve'))
    await cli(['worker', 'start', 'acme'])

    await waitUntil(
      () =>
        world!.records().some((record) => record.argv.includes('r#42 Test')) &&
        world!.records().some((record) => record.argv.includes('r#43 Test')),
    )
    expect(world.records().filter((record) => record.argv.includes('r#42 Test'))).toHaveLength(1)
    expect(world.records().filter((record) => record.argv.includes('r#43 Test'))).toHaveLength(1)
  })

  it('W2 runs Prepare autonomously and continues to the next stage', async () => {
    world = makeWorld({
      issueLabels: ['agent:ready-to-prepare'],
      configPatch: (config) => void (config.pollSeconds = 0.02),
    })
    world.setScenario({
      stepsByStage: {
        Prepare: [
          { removeLabel: 'agent:ready-to-prepare' },
          { comment: '## Prepare: done' },
          { addLabel: 'agent:ready-to-test' },
        ],
        Test: [
          { removeLabel: 'agent:ready-to-test' },
          { comment: '## Test: done' },
          { addLabel: 'ready-for-human-review' },
        ],
      },
      result: { text: '{"issue":"o/r#42","reason":"ready","dependencies":[]}' },
    })
    const workerDir = join(dirname(world.configPath), 'workers')
    mkdirSync(workerDir, { recursive: true })
    writeFileSync(join(workerDir, 'acme.json'), JSON.stringify({
      version: 1, project: 'Acme', repos: ['r'], profile: 'claude', model: 'fable', pollSeconds: 0.02,
    }))
    server = spawn(process.execPath, [CLI, 'serve'], { stdio: ['ignore', 'pipe', 'pipe'] })
    await waitUntil(async () => (await cli(['list'])).stdout.includes('softdev-manager is running (serve'))
    expect((await cli(['worker', 'start', 'acme'])).code).toBe(0)
    await waitUntil(async () => (await cli(['show', 'r#42'])).code === 0)
    await waitUntil(() => world?.records().length === 3)
    const prepare = world.records()[1]
    expect(prepare.argv[0]).toBe('-p')
    expect(prepare.argv[1]).toContain('Role: Contributor')
    expect(prepare.argv[1]).toMatch(/Name: \S/)
    expect(prepare.argv[1]).toContain('CONTRIBUTING.md')
    expect(prepare.argv).toContain('--permission-prompts')
    expect(world.records()[2].argv[0]).toBe('-p')
  })

  it('W3 refuses an unmerged dependency and lets the planner choose independent work', async () => {
    world = makeWorld({
      configPatch: (config) => void (config.pollSeconds = 0.02),
      issues: {
        '40': { state: 'CLOSED', labels: [], title: 'Prerequisite without a merged PR' },
        '41': { labels: ['agent:ready-to-test'], title: 'Blocked issue' },
        '42': { labels: ['agent:ready-to-test'], title: 'Independent issue' },
      },
    })
    world.setScenario({
      plannerResults: [
        { text: '{"issue":"o/r#41","reason":"highest priority","dependencies":["o/r#40"]}' },
        { text: '{"issue":"o/r#42","reason":"independent","dependencies":[]}' },
      ],
      stepsByStage: {
        Test: [
          { removeLabel: 'agent:ready-to-test' },
          { comment: '## Test: done' },
          { addLabel: 'ready-for-human-review' },
        ],
      },
      result: { text: 'done' },
    })
    const workerDir = join(dirname(world.configPath), 'workers')
    mkdirSync(workerDir, { recursive: true })
    writeFileSync(join(workerDir, 'acme.json'), JSON.stringify({
      version: 1, project: 'Acme', repos: ['r'], profile: 'claude', model: 'fable', pollSeconds: 0.02,
    }))
    server = spawn(process.execPath, [CLI, 'serve'], { stdio: ['ignore', 'pipe', 'pipe'] })
    await waitUntil(async () => (await cli(['list'])).stdout.includes('softdev-manager is running (serve'))
    expect((await cli(['worker', 'start', 'acme'])).code).toBe(0)
    await waitUntil(async () => (await cli(['show', 'r#42'])).code === 0, 5000)
    await waitUntil(() => world?.records().length === 3)
    const stages = world.records().filter((record) => !(record.argv[record.argv.indexOf('-n') + 1] ?? '').endsWith(' planner'))
    expect(stages).toHaveLength(1)
    expect(stages[0].argv).toContain('r#42 Test')
    expect(stages[0].argv).not.toContain('r#41 Test')
    expect((await cli(['show', 'r#41'])).code).toBe(4)
  })

  it('W4 works independent issues before a merge and unblocks dependents only after it', async () => {
    world = makeWorld({
      configPatch: (config) => void (config.pollSeconds = 0.02),
      issues: {
        '40': { state: 'CLOSED', labels: [], title: 'Prerequisite' },
        '41': { labels: ['agent:ready-to-test'], title: 'Dependent issue' },
        '42': { labels: ['agent:ready-to-test'], title: 'Independent issue' },
      },
    })
    world.setScenario({
      plannerResults: [
        { text: '{"issue":"o/r#41","reason":"priority","dependencies":["o/r#40"]}' },
        { text: '{"issue":"o/r#42","reason":"independent","dependencies":[]}' },
        { text: '{"issue":"o/r#41","reason":"prerequisite merged","dependencies":["o/r#40"]}' },
      ],
      stepsByStage: {
        Test: [
          { removeLabel: 'agent:ready-to-test' },
          { comment: '## Test: done' },
          { addLabel: 'ready-for-human-review' },
        ],
      },
      result: { text: 'done' },
    })
    const workerDir = join(dirname(world.configPath), 'workers')
    mkdirSync(workerDir, { recursive: true })
    writeFileSync(join(workerDir, 'acme.json'), JSON.stringify({
      version: 1, project: 'Acme', repos: ['r'], profile: 'claude', model: 'fable', pollSeconds: 0.02,
    }))
    server = spawn(process.execPath, [CLI, 'serve'], { stdio: ['ignore', 'pipe', 'pipe'] })
    await waitUntil(async () => (await cli(['list'])).stdout.includes('softdev-manager is running (serve'))
    expect((await cli(['worker', 'start', 'acme'])).code).toBe(0)
    await waitUntil(async () => (await cli(['show', 'r#42'])).code === 0)

    expect((await cli(['show', 'r#41'])).code).toBe(4)
    let blockedState: Awaited<ReturnType<typeof readWorkerState>>
    await waitUntil(async () => {
      const state = await readWorkerState(world?.journalRoot ?? '', 'acme')
      if (state?.blocked?.['o/r#41']) {
        blockedState = state
        return true
      }
      return false
    })
    expect(blockedState?.blockedChecks?.['o/r#41'].dependencies).toEqual([
      { issue: 'o/r#40', merged: false },
    ])
    world.writeState((state) => {
      state.issues['40'].mergedPrs = [100]
    })
    await waitUntil(async () => {
      const status = await cli(['worker', 'status', 'acme', '--json'])
      return status.code === 0 && (JSON.parse(status.stdout) as { lastAssignment?: string }).lastAssignment === 'o/r#41'
    }, 10000)
    await waitUntil(async () => {
      const state = await readWorkerState(world?.journalRoot ?? '', 'acme')
      return state !== undefined && Object.keys(state.blocked).length === 0
    })
    const events = JSON.parse((await cli(['worker', 'events', 'acme', '--json'])).stdout) as { type: string }[]
    expect(events.map((event) => event.type)).toContain('planner.dependency-unblocked')
    const stages = world.records().filter((record) => !(record.argv[record.argv.indexOf('-n') + 1] ?? '').endsWith(' planner'))
    expect(stages.map((record) => record.argv[record.argv.indexOf('-n') + 1])).toEqual(['r#42 Test', 'r#41 Test'])
    expect(world.readState().issues['42'].state).toBe('OPEN')
  })

  it('W5 pauses and resumes issue selection without stopping the worker process', async () => {
    world = makeWorld({
      issueLabels: [],
      configPatch: (config) => void (config.pollSeconds = 0.02),
    })
    world.setScenario({
      stepsByStage: {
        Test: [
          { removeLabel: 'agent:ready-to-test' },
          { comment: '## Test: done' },
          { addLabel: 'ready-for-human-review' },
        ],
      },
      result: { text: '{"issue":"o/r#42","reason":"ready","dependencies":[]}' },
    })
    const workerDir = join(dirname(world.configPath), 'workers')
    mkdirSync(workerDir, { recursive: true })
    writeFileSync(join(workerDir, 'acme.json'), JSON.stringify({
      version: 1, project: 'Acme', repos: ['r'], profile: 'claude', model: 'fable', pollSeconds: 0.02,
    }))
    server = spawn(process.execPath, [CLI, 'serve'], { stdio: ['ignore', 'pipe', 'pipe'] })
    await waitUntil(async () => (await cli(['list'])).stdout.includes('softdev-manager is running (serve'))
    expect((await cli(['worker', 'start', 'acme'])).code).toBe(0)
    expect((await cli(['worker', 'pause', 'acme'])).code).toBe(0)
    expect(JSON.parse((await cli(['worker', 'status', 'acme', '--json'])).stdout).status).toBe('paused')

    world.setLabels(['agent:ready-to-test'])
    await new Promise((resolve) => setTimeout(resolve, 250))
    expect(world.records()).toEqual([])

    expect((await cli(['worker', 'start', 'acme'])).stdout).toContain('resumed')
    await waitUntil(() => world?.records().length === 2)
    expect((await cli(['worker', 'stop', 'acme'])).code).toBe(0)
    expect(JSON.parse((await cli(['worker', 'status', 'acme', '--json'])).stdout).status).toBe('stopped')
  })

  it('W6 keeps a human-action issue active and works independent issues up to maxActive', async () => {
    world = makeWorld({
      configPatch: (config) => void (config.pollSeconds = 0.02),
      issues: {
        '41': { labels: ['agent:ready-to-implement'], title: 'Independent implementation' },
        '42': { labels: ['agent:ready-to-test'], title: 'Needs a decision' },
      },
    })
    world.setScenario({
      plannerResults: [
        { text: '{"issue":"o/r#42","reason":"first","dependencies":[]}' },
        { text: '{"issue":"o/r#41","reason":"independent","dependencies":[]}' },
      ],
      stepsByStage: {
        Test: [
          { removeLabel: 'agent:ready-to-test' },
          { comment: '## Test: needs human action' },
          { addLabel: 'needs-human-action' },
        ],
        Implement: [
          { removeLabel: 'agent:ready-to-implement' },
          { comment: '## Implement: done' },
          { addLabel: 'ready-for-human-review' },
        ],
      },
      result: { text: 'done' },
    })
    const workerDir = join(dirname(world.configPath), 'workers')
    mkdirSync(workerDir, { recursive: true })
    writeFileSync(join(workerDir, 'acme.json'), JSON.stringify({
      version: 1, project: 'Acme', repos: ['r'], profile: 'claude', model: 'fable', pollSeconds: 0.02, maxActive: 2,
    }))
    server = spawn(process.execPath, [CLI, 'serve'], { stdio: ['ignore', 'pipe', 'pipe'] })
    await waitUntil(async () => (await cli(['list'])).stdout.includes('softdev-manager is running (serve'))
    expect((await cli(['worker', 'start', 'acme'])).code).toBe(0)
    await waitUntil(async () => {
      const status = await cli(['worker', 'status', 'acme', '--json'])
      return status.code === 0 && (JSON.parse(status.stdout) as { lastAssignment?: string }).lastAssignment === 'o/r#41'
    }, 10000)
    const state = JSON.parse((await cli(['worker', 'status', 'acme', '--json'])).stdout) as {
      active: { owner: string; repo: string; number: number }[]
      parked: { owner: string; repo: string; number: number }[]
      parkedReasons: Record<string, string>
    }
    expect(state.parked).toEqual([])
    expect(state.active).toEqual(expect.arrayContaining([{ owner: 'o', repo: 'r', number: 42 }]))
    expect(state.parkedReasons['o/r#42']).toBe('blocked')
    expect((await cli(['show', 'r#42'])).code).toBe(2)

    world.setLabels(['ready-for-human-review'], '42')
    await waitUntil(async () => {
      const status = await cli(['worker', 'status', 'acme', '--json'])
      const parsed = JSON.parse(status.stdout) as {
        parked: unknown[]
        parkedReasons: Record<string, string>
        lastAssignment?: string
      }
      return status.code === 0 && parsed.parked.length === 0 && parsed.lastAssignment === 'o/r#42'
    }, 10000)
    const finished = JSON.parse((await cli(['worker', 'status', 'acme', '--json'])).stdout) as {
      parkedReasons: Record<string, string>
    }
    expect(finished.parkedReasons['o/r#42']).toBeUndefined()
  })

  it('W22 at maxActive 1 a human-action issue frees the slot and the worker starts another issue', async () => {
    world = makeWorld({
      issueLabels: [],
      configPatch: (config) => void (config.pollSeconds = 0.02),
      issues: {
        '41': { labels: ['agent:ready-to-implement'], title: 'Independent implementation' },
        '42': { labels: ['agent:ready-to-test'], title: 'Needs a decision' },
      },
    })
    world.setScenario({
      plannerResults: [
        { text: '{"issue":"o/r#42","reason":"first","dependencies":[]}' },
        { text: '{"issue":"o/r#41","reason":"independent","dependencies":[]}' },
      ],
      stepsByStage: {
        Test: [
          { removeLabel: 'agent:ready-to-test' },
          { comment: '## Test: needs human action' },
          { addLabel: 'needs-human-action' },
        ],
        Implement: [
          { removeLabel: 'agent:ready-to-implement' },
          { comment: '## Implement: done' },
          { addLabel: 'ready-for-human-review' },
        ],
      },
      result: { text: 'done' },
    })
    const workerDir = join(dirname(world.configPath), 'workers')
    mkdirSync(workerDir, { recursive: true })
    writeFileSync(join(workerDir, 'acme.json'), JSON.stringify({
      version: 1, project: 'Acme', repos: ['r'], profile: 'claude', model: 'fable', pollSeconds: 0.02, maxActive: 1, maxWorking: 1,
    }))
    server = spawn(process.execPath, [CLI, 'serve'], { stdio: ['ignore', 'pipe', 'pipe'] })
    await waitUntil(async () => (await cli(['list'])).stdout.includes('softdev-manager is running (serve'))
    expect((await cli(['worker', 'start', 'acme'])).code).toBe(0)
    await waitUntil(async () => {
      const status = await cli(['worker', 'status', 'acme', '--json'])
      if (status.code !== 0) return false
      const parsed = JSON.parse(status.stdout) as {
        active: { number: number }[]
        parkedReasons: Record<string, string>
      }
      return parsed.active.some((issue) => issue.number === 42) && parsed.parkedReasons['o/r#42'] === 'blocked'
    }, 10000)
    // The blocked issue stays assigned but no longer reserves the only working
    // slot, so the worker selects and starts the independent issue.
    await waitUntil(
      async () => (await workerEvents()).some((event) => event.type === 'assignment.started' && event.issue === 'o/r#41'),
      10000,
    )
    const state = JSON.parse((await cli(['worker', 'status', 'acme', '--json'])).stdout) as {
      active: { number: number }[]
    }
    // #41 may already have reached human review and left active; the blocked #42 stays.
    expect(state.active.map((issue) => issue.number)).toContain(42)
    await cli(['worker', 'stop', 'acme'])
  })

  it('W7 survives an owner restart and continues when the owner returns', async () => {
    world = makeWorld({
      issueLabels: [],
      configPatch: (config) => void (config.pollSeconds = 0.02),
    })
    world.setScenario({
      stepsByStage: {
        Test: [
          { removeLabel: 'agent:ready-to-test' },
          { comment: '## Test: done' },
          { addLabel: 'ready-for-human-review' },
        ],
      },
      result: { text: '{"issue":"o/r#42","reason":"ready","dependencies":[]}' },
    })
    const workerDir = join(dirname(world.configPath), 'workers')
    mkdirSync(workerDir, { recursive: true })
    writeFileSync(join(workerDir, 'acme.json'), JSON.stringify({
      version: 1, project: 'Acme', repos: ['r'], profile: 'claude', model: 'fable', pollSeconds: 0.02,
    }))
    server = spawn(process.execPath, [CLI, 'serve'], { stdio: ['ignore', 'pipe', 'pipe'] })
    await waitUntil(async () => (await cli(['list'])).stdout.includes('softdev-manager is running (serve'))
    expect((await cli(['worker', 'start', 'acme'])).code).toBe(0)

    await stopServer()
    world.setLabels(['agent:ready-to-test'])
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(JSON.parse((await cli(['worker', 'status', 'acme', '--json'])).stdout).status).toBe('running')

    server = spawn(process.execPath, [CLI, 'serve'], { stdio: ['ignore', 'pipe', 'pipe'] })
    await waitUntil(async () => (await cli(['list'])).stdout.includes('softdev-manager is running (serve'))
    await waitUntil(async () => (await cli(['show', 'r#42'])).code === 0, 10000)
  })

  it('W8 restarts the controller without duplicating or stopping its active assignment', async () => {
    world = makeWorld({ configPatch: (config) => void (config.pollSeconds = 0.02) })
    world.setScenario({
      stepsByStage: { Test: [{ removeLabel: 'agent:ready-to-test' }] },
      hangStages: ['Test'],
      result: { text: '{"issue":"o/r#42","reason":"ready","dependencies":[]}' },
    })
    const workerDir = join(dirname(world.configPath), 'workers')
    mkdirSync(workerDir, { recursive: true })
    writeFileSync(join(workerDir, 'acme.json'), JSON.stringify({
      version: 1, project: 'Acme', repos: ['r'], profile: 'claude', model: 'fable', pollSeconds: 0.02,
    }))
    server = spawn(process.execPath, [CLI, 'serve'], { stdio: ['ignore', 'pipe', 'pipe'] })
    await waitUntil(async () => (await cli(['list'])).stdout.includes('softdev-manager is running (serve'))
    expect((await cli(['worker', 'start', 'acme'])).code).toBe(0)
    await waitUntil(async () => (await cli(['show', 'r#42', '--json'])).stdout.includes('"status": "running"'))
    await waitUntil(() => world?.records().length === 2)
    const records = world.records().length
    expect((await cli(['worker', 'stop', 'acme'])).code).toBe(0)
    expect((await cli(['show', 'r#42', '--json'])).stdout).toContain('"status": "running"')

    expect((await cli(['worker', 'start', 'acme'])).code).toBe(0)
    await new Promise((resolve) => setTimeout(resolve, 250))
    expect(world.records()).toHaveLength(records)
    expect((await cli(['stop', 'r#42'])).code).toBe(0)
  })

  it('W9 treats a GitHub outage as transient and retries without entering error', async () => {
    world = makeWorld({
      configPatch: (config) => void (config.pollSeconds = 0.02),
    })
    world.setScenario({
      stepsByStage: {
        Test: [
          { removeLabel: 'agent:ready-to-test' },
          { comment: '## Test: done' },
          { addLabel: 'ready-for-human-review' },
        ],
      },
      result: { text: '{"issue":"o/r#42","reason":"ready","dependencies":[]}' },
    })
    const workerDir = join(dirname(world.configPath), 'workers')
    mkdirSync(workerDir, { recursive: true })
    writeFileSync(join(workerDir, 'acme.json'), JSON.stringify({
      version: 1, project: 'Acme', repos: ['r'], profile: 'claude', model: 'fable', pollSeconds: 0.02,
    }))
    server = spawn(process.execPath, [CLI, 'serve'], { stdio: ['ignore', 'pipe', 'pipe'] })
    await waitUntil(async () => (await cli(['list'])).stdout.includes('softdev-manager is running (serve'))
    world.setFailNext(4, 'issue list')
    expect((await cli(['worker', 'start', 'acme'])).code).toBe(0)
    await waitUntil(async () => (await cli(['show', 'r#42'])).code === 0, 10000)
    const status = JSON.parse((await cli(['worker', 'status', 'acme', '--json'])).stdout) as { status: string }
    expect(status.status).toBe('running')
    const events = JSON.parse((await cli(['worker', 'events', 'acme', '--json'])).stdout) as { type: string }[]
    expect(events.map((event) => event.type)).toContain('worker.warning')
  })

  it('W10 reconciles resolved assignments while the worker is paused', async () => {
    world = makeWorld({
      issueLabels: [],
      configPatch: (config) => void (config.pollSeconds = 0.02),
    })
    world.setScenario({ steps: [], result: { text: '{"issue":null,"reason":"none","dependencies":[]}' } })
    const workerDir = join(dirname(world.configPath), 'workers')
    mkdirSync(workerDir, { recursive: true })
    writeFileSync(join(workerDir, 'acme.json'), JSON.stringify({
      version: 1, project: 'Acme', repos: ['r'], profile: 'claude', model: 'fable', pollSeconds: 0.02,
    }))
    server = spawn(process.execPath, [CLI, 'serve'], { stdio: ['ignore', 'pipe', 'pipe'] })
    await waitUntil(async () => (await cli(['list'])).stdout.includes('softdev-manager is running (serve'))
    expect((await cli(['worker', 'start', 'acme'])).code).toBe(0)
    expect((await cli(['worker', 'pause', 'acme'])).code).toBe(0)

    world.setLabels(['ready-for-human-review'])
    const current = await readWorkerState(world.journalRoot, 'acme')
    if (!current) throw new Error('no worker state')
    await writeWorkerState(world.journalRoot, {
      ...current,
      active: [{ owner: 'o', repo: 'r', number: 42 }],
    })
    await waitUntil(async () => {
      const state = await readWorkerState(world?.journalRoot ?? '', 'acme')
      return state?.status === 'paused' && state.active.length === 0 && state.lastAssignment === 'o/r#42'
    }, 30000)
  })

  it('W23 records a planner decline and cools the planner down', async () => {
    world = makeWorld({ configPatch: (config) => void (config.pollSeconds = 0.2) })
    world.setScenario({
      plannerResults: [{ text: '{"issue":null,"reason":"every candidate is blocked","dependencies":[]}' }],
      result: { text: 'done' },
    })
    const plannerCalls = (): number =>
      (world?.records() ?? []).filter((record) => {
        const name = record.argv[record.argv.indexOf('-n') + 1] ?? ''
        return name.endsWith(' planner')
      }).length
    await startWorker(world, { pollSeconds: 0.5 })
    await waitUntil(
      async () => (await workerEvents()).some((event) => event.type === 'planner.declined'),
      10000,
    )
    const state = await readWorkerState(world.journalRoot, 'acme')
    expect(state?.status).toBe('running')
    expect(state?.error).toBeUndefined()
    expect(Date.parse(state?.plannerCooldownUntil ?? '')).toBeGreaterThan(Date.now())
    expect(plannerCalls()).toBe(1)

    // Without the cooldown this 0.5 s poll would have planned at least twice.
    await new Promise((resolve) => setTimeout(resolve, 1_200))
    expect(plannerCalls()).toBe(1)

    // A completion, unblock or manual resume clears the cooldown; here we clear it directly.
    const current = await readWorkerState(world.journalRoot, 'acme')
    if (!current) throw new Error('no worker state')
    await writeWorkerState(world.journalRoot, { ...current, plannerCooldownUntil: undefined })
    await waitUntil(() => plannerCalls() >= 2, 10000)
    await waitUntil(async () => {
      const next = await readWorkerState(world?.journalRoot ?? '', 'acme')
      const until = Date.parse(next?.plannerCooldownUntil ?? '')
      return Number.isFinite(until) && until > Date.now()
    }, 10000)

    const cooled = await readWorkerState(world.journalRoot, 'acme')
    expect(Date.parse(cooled?.plannerCooldownUntil ?? '')).toBeGreaterThan(Date.now())
    expect((await cli(['worker', 'stop', 'acme'])).code).toBe(0)
    const events = await workerEvents()
    const declined = events.find((event) => event.type === 'planner.declined')
    expect(declined?.message).toBe('every candidate is blocked')
    expect(typeof declined?.data?.cooldownUntil).toBe('string')
    expect(events.map((event) => event.type)).not.toContain('assignment.started')
    const decision = JSON.parse(
      readFileSync(join(world.journalRoot, 'workers', 'acme', 'planner-decision.json'), 'utf8'),
    ) as Record<string, unknown>
    expect(decision).toMatchObject({
      status: 'declined',
      issue: null,
      reason: 'every candidate is blocked',
    })
    expect(typeof decision.cooldownUntil).toBe('string')
  })

  it('W24 retries after a planner failure without entering error', async () => {
    world = makeWorld({ configPatch: (config) => void (config.pollSeconds = 0.02) })
    world.setScenario({
      plannerResults: [
        { text: 'this is not json' },
        { text: '{"issue":"o/r#42","reason":"recovered","dependencies":[]}' },
      ],
      stepsByStage: {
        Test: [
          { removeLabel: 'agent:ready-to-test' },
          { comment: '## Test: done' },
          { addLabel: 'ready-for-human-review' },
        ],
      },
      result: { text: 'done' },
    })
    await startWorker(world)
    await waitUntil(
      async () => (await workerEvents()).some((event) => event.type === 'planner.failed'),
      10000,
    )
    await waitUntil(
      async () => (await workerEvents()).some((event) => event.type === 'assignment.started'),
      10000,
    )
    const state = await readWorkerState(world.journalRoot, 'acme')
    expect(state?.status).toBe('running')
    expect(state?.error).toBeUndefined()
    expect((await workerEvents()).map((event) => event.type)).not.toContain('worker.error')
    const decision = JSON.parse(
      readFileSync(join(world.journalRoot, 'workers', 'acme', 'planner-decision.json'), 'utf8'),
    ) as Record<string, unknown>
    expect(decision).toMatchObject({ status: 'selected', issue: 'o/r#42' })
  })

  it('W25 rejects an ineligible planner choice and retries', async () => {
    world = makeWorld({ configPatch: (config) => void (config.pollSeconds = 0.02) })
    world.setScenario({
      plannerResults: [
        { text: '{"issue":"o/r#999","reason":"not in the candidate list","dependencies":[]}' },
        { text: '{"issue":"o/r#42","reason":"recovered","dependencies":[]}' },
      ],
      stepsByStage: {
        Test: [
          { removeLabel: 'agent:ready-to-test' },
          { comment: '## Test: done' },
          { addLabel: 'ready-for-human-review' },
        ],
      },
      result: { text: 'done' },
    })
    await startWorker(world)
    await waitUntil(
      async () => (await workerEvents()).some((event) => event.type === 'planner.rejected'),
      10000,
    )
    await waitUntil(
      async () => (await workerEvents()).some((event) => event.type === 'assignment.started'),
      10000,
    )
    const state = await readWorkerState(world.journalRoot, 'acme')
    expect(state?.status).toBe('running')
    expect(state?.error).toBeUndefined()
    const rejected = (await workerEvents()).find((event) => event.type === 'planner.rejected')
    expect(rejected?.issue).toBe('o/r#999')
  })

  it('W26 explains every exclusion in the selection snapshot', async () => {
    world = makeWorld({
      configPatch: (config) => void (config.pollSeconds = 0.02),
      issues: {
        '43': { title: 'Waiting on you', labels: ['needs-human-action'] },
        '44': { title: 'No stage', labels: [] },
        '45': { title: 'Done', labels: ['ready-for-human-review'] },
        '46': { title: 'Ambiguous', labels: ['agent:ready-to-test', 'agent:ready-to-prepare'] },
      },
    })
    world.setScenario({
      plannerResults: [{ text: '{"issue":"o/r#42","reason":"only candidate","dependencies":[]}' }],
      stepsByStage: {
        Test: [
          { removeLabel: 'agent:ready-to-test' },
          { comment: '## Test: done' },
          { addLabel: 'ready-for-human-review' },
        ],
      },
      result: { text: 'done' },
    })
    await startWorker(world)
    const file = join(world.journalRoot, 'workers', 'acme', 'selection.json')
    let snapshot:
      | { open: number; candidates: { issue: string }[]; excluded: { issue: string; reason: string }[] }
      | undefined
    await waitUntil(() => {
      try {
        const parsed = JSON.parse(readFileSync(file, 'utf8')) as typeof snapshot
        if (parsed && parsed.candidates.length === 1) {
          snapshot = parsed
          return true
        }
      } catch {
        // not written yet
      }
      return false
    })
    expect(snapshot?.open).toBe(5)
    expect(Object.fromEntries((snapshot?.excluded ?? []).map((entry) => [entry.issue, entry.reason]))).toEqual({
      'o/r#43': 'waiting-label',
      'o/r#44': 'stage-missing',
      'o/r#45': 'done-label',
      'o/r#46': 'stage-ambiguous',
    })
    const selecting = (await workerEvents()).find((event) => event.type === 'worker.selecting')
    expect(selecting?.message).toContain('1 eligible of 5 open')
    expect(selecting?.message).toContain('1 waiting on a person')
    expect((await cli(['worker', 'stop', 'acme'])).code).toBe(0)
  })

  it('W27 excludes an issue blocked by a native GitHub issue before the planner sees it', async () => {
    world = makeWorld({
      configPatch: (config) => void (config.pollSeconds = 0.02),
      issues: {
        '43': { title: 'Depends on 44', labels: ['agent:ready-to-test'], blockedBy: ['44'] },
        '44': { title: 'Blocker', labels: [] },
      },
    })
    world.setScenario({
      plannerResults: [{ text: '{"issue":"o/r#42","reason":"only eligible candidate","dependencies":[]}' }],
      stepsByStage: {
        Test: [
          { removeLabel: 'agent:ready-to-test' },
          { comment: '## Test: done' },
          { addLabel: 'ready-for-human-review' },
        ],
      },
      result: { text: 'done' },
    })
    await startWorker(world)
    const file = join(world.journalRoot, 'workers', 'acme', 'selection.json')
    let snapshot:
      | { candidates: { issue: string }[]; excluded: { issue: string; reason: string; blockers?: string[] }[] }
      | undefined
    await waitUntil(() => {
      try {
        const parsed = JSON.parse(readFileSync(file, 'utf8')) as typeof snapshot
        if (parsed && parsed.candidates.some((candidate) => candidate.issue === 'o/r#42')) {
          snapshot = parsed
          return true
        }
      } catch {
        // not written yet
      }
      return false
    })
    expect(snapshot?.candidates.map((candidate) => candidate.issue)).toEqual(['o/r#42'])
    expect(snapshot?.excluded.find((entry) => entry.issue === 'o/r#43')).toMatchObject({
      reason: 'github-blocked',
      blockers: ['o/r#44'],
    })
    const selecting = (await workerEvents()).find((event) => event.type === 'worker.selecting')
    expect(selecting?.message).toContain('1 blocked by a GitHub issue')
    expect((await cli(['worker', 'stop', 'acme'])).code).toBe(0)
  })
})

describe('planner spend ledger', () => {
  it('W28 appends one usage record per terminal planner round', async () => {
    world = makeWorld({ configPatch: (config) => void (config.pollSeconds = 0.02) })
    world.setScenario({
      plannerResults: [
        {
          text: '{"issue":"o/r#42","reason":"only candidate","dependencies":[]}',
          costUsd: 0.4,
          usage: { input_tokens: 1200, output_tokens: 80, cache_read_input_tokens: 300 },
        },
      ],
      stepsByStage: {
        Test: [
          { removeLabel: 'agent:ready-to-test' },
          { comment: '## Test: done' },
          { addLabel: 'ready-for-human-review' },
        ],
      },
      result: { text: 'done' },
    })
    await startWorker(world)
    const file = join(world.journalRoot, 'workers', 'acme', 'planner-ledger.jsonl')
    await waitUntil(() => existsSync(file) && readFileSync(file, 'utf8').trim().length > 0)
    const line = JSON.parse(readFileSync(file, 'utf8').trim().split('\n')[0]) as {
      status: string
      model: string
      usage: { costUsd: number; inputTokens: number; outputTokens: number; cacheReadTokens: number }
    }
    expect(line).toMatchObject({
      status: 'selected',
      model: 'fable',
      usage: { costUsd: 0.4, inputTokens: 1200, outputTokens: 80, cacheReadTokens: 300 },
    })
    expect((await cli(['worker', 'stop', 'acme'])).code).toBe(0)
  })
})

describe('paused assignments and worker capacity', () => {
  it('W30 restricts candidates to the worker required labels', async () => {
    world = makeWorld({
      configPatch: (config) => void (config.pollSeconds = 0.02),
      issues: {
        '43': { title: 'This sprint', labels: ['agent:ready-to-test', 'sprint:2026-W47'] },
        '44': { title: 'Next sprint', labels: ['agent:ready-to-test', 'sprint:2026-W48'] },
      },
    })
    world.setScenario({
      plannerResults: [{ text: '{"issue":"o/r#43","reason":"in sprint","dependencies":[]}' }],
      stepsByStage: {
        Test: [
          { removeLabel: 'agent:ready-to-test' },
          { comment: '## Test: done' },
          { addLabel: 'ready-for-human-review' },
        ],
      },
      result: { text: 'done' },
    })
    await startWorker(world, { requiredLabels: ['sprint:2026-W47'] })
    const file = join(world.journalRoot, 'workers', 'acme', 'selection.json')
    let snapshot:
      | { open: number; candidates: { issue: string }[]; excluded: { issue: string; reason: string; detail?: string }[] }
      | undefined
    await waitUntil(() => {
      try {
        const parsed = JSON.parse(readFileSync(file, 'utf8')) as typeof snapshot
        if (parsed && parsed.candidates.length === 1) {
          snapshot = parsed
          return true
        }
      } catch {
        // not written yet
      }
      return false
    })
    expect(snapshot?.candidates.map((entry) => entry.issue)).toEqual(['o/r#43'])
    expect(Object.fromEntries((snapshot?.excluded ?? []).map((entry) => [entry.issue, entry.reason]))).toEqual({
      'o/r#42': 'label',
      'o/r#44': 'label',
    })
    expect((snapshot?.excluded ?? []).every((entry) => entry.detail === 'requires sprint:2026-W47')).toBe(true)
    const selecting = (await workerEvents()).find((event) => event.type === 'worker.selecting')
    expect(selecting?.message).toContain('2 outside the scope')
    expect((await cli(['worker', 'stop', 'acme'])).code).toBe(0)
  })

  it('W30e takes only the issues a start trigger of the worker\'s own pipelines fits (type and no assignee)', async () => {
    world = makeWorld({
      configPatch: (config) => void (config.pollSeconds = 0.02),
      issues: {
        '42': { title: 'Open bug', labels: ['agent:ready-to-test'], type: 'Bug' },
        '43': { title: 'Taken bug', labels: ['agent:ready-to-test'], type: 'Bug', assignees: ['bob'] },
        '44': { title: 'Feature', labels: ['agent:ready-to-test'], type: 'Feature' },
      },
    })
    world.setScenario({
      plannerResults: [{ text: '{"issue":"o/r#42","reason":"only one fits","dependencies":[]}' }],
      stepsByStage: { Test: [{ removeLabel: 'agent:ready-to-test' }, { comment: '## Test: done' }, { addLabel: 'ready-for-human-review' }] },
      result: { text: 'done' },
    })
    const folder = join(dirname(world.configPath), 'workers', 'acme')
    mkdirSync(folder, { recursive: true })
    writeFileSync(
      join(folder, 'pipelines.json'),
      JSON.stringify({
        version: 1,
        pipelines: [
          {
            id: 'bugs',
            name: 'Bugs',
            enabled: true,
            maxInstances: 1,
            nodes: [{ id: 'e', type: 'event', kind: 'start', source: 'github.issue', filter: { type: ['Bug'], assignee: 'none' } }],
            edges: [],
          },
        ],
      }),
    )
    await startWorker(world)
    const file = join(world.journalRoot, 'workers', 'acme', 'selection.json')
    let snapshot: { candidates: { issue: string }[]; excluded: { issue: string; reason: string; detail?: string }[] } | undefined
    await waitUntil(() => {
      try {
        const parsed = JSON.parse(readFileSync(file, 'utf8')) as typeof snapshot
        if (parsed && parsed.candidates.length === 1) {
          snapshot = parsed
          return true
        }
      } catch {
        // not written yet
      }
      return false
    })
    expect(snapshot?.candidates.map((entry) => entry.issue)).toEqual(['o/r#42'])
    expect((snapshot?.excluded ?? []).map((entry) => entry.issue).sort()).toEqual(['o/r#43', 'o/r#44'])
    expect((snapshot?.excluded ?? []).every((entry) => entry.detail === 'no pipeline start trigger matches this issue')).toBe(true)
    expect((await cli(['worker', 'stop', 'acme'])).code).toBe(0)
  })

  it('W30f reads the project board for column, scope and priority filters of a start trigger', async () => {
    world = makeWorld({
      wip: true,
      variables: { WIP_LIMITS: '{"In progress":5}' },
      configPatch: (config) => void (config.pollSeconds = 0.02),
      issues: {
        '42': { title: 'Ready urgent software', labels: ['agent:ready-to-test'] },
        '43': { title: 'Ready normal software', labels: ['agent:ready-to-test'] },
        '44': { title: 'Backlog urgent software', labels: ['agent:ready-to-test'] },
        '45': { title: 'Ready urgent backend', labels: ['agent:ready-to-test'] },
      },
      board: [
        { repo: 'o/r', number: 42, state: 'OPEN', column: 'Ready', scope: 'Software', priority: 'Urgent' },
        { repo: 'o/r', number: 43, state: 'OPEN', column: 'Ready', scope: 'Software', priority: 'Normal' },
        { repo: 'o/r', number: 44, state: 'OPEN', column: 'Backlog', scope: 'Software', priority: 'Urgent' },
        { repo: 'o/r', number: 45, state: 'OPEN', column: 'Ready', scope: 'Backend', priority: 'Urgent' },
      ],
    })
    world.setScenario({
      plannerResults: [{ text: '{"issue":"o/r#42","reason":"the only match","dependencies":[]}' }],
      stepsByStage: { Test: [{ removeLabel: 'agent:ready-to-test' }, { comment: '## Test: done' }, { addLabel: 'ready-for-human-review' }] },
      result: { text: 'done' },
    })
    const folder = join(dirname(world.configPath), 'workers', 'acme')
    mkdirSync(folder, { recursive: true })
    writeFileSync(
      join(folder, 'pipelines.json'),
      JSON.stringify({
        version: 1,
        pipelines: [
          {
            id: 'software',
            name: 'Software',
            enabled: true,
            maxInstances: 1,
            nodes: [{ id: 'e', type: 'event', kind: 'start', source: 'github.issue', filter: { column: 'Ready', scope: 'Software', priority: 'Urgent' } }],
            edges: [],
          },
        ],
      }),
    )
    await startWorker(world)
    const file = join(world.journalRoot, 'workers', 'acme', 'selection.json')
    let snapshot: { candidates: { issue: string }[]; excluded: { issue: string }[] } | undefined
    await waitUntil(() => {
      try {
        const parsed = JSON.parse(readFileSync(file, 'utf8')) as typeof snapshot
        if (parsed && parsed.candidates.length === 1) {
          snapshot = parsed
          return true
        }
      } catch {
        // not written yet
      }
      return false
    })
    expect(snapshot?.candidates.map((entry) => entry.issue)).toEqual(['o/r#42'])
    expect((snapshot?.excluded ?? []).map((entry) => entry.issue).sort()).toEqual(['o/r#43', 'o/r#44', 'o/r#45'])
    expect((await cli(['worker', 'stop', 'acme'])).code).toBe(0)
  })

  it('W30b restricts candidates by GitHub issue type', async () => {
    world = makeWorld({
      configPatch: (config) => void (config.pollSeconds = 0.02),
      issues: {
        '43': { title: 'This sprint', labels: ['agent:ready-to-test'], type: 'Sprint 47' },
        '44': { title: 'Next sprint', labels: ['agent:ready-to-test'], type: 'Sprint 48' },
      },
    })
    world.setScenario({
      plannerResults: [{ text: '{"issue":"o/r#43","reason":"in sprint","dependencies":[]}' }],
      stepsByStage: {
        Test: [
          { removeLabel: 'agent:ready-to-test' },
          { comment: '## Test: done' },
          { addLabel: 'ready-for-human-review' },
        ],
      },
      result: { text: 'done' },
    })
    await startWorker(world, { scope: [{ kind: 'type', values: ['Sprint 47'] }] })
    const file = join(world.journalRoot, 'workers', 'acme', 'selection.json')
    let snapshot:
      | { open: number; candidates: { issue: string }[]; excluded: { issue: string; reason: string; detail?: string }[] }
      | undefined
    await waitUntil(() => {
      try {
        const parsed = JSON.parse(readFileSync(file, 'utf8')) as typeof snapshot
        if (parsed && parsed.candidates.length === 1) {
          snapshot = parsed
          return true
        }
      } catch {
        // not written yet
      }
      return false
    })
    expect(snapshot?.candidates.map((entry) => entry.issue)).toEqual(['o/r#43'])
    expect(Object.fromEntries((snapshot?.excluded ?? []).map((entry) => [entry.issue, entry.reason]))).toEqual({
      'o/r#42': 'label',
      'o/r#44': 'label',
    })
    expect((snapshot?.excluded ?? []).every((entry) => entry.detail === 'requires issue type Sprint 47')).toBe(true)
    const selecting = (await workerEvents()).find((event) => event.type === 'worker.selecting')
    expect(selecting?.message).toContain('2 outside the scope')
    expect((await cli(['worker', 'stop', 'acme'])).code).toBe(0)
  })

  it('W30c restricts candidates to the sub-issues of a parent issue', async () => {
    world = makeWorld({
      configPatch: (config) => void (config.pollSeconds = 0.02),
      issues: {
        '43': { title: 'In the sprint', labels: ['agent:ready-to-test'] },
        '44': { title: 'Outside the sprint', labels: ['agent:ready-to-test'] },
        '60': { title: 'Sprint 1', labels: [], subIssues: ['o/r#43'] },
      },
    })
    world.setScenario({
      plannerResults: [{ text: '{"issue":"o/r#43","reason":"in sprint","dependencies":[]}' }],
      stepsByStage: {
        Test: [
          { removeLabel: 'agent:ready-to-test' },
          { comment: '## Test: done' },
          { addLabel: 'ready-for-human-review' },
        ],
      },
      result: { text: 'done' },
    })
    await startWorker(world, { scope: [{ kind: 'parent', values: ['o/r#60'] }] })
    const file = join(world.journalRoot, 'workers', 'acme', 'selection.json')
    let snapshot:
      | { open: number; candidates: { issue: string }[]; excluded: { issue: string; reason: string; detail?: string }[] }
      | undefined
    await waitUntil(() => {
      try {
        const parsed = JSON.parse(readFileSync(file, 'utf8')) as typeof snapshot
        if (parsed && parsed.candidates.length === 1) {
          snapshot = parsed
          return true
        }
      } catch {
        // not written yet
      }
      return false
    })
    expect(snapshot?.candidates.map((entry) => entry.issue)).toEqual(['o/r#43'])
    expect(Object.fromEntries((snapshot?.excluded ?? []).map((entry) => [entry.issue, entry.reason]))).toEqual({
      'o/r#42': 'label',
      'o/r#44': 'label',
      'o/r#60': 'label',
    })
    expect((snapshot?.excluded ?? []).every((entry) => entry.detail === 'requires parent issue o/r#60')).toBe(true)
    const selecting = (await workerEvents()).find((event) => event.type === 'worker.selecting')
    expect(selecting?.message).toContain('3 outside the scope')
    expect((await cli(['worker', 'stop', 'acme'])).code).toBe(0)
  })

  it('W31 takes an issue a person assigned by hand, as if it had picked it, even outside its scope', async () => {
    world = makeWorld({
      configPatch: (config) => void (config.pollSeconds = 0.02),
      issues: { '42': { title: 'Assigned by hand', labels: ['agent:ready-to-test'] } },
    })
    // the scope lets nothing through, so only the hand assignment can start this issue
    const journalRoot = world.journalRoot
    await startWorker(world, { requiredLabels: ['nothing-matches'] })
    await waitUntil(async () => (await readWorkerState(journalRoot, 'acme'))?.status === 'running')
    const ref = { owner: 'o', repo: 'r', number: 42 }
    expect(await requestAssignment(journalRoot, 'acme', ref)).toBe(true)
    expect(await requestAssignment(journalRoot, 'acme', ref)).toBe(false) // already queued
    await waitUntil(async () =>
      (await workerEvents()).some((event) => event.type === 'assignment.started' && event.issue === 'o/r#42' && event.message === 'assigned by you'),
    )
    const state = await readWorkerState(journalRoot, 'acme')
    expect(state?.active.map((issue) => `${issue.owner}/${issue.repo}#${issue.number}`)).toEqual(['o/r#42'])
    expect(state?.requested ?? []).toEqual([])
    expect((await cli(['worker', 'stop', 'acme'])).code).toBe(0)
  })

  it('W31b keeps an item asked for when the app could not start it for now', async () => {
    world = makeWorld({
      configPatch: (config) => void (config.pollSeconds = 0.02),
      issues: { '42': { title: 'Assigned by hand', labels: ['agent:ready-to-test'] } },
    })
    const journalRoot = world.journalRoot
    await startWorker(world, { requiredLabels: ['nothing-matches'] })
    await waitUntil(async () => (await readWorkerState(journalRoot, 'acme'))?.status === 'running', 30_000)
    await stopServer()
    const ref = { owner: 'o', repo: 'r', number: 42 }
    await requestAssignment(journalRoot, 'acme', ref)
    await waitUntil(async () => (await workerEvents()).some((event) => event.type === 'assignment.failed' && event.issue === 'o/r#42'), 30_000)
    expect(((await readWorkerState(journalRoot, 'acme'))?.requested ?? []).map((issue) => issue.number)).toEqual([42])
    server = spawn(process.execPath, [CLI, 'serve'], { stdio: ['ignore', 'pipe', 'pipe'] })
    await waitUntil(async () =>
      (await workerEvents()).some((event) => event.type === 'assignment.started' && event.issue === 'o/r#42'),
    30_000)
    expect((await cli(['worker', 'stop', 'acme'])).code).toBe(0)
  }, 60_000)

  it('W29 does not count a paused assignment against maxActive', async () => {
    world = makeWorld({
      configPatch: (config) => void (config.pollSeconds = 0.02),
      issues: { '43': { title: 'New work', labels: ['agent:ready-to-test'] } },
    })
    const journal = new Journal(world.journalRoot)
    await journal.writeIssue('o', 'r', 42, {
      tracked: true,
      paused: true,
      title: 'Paused preparation',
      overrides: {},
      state: 'OPEN',
      labels: ['agent:ready-to-test'],
    })
    await writeWorkerState(world.journalRoot, {
      name: 'acme',
      project: 'Acme',
      status: 'stopped',
      pid: 0,
      active: [{ owner: 'o', repo: 'r', number: 42 }],
      parked: [],
      blocked: {},
      updatedAt: new Date().toISOString(),
    })
    world.setScenario({
      plannerResults: [{ text: '{"issue":"o/r#43","reason":"paused issue frees the slot","dependencies":[]}' }],
      stepsByStage: {
        Test: [
          { removeLabel: 'agent:ready-to-test' },
          { comment: '## Test: done' },
          { addLabel: 'ready-for-human-review' },
        ],
      },
      result: { text: 'done' },
    })
    await startWorker(world, { maxActive: 1, maxWorking: 1 })
    await waitUntil(async () => (await workerEvents()).some((event) => event.type === 'assignment.started' && event.issue === 'o/r#43'))
    const state = await readWorkerState(world.journalRoot, 'acme')
    expect(state?.active.map((issue) => `${issue.owner}/${issue.repo}#${issue.number}`)).toEqual(['o/r#42', 'o/r#43'])
    await cli(['worker', 'stop', 'acme'])
  })

  it('W30d a Team Manager hands each issue to a different collaborator, which holds only that one', async () => {
    world = makeWorld({
      issues: { '43': { title: 'Second issue', labels: ['agent:ready-to-test'] } },
      configPatch: (config) => void (config.pollSeconds = 0.02),
    })
    world.setScenario({
      stepsByStage: {
        Test: [
          { removeLabel: 'agent:ready-to-test' },
          { comment: '## Test: done' },
          { addLabel: 'ready-for-human-review' },
        ],
      },
      plannerResults: [
        { text: '{"issue":"o/r#42","reason":"first","dependencies":[]}' },
        { text: '{"issue":"o/r#43","reason":"second","dependencies":[]}' },
      ],
    })
    addWorker(world, 'boss', { role: 'manager', teamId: 'dev' })
    addWorker(world, 'dev1', { role: 'issues', teamId: 'dev', maxActive: 1 })
    addWorker(world, 'dev2', { role: 'issues', teamId: 'dev', maxActive: 1 })
    server = spawn(process.execPath, [CLI, 'serve'], { stdio: ['ignore', 'pipe', 'pipe'] })
    await waitUntil(async () => (await cli(['list'])).stdout.includes('softdev-manager is running (serve'))
    for (const name of ['dev1', 'dev2', 'boss']) expect((await cli(['worker', 'start', name])).code).toBe(0)

    await waitUntil(
      () =>
        world!.records().some((record) => record.argv.includes('r#42 Test')) &&
        world!.records().some((record) => record.argv.includes('r#43 Test')),
    )
    const events = JSON.parse((await cli(['worker', 'events', 'boss', '--json'])).stdout) as WorkerEvent[]
    const handed = events.filter((event) => event.type === 'assignment.handed')
    expect(handed).toHaveLength(2)
    expect(new Set(handed.map((event) => event.message?.split(':')[0])).size).toBe(2)
    for (const name of ['dev1', 'dev2']) {
      const state = JSON.parse((await cli(['worker', 'status', name, '--json'])).stdout) as { active: unknown[] }
      expect(state.active.length).toBeLessThanOrEqual(1)
    }
  })
})
