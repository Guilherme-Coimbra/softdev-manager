import { describe, expect, it } from 'vitest'
import { billingOf, limitsKind, paygBalance, parseAgyUsage, parseRateLimit } from '../src/core/limits'

describe('subscription limits', () => {
  it("reads Claude's five-hour and weekly use from a session record", () => {
    const soon = Math.floor(Date.now() / 1000) + 3600
    const past = Math.floor(Date.now() / 1000) - 3600
    const line = `{"type":"system","rate_limit_info":{"status":"allowed_warning","unifiedWindows":{"five_hour":{"utilization":0.57,"resetsAt":${past},"status":"allowed"},"seven_day":{"utilization":0.84,"resetsAt":${soon},"status":"allowed_warning","surpassedThreshold":0.75}},"overageEnabled":true},"uuid":"x"}`
    expect(parseRateLimit(`{"a":1}\n${line}\n`)).toEqual([
      { label: 'Five-hour', usedPercent: 0, note: 'reset since it was read' },
      { label: 'Weekly', usedPercent: 84, resetsAt: new Date(soon * 1000).toISOString() },
    ])
    expect(parseRateLimit('{"type":"assistant"}')).toBeUndefined()
  })

  it("reads agy's model groups from its /usage screen", () => {
    const screen = [
      'GEMINI MODELS',
      '  Models within this group: Gemini 4 Neon, Gemini 4 Carbon',
      '  Weekly Limit Remaining',
      '    [██████████████████████████████████] 87.50%',
      '  Five Hour Limit Remaining',
      '    [██████████████████████████████████] 100.00%',
      'CLAUDE AND GPT MODELS',
      '  Weekly Limit Remaining',
      '    [███████████] 12.00%',
      '  Five Hour Limit Remaining',
      '    [██████████████████████████████████] 100.00%',
    ].join('\n')
    expect(parseAgyUsage(screen)).toEqual([
      { label: 'Gemini models · Weekly', usedPercent: 12.5 },
      { label: 'Gemini models · Five-hour', usedPercent: 0 },
      { label: 'Claude and gpt models · Weekly', usedPercent: 88 },
      { label: 'Claude and gpt models · Five-hour', usedPercent: 0 },
    ])
  })

  it('tells a subscription from pay-as-you-go by provider, unless the profile says', () => {
    expect(billingOf({ env: {} })).toBe('subscription')
    expect(billingOf({ env: {}, harness: 'agy' })).toBe('subscription')
    expect(billingOf({ env: { ANTHROPIC_BASE_URL: 'https://ollama.com' } })).toBe('subscription')
    expect(billingOf({ env: { ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic' } })).toBe('payg')
    expect(billingOf({ env: { ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic' }, billing: 'subscription' })).toBe('subscription')
    expect(limitsKind({ env: { ANTHROPIC_BASE_URL: 'https://ollama.com' } })).toBe('ollama')
  })

  it("reads what is left on a DeepSeek account with the profile's own key", async () => {
    let asked = ''
    const fetchImpl = (async (url: string, init: { headers: Record<string, string> }) => {
      asked = `${url} ${init.headers.authorization}`
      return { status: 200, json: async () => ({ is_available: true, balance_infos: [{ currency: 'USD', total_balance: '7.25' }] }) }
    }) as unknown as typeof fetch
    const result = await paygBalance({ env: { ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic', ANTHROPIC_AUTH_TOKEN: 'sk-test' } }, fetchImpl)
    expect(result.balance).toEqual({ amount: 7.25, currency: 'USD' })
    expect(asked).toBe('https://api.deepseek.com/user/balance Bearer sk-test')
    expect((await paygBalance({ env: { ANTHROPIC_BASE_URL: 'https://example.com' } }, fetchImpl)).balance).toBeUndefined()
  })
})
