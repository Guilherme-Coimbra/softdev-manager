import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readAudit } from '../src/core/audit'
import { loadUserConfig } from '../src/core/config'
import { accountRecentlyFailed, failoverAccount, failoverOnProviderError, LIMIT_WAIT_MS, limitWaitMs } from '../src/core/accountFailover'

function setup(autoSwitch?: boolean) {
  const dir = mkdtempSync(join(tmpdir(), 'sdm-failover-'))
  const file = join(dir, 'config.json')
  writeFileSync(
    file,
    JSON.stringify({
      repos: [],
      profiles: {
        p: {
          ...(autoSwitch === undefined ? {} : { autoSwitch }),
          accounts: { a: { env: { ANTHROPIC_AUTH_TOKEN: 'ka' } }, b: { env: { ANTHROPIC_AUTH_TOKEN: 'kb' } }, c: { env: { ANTHROPIC_AUTH_TOKEN: 'kc' } } },
        },
      },
    }),
  )
  const previous = process.env.SOFTDEV_MANAGER_CONFIG
  process.env.SOFTDEV_MANAGER_CONFIG = file
  return {
    dir,
    profile: loadUserConfig(file).profiles.p!,
    restore: () => {
      if (previous === undefined) delete process.env.SOFTDEV_MANAGER_CONFIG
      else process.env.SOFTDEV_MANAGER_CONFIG = previous
    },
  }
}

describe('account failover', () => {
  it('moves to another account, remembers the failed one on disk and walks on when that fails too', async () => {
    const { dir, profile, restore } = setup()
    try {
      const base = { root: dir, profileName: 'p', profile, why: 'limit', now: 1_000_000 }
      expect(await failoverAccount({ ...base, used: 'a' })).toBe('b')
      expect(JSON.parse(readFileSync(join(dir, 'accounts.json'), 'utf8')).p).toBe('b')
      expect(accountRecentlyFailed('p', 'a', 1_000_000)).toBe(true)
      expect(await failoverAccount({ ...base, used: 'b', now: 1_001_000 })).toBe('c')
      // c fails with a and b still remembered: nothing is left
      expect(await failoverAccount({ ...base, used: 'c', now: 1_002_000 })).toBeUndefined()
      expect((await readAudit(dir)).map((event) => event.type)).toEqual(['account.failover', 'account.failover', 'account.failover-failed'])
      // an hour later a is usable again
      expect(await failoverAccount({ ...base, used: 'c', now: 1_000_000 + 3_700_000 })).toBe('a')
    } finally {
      restore()
    }
  })

  it('keeps the choice with the person when autoSwitch is off, unless they ask', async () => {
    const { dir, profile, restore } = setup(false)
    try {
      const base = { root: dir, profileName: 'p', profile, used: 'a', why: 'limit', now: 5_000_000 }
      expect(await failoverAccount(base)).toBeUndefined()
      expect(await failoverAccount({ ...base, force: true })).toBe('b')
    } finally {
      restore()
    }
  })

  it('reacts to a one-shot provider error only when it says limit or auth', async () => {
    const { dir, profile, restore } = setup()
    try {
      const input = { root: dir, profileName: 'p', profile, who: 'acme planner', now: 9_000_000 }
      expect(await failoverOnProviderError({ ...input, message: 'planner exited 1: some crash' })).toBeUndefined()
      expect(await failoverOnProviderError({ ...input, message: 'planner failed: API Error: Request rejected (429) · usage limit' })).toBe('b')
    } finally {
      restore()
    }
  })
})

describe('limitWaitMs', () => {
  const profile = (accounts: Record<string, string>, base = 'https://ollama.com') => ({
    env: { ANTHROPIC_BASE_URL: base },
    accounts: Object.fromEntries(Object.entries(accounts).map(([name, token]) => [name, { env: { ANTHROPIC_AUTH_TOKEN: token } }])),
  })
  // Each token answers with its own balance, so the cache never mixes cases up.
  const balances = (byToken: Record<string, unknown>) =>
    (async (_url: string, init: RequestInit) => {
      const token = new Headers(init.headers).get('authorization')?.replace('Bearer ', '') ?? ''
      return new Response(JSON.stringify(byToken[token] ?? {}), { status: byToken[token] ? 200 : 500 })
    }) as unknown as typeof fetch
  const limits = (resetsInMs: number, now: number) => ({
    included: { session: { remaining_percent: 0, resets_at: new Date(now + resetsInMs).toISOString() }, weekly: { remaining_percent: 70 } },
    purchased: { balance_usd: 0 },
  })

  it('waits for the earliest reset among exhausted accounts, plus a little slack', async () => {
    const now = 50_000_000
    const wait = await limitWaitMs(profile({ a: 'tok-w1', b: 'tok-w2' }), now, {
      fetchImpl: balances({ 'tok-w1': limits(40 * 60_000, now), 'tok-w2': limits(10 * 60_000, now) }),
    })
    expect(wait).toBe(10 * 60_000 + 30_000)
  })

  it('stays between two minutes and an hour, and defaults when it cannot tell', async () => {
    const now = 60_000_000
    expect(await limitWaitMs(profile({ a: 'tok-c1' }), now, { fetchImpl: balances({ 'tok-c1': limits(5_000, now) }) })).toBe(2 * 60_000)
    expect(await limitWaitMs(profile({ a: 'tok-c2' }), now, { fetchImpl: balances({ 'tok-c2': limits(5 * 3_600_000, now) }) })).toBe(3_600_000)
    expect(await limitWaitMs(profile({ a: 'tok-c3' }), now, { fetchImpl: balances({}) })).toBe(LIMIT_WAIT_MS)
    expect(await limitWaitMs(profile({ a: 'tok-c4' }, 'https://api.deepseek.com/anthropic'), now)).toBe(LIMIT_WAIT_MS)
    expect(await limitWaitMs(undefined, now)).toBe(LIMIT_WAIT_MS)
  })

  it('uses the monthly reset even without named accounts for a remembered outage', async () => {
    const now = Date.parse('2026-12-10T09:00:00Z')
    const reset = Date.parse('2027-01-01T00:00:00Z')
    const single = { env: { ANTHROPIC_BASE_URL: 'https://ollama.com', ANTHROPIC_AUTH_TOKEN: 'monthly' } }
    expect(await limitWaitMs(single, now, {
      throughReset: true,
      fetchImpl: balances({
        monthly: { included: { balance_usd: 0, allowance_usd: 20, period: { until: new Date(reset).toISOString() } } },
      }),
    })).toBe(reset - now + 30_000)
  })
})

