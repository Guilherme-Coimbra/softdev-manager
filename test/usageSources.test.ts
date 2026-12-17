import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Journal } from '../src/core/journal'
import type { PriceBook } from '../src/core/pricing'
import { encodeProjectDir } from '../src/core/sessionUsage'
import { collectUsageRuns } from '../src/core/usageSources'
import { makeWorld, type World } from './helpers'

let world: World | undefined

afterEach(() => {
  world?.cleanup()
  world = undefined
})

const RATES = {
  inputUsdPerMillion: 1,
  outputUsdPerMillion: 2,
  cacheReadUsdPerMillion: 0.1,
  cacheWriteUsdPerMillion: 1.25,
}
const OFF_PEAK = { ...RATES, inputUsdPerMillion: 0.3 }

/** 20:00Z is 04:00 in Shanghai (off-peak); 02:00Z is 10:00. */
const EARLY = '2026-11-16T20:00:00.000Z'
const LATE = '2026-11-17T02:00:00.000Z'

const BOOK: PriceBook = {
  version: 2,
  providers: {
    deepseek: {
      windows: [{ name: 'off-peak', from: '00:30', to: '08:30', timezone: 'Asia/Shanghai' }],
      models: { m: { default: RATES, windows: { 'off-peak': OFF_PEAK } } },
    },
  },
}

function costState(): string {
  return JSON.stringify({
    type: 'cost-state',
    totalCostUSD: 5,
    modelUsage: {
      m: {
        inputTokens: 1_000_000,
        outputTokens: 0,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
        costUSD: 5,
      },
    },
  })
}

describe('usage records with providers', () => {
  it('prices a resumed session at its earliest start and keeps the newest record', async () => {
    world = makeWorld()
    const journal = new Journal(world.journalRoot)
    const transcript = join(
      process.env.CLAUDE_CONFIG_DIR as string,
      'projects',
      encodeProjectDir(world.repoPath),
      'session-1.jsonl',
    )
    mkdirSync(join(transcript, '..'), { recursive: true })
    writeFileSync(transcript, `${costState()}\n`)
    for (const startedAt of [EARLY, LATE]) {
      await journal.createGenericRun({
        kind: 'generic',
        sessionId: 'session-1',
        cwd: world.repoPath,
        name: 'PM · test',
        project: 'Acme',
        profile: 'deepseek',
        model: 'm',
        startedAt,
        endedAt: startedAt,
      })
    }
    const runs = await collectUsageRuns(journal, BOOK)
    const session = runs.filter((run) => run.kind === 'session')
    expect(session).toHaveLength(1)
    expect(session[0]).toMatchObject({
      startedAt: LATE,
      pricedAt: EARLY,
      provider: 'deepseek',
    })
    expect(session[0].modelUsage?.m.costUsd).toBeCloseTo(0.3, 8)
    expect(session[0].costUsd).toBeCloseTo(0.3, 8)
  })

  it('prices a planner round with its profile and start time', async () => {
    world = makeWorld()
    const dir = join(world.journalRoot, 'workers', 'acme')
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, 'planner-ledger.jsonl'),
      `${JSON.stringify({
        version: 1,
        at: EARLY,
        worker: 'acme',
        profile: 'deepseek',
        model: 'm',
        status: 'selected',
        issue: 'o/r#1',
        startedAt: EARLY,
        usage: { costUsd: 5, inputTokens: 1_000_000, outputTokens: 0 },
      })}\n`,
    )
    const runs = await collectUsageRuns(new Journal(world.journalRoot), BOOK)
    const planner = runs.filter((run) => run.kind === 'planner')
    expect(planner).toHaveLength(1)
    expect(planner[0]).toMatchObject({ provider: 'deepseek', pricedAt: EARLY })
    expect(planner[0].costUsd).toBeCloseTo(0.3, 8)
  })
})
