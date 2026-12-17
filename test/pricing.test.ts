import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  findPrice,
  normalizeModelId,
  priceUsage,
  pricingPath,
  readPriceBook,
  writePriceBook,
  type PriceBook,
} from '../src/core/pricing'
import { priceRun } from '../src/core/usageSources'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function root(): string {
  const path = mkdtempSync(join(tmpdir(), 'sdm-pricing-'))
  roots.push(path)
  return path
}

const RATES = {
  inputUsdPerMillion: 1,
  outputUsdPerMillion: 2,
  cacheReadUsdPerMillion: 0.1,
  cacheWriteUsdPerMillion: 1.25,
}

const OFF_PEAK = { ...RATES, inputUsdPerMillion: 0.3 }

/** 20:00Z is 04:00 the next day in Shanghai; 02:00Z is 10:00. */
const INSIDE = '2026-11-16T20:00:00.000Z'
const OUTSIDE = '2026-11-16T02:00:00.000Z'

const BOOK: PriceBook = {
  version: 2,
  providers: {
    deepseek: {
      windows: [{ name: 'off-peak', from: '00:30', to: '08:30', timezone: 'Asia/Shanghai' }],
      models: {
        m: { default: RATES, windows: { 'off-peak': OFF_PEAK } },
        flat: { default: RATES },
      },
    },
    '*': { models: { legacy: { default: RATES } } },
  },
}

describe('provider price book', () => {
  it('writes and reads provider rates, windows and model tiers atomically', async () => {
    const dir = root()
    expect(await readPriceBook(dir)).toEqual({ version: 2, providers: {} })
    await writePriceBook(dir, { providers: BOOK.providers })
    const book = await readPriceBook(dir)
    expect(book.version).toBe(2)
    expect(book.providers.deepseek.models.m.default).toEqual(RATES)
    expect(book.providers.deepseek.models.m.windows?.['off-peak']).toEqual(OFF_PEAK)
    expect(book.providers.deepseek.windows).toEqual([
      { name: 'off-peak', from: '00:30', to: '08:30', timezone: 'Asia/Shanghai' },
    ])
    expect(book.source).toBe('manual')
    expect(book.updatedAt).toBeTruthy()
    expect(JSON.parse(readFileSync(pricingPath(dir), 'utf8'))).toMatchObject({ version: 2 })
  })

  it('reads a v1 model table as the wildcard provider', async () => {
    const dir = root()
    writeFileSync(pricingPath(dir), JSON.stringify({ version: 1, models: { legacy: RATES } }))
    const book = await readPriceBook(dir)
    expect(book.providers['*'].models.legacy.default).toEqual(RATES)
    expect(findPrice(book, 'legacy', { provider: 'claude' })).toEqual(RATES)
  })

  it('accepts the legacy models payload when writing', async () => {
    const dir = root()
    await writePriceBook(dir, { models: { legacy: RATES } })
    const book = await readPriceBook(dir)
    expect(book.providers['*'].models.legacy.default).toEqual(RATES)
  })

  it('rejects negative rates, unsafe keys, unknown fields and bad windows', async () => {
    const dir = root()
    await expect(
      writePriceBook(dir, {
        providers: { p: { models: { a: { default: { ...RATES, inputUsdPerMillion: -1 } } } } },
      }),
    ).rejects.toThrow('non-negative')
    const unsafe = JSON.parse(
      `{"providers":{"__proto__":{"models":{}}}}`,
    ) as Record<string, unknown>
    await expect(writePriceBook(dir, unsafe)).rejects.toThrow('not allowed')
    await expect(
      writePriceBook(dir, {
        providers: { p: { models: { a: { default: { ...RATES, surprise: 1 } } } } },
      }),
    ).rejects.toThrow('unknown field')
    await expect(
      writePriceBook(dir, {
        providers: {
          p: {
            windows: [{ name: 'w', from: '01:00', to: '02:00', timezone: 'UTC' }],
            models: { a: { default: RATES, windows: { missing: RATES } } },
          },
        },
      }),
    ).rejects.toThrow('not a provider window')
    await expect(
      writePriceBook(dir, {
        providers: {
          p: {
            windows: [
              { name: 'w', from: '01:00', to: '02:00', timezone: 'UTC' },
              { name: 'w', from: '03:00', to: '04:00', timezone: 'UTC' },
            ],
            models: {},
          },
        },
      }),
    ).rejects.toThrow('duplicate window')
    await expect(
      writePriceBook(dir, {
        providers: {
          p: { windows: [{ name: 'w', from: '01:00', to: '02:00', timezone: 'Mars/Olympus' }], models: {} },
        },
      }),
    ).rejects.toThrow('IANA')
    await expect(
      writePriceBook(dir, {
        providers: {
          p: { windows: [{ name: 'w', from: '01:00', to: '01:00', timezone: 'UTC' }], models: {} },
        },
      }),
    ).rejects.toThrow('must differ')
    await expect(
      writePriceBook(dir, {
        providers: {
          p: { windows: [{ name: 'w', from: '01:00', to: '02:00', timezone: 'UTC', days: [7] }], models: {} },
        },
      }),
    ).rejects.toThrow('0-6')
  })

  it('skips malformed providers on read instead of losing the whole book', async () => {
    const dir = root()
    writeFileSync(
      pricingPath(dir),
      JSON.stringify({
        version: 2,
        providers: {
          good: { models: { a: { default: RATES } } },
          bad: { models: { b: { default: { inputUsdPerMillion: -5 } } } },
          worse: 'nope',
        },
      }),
    )
    const book = await readPriceBook(dir)
    expect(Object.keys(book.providers)).toEqual(['good'])
  })

  it('matches provider first, then the wildcard, never another provider', () => {
    expect(findPrice(BOOK, 'm', { provider: 'deepseek' })?.inputUsdPerMillion).toBe(1)
    expect(findPrice(BOOK, 'legacy', { provider: 'claude' })).toEqual(RATES)
    expect(findPrice(BOOK, 'legacy')).toEqual(RATES)
    expect(findPrice(BOOK, 'm', { provider: 'ollama' })).toBeUndefined()
  })

  it('selects a provider time window by the record time and inherits the default', () => {
    expect(findPrice(BOOK, 'm', { provider: 'deepseek', at: INSIDE })).toEqual(OFF_PEAK)
    expect(findPrice(BOOK, 'm', { provider: 'deepseek', at: OUTSIDE })).toEqual(RATES)
    // A model without window rates inherits its default inside the window.
    expect(findPrice(BOOK, 'flat', { provider: 'deepseek', at: INSIDE })).toEqual(RATES)
    // Without a time, the default applies.
    expect(findPrice(BOOK, 'm', { provider: 'deepseek' })).toEqual(RATES)
  })

  it('applies a window only on its configured weekdays', () => {
    const book: PriceBook = {
      version: 2,
      providers: {
        p: {
          windows: [{ name: 'peak', from: '12:00', to: '18:00', timezone: 'UTC', days: [1, 2, 3, 4, 5] }],
          models: { m: { default: OFF_PEAK, windows: { peak: RATES } } },
        },
      },
    }
    // Monday 13:00 is peak; Monday 19:00 and Sunday 13:00 are off-peak.
    expect(findPrice(book, 'm', { provider: 'p', at: '2026-11-16T13:00:00.000Z' })).toEqual(RATES)
    expect(findPrice(book, 'm', { provider: 'p', at: '2026-11-16T19:00:00.000Z' })).toEqual(OFF_PEAK)
    expect(findPrice(book, 'm', { provider: 'p', at: '2026-11-15T13:00:00.000Z' })).toEqual(OFF_PEAK)
  })

  it('supports an overnight window', () => {
    const book: PriceBook = {
      version: 2,
      providers: {
        p: {
          windows: [{ name: 'night', from: '22:00', to: '06:00', timezone: 'UTC' }],
          models: { m: { default: RATES, windows: { night: OFF_PEAK } } },
        },
      },
    }
    expect(findPrice(book, 'm', { provider: 'p', at: '2026-11-16T23:00:00.000Z' })).toEqual(OFF_PEAK)
    expect(findPrice(book, 'm', { provider: 'p', at: '2026-11-17T04:00:00.000Z' })).toEqual(OFF_PEAK)
    expect(findPrice(book, 'm', { provider: 'p', at: '2026-11-16T12:00:00.000Z' })).toEqual(RATES)
  })

  it('keeps exact model ids ahead of the normalized fallback', () => {
    const book: PriceBook = {
      version: 2,
      providers: {
        deepseek: {
          models: {
            'deepseek-v4.1-flash': { default: { ...RATES, inputUsdPerMillion: 0.3 } },
            'deepseek-v4.1-flash:cloud[1m]': { default: { ...RATES, inputUsdPerMillion: 9 } },
          },
        },
      },
    }
    expect(findPrice(book, 'deepseek-v4.1-flash:cloud[1m]', { provider: 'deepseek' })?.inputUsdPerMillion).toBe(9)
    expect(findPrice(book, 'deepseek-v4.1-flash[1m]', { provider: 'deepseek' })?.inputUsdPerMillion).toBe(0.3)
    expect(normalizeModelId(' DeepSeek-V4.1-Flash:cloud[1m] ')).toBe('deepseek-v4.1-flash')
    // A model suffix starting with a digit is part of the model, not a provider tag.
    expect(normalizeModelId('gpt-oss:120b')).toBe('gpt-oss:120b')
    expect(normalizeModelId('gpt-oss:20b')).toBe('gpt-oss:20b')
  })

  it('prices all four token classes and falls back to the reported cost', () => {
    const priced = priceUsage(
      BOOK,
      'm',
      {
        inputTokens: 1_000_000,
        outputTokens: 500_000,
        cacheReadTokens: 2_000_000,
        cacheCreationTokens: 100_000,
      },
      99,
      { provider: 'deepseek', at: INSIDE },
    )
    expect(priced.costUsd).toBeCloseTo(0.3 + 1 + 0.2 + 0.125, 8)
    expect(priced.reportedCostUsd).toBe(99)
    expect(priced.source).toBe('priced')

    const outside = priceUsage(BOOK, 'm', {
      inputTokens: 1_000_000,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
    }, 0.5, { provider: 'deepseek', at: OUTSIDE })
    expect(outside.costUsd).toBe(1)
    expect(
      priceUsage(BOOK, 'm', { inputTokens: 1, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 }, 0.5, {
        provider: 'ollama',
      }),
    ).toEqual({ costUsd: 0.5, reportedCostUsd: 0.5, source: 'reported' })
    expect(priceUsage({ version: 2, providers: {} }, 'm', undefined, undefined)).toEqual({
      costUsd: 0,
      source: 'none',
    })
  })

  it('uses provider and start-time rates and keeps the reported per-model totals', () => {
    const run = priceRun(
      {
        issue: 'o/r#1',
        stage: 'Test',
        provider: 'deepseek',
        kind: 'stage',
        startedAt: OUTSIDE,
        pricedAt: INSIDE,
        modelUsage: {
          m: { inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 9 },
        },
      },
      BOOK,
    )
    expect(run.costUsd).toBeCloseTo(0.3, 8)
    expect(run.modelUsage?.m).toMatchObject({ costUsd: 0.3, reportedCostUsd: 9, priced: true })

    const unpriced = priceRun(
      {
        issue: 'o/r#2',
        stage: 'Test',
        provider: 'ollama',
        kind: 'stage',
        startedAt: OUTSIDE,
        modelUsage: {
          m: { inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 2 },
        },
      },
      BOOK,
    )
    expect(unpriced.costUsd).toBe(2)
    expect(unpriced.costSource).toBe('reported')
  })
})
