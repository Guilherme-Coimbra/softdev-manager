import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  classifyApiError,
  clearSessionUsageCache,
  encodeProjectDir,
  parseResetTime,
  sessionApiError,
  sessionTurnState,
  sessionCost,
  transcriptPath,
} from '../src/core/sessionUsage'

const roots: string[] = []

afterEach(() => {
  clearSessionUsageCache()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('Claude limit reset times', () => {
  it.each([
    ['11:10am (Europe/London)', '2026-12-10T11:05:44Z', '2026-12-10T11:10:00Z'],
    ['12am (America/Denver)', '2026-07-10T05:55:00Z', '2026-07-10T06:00:00Z'],
    ['Jan 3 at 8am (Europe/Paris)', '2026-12-30T10:00:00Z', '2027-01-03T07:00:00Z'],
    ['Apr 3, 8am (Europe/Paris)', '2026-04-01T10:00:00Z', '2026-04-03T06:00:00Z'],
    ['1:15am (America/New_York)', '2026-11-01T05:45:00Z', '2026-11-01T06:15:00Z'],
    ['11:10am (Invalid/Zone)', '2026-12-10T11:05:44Z', undefined],
    ['sometime later', '2026-12-10T11:05:44Z', undefined],
  ])('reads the reset %s relative to the transcript timestamp', async (reset, timestamp, expected) => {
    const w = world()
    writeFileSync(w.file, `${JSON.stringify({
      type: 'assistant',
      isApiErrorMessage: true,
      error: 'rate_limit',
      timestamp,
      message: { content: [{ type: 'text', text: `You've hit your limit · resets ${reset}` }] },
    })}\n`)
    const error = await sessionApiError(w, w.env)
    expect(error?.kind).toBe('limit')
    expect(error?.resetsAt).toBe(expected === undefined ? undefined : Date.parse(expected))
  })
})

describe('relative reset times (Gemini/agy)', () => {
  const at = Date.parse('2026-12-11T00:29:40Z')
  it.each([
    ['Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 66h7m54s.', (66 * 3600 + 7 * 60 + 54) * 1000],
    ['Resets in 57h39m6s', (57 * 3600 + 39 * 60 + 6) * 1000],
    ['quota reached, resets in 45m', 45 * 60_000],
    ['resets in 2d 3h', (2 * 24 + 3) * 3_600_000],
    ['resets in 30s', 30_000],
  ])('reads %s as a reset after the error', (text, ms) => {
    expect(parseResetTime(text, at)).toBe(at + ms)
    expect(classifyApiError(text)).toBe('limit')
  })

  it('a session error carries the relative reset', async () => {
    const w = world()
    writeFileSync(w.file, `${JSON.stringify({
      type: 'assistant',
      isApiErrorMessage: true,
      timestamp: '2026-12-11T00:29:40Z',
      message: { content: 'Individual quota reached. Resets in 66h7m54s.' },
    })}\n`)
    const error = await sessionApiError(w, w.env)
    expect(error).toMatchObject({ kind: 'limit', resetsAt: at + (66 * 3600 + 7 * 60 + 54) * 1000 })
  })
})

function world(sessionId = '11111111-1111-4111-8111-111111111111', cwd = '/home/me/dev/project') {
  const root = mkdtempSync(join(tmpdir(), 'sdm-session-'))
  roots.push(root)
  const dir = join(root, 'projects', encodeProjectDir(cwd))
  mkdirSync(dir, { recursive: true })
  const env = { ...process.env, CLAUDE_CONFIG_DIR: root }
  return { root, dir, cwd, sessionId, env, file: join(dir, `${sessionId}.jsonl`) }
}

const costState = JSON.stringify({
  type: 'cost-state',
  sessionId: '11111111-1111-4111-8111-111111111111',
  totalCostUSD: 12.5,
  modelUsage: {
    'deepseek-v4.1-flash:cloud[1m]': {
      inputTokens: 1000,
      outputTokens: 200,
      cacheReadInputTokens: 3000,
      cacheCreationInputTokens: 400,
      costUSD: 12.5,
    },
  },
  hasUnknownModelCost: true,
})

describe('Claude transcript usage', () => {
  it('reads the last cumulative cost-state line and caches it', async () => {
    const w = world()
    writeFileSync(w.file, `${JSON.stringify({ type: 'assistant' })}\n${costState}\n`)
    const first = await sessionCost(w, w.env)
    expect(first).toMatchObject({
      reportedCostUsd: 12.5,
      hasUnknownModelCost: true,
      modelUsage: {
        'deepseek-v4.1-flash:cloud[1m]': {
          inputTokens: 1000,
          outputTokens: 200,
          cacheReadTokens: 3000,
          cacheCreationTokens: 400,
          costUsd: 12.5,
        },
      },
    })

    // A larger file invalidates the mtime/size cache.
    appendFileSync(w.file, `${JSON.stringify({ type: 'assistant' })}\n`)
    const second = await sessionCost(w, w.env)
    expect(second?.path).toBe(first?.path)
  })

  it('returns undefined while a live session has no cost-state and after a torn line', async () => {
    const w = world()
    writeFileSync(w.file, `${JSON.stringify({ type: 'assistant' })}\n`)
    expect(await sessionCost(w, w.env)).toBeUndefined()
    appendFileSync(w.file, '{"type":"cost-state","totalCostUSD":')
    expect(await sessionCost(w, w.env)).toBeUndefined()
  })

  it('finds a session whose project directory was encoded differently', async () => {
    const w = world()
    const other = join(w.root, 'projects', '-different-name')
    mkdirSync(other, { recursive: true })
    writeFileSync(join(other, `${w.sessionId}.jsonl`), `${costState}\n`)
    expect(await transcriptPath(w.cwd, w.sessionId, w.env)).toBe(join(other, `${w.sessionId}.jsonl`))
    expect(await sessionCost(w, w.env)).toMatchObject({ reportedCostUsd: 12.5 })
  })

  it('keeps a total when modelUsage is empty', async () => {
    const w = world()
    writeFileSync(w.file, `${JSON.stringify({ type: 'cost-state', totalCostUSD: 3.25, modelUsage: {} })}\n`)
    expect(await sessionCost(w, w.env)).toEqual({
      path: w.file,
      reportedCostUsd: 3.25,
      hasUnknownModelCost: false,
    })
  })
})

describe('classifyApiError', () => {
  it.each([
    ["API Error: Can't reach the API server — check your internet or DNS (EAI_AGAIN)", 'server_error'],
    ['API Error: Connection error.', undefined],
    ['API Error: getaddrinfo ENOTFOUND api.anthropic.com', undefined],
  ])('takes an unreachable API for a network error: %s', (text, code) => {
    expect(classifyApiError(text, code)).toBe('network')
  })

  it.each(['rate_limit', 'rate_limit_error', 'billing_error'])('recognizes the provider error code %s', (code) => {
    expect(classifyApiError('Request rejected', code)).toBe('limit')
  })

  it.each([
    "You've hit your 5-hour limit",
    "You've hit your session limit",
    'You reached the weekly limit',
    'Resets 11:10am (Europe/London)',
    'Resets Jan 3 at 8am (Europe/Paris)',
  ])('recognizes Claude limit wording: %s', (message) => {
    expect(classifyApiError(message)).toBe('limit')
  })

  it('tells a usage limit from rejected credentials from anything else', () => {
    expect(classifyApiError('API Error: Request rejected (429) · you have reached your session usage limit')).toBe('limit')
    expect(classifyApiError("You've hit your rate limit")).toBe('limit')
    expect(classifyApiError('Please run /login · API Error: 401 Unauthorized')).toBe('auth')
    expect(classifyApiError('whatever', 'authentication_failed')).toBe('auth')
    expect(classifyApiError('API Error: 500 overloaded')).toBe('other')
  })

  it.each([
    'API Error: 403 Forbidden',
    'Your subscription has ended. Please renew to continue.',
    'Subscription expired · API Error',
    'You do not have an active subscription',
  ])('a provider that rejects the login is auth: %s', (message) => {
    expect(classifyApiError(message)).toBe('auth')
  })

  it.each([
    'Failed to authenticate. API Error: 401 OAuth access token has expired. Re-authenticate to continue.',
    'API Error: 401 token expired',
    'OAuth token has expired',
  ])('an expired access token is not an ended subscription: %s', (message) => {
    expect(classifyApiError(message)).toBe('expired')
    expect(classifyApiError(message, 'authentication_failed')).toBe('expired')
  })
})

describe('sessionTurnState', () => {
  const state = async (rows: object[]) => {
    const dir = mkdtempSync(join(tmpdir(), 'sdm-turn-'))
    const cwd = join(dir, 'work')
    const projects = join(dir, 'claude', 'projects', encodeProjectDir(cwd))
    mkdirSync(projects, { recursive: true })
    writeFileSync(join(projects, 's1.jsonl'), rows.map((row) => JSON.stringify(row)).join('\n') + '\n')
    return sessionTurnState({ cwd, sessionId: 's1' }, { CLAUDE_CONFIG_DIR: join(dir, 'claude') })
  }
  const text = { type: 'assistant', message: { content: [{ type: 'text', text: 'ok' }] } }

  it('tells a finished turn from one that was cut off or refused', async () => {
    expect(await state([{ type: 'user', message: { content: 'hi' } }, text])).toBe('idle')
    expect(await state([text, { type: 'user', message: { content: 'next' } }])).toBe('unfinished')
    expect(await state([{ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash' }] } }])).toBe('unfinished')
    expect(await state([text, { type: 'assistant', isApiErrorMessage: true, message: { content: [{ type: 'text', text: 'API Error: 401' }] } }])).toBe('error')
    expect(await state([{ type: 'mode' }, { type: 'cost-state' }])).toBeUndefined()
  })

  it('counts a turn someone interrupted (Escape) as over, so it is closed and never resumed by itself', async () => {
    const call = { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash' }] } }
    const rejected = { type: 'user', message: { content: [{ type: 'tool_result', content: 'The user doesn\'t want to proceed with this tool use.' }] } }
    expect(await state([call, rejected, { type: 'user', message: { content: [{ type: 'text', text: '[Request interrupted by user for tool use]' }] } }])).toBe('idle')
    expect(await state([call, { type: 'user', message: { content: '[Request interrupted by user]' } }])).toBe('idle')
  })
})


describe('turnOf (console session state)', () => {
  it('shows a worker session whose turn is over as idle, with the time it will be closed', async () => {
    const { turnOf } = await import('../src/core/console')
    const dir = mkdtempSync(join(tmpdir(), 'sdm-turnof-'))
    const cwd = join(dir, 'work')
    const projects = join(dir, 'claude', 'projects', encodeProjectDir(cwd))
    mkdirSync(projects, { recursive: true })
    const file = join(projects, 's2.jsonl')
    const saved = process.env.CLAUDE_CONFIG_DIR
    process.env.CLAUDE_CONFIG_DIR = join(dir, 'claude')
    try {
      writeFileSync(file, JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash' }] } }) + '\n')
      const run = { cwd, sessionId: 's2', launch: { worker: 'acme-manager' } } as never
      expect(await turnOf(run)).toEqual({ turn: 'working' })
      writeFileSync(file, JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'done' }] } }) + '\n')
      clearSessionUsageCache()
      const idle = await turnOf(run)
      expect(idle.turn).toBe('idle')
      expect(Date.parse(idle.closesAt ?? '') - Date.now()).toBeGreaterThan(9 * 60_000)
    } finally {
      if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR
      else process.env.CLAUDE_CONFIG_DIR = saved
    }
  })
})
