import { describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadUserConfig } from '../src/core/config'
import { accountToken, balanceScore, fetchOllamaBalance, fetchOllamaUsage, MASK, readEditableConfig, saveEditableConfig, writeSecret } from '../src/core/configEditor'

function setup(extra: Record<string, unknown> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'sdm-editor-'))
  const file = join(dir, 'config.json')
  const secrets = join(dir, 'secrets')
  writeFileSync(secrets, "export OLLAMA_KEY_MAIN='k-main'\n")
  writeFileSync(
    file,
    JSON.stringify({
      repos: [],
      profiles: {
        ollama: {
          envFile: secrets,
          env: { ANTHROPIC_BASE_URL: 'https://ollama.com', ANTHROPIC_AUTH_TOKEN: 'sk-literal' },
          accounts: {
            main: { env: { ANTHROPIC_AUTH_TOKEN: '${OLLAMA_KEY_MAIN}' } },
            second: { env: { ANTHROPIC_AUTH_TOKEN: '${OLLAMA_KEY_SECOND}' } },
          },
        },
      },
      ...extra,
    }),
  )
  return { dir, file, secrets }
}

describe('config editor', () => {
  it('masks literal credentials, lists env variable names and flags missing references', () => {
    const { file, secrets } = setup()
    const view = readEditableConfig(file)
    const profile = (view.config.profiles as Record<string, { env: Record<string, string> }>).ollama!
    expect(profile.env.ANTHROPIC_AUTH_TOKEN).toBe(MASK)
    expect(profile.env.ANTHROPIC_BASE_URL).toBe('https://ollama.com')
    expect(JSON.stringify(view)).not.toContain('sk-literal')
    expect(JSON.stringify(view)).not.toContain('k-main')
    expect(view.envFiles[secrets]).toEqual(['OLLAMA_KEY_MAIN'])
    expect(view.missing).toEqual(['OLLAMA_KEY_SECOND'])
  })

  it('keeps a masked credential, backs up the old file and writes private', () => {
    const { file } = setup()
    const view = readEditableConfig(file)
    ;(view.config as { pollSeconds?: number }).pollSeconds = 45
    saveEditableConfig(file, view.config)
    const saved = JSON.parse(readFileSync(file, 'utf8'))
    expect(saved.pollSeconds).toBe(45)
    expect(saved.profiles.ollama.env.ANTHROPIC_AUTH_TOKEN).toBe('sk-literal')
    expect(existsSync(`${file}.bak`)).toBe(true)
    expect(statSync(file).mode & 0o777).toBe(0o600)
  })

  it('rejects an invalid config and leaves the file untouched', () => {
    const { file } = setup()
    const before = readFileSync(file, 'utf8')
    expect(() => saveEditableConfig(file, { repos: [], profiles: {}, defaultProfile: 'ghost' })).toThrow(/names no profile/)
    expect(() => saveEditableConfig(file, { repos: 'x', profiles: {} })).toThrow()
    expect(readFileSync(file, 'utf8')).toBe(before)
  })

  it('writes, replaces and removes env-file keys only in a profile env file', () => {
    const { file, secrets } = setup()
    writeSecret(file, secrets, 'OLLAMA_KEY_SECOND', 'k2-value')
    writeSecret(file, secrets, 'OLLAMA_KEY_MAIN', 'new-main')
    expect(readEditableConfig(file).envFiles[secrets]!.sort()).toEqual(['OLLAMA_KEY_MAIN', 'OLLAMA_KEY_SECOND'])
    expect(statSync(secrets).mode & 0o777).toBe(0o600)
    const profile = loadUserConfig(file).profiles.ollama!
    expect(accountToken(profile, 'second').token).toBe('k2-value')
    expect(accountToken(profile, 'main').token).toBe('new-main')
    writeSecret(file, secrets, 'OLLAMA_KEY_SECOND', undefined)
    expect(readFileSync(secrets, 'utf8')).not.toContain('SECOND')
    expect(() => writeSecret(file, join(tmpdir(), 'elsewhere'), 'X', 'y')).toThrow(/not the env file/)
    expect(() => writeSecret(file, secrets, 'bad name', 'y')).toThrow(/letters/)
    expect(() => writeSecret(file, secrets, 'X', "a'b")).toThrow(/quotes/)
  })

  it('fetches Ollama usage with the bearer key, normalizes it and caches for a minute', async () => {
    const calls: { url: string; auth: string | null }[] = []
    const fetchImpl = (async (url: string, init: RequestInit) => {
      calls.push({ url, auth: new Headers(init.headers).get('authorization') })
      return new Response(
        JSON.stringify({
          totals: { request_count: 3, usage_usd: 0.5, input_tokens: 100, cached_input_tokens: 40, output_tokens: 10 },
          buckets: [{ from: '2026-11-17T00:00:00Z', request_count: 3, usage_usd: 0.5, input_tokens: 100, output_tokens: 10 }],
        }),
      )
    }) as unknown as typeof fetch
    const options = { baseUrl: 'https://example.test', fetchImpl, now: 1_000_000 }
    const usage = await fetchOllamaUsage('tok', '7d', options)
    expect(usage.totals).toMatchObject({ requests: 3, usd: 0.5, cachedInputTokens: 40 })
    expect(usage.buckets[0]).toMatchObject({ tokens: 110 })
    await fetchOllamaUsage('tok', '7d', { ...options, now: 1_030_000 })
    expect(calls).toEqual([{ url: 'https://example.test/api/usage?range=7d', auth: 'Bearer tok' }])
    const rejected = (async () => new Response('{}', { status: 401 })) as unknown as typeof fetch
    await expect(fetchOllamaUsage('bad', '24h', { baseUrl: 'https://example.test', fetchImpl: rejected })).rejects.toThrow(/401/)
  })

  it('reads both balance shapes: credit plans and legacy session/weekly limits', async () => {
    const reply = (body: unknown) => (async () => new Response(JSON.stringify(body))) as unknown as typeof fetch
    const credits = await fetchOllamaBalance('t-credits', {
      baseUrl: 'https://example.test',
      fetchImpl: reply({ included: { balance_usd: 72.5, allowance_usd: 100, period: { from: 'a', until: 'b' } }, purchased: { balance_usd: 25 } }),
    })
    expect(credits).toEqual({ included: { kind: 'credits', balanceUsd: 72.5, allowanceUsd: 100, from: 'a', until: 'b' }, purchasedUsd: 25 })
    const legacy = await fetchOllamaBalance('t-legacy', {
      baseUrl: 'https://example.test',
      fetchImpl: reply({
        included: { session: { remaining_percent: 75, resets_at: 's' }, weekly: { remaining_percent: 40, resets_at: 'w' } },
        purchased: { balance_usd: 0 },
      }),
    })
    expect(legacy.included).toEqual({
      kind: 'limits',
      session: { remainingPercent: 75, resetsAt: 's' },
      weekly: { remainingPercent: 40, resetsAt: 'w' },
    })
  })

  it('scores an account by what it has left, 0 meaning exhausted', () => {
    const limits = (session: number, weekly: number, purchasedUsd = 0) =>
      ({ included: { kind: 'limits', session: { remainingPercent: session }, weekly: { remainingPercent: weekly } }, purchasedUsd }) as const
    expect(balanceScore(limits(80, 40))).toBeCloseTo(0.4)
    expect(balanceScore(limits(0, 90))).toBe(0)
    expect(balanceScore(limits(0, 90, 5))).toBe(0.5)
    expect(balanceScore({ included: { kind: 'credits', balanceUsd: 30, allowanceUsd: 60 }, purchasedUsd: 0 })).toBe(0.5)
    expect(balanceScore({ included: { kind: 'credits', balanceUsd: 0, allowanceUsd: 0 }, purchasedUsd: 0 })).toBe(0)
  })
})

