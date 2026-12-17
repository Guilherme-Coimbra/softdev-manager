import { afterEach, describe, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Journal } from '../src/core/journal'
import { writeBudget } from '../src/core/budget'
import { appendNotification } from '../src/core/notifications'
import { makeWorld, type World } from './helpers'

const CLI = join(process.cwd(), 'dist', 'cli.js')

interface CliResult {
  code: number
  stdout: string
  stderr: string
}

function cli(args: string[]): Promise<CliResult> {
  return new Promise((resolve) => {
    execFile(process.execPath, [CLI, ...args], { timeout: 60000 }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 1) : 0
      resolve({ code, stdout, stderr })
    })
  })
}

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

const fastConfig = (config: any): void => {
  config.pollSeconds = 0.02
}

let world: World

afterEach(() => {
  world?.cleanup()
})

describe('S6.16 CLI status and reference resolution', () => {
  it('S6.16 status prints the derived status as JSON', async () => {
    world = makeWorld()
    const result = await cli(['status', 'o/r#42'])
    expect(result.code).toBe(0)
    const status = JSON.parse(result.stdout) as { status: string; stage: string; color: string }
    expect(status.status).toBe('ready')
    expect(status.stage).toBe('Test')
    expect(status.color).toBe('green')
  })

  it('S6.16 a bare repo name resolves when exactly one configured repo has it', async () => {
    world = makeWorld()
    const result = await cli(['status', 'r#42'])
    expect(result.code).toBe(0)
    expect((JSON.parse(result.stdout) as { status: string }).status).toBe('ready')
  })

  it('S6.16 show caches the observed GitHub state and labels in the journal', async () => {
    world = makeWorld()
    expect((await cli(['show', 'o/r#42'])).code).toBe(4)
    const entry = await new Journal(world.journalRoot).readIssue('o', 'r', 42)
    expect(entry?.state).toBe('OPEN')
    expect(entry?.labels).toContain('agent:ready-to-test')
  })

  it('S6.16 an unknown repo name exits 1 with a clear message', async () => {
    world = makeWorld()
    const result = await cli(['status', 'nope#42'])
    expect(result.code).toBe(1)
    expect(result.stderr).toContain('nope')
  })

  it('S6.16 an ambiguous repo name exits 1 with a clear message', async () => {
    world = makeWorld({ configPatch: fastConfig })
    const second = join(world.root, 'repo2')
    mkdirSync(join(second, '.softdev'), { recursive: true })
    writeFileSync(join(second, '.softdev', 'pipeline.json'), readFileSync(world.pipelinePath))
    const config = JSON.parse(readFileSync(world.configPath, 'utf8')) as { repos: unknown[] }
    config.repos.push({ path: second })
    writeFileSync(world.configPath, JSON.stringify(config, null, 2))
    const result = await cli(['status', 'r#42'])
    expect(result.code).toBe(1)
    expect(result.stderr).toContain('ambiguous')
  })
})

describe('S6.17 CLI run', () => {
  it('S6.17 runs to the done label, printing one line per status change, and exits 0', async () => {
    world = makeWorld({ configPatch: fastConfig })
    world.setScenario({ stepsByStage: happySteps })
    const result = await cli(['run', 'o/r#42'])
    expect(result.code).toBe(0)
    const lines = result.stdout.trim().split('\n')
    expect(lines.some((line) => line.startsWith('running'))).toBe(true)
    expect(lines.at(-1)).toBe('human-review')
    const { runs } = await new Journal(world.journalRoot).listRuns({ owner: 'o', repo: 'r', number: 42 })
    expect(runs).toHaveLength(5)
  })

  it('S6.17 exits 2 on a blocked issue', async () => {
    world = makeWorld({ configPatch: fastConfig })
    world.setScenario({
      stepsByStage: {
        Test: [
          { removeLabel: 'agent:ready-to-test' },
          { comment: '## Test: needs human action' },
          { addLabel: 'agent:ready-to-test' },
          { addLabel: 'needs-human-action' },
        ],
      },
    })
    const result = await cli(['run', 'o/r#42'])
    expect(result.code).toBe(2)
    expect(result.stdout).toContain('blocked')
  })

  it('S6.17 exits 3 on an interactive stage and prints the command and folder', async () => {
    world = makeWorld({ configPatch: fastConfig, issueLabels: ['agent:ready-to-prepare'] })
    const result = await cli(['run', 'o/r#42'])
    expect(result.code).toBe(3)
    expect(result.stdout).toContain('Prepare')
    expect(result.stdout).toContain(world.repoPath)
    expect(result.stdout).toContain('--session-id')
    expect(world.records()).toEqual([])
  })

  it('S6.17 --once stops after the first run ends', async () => {
    world = makeWorld({ configPatch: fastConfig })
    world.setScenario({ stepsByStage: happySteps })
    const result = await cli(['run', 'o/r#42', '--once'])
    expect(result.code).toBe(0)
    const { runs } = await new Journal(world.journalRoot).listRuns({ owner: 'o', repo: 'r', number: 42 })
    expect(runs).toHaveLength(1)
  })
})

describe('S6.18 CLI runs', () => {
  it('S6.18 prints the timeline', async () => {
    world = makeWorld()
    world.addComment('## Test: done', '2026-11-11T09:31:00.000Z')
    const result = await cli(['runs', 'o/r#42'])
    expect(result.code).toBe(0)
    expect(result.stdout).toContain('Test')
    expect(result.stdout).toContain('done')
    expect(result.stdout).toContain('by hand')
  })
})

describe('S6.27 CLI notifications', () => {
  it('S6.27 prints unread notifications and includes read ones with --all', async () => {
    world = makeWorld()
    await appendNotification(world.journalRoot, {
      kind: 'human-review',
      issue: 'o/r#42',
      title: 'Add a settings page',
      message: 'human-review: Final review',
      url: 'https://github.com/o/r/issues/42',
    })
    const unread = await cli(['notifications', '--json'])
    expect(unread.code).toBe(0)
    const body = JSON.parse(unread.stdout) as { unread: number; items: { kind: string; issue: string }[] }
    expect(body.unread).toBe(1)
    expect(body.items[0]).toMatchObject({ kind: 'human-review', issue: 'o/r#42' })

    const text = await cli(['notifications'])
    expect(text.stdout).toContain('human-review')
    expect(text.stdout).toContain('o/r#42')

    const all = await cli(['notifications', '--all', '--json'])
    expect((JSON.parse(all.stdout) as { items: unknown[] }).items).toHaveLength(1)
  })
})

describe('S6.24 CLI usage', () => {  it('S6.24 reports recorded usage and the budget status as JSON', async () => {    world = makeWorld()
    const journal = new Journal(world.journalRoot)
    const ref = { owner: 'o', repo: 'r', number: 42 }
    const startedAt = new Date().toISOString()
    await journal.writeIssue('o', 'r', 42, {
      tracked: true,
      paused: false,
      title: 'Usage test',
      overrides: {},
      state: 'OPEN',
      labels: ['agent:ready-to-test'],
    })
    const meta = await journal.createRun(ref, {
      kind: 'headless',
      stage: 'Test',
      label: 'agent:ready-to-test',
      sessionId: 'usage-cli',
      model: 'model-a',
      cwd: world.repoPath,
      name: 'r#42 Test',
      startedAt,
    })
    await journal.updateRun(ref, meta.runId, {
      endedAt: startedAt,
      outcome: 'handed-off',
      result: {
        subtype: 'success',
        isError: false,
        numTurns: 1,
        durationMs: 100,
        costUsd: 0.2,
        usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 30, cacheCreationTokens: 5 },
        modelUsage: {
          'model-a': {
            inputTokens: 100,
            outputTokens: 20,
            cacheReadTokens: 30,
            cacheCreationTokens: 5,
            costUsd: 0.2,
          },
        },
      },
    })
    await writeBudget(world.journalRoot, { dailyUsd: 0.1 })

    const result = await cli(['usage', '--json'])
    expect(result.code).toBe(0)
    const body = JSON.parse(result.stdout) as {
      today: { totalTokens: number; costUsd: number }
      byStage: { stage: string; totalTokens: number }[]
      budget: { exceeded: boolean; limit?: string }
    }
    expect(body.today).toMatchObject({ totalTokens: 155, costUsd: 0.2 })
    expect(body.byStage[0]).toMatchObject({ stage: 'Test', totalTokens: 155 })
    expect(body.budget).toMatchObject({ exceeded: true, limit: 'dailyUsd' })
  })

  it('S6.25 backfills usage from a stream for a run recorded before usage capture', async () => {
    world = makeWorld()
    const journal = new Journal(world.journalRoot)
    const ref = { owner: 'o', repo: 'r', number: 42 }
    const startedAt = new Date().toISOString()
    const meta = await journal.createRun(ref, {
      kind: 'headless',
      stage: 'Test',
      label: 'agent:ready-to-test',
      sessionId: 'old-session',
      model: 'model-a',
      cwd: world.repoPath,
      name: 'r#42 Test',
      startedAt,
    })
    await journal.updateRun(ref, meta.runId, {
      endedAt: startedAt,
      outcome: 'handed-off',
      result: { subtype: 'success', isError: false, numTurns: 1, durationMs: 100, costUsd: 0.2 },
    })
    writeFileSync(
      journal.streamPath('o', 'r', 42, meta.runId),
      `${JSON.stringify({
        type: 'result',
        subtype: 'success',
        is_error: false,
        total_cost_usd: 0.2,
        usage: { input_tokens: 10, output_tokens: 2, cache_read_input_tokens: 3, cache_creation_input_tokens: 1 },
        modelUsage: {
          'model-a': {
            inputTokens: 10,
            outputTokens: 2,
            cacheReadInputTokens: 3,
            cacheCreationInputTokens: 1,
            costUSD: 0.2,
          },
        },
        result: 'done',
      })}\n`,
    )

    const result = await cli(['usage', '--backfill', '--json'])
    expect(result.code).toBe(0)
    const body = JSON.parse(result.stdout) as {
      backfilled: number
      today: { totalTokens: number }
      byModel: { model: string; totalTokens: number }[]
    }
    expect(body.backfilled).toBe(1)
    expect(body.today.totalTokens).toBe(16)
    expect(body.byModel[0]).toMatchObject({ model: 'model-a', totalTokens: 16 })
    const stored = await journal.readRun(ref, meta.runId)
    expect(stored.result?.usage).toEqual({
      inputTokens: 10,
      outputTokens: 2,
      cacheReadTokens: 3,
      cacheCreationTokens: 1,
    })
  })
})
