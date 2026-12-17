import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { evaluateBudget, hasBudgetLimit, readBudget, writeBudget } from '../src/core/budget'
import type { RunMeta } from '../src/core/status'
import { summarizeUsage, usageRunOf, type UsageRun } from '../src/core/usage'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function usage(inputTokens: number, outputTokens: number, cacheReadTokens = 0, cacheCreationTokens = 0) {
  return { inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens }
}

const run = (overrides: Partial<UsageRun>): UsageRun => ({
  startedAt: '2026-11-16T10:00:00.000Z',
  ...overrides,
})

describe('U1 usage summary', () => {
  it('U1 totals tokens and cost into day, model, issue and stage buckets', () => {
    const runs: UsageRun[] = [
      run({
        issue: 'o/r#1',
        stage: 'Prepare',
        model: 'model-a',
        startedAt: '2026-11-16T10:00:00.000Z',
        usage: usage(100, 20, 30, 10),
        costUsd: 0.01,
        modelUsage: { 'model-a': { ...usage(100, 20, 30, 10), costUsd: 0.01 } },
      }),
      run({
        issue: 'o/r#1',
        stage: 'Implement',
        model: 'model-b',
        startedAt: '2026-11-15T23:00:00.000Z',
        usage: usage(200, 40),
        costUsd: 0.02,
        modelUsage: { 'model-b': { ...usage(200, 40), costUsd: 0.02 } },
      }),
      run({
        issue: 'o/r#2',
        stage: 'Test',
        model: 'model-a',
        startedAt: '2026-10-31T10:00:00.000Z',
        usage: usage(50, 5),
        costUsd: 0.03,
        modelUsage: { 'model-a': { ...usage(50, 5), costUsd: 0.03 } },
      }),
    ]
    const summary = summarizeUsage(runs, new Date('2026-11-16T12:00:00.000Z'))

    expect(summary.totals).toMatchObject({ runs: 3, inputTokens: 350, outputTokens: 65, totalTokens: 455, costUsd: 0.06 })
    expect(summary.today).toMatchObject({ runs: 1, totalTokens: 160, costUsd: 0.01 })
    expect(summary.month).toMatchObject({ runs: 2, totalTokens: 400, costUsd: 0.03 })
    expect(summary.byDay.map((day) => day.day)).toEqual(['2026-11-16', '2026-11-15', '2026-10-31'])
    expect(summary.byModel[0]).toMatchObject({ model: 'model-a', runs: 2, totalTokens: 215, costUsd: 0.04 })
    expect(summary.byDayModel.find((row) => row.day === '2026-11-16' && row.model === 'model-a')).toMatchObject({ totalTokens: 160, costUsd: 0.01 })
    expect(summary.byDayModel.find((row) => row.day === '2026-11-15' && row.model === 'model-b')).toMatchObject({ runs: 1, totalTokens: 240 })
    expect(summary.byIssue.find((issue) => issue.issue === 'o/r#1')).toMatchObject({ runs: 2, totalTokens: 400 })
    expect(summary.byStage.find((stage) => stage.stage === 'Test')).toMatchObject({ runs: 1, totalTokens: 55 })
  })

  it('U1b attributes a run without modelUsage to its configured model', () => {
    const summary = summarizeUsage([
      run({ model: 'configured-model', usage: usage(10, 2), costUsd: 0.5 }),
      run({ startedAt: '2026-11-15T10:00:00.000Z', usage: usage(1, 1) }),
    ])
    expect(summary.byModel.find((model) => model.model === 'configured-model')).toMatchObject({
      runs: 1,
      totalTokens: 12,
      costUsd: 0.5,
    })
    expect(summary.byModel.find((model) => model.model === 'unknown')).toMatchObject({ totalTokens: 2 })
  })

  it('U1c prefers the per-model breakdown when it includes subagent work', () => {
    const summary = summarizeUsage([
      run({
        usage: usage(10, 2),
        costUsd: 1,
        modelUsage: {
          main: { ...usage(10, 2), costUsd: 0.6 },
          subagent: { ...usage(100, 20), costUsd: 0.4 },
        },
      }),
    ])
    expect(summary.totals).toMatchObject({ totalTokens: 132, costUsd: 1 })
    expect(summary.byModel.reduce((sum, model) => sum + model.totalTokens, 0)).toBe(132)
  })
})

describe('U2 usage from a run meta', () => {
  it('U2 copies the result line usage and cost', () => {
    const meta = {
      runId: 'r1',
      kind: 'headless',
      stage: 'Test',
      model: 'model-a',
      profile: 'deepseek',
      sessionId: 's',
      cwd: '/repo',
      name: 'r#1 Test',
      startedAt: '2026-11-16T10:00:00.000Z',
      result: {
        subtype: 'success',
        isError: false,
        numTurns: 1,
        durationMs: 1,
        costUsd: 0.2,
        usage: usage(10, 2),
        modelUsage: { 'model-a': { ...usage(10, 2), costUsd: 0.2 } },
      },
    } satisfies RunMeta
    expect(usageRunOf(meta, 'o/r#1')).toMatchObject({
      issue: 'o/r#1',
      stage: 'Test',
      model: 'model-a',
      provider: 'deepseek',
      pricedAt: '2026-11-16T10:00:00.000Z',
      usage: usage(10, 2),
      costUsd: 0.2,
    })
    expect(usageRunOf({ ...meta, result: undefined })).toBeUndefined()
  })
})

describe('U4 priced usage', () => {
  it('U4 keeps totals and by-model costs consistent and reports the cost basis', () => {
    const summary = summarizeUsage(
      [
        run({
          issue: 'o/r#1',
          stage: 'Test',
          kind: 'stage',
          modelUsage: {
            a: { ...usage(1_000_000, 0), costUsd: 2, reportedCostUsd: 9, priced: true },
          },
          costUsd: 2,
          reportedCostUsd: 9,
          costSource: 'priced',
        }),
        run({
          issue: 'o/r#1',
          stage: 'planner',
          kind: 'planner',
          model: 'b',
          usage: usage(500_000, 0),
          costUsd: 1,
          reportedCostUsd: 4,
          costSource: 'priced',
        }),
      ],
      new Date('2026-11-16T12:00:00Z'),
    )
    expect(summary.totals.costUsd).toBe(3)
    expect(summary.totals.reportedCostUsd).toBe(13)
    expect(summary.costBasis).toBe('priced')
    expect(summary.byModel.reduce((sum, model) => sum + model.costUsd, 0)).toBe(summary.totals.costUsd)
    expect(summary.byStage.find((stage) => stage.stage === 'planner')?.costUsd).toBe(1)
  })

  it('U4b counts a reported fallback as mixed and handles an empty modelUsage', () => {
    const summary = summarizeUsage(
      [
        run({ modelUsage: {}, costUsd: 0.5, reportedCostUsd: 0.5, costSource: 'reported' }),
        run({ model: 'm', usage: usage(10, 2), costUsd: 0.1, reportedCostUsd: 0.1, costSource: 'priced' }),
      ],
      new Date('2026-11-16T12:00:00Z'),
    )
    expect(summary.costBasis).toBe('mixed')
    expect(summary.totals.pricedRuns).toBe(1)
    expect(summary.totals.unpricedRuns).toBe(1)
    expect(summary.byModel.find((model) => model.model === 'unknown')?.costUsd).toBe(0.5)
  })
})

describe('U3 budget', () => {
  it('U3 reports the first reached ceiling and stays below it otherwise', () => {
    const today = { ...summarizeUsage([run({ usage: usage(1200, 300), costUsd: 1.25 })], new Date('2026-11-16T12:00:00Z')).today }
    expect(evaluateBudget({ version: 1, dailyUsd: 2 }, today)).toMatchObject({ exceeded: false })
    expect(evaluateBudget({ version: 1, dailyUsd: 1 }, today)).toMatchObject({
      exceeded: true,
      limit: 'dailyUsd',
      reason: 'daily cost budget reached: $1.25 of $1.00',
    })
    expect(evaluateBudget({ version: 1, dailyTokens: 1500 }, today)).toMatchObject({
      exceeded: true,
      limit: 'dailyTokens',
      reason: 'daily token budget reached: 1.5k of 1.5k tokens',
    })
    expect(evaluateBudget({ version: 1 }, today).exceeded).toBe(false)
  })

  it('U3b reads and writes budget.json atomically and validates numbers', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sdm-budget-'))
    roots.push(root)
    expect(await readBudget(root)).toEqual({ version: 1 })
    await writeBudget(root, { dailyUsd: 5, dailyTokens: 1_000_000, monthlyUsd: 50 })
    expect(await readBudget(root)).toEqual({ version: 1, dailyUsd: 5, dailyTokens: 1_000_000, monthlyUsd: 50 })
    expect(hasBudgetLimit(await readBudget(root))).toBe(true)
    expect(JSON.parse(readFileSync(join(root, 'budget.json'), 'utf8'))).toMatchObject({ dailyUsd: 5 })
    await writeBudget(root, { dailyUsd: null })
    expect(await readBudget(root)).toEqual({ version: 1, dailyTokens: 1_000_000, monthlyUsd: 50 })
    await expect(writeBudget(root, { dailyUsd: -1 })).rejects.toThrow('positive number')
  })
})

describe('usage audit', () => {
  it('splits usage by worker and by subscription (provider and account)', async () => {
    const { summarizeUsage } = await import('../src/core/usage')
    const run = (worker: string | undefined, provider: string, account: string | undefined, tokens: number) => ({
      startedAt: '2026-11-26T01:00:00Z', provider, ...(account ? { account } : {}), ...(worker ? { worker } : {}), costUsd: 1, usage: { inputTokens: tokens, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 },
    })
    const summary = summarizeUsage([run('acme', 'claude', undefined, 10), run('acme', 'ollama', 'main', 5), run(undefined, 'google', undefined, 1)], new Date('2026-11-26T02:00:00Z'))
    expect(summary.byWorker.map((row) => [row.worker, row.runs])).toEqual([['acme', 2], ['not recorded', 1]])
    expect(summary.bySubscription.map((row) => row.subscription).sort()).toEqual(['claude', 'google', 'ollama · main'])
  })
})
