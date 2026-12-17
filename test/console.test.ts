import { afterEach, describe, expect, it } from 'vitest'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { Script } from 'node:vm'
import { appendAudit, readAudit } from '../src/core/audit'
import { readFactory, saveProject, saveTeam, saveTeamSettings } from '../src/core/factory'
import { writeSlackBotToken, writeSlackSettings, writeSlackToken } from '../src/core/slackConfig'
import { writeBudget } from '../src/core/budget'
import { appendNotification, markNotificationsRead, readNotifications } from '../src/core/notifications'
import { consolePage, handleConsoleRequest } from '../src/core/console'
import { Journal } from '../src/core/journal'
import { writeOwnerView } from '../src/core/ownerView'
import { writeOwner } from '../src/core/requests'
import { encodeProjectDir } from '../src/core/sessionUsage'
import { readWorkerState, writePlannerDecision, writeSelection, writeWorkerState } from '../src/core/worker'
import { FAKE_TMUX, makeWorld, type World } from './helpers'

let world: World | undefined

afterEach(() => {
  world?.cleanup()
  world = undefined
})

describe('local factory console', () => {
  it('C1 serves an authenticated worker/event audit state and the page', async () => {
    world = makeWorld()
    await writeWorkerState(world.journalRoot, {
      name: 'acme',
      project: 'Acme',
      status: 'running',
      pid: process.pid,
      active: [{ owner: 'o', repo: 'r', number: 42 }],
      parked: [],
      blocked: {},
      updatedAt: new Date().toISOString(),
    })
    await appendAudit(world.journalRoot, {
      actor: 'planner',
      type: 'planner.selected',
      worker: 'acme',
      issue: 'o/r#42',
      message: 'highest priority',
      data: { reason: 'highest priority', dependencies: [] },
    })
    await new Journal(world.journalRoot).writeIssue('o', 'r', 42, {
      tracked: false,
      paused: false,
      title: 'Archived issue',
      overrides: {},
      state: 'CLOSED',
      labels: ['ready-for-human-review'],
    })
    const deps = { root: world.journalRoot, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js') }

    const refused = await handleConsoleRequest({ method: 'GET', url: '/api/state' }, deps)
    expect(refused.status).toBe(401)

    const state = await handleConsoleRequest(
      { method: 'GET', url: '/api/state', authorization: 'Bearer secret' },
      deps,
    )
    expect(state.status).toBe(200)
    const body = JSON.parse(state.body as string) as {
      workers: { name: string; active?: { number: number }[] }[]
      issues: { issue: string; state?: string; labels: string[]; worker?: string }[]
      events: { type: string; issue?: string }[]
    }
    expect(body.workers).toEqual([
      expect.objectContaining({ name: 'acme', active: [expect.objectContaining({ number: 42 })] }),
    ])
    expect(body.issues).toEqual([
      expect.objectContaining({
        issue: 'o/r#42',
        state: 'CLOSED',
        labels: ['ready-for-human-review'],
        worker: 'acme',
      }),
    ])
    expect(body.events).toEqual([expect.objectContaining({ type: 'planner.selected', issue: 'o/r#42' })])

    const page = await handleConsoleRequest({ method: 'GET', url: '/' }, deps)
    expect(page.status).toBe(200)
    expect(page.body).toContain('SoftDevry')
    expect(page.body).toContain('Archive')
    expect(page.body).toContain('data-issue-action')
    expect(page.body).toContain('data-settings')
    expect(page.body).toContain('Settings apply to stages that have not started')
    expect(page.body).toContain('async function api(path, options = {})')
    expect(page.body).toContain('id="projects"')
    expect(page.body).toContain('Project manager')
    expect(page.body).toContain('id="terminal"')
    expect(page.body).toContain('id="newIssue"')
    expect(page.body).toContain('id="showGlobal"')
    expect(page.body).toContain('Worker ID')
    expect(page.body).not.toContain('id="projectSettings"')
    expect(consolePage()).toBe(page.body)
  })

  it('C21 exposes recorded usage and edits the usage budget', async () => {
    world = makeWorld()
    const journal = new Journal(world.journalRoot)
    await journal.writeIssue('o', 'r', 42, {
      tracked: true,
      paused: false,
      title: 'Usage test',
      overrides: {},
      state: 'OPEN',
      labels: ['agent:ready-to-test'],
    })
    const ref = { owner: 'o', repo: 'r', number: 42 }
    const startedAt = `${new Date().toISOString().slice(0, 10)}T10:00:00.000Z`
    const meta = await journal.createRun(ref, {
      kind: 'headless',
      stage: 'Test',
      label: 'agent:ready-to-test',
      sessionId: 'usage-session',
      profile: 'claude',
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
        costUsd: 0.25,
        usage: { inputTokens: 1000, outputTokens: 200, cacheReadTokens: 300, cacheCreationTokens: 50 },
        modelUsage: {
          'model-a': {
            inputTokens: 1000,
            outputTokens: 200,
            cacheReadTokens: 300,
            cacheCreationTokens: 50,
            costUsd: 0.25,
          },
        },
      },
    })
    await writeBudget(world.journalRoot, { dailyUsd: 0.2 })
    const deps = { root: world.journalRoot, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js') }

    const state = await handleConsoleRequest(
      { method: 'GET', url: '/api/state', authorization: 'Bearer secret' },
      deps,
    )
    expect(state.status).toBe(200)
    const body = JSON.parse(state.body as string) as {
      usage: {
        today: { runs: number; totalTokens: number; costUsd: number }
        byModel: { model: string; totalTokens: number }[]
        budget: { exceeded: boolean; limit?: string; settings: { dailyUsd?: number } }
      }
    }
    expect(body.usage.today).toMatchObject({ runs: 1, totalTokens: 1550, costUsd: 0.25 })
    expect(body.usage.byModel[0]).toMatchObject({ model: 'model-a', totalTokens: 1550 })
    expect(body.usage.budget).toMatchObject({ exceeded: true, limit: 'dailyUsd', settings: { dailyUsd: 0.2 } })

    const get = await handleConsoleRequest(
      { method: 'GET', url: '/api/budget', authorization: 'Bearer secret' },
      deps,
    )
    expect(JSON.parse(get.body as string).settings).toEqual({ version: 1, dailyUsd: 0.2 })

    const saved = await handleConsoleRequest(
      {
        method: 'POST',
        url: '/api/budget',
        authorization: 'Bearer secret',
        body: JSON.stringify({ dailyUsd: null, dailyTokens: 500000 }),
      },
      deps,
    )
    expect(saved.status).toBe(200)
    expect(JSON.parse(saved.body as string).settings).toEqual({ version: 1, dailyTokens: 500000 })

    const invalid = await handleConsoleRequest(
      {
        method: 'POST',
        url: '/api/budget',
        authorization: 'Bearer secret',
        body: JSON.stringify({ monthlyUsd: -1 }),
      },
      deps,
    )
    expect(invalid.status).toBe(400)
  })

  it('lists and switches profile accounts without exposing credentials', async () => {
    world = makeWorld()
    const dir = join(world.journalRoot, 'accounts-config')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, 'config.json')
    writeFileSync(
      file,
      JSON.stringify({
        repos: [],
        profiles: {
          ollama: {
            accounts: {
              main: { env: { ANTHROPIC_AUTH_TOKEN: '${OLLAMA_KEY_MAIN}' } },
              second: { env: { ANTHROPIC_AUTH_TOKEN: 'sk-secret-second' } },
            },
          },
        },
      }),
    )
    const previous = process.env.SOFTDEV_MANAGER_CONFIG
    process.env.SOFTDEV_MANAGER_CONFIG = file
    try {
      const deps = { root: world.journalRoot, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js') }
      const call = (method: string, body?: unknown) =>
        handleConsoleRequest({ method, url: '/api/accounts', authorization: 'Bearer secret', body: body ? JSON.stringify(body) : undefined }, deps)
      const first = await call('GET')
      expect(JSON.parse(first.body as string).accounts.ollama).toEqual({ names: ['main', 'second'], active: 'main' })
      const switched = await call('POST', { profile: 'ollama', account: 'second' })
      expect(switched.status).toBe(200)
      expect(switched.body).not.toContain('sk-secret')
      expect(JSON.parse(switched.body as string).accounts.ollama.active).toBe('second')
      expect((await call('POST', { profile: 'ollama', account: 'ghost' })).status).toBe(400)
      expect((await readAudit(world.journalRoot)).some((event) => event.type === 'account.switched')).toBe(true)
    } finally {
      if (previous === undefined) delete process.env.SOFTDEV_MANAGER_CONFIG
      else process.env.SOFTDEV_MANAGER_CONFIG = previous
    }
  })

  it('edits the user config and env-file keys through the API without returning credentials', async () => {
    world = makeWorld()
    const dir = join(world.journalRoot, 'editor-config')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, 'config.json')
    const secrets = join(dir, 'secrets')
    writeFileSync(file, JSON.stringify({ repos: [], profiles: { p: { envFile: secrets, env: { ANTHROPIC_AUTH_TOKEN: 'sk-literal' } } } }))
    const previous = process.env.SOFTDEV_MANAGER_CONFIG
    process.env.SOFTDEV_MANAGER_CONFIG = file
    try {
      const deps = { root: world.journalRoot, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js') }
      const call = (method: string, url: string, body?: unknown) =>
        handleConsoleRequest({ method, url, authorization: 'Bearer secret', body: body ? JSON.stringify(body) : undefined }, deps)
      const got = await call('GET', '/api/config')
      expect(got.body).not.toContain('sk-literal')
      const config = JSON.parse(got.body as string).config
      config.pollSeconds = 12
      const saved = await call('POST', '/api/config', { config })
      expect(saved.status).toBe(200)
      expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ pollSeconds: 12, profiles: { p: { env: { ANTHROPIC_AUTH_TOKEN: 'sk-literal' } } } })
      expect((await call('POST', '/api/config', { config: { repos: 1, profiles: {} } })).status).toBe(400)
      const secret = await call('POST', '/api/secrets', { envFile: secrets, name: 'MY_KEY', value: 'abc123' })
      expect(secret.status).toBe(200)
      expect(secret.body).not.toContain('abc123')
      expect(readFileSync(secrets, 'utf8')).toContain("MY_KEY='abc123'")
      expect((await call('POST', '/api/secrets', { envFile: join(dir, 'other'), name: 'X', value: 'y' })).status).toBe(400)
      const types = (await readAudit(world.journalRoot)).map((event) => event.type)
      expect(types).toEqual(expect.arrayContaining(['config.updated', 'secret.set']))
    } finally {
      if (previous === undefined) delete process.env.SOFTDEV_MANAGER_CONFIG
      else process.env.SOFTDEV_MANAGER_CONFIG = previous
    }
  })

  it('flags a live session stuck on an API error and validates the recover request', async () => {
    world = makeWorld()
    const sessionId = 'stuck-pm-session'
    const transcript = join(process.env.CLAUDE_CONFIG_DIR as string, 'projects', encodeProjectDir(world.repoPath), `${sessionId}.jsonl`)
    mkdirSync(dirname(transcript), { recursive: true })
    writeFileSync(
      transcript,
      `${JSON.stringify({
        type: 'assistant',
        isApiErrorMessage: true,
        error: 'authentication_failed',
        timestamp: new Date().toISOString(),
        message: { content: [{ type: 'text', text: 'Please run /login · API Error: 401 Unauthorized' }] },
      })}\n`,
    )
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)', sessionId], { stdio: 'ignore' })
    try {
      await new Promise((resolve) => setTimeout(resolve, 300))
      const journal = new Journal(world.journalRoot)
      await journal.createGenericRun({
        kind: 'generic',
        sessionId,
        pid: child.pid,
        cwd: world.repoPath,
        name: 'PM · o/r#42',
        startedAt: new Date(Date.now() - 60_000).toISOString(),
      })
      const deps = { root: world.journalRoot, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js') }
      const state = JSON.parse((await handleConsoleRequest({ method: 'GET', url: '/api/state', authorization: 'Bearer secret' }, deps)).body as string)
      const run = state.runs.find((candidate: { issue: string }) => candidate.issue === 'PM · o/r#42')
      expect(run).toMatchObject({ live: true, apiError: { kind: 'auth' } })
      expect(run.apiError.text).toContain('401')
      const bad = await handleConsoleRequest({ method: 'POST', url: '/api/session/recover', authorization: 'Bearer secret', body: '{}' }, deps)
      expect(bad.status).toBe(400)

      writeFileSync(transcript, `${JSON.stringify({
        type: 'assistant',
        isApiErrorMessage: true,
        error: 'rate_limit',
        timestamp: new Date().toISOString(),
        message: { content: [{ type: 'text', text: "You've hit your 5-hour limit · resets 11:10am (Europe/London)" }] },
      })}\n`)
      const limitedState = JSON.parse((await handleConsoleRequest({ method: 'GET', url: '/api/state', authorization: 'Bearer secret' }, deps)).body as string)
      const limitedRun = limitedState.runs.find((candidate: { issue: string }) => candidate.issue === 'PM · o/r#42')
      expect(limitedRun).toMatchObject({ live: true, apiError: { kind: 'limit' } })
      const page = consolePage()
      const liveLabel = page.slice(page.indexOf('function liveLabel('), page.indexOf('function liveDot('))
      expect(new Script(liveLabel + '\nliveLabel(run)').runInNewContext({ run: limitedRun })).toBe('waiting on a limit')
    } finally {
      child.kill('SIGKILL')
    }
  })

  it('C22 serves the notification inbox and settings', async () => {
    world = makeWorld()
    const first = await appendNotification(world.journalRoot, {
      kind: 'human-review',
      issue: 'o/r#42',
      title: 'Add a settings page',
      message: 'human-review: Final review',
    })
    const deps = { root: world.journalRoot, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js') }
    const auth = { authorization: 'Bearer secret' }

    const state = await handleConsoleRequest({ method: 'GET', url: '/api/state', ...auth }, deps)
    const body = JSON.parse(state.body as string) as {
      notifications: { unread: number; items: { id: string; kind: string; read: boolean }[] }
    }
    expect(body.notifications.unread).toBe(1)
    expect(body.notifications.items[0]).toMatchObject({ id: first.id, kind: 'human-review', read: false })

    const page = await handleConsoleRequest({ method: 'GET', url: '/', ...auth }, deps)
    expect(page.body).toContain('data-view="notifications"')
    expect(page.body).toContain('id="notifBadge"')
    expect(page.body).toContain('id="notificationsView"')

    const read = await handleConsoleRequest(
      {
        method: 'POST',
        url: '/api/notifications/read',
        ...auth,
        body: JSON.stringify({ all: true }),
      },
      deps,
    )
    expect(read.status).toBe(200)
    expect(JSON.parse(read.body as string)).toMatchObject({ unread: 0 })

    const unread = await handleConsoleRequest(
      {
        method: 'POST',
        url: '/api/notifications/unread',
        ...auth,
        body: JSON.stringify({ all: true }),
      },
      deps,
    )
    expect(unread.status).toBe(200)
    expect(JSON.parse(unread.body as string)).toMatchObject({ unread: 1 })

    const settings = await handleConsoleRequest(
      { method: 'POST', url: '/api/notifications/settings', ...auth, body: JSON.stringify({
        enabled: false,
        slackWebhook: 'https://hooks.slack.com/services/test',
        onBudget: false,
      }) },
      deps,
    )
    expect(settings.status).toBe(200)
    expect(JSON.parse(settings.body as string).settings).toMatchObject({
      enabled: false,
      slackWebhook: 'https://hooks.slack.com/services/test',
      onBudget: false,
      onHumanReview: true,
    })

    const invalid = await handleConsoleRequest(
      { method: 'POST', url: '/api/notifications/settings', ...auth, body: JSON.stringify({ slackWebhook: 'nope' }) },
      deps,
    )
    expect(invalid.status).toBe(400)

    const test = await handleConsoleRequest(
      { method: 'POST', url: '/api/notifications/test', ...auth },
      deps,
    )
    expect(test.status).toBe(200)
    expect(JSON.parse(test.body as string)).toMatchObject({ ok: true, sent: false, item: { kind: 'test' } })
  })

  it('C23 serves a worker lifetime view with state and audit trail', async () => {
    world = makeWorld()
    await writeWorkerState(world.journalRoot, {
      name: 'acme',
      displayName: 'Acme developer',
      project: 'Acme',
      status: 'running',
      pid: process.pid,
      active: [{ owner: 'o', repo: 'r', number: 42 }],
      parked: [],
      blocked: {},
      lastAssignment: 'o/r#42',
      updatedAt: new Date().toISOString(),
    })
    await appendAudit(world.journalRoot, {
      actor: 'planner',
      type: 'planner.selected',
      worker: 'acme',
      issue: 'o/r#42',
      message: 'highest priority',
    })
    await appendAudit(world.journalRoot, {
      actor: 'worker',
      type: 'assignment.started',
      worker: 'acme',
      issue: 'o/r#42',
      message: 'started',
    })
    const deps = { root: world.journalRoot, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js') }
    const response = await handleConsoleRequest(
      { method: 'GET', url: '/api/worker?name=acme', authorization: 'Bearer secret' },
      deps,
    )
    expect(response.status).toBe(200)
    const body = JSON.parse(response.body as string) as {
      worker: { displayName: string; active: { number: number }[]; lastAssignment: string }
      events: { type: string; issue?: string }[]
      config: unknown
    }
    expect(body.worker).toMatchObject({ displayName: 'Acme developer', lastAssignment: 'o/r#42' })
    expect(body.worker.active[0]).toMatchObject({ number: 42 })
    expect(body.events.map((event) => event.type)).toEqual(['planner.selected', 'assignment.started'])

    const missing = await handleConsoleRequest(
      { method: 'GET', url: '/api/worker?name=missing', authorization: 'Bearer secret' },
      deps,
    )
    expect(missing.status).toBe(404)
  })

  it('C23b keeps selections in the worker trail during an alert storm', async () => {
    world = makeWorld()
    await writeWorkerState(world.journalRoot, {
      name: 'acme',
      project: 'Acme',
      status: 'running',
      pid: process.pid,
      active: [],
      parked: [],
      blocked: {},
      updatedAt: new Date().toISOString(),
    })
    await appendAudit(world.journalRoot, {
      actor: 'planner',
      type: 'planner.selected',
      worker: 'acme',
      issue: 'o/r#42',
      message: 'highest priority',
    })
    for (let index = 0; index < 200; index += 1) {
      await appendAudit(world.journalRoot, {
        actor: 'worker',
        type: 'worker.warning',
        worker: 'acme',
        message: `gh issue view: error connecting (${index})`,
      })
    }
    await appendAudit(world.journalRoot, {
      actor: 'worker',
      type: 'assignment.started',
      worker: 'acme',
      issue: 'o/r#42',
      message: 'started',
    })
    await appendAudit(world.journalRoot, {
      actor: 'planner',
      type: 'planner.failed',
      worker: 'acme',
      message: 'planner timed out after 180000 ms',
    })
    const deps = { root: world.journalRoot, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js') }
    const response = await handleConsoleRequest(
      { method: 'GET', url: '/api/worker?name=acme', authorization: 'Bearer secret' },
      deps,
    )
    expect(response.status).toBe(200)
    const body = JSON.parse(response.body as string) as {
      events: { type: string }[]
      counts: { selections: number; completed: number; alerts: number; total: number }
    }
    expect(body.counts).toMatchObject({ selections: 1, alerts: 201, total: 203 })
    expect(body.events.length).toBeLessThanOrEqual(400)
    expect(body.events.some((event) => event.type === 'planner.selected')).toBe(true)
    expect(body.events.some((event) => event.type === 'assignment.started')).toBe(true)
    expect(body.events.some((event) => event.type === 'planner.failed')).toBe(true)
  })

  it('C24 opens external links through the injected browser opener', async () => {
    world = makeWorld()
    const opened: string[] = []
    const deps = {
      root: world.journalRoot,
      token: 'secret',
      entry: join(process.cwd(), 'dist', 'cli.js'),
      openUrl: (url: string) => {
        opened.push(url)
      },
    }
    const auth = { authorization: 'Bearer secret' }
    const ok = await handleConsoleRequest(
      {
        method: 'POST',
        url: '/api/open-url',
        ...auth,
        body: JSON.stringify({ url: 'https://github.com/acme-org/widgets/issues/36' }),
      },
      deps,
    )
    expect(ok.status).toBe(200)
    expect(opened).toEqual(['https://github.com/acme-org/widgets/issues/36'])

    for (const bad of ['file:///etc/passwd', 'not a url']) {
      const refused = await handleConsoleRequest(
        { method: 'POST', url: '/api/open-url', ...auth, body: JSON.stringify({ url: bad }) },
        deps,
      )
      expect(refused.status).toBe(400)
    }
    expect(opened).toHaveLength(1)
  })

  it('C25 deletes one notification or every read notification', async () => {
    world = makeWorld()
    const first = await appendNotification(world.journalRoot, {
      kind: 'human-review',
      issue: 'o/r#42',
      message: 'first',
    })
    const second = await appendNotification(world.journalRoot, {
      kind: 'blocked',
      issue: 'o/r#42',
      message: 'second',
    })
    await markNotificationsRead(world.journalRoot, [first.id])
    const deps = { root: world.journalRoot, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js') }
    const auth = { authorization: 'Bearer secret' }

    const one = await handleConsoleRequest(
      { method: 'POST', url: '/api/notifications/delete', ...auth, body: JSON.stringify({ ids: [first.id] }) },
      deps,
    )
    expect(one.status).toBe(200)
    expect(JSON.parse(one.body as string)).toMatchObject({ deleted: 1, unread: 1 })
    expect((await readNotifications(world.journalRoot)).items.map((item) => item.id)).toEqual([second.id])

    await markNotificationsRead(world.journalRoot)
    const read = await handleConsoleRequest(
      { method: 'POST', url: '/api/notifications/delete', ...auth, body: JSON.stringify({ read: true }) },
      deps,
    )
    expect(read.status).toBe(200)
    expect(JSON.parse(read.body as string)).toMatchObject({ deleted: 1, items: [], unread: 0 })

    const invalid = await handleConsoleRequest(
      { method: 'POST', url: '/api/notifications/delete', ...auth, body: '{}' },
      deps,
    )
    expect(invalid.status).toBe(400)
  })

  it('C26 marks a PM/advisor session completed without deleting it', async () => {
    world = makeWorld()
    const journal = new Journal(world.journalRoot)
    const startedAt = new Date().toISOString()
    const run = await journal.createGenericRun({
      kind: 'generic',
      sessionId: 'pm-complete',
      cwd: world.repoPath,
      name: 'PM · Acme · test',
      project: 'acme',
      startedAt,
      endedAt: startedAt,
    })
    const deps = { root: world.journalRoot, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js') }
    const auth = { authorization: 'Bearer secret' }
    const response = await handleConsoleRequest(
      { method: 'POST', url: '/api/pm/complete', ...auth, body: JSON.stringify({ runIds: [run.runId] }) },
      deps,
    )
    expect(response.status).toBe(200)
    const stored = await journal.readGenericRun(run.runId)
    expect(stored.outcome).toBe('completed')
    expect(stored.endedAt).toBeDefined()
    expect(stored.stoppedByUser).toBe(true)

    const invalid = await handleConsoleRequest(
      { method: 'POST', url: '/api/pm/complete', ...auth, body: JSON.stringify({ runIds: [] }) },
      deps,
    )
    expect(invalid.status).toBe(400)
  })

  it('C27 serves linked PR readiness and Follow-ups', async () => {
    world = makeWorld({
      issues: { '42': { linkedPrs: [7] } },
      pullRequests: {
        '7': {
          number: 7,
          title: 'A change',
          url: 'https://github.com/o/r/pull/7',
          state: 'OPEN',
          isDraft: false,
          mergeable: 'MERGEABLE',
          mergeStateStatus: 'CLEAN',
          reviewDecision: 'APPROVED',
          baseRefName: 'dev',
          headRefName: '42-a-change',
          updatedAt: '2026-11-16T10:00:00.000Z',
          body: 'Closes #42\n\n## Follow-ups\n- [ ] Route this\n- [x] Done',
          statusCheckRollup: [
            { __typename: 'CheckRun', name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' },
          ],
        },
      },
    })
    const deps = { root: world.journalRoot, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js'), ghPath: world.ghPath }
    const auth = { authorization: 'Bearer secret' }

    const refused = await handleConsoleRequest({ method: 'GET', url: '/api/pulls?repo=o/r' }, deps)
    expect(refused.status).toBe(401)

    const response = await handleConsoleRequest({ method: 'GET', url: '/api/pulls?repo=o/r', ...auth }, deps)
    expect(response.status).toBe(200)
    const body = JSON.parse(response.body as string) as {
      repos: { repo: string; count: number }[]
      issues: Record<string, {
        primary: { number: number; readiness: { state: string }; checks: { total: number; passing: number }; followUps: { unticked: number; ticked: number } }
        pullRequests: unknown[]
      }>
    }
    expect(body.repos[0]).toMatchObject({ repo: 'o/r', count: 1 })
    expect(body.issues['o/r#42'].primary).toMatchObject({
      number: 7,
      readiness: { state: 'follow-ups-open' },
      checks: { total: 1, passing: 1 },
      followUps: { unticked: 1, ticked: 1 },
    })
    expect(body.issues['o/r#42'].pullRequests).toHaveLength(1)

    const listCalls = () => world?.calls().filter((argv) => argv[0] === 'pr' && argv[1] === 'list').length ?? 0
    const before = listCalls()
    await handleConsoleRequest({ method: 'GET', url: '/api/pulls?repo=o/r', ...auth }, deps)
    expect(listCalls()).toBe(before)

    const invalid = await handleConsoleRequest({ method: 'GET', url: '/api/pulls?repo=bad', ...auth }, deps)
    expect(invalid.status).toBe(400)
  })

  it('C27 caches the repo PR list and serves stale data on a gh failure', async () => {
    world = makeWorld({
      issues: { '42': { linkedPrs: [7] } },
      pullRequests: {
        '7': {
          number: 7,
          title: 'A change',
          state: 'OPEN',
          isDraft: false,
          mergeable: 'MERGEABLE',
          mergeStateStatus: 'CLEAN',
          baseRefName: 'dev',
          headRefName: '42-a-change',
          updatedAt: '2026-11-16T10:00:00.000Z',
          body: 'Closes #42\n\n## Follow-ups\nNone.',
          statusCheckRollup: [{ __typename: 'CheckRun', name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' }],
        },
      },
    })
    const deps = {
      root: world.journalRoot,
      token: 'secret',
      entry: join(process.cwd(), 'dist', 'cli.js'),
      ghPath: world.ghPath,
      pullCacheTtlMs: 0,
    }
    const auth = { authorization: 'Bearer secret' }
    const request = { method: 'GET', url: '/api/pulls?repo=o/r', ...auth }

    const first = await handleConsoleRequest(request, deps)
    expect(first.status).toBe(200)
    const firstBody = JSON.parse(first.body as string) as { issues: Record<string, unknown> }
    expect(firstBody.issues['o/r#42']).toBeDefined()

    world.setFailNext(1, 'pr list')
    const second = await handleConsoleRequest(request, deps)
    expect(second.status).toBe(200)
    const secondBody = JSON.parse(second.body as string) as {
      repos: { stale?: boolean; error?: string }[]
      issues: Record<string, unknown>
    }
    expect(secondBody.repos[0]).toMatchObject({ stale: true })
    expect(secondBody.repos[0].error).toContain('injected failure')
    expect(secondBody.issues['o/r#42']).toBeDefined()
  })

  it('C28 exposes the permission mode a generic session started with', async () => {
    world = makeWorld()
    const journal = new Journal(world.journalRoot)
    const startedAt = new Date().toISOString()
    const run = await journal.createGenericRun({
      kind: 'generic',
      sessionId: 'pm-mode',
      cwd: world.repoPath,
      name: 'PM · mode',
      project: 'acme',
      permissionMode: 'bypassPermissions',
      startedAt,
      endedAt: startedAt,
      outcome: 'completed',
    })
    const deps = { root: world.journalRoot, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js') }
    const state = await handleConsoleRequest(
      { method: 'GET', url: '/api/state', authorization: 'Bearer secret' },
      deps,
    )
    expect(state.status).toBe(200)
    const body = JSON.parse(state.body as string) as {
      pmSessions: { runId: string; permissionMode?: string; outcome?: string }[]
    }
    expect(body.pmSessions.find((session) => session.runId === run.runId)).toMatchObject({
      permissionMode: 'bypassPermissions',
      outcome: 'completed',
    })
  })

  it('ends a try-out when its window closes, and refuses anything that is not one', async () => {
    world = makeWorld()
    const journal = new Journal(world.journalRoot)
    const startedAt = new Date().toISOString()
    const trial = await journal.createGenericRun({
      kind: 'generic',
      sessionId: 'try-claude',
      cwd: join(world.journalRoot, 'try', 'claude'),
      name: 'Try · claude · a-model',
      startedAt,
      launch: { trial: true },
    })
    const pm = await journal.createGenericRun({ kind: 'generic', sessionId: 'pm-keep', cwd: world.repoPath, name: 'PM · keep', project: 'acme', startedAt })
    const deps = { root: world.journalRoot, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js'), tmuxPath: FAKE_TMUX }
    const call = (body: unknown) => handleConsoleRequest({ method: 'POST', url: '/api/try/end', authorization: 'Bearer secret', body: JSON.stringify(body) }, deps)

    const ended = await call({ runId: trial.runId })
    expect(ended.status).toBe(200)
    const after = await journal.readGenericRun(trial.runId)
    expect(after.endedAt).toBeDefined()
    expect(after.outcome).toBe('completed')

    expect((await call({ runId: pm.runId })).status).toBe(400)
    expect((await journal.readGenericRun(pm.runId)).endedAt).toBeUndefined()
    expect((await call({})).status).toBe(400)
  })

  it('C9 serves a page whose inline script parses', () => {
    const html = consolePage()
    const start = html.indexOf('<script>')
    const end = html.lastIndexOf('</script>')
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    expect(() => new Script(html.slice(start + '<script>'.length, end))).not.toThrow()
    expect(html).toContain('ready · not tracked')
    expect(html).toContain('<th>Worker</th>')
    expect(html).toContain('id="workerView"')
    expect(html).toContain('body.global-view #hierarchy')
    expect(html).toContain('data-worker-trail')
    expect(html).toContain('data-view="settings"')
    expect(html).toContain('id="settingsView"')
    expect(html).toContain('id="prBadge"')
    expect(html).toContain('id="followUpsButton"')
    expect(html).toContain('data-follow-ups="1"')
    expect(html).toContain('id="followUpsDialog"')
    // Try it is its own window (only a terminal); a phone gets the meeting list and a list-shaped Configuration.
    expect(html).toContain('id="tryDialog"')
    expect(html).toContain('window.softdevTry = openTry')
    expect(html).toContain('newMeetingMain')
    expect(html).toContain('id="configBack"')
    expect(html).toContain('refreshPulls')
    expect(html).toContain('PRs ready')
    expect(html).toContain('Follow-ups open')
    expect(html).toContain('.nrow.unread')
    expect(html).toContain('data-notification-read')
    expect(html).toContain('#pmSessions')
    expect(html).toContain('.pm-session.completed')
    // Icon-only actions must accept SVGElement targets, not only HTMLElement.
    expect(html).toContain('target instanceof Element')
    expect(html).toContain('const runSteps = runs')
    expect(html).toContain('groupWorkerTrail')
    expect(html).toContain('What happened')
    // A closed issue keeps its done label, so closed must be decided before human review.
    expect(html.indexOf("state = 'closed'")).toBeGreaterThan(-1)
    expect(html.indexOf("state = 'closed'")).toBeLessThan(html.indexOf("state = 'ready for review'"))
  })

  it('C20 shows a worker human-review assignment from the audit after its slot is free', async () => {
    world = makeWorld()
    await writeWorkerState(world.journalRoot, {
      name: 'acme',
      project: 'Acme',
      status: 'paused',
      pid: 1,
      active: [],
      parked: [],
      blocked: {},
      updatedAt: new Date().toISOString(),
    })
    await appendAudit(world.journalRoot, {
      actor: 'worker',
      type: 'assignment.completed',
      worker: 'acme',
      issue: 'o/r#42',
      message: 'Review me',
    })
    const journal = new Journal(world.journalRoot)
    await journal.writeIssue('o', 'r', 42, {
      tracked: true,
      paused: false,
      title: 'Review me',
      overrides: {},
      state: 'OPEN',
      labels: ['ready-for-human-review'],
    })
    const deps = { root: world.journalRoot, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js') }
    const read = async () =>
      JSON.parse(
        (
          await handleConsoleRequest({ method: 'GET', url: '/api/state', authorization: 'Bearer secret' }, deps)
        ).body as string,
      ) as { workers: { active: { number: number }[]; reviewing: { number: number }[] }[]; issues: { worker?: string }[] }

    const humanReview = await read()
    // in review, apart from what the worker holds
    expect(humanReview.workers[0].active).toEqual([])
    expect(humanReview.workers[0].reviewing).toEqual([expect.objectContaining({ number: 42 })])
    expect(humanReview.issues[0].worker).toBe('acme')

    await journal.writeIssue('o', 'r', 42, {
      tracked: true,
      paused: false,
      title: 'Review me',
      overrides: {},
      state: 'CLOSED',
      labels: ['ready-for-human-review'],
    })
    expect((await read()).workers[0].active).toEqual([])
  })

  it('C2 exposes only the known worker log files', async () => {
    world = makeWorld()
    await writeWorkerState(world.journalRoot, {
      name: 'acme',
      project: 'Acme',
      status: 'stopped',
      pid: 1,
      active: [],
      parked: [],
      blocked: {},
      updatedAt: new Date().toISOString(),
    })
    const dir = join(world.journalRoot, 'workers', 'acme')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'worker.log'), 'worker startup output\n')
    const deps = { root: world.journalRoot, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js') }

    const log = await handleConsoleRequest(
      {
        method: 'GET',
        url: '/api/worker-log?name=acme&file=worker.log',
        authorization: 'Bearer secret',
      },
      deps,
    )
    expect(log.status).toBe(200)
    expect(log.body).toBe('worker startup output\n')

    const refused = await handleConsoleRequest(
      {
        method: 'GET',
        url: '/api/worker-log?name=acme&file=../../config.json',
        authorization: 'Bearer secret',
      },
      deps,
    )
    expect(refused.status).toBe(400)
  })

  it('C3 renders a readable planner transcript and the worker action log', async () => {
    world = makeWorld()
    await writeWorkerState(world.journalRoot, {
      name: 'acme',
      project: 'Acme',
      status: 'stopped',
      pid: 1,
      active: [],
      parked: [],
      blocked: {},
      updatedAt: new Date().toISOString(),
    })
    await appendAudit(world.journalRoot, {
      actor: 'planner',
      type: 'planner.selected',
      worker: 'acme',
      issue: 'o/r#42',
      message: 'highest priority',
    })
    const dir = join(world.journalRoot, 'workers', 'acme')
    writeFileSync(join(dir, 'planner-last.jsonl'), [
      JSON.stringify({ type: 'system', subtype: 'init', model: 'deepseek', permissionMode: 'plan', cwd: '/repo' }),
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Choose issue 42.' }] } }),
      JSON.stringify({ type: 'system', subtype: 'thinking_tokens', estimated_tokens: 10 }),
      JSON.stringify({
        type: 'result', subtype: 'success', is_error: false, num_turns: 1,
        duration_ms: 5, total_cost_usd: 0, result: '{"issue":"o/r#42"}',
      }),
    ].join('\n'))
    const deps = { root: world.journalRoot, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js') }

    const planner = await handleConsoleRequest(
      {
        method: 'GET',
        url: '/api/worker-log?name=acme&file=planner-last.jsonl',
        authorization: 'Bearer secret',
      },
      deps,
    )
    expect(planner.status).toBe(200)
    expect(planner.body).toContain('Choose issue 42.')
    expect(planner.body).not.toContain('thinking_tokens')

    const actions = await handleConsoleRequest(
      {
        method: 'GET',
        url: '/api/worker-log?name=acme&file=actions',
        authorization: 'Bearer secret',
      },
      deps,
    )
    expect(actions.status).toBe(200)
    expect(actions.body).toContain('planner.selected')
    expect(actions.body).toContain('o/r#42')
  })

  it('C5 does not report a dead unreconciled run as live', async () => {
    world = makeWorld()
    await new Journal(world.journalRoot).createRun(
      { owner: 'o', repo: 'r', number: 42 },
      {
        kind: 'headless',
        stage: 'Test',
        sessionId: 'dead-session',
        pid: 999999,
        cwd: '/repo',
        name: 'r#42 Test',
        startedAt: '2026-11-12T09:00:00.000Z',
      },
    )
    const state = await handleConsoleRequest(
      { method: 'GET', url: '/api/state', authorization: 'Bearer secret' },
      { root: world.journalRoot, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js') },
    )
    const body = JSON.parse(state.body as string) as { runs: { live: boolean; stale: boolean }[] }
    expect(body.runs).toEqual([expect.objectContaining({ live: false, stale: true })])
  })

  it('C6 serves the installable PWA assets without exposing data', async () => {
    world = makeWorld()
    const deps = {
      root: world.journalRoot,
      token: 'secret',
      entry: join(process.cwd(), 'dist', 'cli.js'),
      assetRoot: join(process.cwd(), 'resources'),
    }
    const manifest = await handleConsoleRequest({ method: 'GET', url: '/manifest.webmanifest' }, deps)
    expect(manifest.status).toBe(200)
    expect(JSON.parse(manifest.body as string)).toMatchObject({ name: 'SoftDevry', display: 'standalone', start_url: '/' })
    const icon = await handleConsoleRequest({ method: 'GET', url: '/icon.svg' }, deps)
    expect(icon.contentType).toContain('image/svg+xml')
    const png = await handleConsoleRequest({ method: 'GET', url: '/console-192.png' }, deps)
    expect(png.status).toBe(200)
    expect(Buffer.isBuffer(png.body)).toBe(true)
    expect((png.body as Buffer).subarray(1, 4).toString()).toBe('PNG')
    const worker = await handleConsoleRequest({ method: 'GET', url: '/sw.js' }, deps)
    expect(worker.body).toContain('addEventListener')
  })

  it('C7 routes per-issue settings through the owner channel', async () => {
    world = makeWorld()
    const deps = { root: world.journalRoot, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js') }
    const info = await handleConsoleRequest(
      {
        method: 'GET',
        url: '/api/issue-settings?issue=o/r%2342',
        authorization: 'Bearer secret',
      },
      deps,
    )
    expect(info.status).toBe(400)
    expect(info.body).toContain('softdev-manager is not running')
  })

  it('C11 reads and saves a validated worker configuration', async () => {
    world = makeWorld()
    const previous = process.env.SOFTDEV_MANAGER_CONFIG
    process.env.SOFTDEV_MANAGER_CONFIG = world.configPath
    try {
      const workers = join(dirname(world.configPath), 'workers')
      mkdirSync(workers, { recursive: true })
      writeFileSync(
        join(workers, 'acme.json'),
        JSON.stringify({ version: 1, project: 'Acme', repos: ['r'], profile: 'claude', model: 'fable', pollSeconds: 30 }),
      )
      const deps = { root: world.journalRoot, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js') }

      const got = await handleConsoleRequest(
        { method: 'GET', url: '/api/worker-config?name=acme', authorization: 'Bearer secret' },
        deps,
      )
      expect(got.status).toBe(200)
      const body = JSON.parse(got.body as string) as {
        config: Record<string, unknown> & { project: string }
        profiles: Record<string, unknown>
        efforts: string[]
      }
      expect(body.config.project).toBe('Acme')
      expect(Object.keys(body.profiles)).toContain('claude')
      expect(body.efforts).toContain('medium')

      const saved = await handleConsoleRequest(
        {
          method: 'POST',
          url: '/api/worker-config',
          authorization: 'Bearer secret',
          body: JSON.stringify({
            name: 'acme',
            config: { ...body.config, activeHours: { from: '09:00', to: '19:00', timezone: 'UTC', days: [1, 2, 3, 4, 5] } },
          }),
        },
        deps,
      )
      expect(saved.status).toBe(200)
      expect(JSON.parse(readFileSync(join(workers, 'acme.json'), 'utf8')).activeHours).toEqual({
        from: '09:00',
        to: '19:00',
        timezone: 'UTC',
        days: [1, 2, 3, 4, 5],
      })

      const withPlanner = await handleConsoleRequest(
        {
          method: 'POST',
          url: '/api/worker-config',
          authorization: 'Bearer secret',
          body: JSON.stringify({
            name: 'acme',
            config: { ...body.config, planner: { profile: 'claude', model: 'sonnet', effort: 'low' } },
          }),
        },
        deps,
      )
      expect(withPlanner.status).toBe(200)
      expect(JSON.parse(readFileSync(join(workers, 'acme.json'), 'utf8')).planner).toEqual({
        profile: 'claude',
        model: 'sonnet',
        effort: 'low',
      })

      const invalid = await handleConsoleRequest(
        {
          method: 'POST',
          url: '/api/worker-config',
          authorization: 'Bearer secret',
          body: JSON.stringify({
            name: 'acme',
            config: { ...body.config, activeHours: { from: '09:00', to: '19:00', timezone: 'Mars/Olympus', days: [1] } },
          }),
        },
        deps,
      )
      expect(invalid.status).toBe(400)
      expect(invalid.body).toContain('timezone')

      const traversing = await handleConsoleRequest(
        { method: 'GET', url: '/api/worker-config?name=..%2Fescape', authorization: 'Bearer secret' },
        deps,
      )
      expect(traversing.status).toBe(400)
    } finally {
      if (previous === undefined) delete process.env.SOFTDEV_MANAGER_CONFIG
      else process.env.SOFTDEV_MANAGER_CONFIG = previous
    }
  })

  it('C12 lists GitHub owners and repositories for the worker settings', async () => {
    world = makeWorld()
    const previous = process.env.FAKE_GH_STATE
    process.env.FAKE_GH_STATE = world.ghStatePath
    try {
      const deps = { root: world.journalRoot, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js'), ghPath: world.ghPath }
      const status = await handleConsoleRequest(
        { method: 'GET', url: '/api/github', authorization: 'Bearer secret' },
        deps,
      )
      expect(status.status).toBe(200)
      expect(JSON.parse(status.body as string)).toMatchObject({ authenticated: true, login: 'o', owners: ['o'] })

      const repos = await handleConsoleRequest(
        { method: 'GET', url: '/api/github/repos?owner=o', authorization: 'Bearer secret' },
        deps,
      )
      expect(repos.status).toBe(200)
      expect(JSON.parse(repos.body as string).repos).toEqual([
        expect.objectContaining({ nameWithOwner: 'o/r', name: 'r', owner: 'o' }),
      ])

      const invalid = await handleConsoleRequest(
        { method: 'GET', url: '/api/github/repos?owner=..%2Fescape', authorization: 'Bearer secret' },
        deps,
      )
      expect(invalid.status).toBe(400)

      const unauthenticated = await handleConsoleRequest(
        { method: 'GET', url: '/api/github', authorization: 'Bearer secret' },
        { root: world.journalRoot, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js'), ghPath: '/bin/false' },
      )
      expect(unauthenticated.status).toBe(200)
      expect(JSON.parse(unauthenticated.body as string)).toMatchObject({ authenticated: false })
      expect(unauthenticated.body).toContain('gh auth login')
    } finally {
      if (previous === undefined) delete process.env.FAKE_GH_STATE
      else process.env.FAKE_GH_STATE = previous
    }
  })

  it('C14 treats an interactive session found by session id as live', async () => {
    world = makeWorld()
    const sessionId = `sdm-console-${Date.now()}-${Math.random()}`
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 5000)', sessionId], { stdio: 'ignore' })
    try {
      await new Journal(world.journalRoot).writeIssue('o', 'r', 42, {
        tracked: true,
        paused: false,
        title: 'Interactive preparation',
        overrides: {},
        state: 'OPEN',
        labels: [],
      })
      await new Journal(world.journalRoot).createRun(
        { owner: 'o', repo: 'r', number: 42 },
        {
          kind: 'interactive',
          stage: 'Prepare',
          sessionId,
          cwd: '/repo',
          name: 'r#42 Prepare',
          startedAt: '2026-11-12T15:42:09.485Z',
        },
      )
      await writeOwner(world.journalRoot, 'serve')
      await writeOwnerView(world.journalRoot, {
        version: 1,
        at: '2026-11-12T16:00:00.000Z',
        pid: process.pid,
        issues: [{ issue: 'o/r#42', tracked: true, status: 'elsewhere', color: 'grey' }],
      })
      const deps = { root: world.journalRoot, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js') }
      const state = await handleConsoleRequest(
        { method: 'GET', url: '/api/state', authorization: 'Bearer secret' },
        deps,
      )
      const body = JSON.parse(state.body as string) as {
        runs: { live: boolean; stale: boolean }[]
        issues: { effective?: { status: string; runId?: string } }[]
      }
      expect(body.runs).toEqual([expect.objectContaining({ live: true, stale: false })])
      expect(body.issues[0].effective).toMatchObject({ status: 'running' })
    } finally {
      child.kill('SIGKILL')
    }
  })

  it('C17d hands an issue to a worker and says what happens next, or why it cannot', async () => {
    world = makeWorld()
    const w = world
    const previous = process.env.SOFTDEV_MANAGER_CONFIG
    process.env.SOFTDEV_MANAGER_CONFIG = w.configPath
    try {
      const dir = join(dirname(w.configPath), 'workers')
      mkdirSync(dir, { recursive: true })
      const workerConfig = (repos: string[]) =>
        JSON.stringify({ version: 1, project: 'Acme', repos, profile: 'claude', model: 'fable', pollSeconds: 30 })
      writeFileSync(join(dir, 'dev.json'), workerConfig(['r']))
      writeFileSync(join(dir, 'other.json'), workerConfig(['elsewhere']))
      writeFileSync(join(dir, 'busy.json'), workerConfig(['r']))
      const state = (name: string, status: 'running' | 'paused' | 'stopped', active: { owner: string; repo: string; number: number }[] = []) =>
        writeWorkerState(w.journalRoot, { name, project: 'Acme', status, pid: process.pid, active, parked: [], blocked: {}, updatedAt: new Date().toISOString() })
      await state('dev', 'running')
      await state('other', 'running')
      await state('busy', 'running', [{ owner: 'o', repo: 'r', number: 77 }])
      const deps = { root: w.journalRoot, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js') }
      const assign = async (issue: string, worker: string) => {
        const response = await handleConsoleRequest(
          { method: 'POST', url: '/api/issues/assign', authorization: 'Bearer secret', body: JSON.stringify({ issue, worker }) },
          deps,
        )
        return { status: response.status, ...(JSON.parse(response.body as string) as { ok: boolean; message?: string; error?: string }) }
      }
      expect(await assign('o/r#42', 'dev')).toMatchObject({ status: 200, ok: true, message: expect.stringContaining('takes the issue on its next cycle') })
      expect((await readWorkerState(w.journalRoot, 'dev'))?.requested).toEqual([{ owner: 'o', repo: 'r', number: 42 }])
      expect(await assign('o/r#42', 'dev')).toMatchObject({ ok: true, message: expect.stringContaining('already assigned') })
      // the card can say "assigned, waiting for the worker" from the state snapshot
      const snap = JSON.parse((await handleConsoleRequest({ method: 'GET', url: '/api/state', authorization: 'Bearer secret' }, deps)).body as string)
      expect(snap.workers.find((worker: { name: string }) => worker.name === 'dev').requested).toEqual([{ owner: 'o', repo: 'r', number: 42 }])
      await state('dev', 'paused')
      expect(await assign('o/r#43', 'dev')).toMatchObject({ ok: true, message: expect.stringContaining('paused') })
      await state('dev', 'stopped')
      expect(await assign('o/r#44', 'dev')).toMatchObject({ ok: true, message: expect.stringContaining('not running') })
      expect(await assign('o/r#42', 'other')).toMatchObject({ status: 400, ok: false, error: expect.stringContaining('not one of') })
      expect(await assign('o/r#77', 'dev')).toMatchObject({ status: 400, ok: false, error: expect.stringContaining('already assigned to busy') })
      expect(await assign('o/r#42', 'nobody')).toMatchObject({ status: 400, ok: false, error: expect.stringContaining('unknown worker') })
      expect((await readAudit(w.journalRoot)).filter((event) => event.type === 'assignment.requested')).toHaveLength(3)
    } finally {
      if (previous === undefined) delete process.env.SOFTDEV_MANAGER_CONFIG
      else process.env.SOFTDEV_MANAGER_CONFIG = previous
    }
  })

  it('C17c serves a read-only machine status for the status bar', async () => {
    world = makeWorld()
    const deps = { root: world.journalRoot, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js') }
    const response = await handleConsoleRequest({ method: 'GET', url: '/api/system-status', authorization: 'Bearer secret' }, deps)
    expect(response.status).toBe(200)
    const body = JSON.parse(response.body as string)
    expect(body.host.name).toBeTruthy()
    expect(body.memory.totalBytes).toBeGreaterThan(0)
    expect(Array.isArray(body.volumes)).toBe(true)
    const denied = await handleConsoleRequest({ method: 'GET', url: '/api/system-status' }, deps)
    expect(denied.status).toBe(401)
  })

  it('C17e lists the MCP servers and plugins a session could load, names only', async () => {
    world = makeWorld()
    const deps = { root: world.journalRoot, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js') }
    const response = await handleConsoleRequest({ method: 'GET', url: '/api/launch-options', authorization: 'Bearer secret' }, deps)
    expect(response.status).toBe(200)
    const body = JSON.parse(response.body as string)
    expect(Array.isArray(body.mcp)).toBe(true)
    expect(Array.isArray(body.plugins)).toBe(true)
    expect([...body.mcp, ...body.plugins].every((name: unknown) => typeof name === 'string')).toBe(true)
    expect((await handleConsoleRequest({ method: 'GET', url: '/api/launch-options' }, deps)).status).toBe(401)
  })

  it('C17b offers real scope values and previews which open issues a scope lets through', async () => {
    world = makeWorld()
    world.writeState((state) => {
      state.issueTypes = ['Sprint 46', 'Sprint 47']
      state.issues['42'].labels = ['backend']
      state.issues['42'].type = 'Sprint 47'
      state.issues['50'] = { title: 'Sprint 1', state: 'OPEN', url: 'u50', labels: [], comments: [], subIssues: ['o/r#42'] }
    })
    const previous = process.env.FAKE_GH_STATE
    process.env.FAKE_GH_STATE = world.ghStatePath
    try {
      const deps = { root: world.journalRoot, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js'), ghPath: world.ghPath }
      const options = await handleConsoleRequest(
        { method: 'GET', url: '/api/worker-scope-options?repos=o%2Fr', authorization: 'Bearer secret' },
        deps,
      )
      const kinds = JSON.parse(options.body as string).kinds as { kind: string; options: { value: string; label: string }[] }[]
      const of = (kind: string) => kinds.find((entry) => entry.kind === kind)!.options
      expect(of('label').map((option) => option.value)).toContain('backend')
      expect(of('type').map((option) => option.value)).toEqual(['Sprint 46', 'Sprint 47'])
      expect(of('parent')).toEqual([{ value: 'o/r#50', label: 'Sprint 1 · #50 (1 sub-issues)' }])

      const preview = async (scope: unknown) =>
        JSON.parse(
          (
            await handleConsoleRequest(
              { method: 'POST', url: '/api/worker-scope-preview', authorization: 'Bearer secret', body: JSON.stringify({ repos: ['o/r'], scope }) },
              deps,
            )
          ).body as string,
        )
      expect(await preview([{ kind: 'type', values: ['Sprint 47'] }])).toMatchObject({ open: 2, matchCount: 1 })
      expect(await preview([{ kind: 'type', values: ['Sprint 46'] }])).toMatchObject({
        matchCount: 0,
        excluded: expect.arrayContaining([expect.objectContaining({ issue: 'o/r#42', detail: 'requires issue type Sprint 46' })]),
      })
      expect(await preview([{ kind: 'parent', values: ['o/r#50'] }])).toMatchObject({
        matchCount: 1,
        matches: [expect.objectContaining({ issue: 'o/r#42' })],
        excluded: [expect.objectContaining({ issue: 'o/r#50', detail: 'requires parent issue o/r#50' })],
      })
    } finally {
      if (previous === undefined) delete process.env.FAKE_GH_STATE
      else process.env.FAKE_GH_STATE = previous
    }
  })

  it('C17 lists configured repositories and open issues for the start form', async () => {
    world = makeWorld()
    const previous = process.env.FAKE_GH_STATE
    process.env.FAKE_GH_STATE = world.ghStatePath
    try {
      const deps = { root: world.journalRoot, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js'), ghPath: world.ghPath }
      const repos = await handleConsoleRequest(
        { method: 'GET', url: '/api/repos', authorization: 'Bearer secret' },
        deps,
      )
      expect(repos.status).toBe(200)
      expect(JSON.parse(repos.body as string).repos).toEqual([
        expect.objectContaining({ nameWithOwner: 'o/r', owner: 'o', name: 'r' }),
      ])

      const issues = await handleConsoleRequest(
        { method: 'GET', url: '/api/issues?repo=o%2Fr', authorization: 'Bearer secret' },
        deps,
      )
      expect(issues.status).toBe(200)
      expect(JSON.parse(issues.body as string).issues).toEqual([
        expect.objectContaining({ number: 42, title: 'Add a settings page' }),
      ])
    } finally {
      if (previous === undefined) delete process.env.FAKE_GH_STATE
      else process.env.FAKE_GH_STATE = previous
    }
  })

  it('C15 creates and deletes a worker through the console API', async () => {
    world = makeWorld()
    const deps = { root: world.journalRoot, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js') }
    const config = {
      version: 1,
      role: 'issues',
      project: 'o',
      repos: ['o/r'],
      profile: 'claude',
      model: 'fable',
      pollSeconds: 30,
    }
    const created = await handleConsoleRequest(
      {
        method: 'POST',
        url: '/api/workers/create',
        authorization: 'Bearer secret',
        body: JSON.stringify({ name: 'dev2', config }),
      },
      deps,
    )
    expect(created.status).toBe(200)
    expect(JSON.parse(created.body as string).ok).toBe(true)
    expect(existsSync(join(dirname(world.configPath), 'workers', 'dev2.json'))).toBe(true)

    const removed = await handleConsoleRequest(
      { method: 'POST', url: '/api/workers/dev2/delete', authorization: 'Bearer secret' },
      deps,
    )
    expect(removed.status).toBe(200)
    expect(existsSync(join(dirname(world.configPath), 'workers', 'dev2.json'))).toBe(false)
  })

  it('C19 toggles a worker off and renames a stopped worker', async () => {
    world = makeWorld()
    const deps = { root: world.journalRoot, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js') }
    const workers = join(dirname(world.configPath), 'workers')
    mkdirSync(workers, { recursive: true })
    for (const name of ['dev1', 'dev2']) {
      writeFileSync(
        join(workers, `${name}.json`),
        JSON.stringify({ version: 1, role: 'issues', project: 'o', repos: ['o/r'], profile: 'claude', model: 'fable' }),
      )
    }
    await writeWorkerState(world.journalRoot, {
      name: 'dev1',
      project: 'o',
      role: 'issues',
      status: 'running',
      pid: process.pid,
      active: [{ owner: 'o', repo: 'r', number: 42 }],
      parked: [],
      blocked: {},
      updatedAt: new Date().toISOString(),
    })
    const off = await handleConsoleRequest(
      {
        method: 'POST',
        url: '/api/workers/dev1/enable',
        authorization: 'Bearer secret',
        body: JSON.stringify({ enabled: false }),
      },
      deps,
    )
    expect(off.status).toBe(200)
    expect((await readWorkerState(world.journalRoot, 'dev1'))?.status).toBe('paused')

    await writeWorkerState(world.journalRoot, {
      name: 'dev2',
      project: 'o',
      role: 'issues',
      status: 'stopped',
      pid: 0,
      active: [],
      parked: [],
      blocked: {},
      updatedAt: new Date().toISOString(),
    })
    const renamed = await handleConsoleRequest(
      {
        method: 'POST',
        url: '/api/workers/dev2/rename',
        authorization: 'Bearer secret',
        body: JSON.stringify({ name: 'developer-2' }),
      },
      deps,
    )
    expect(renamed.status).toBe(200)
    expect(existsSync(join(workers, 'dev2.json'))).toBe(true)
    expect(existsSync(join(workers, 'developer-2.json'))).toBe(false)
    expect((await readWorkerState(world.journalRoot, 'dev2'))?.displayName).toBe('developer-2')
    const saved = JSON.parse(readFileSync(join(workers, 'dev2.json'), 'utf8')) as { displayName?: string }
    expect(saved.displayName).toBeUndefined()
  })

  it('C18 mirrors and controls a detached interactive session', async () => {
    world = makeWorld()
    const run = await new Journal(world.journalRoot).createRun(
      { owner: 'o', repo: 'r', number: 42 },
      {
        kind: 'interactive',
        stage: 'Prepare',
        sessionId: 'terminal-session',
        cwd: '/repo',
        name: 'r#42 Prepare',
        startedAt: '2026-11-12T15:42:09.485Z',
      },
    )
    const deps = {
      root: world.journalRoot,
      token: 'secret',
      entry: join(process.cwd(), 'dist', 'cli.js'),
      tmuxPath: FAKE_TMUX,
    }
    const query = `issue=${encodeURIComponent('o/r#42')}&runId=${encodeURIComponent(run.runId)}`
    const pane = await handleConsoleRequest(
      { method: 'GET', url: '/api/terminal?' + query, authorization: 'Bearer secret' },
      deps,
    )
    expect(pane.status).toBe(200)
    expect(pane.body).toContain('fake terminal')

    const sent = await handleConsoleRequest(
      {
        method: 'POST',
        url: '/api/terminal/input',
        authorization: 'Bearer secret',
        body: JSON.stringify({ issue: 'o/r#42', runId: run.runId, text: 'hello', enter: true }),
      },
      deps,
    )
    expect(sent.status).toBe(200)
    expect(JSON.parse(sent.body as string).ok).toBe(true)

    const key = await handleConsoleRequest(
      {
        method: 'POST',
        url: '/api/terminal/input',
        authorization: 'Bearer secret',
        body: JSON.stringify({ issue: 'o/r#42', runId: run.runId, key: 'C-c' }),
      },
      deps,
    )
    expect(key.status).toBe(200)
  })

  it('C8 merges the live owner effective status and reason into issue state', async () => {
    world = makeWorld()
    await new Journal(world.journalRoot).writeIssue('o', 'r', 42, {
      tracked: true,
      paused: false,
      title: 'Final review wait',
      overrides: {},
      state: 'OPEN',
      labels: ['agent:ready-to-final-review'],
    })
    await writeOwner(world.journalRoot, 'serve')
    await writeOwnerView(world.journalRoot, {
      version: 1,
      at: '2026-11-12T10:00:00.000Z',
      pid: process.pid,
      issues: [
        {
          issue: 'o/r#42',
          tracked: true,
          status: 'deferred',
          color: 'yellow',
          stage: 'Final review',
          reason: 'In review is at its limit (4/4)',
          lastPollAt: '2026-11-12T09:59:58.000Z',
        },
      ],
    })
    const deps = { root: world.journalRoot, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js') }

    const state = await handleConsoleRequest(
      { method: 'GET', url: '/api/state', authorization: 'Bearer secret' },
      deps,
    )
    expect(state.status).toBe(200)
    const body = JSON.parse(state.body as string) as {
      ownerViewAt?: string
      issues: { issue: string; worker?: string; effective?: { status: string; reason?: string; stage?: string } }[]
    }
    expect(body.ownerViewAt).toBe('2026-11-12T10:00:00.000Z')
    expect(body.issues).toEqual([
      expect.objectContaining({
        issue: 'o/r#42',
        effective: expect.objectContaining({
          status: 'deferred',
          stage: 'Final review',
          reason: 'In review is at its limit (4/4)',
        }),
      }),
    ])
    expect(body.issues[0].worker).toBeUndefined()

    // A view published by a different, dead owner process is not trusted.
    await writeOwnerView(world.journalRoot, {
      version: 1,
      at: '2026-11-11T10:00:00.000Z',
      pid: process.pid + 1,
      issues: [{ issue: 'o/r#42', tracked: true, status: 'paused', color: 'red' }],
    })
    const stale = await handleConsoleRequest(
      { method: 'GET', url: '/api/state', authorization: 'Bearer secret' },
      deps,
    )
    const staleBody = JSON.parse(stale.body as string) as { ownerViewAt?: string; issues: { effective?: unknown }[] }
    expect(staleBody.ownerViewAt).toBeUndefined()
    expect(staleBody.issues[0].effective).toBeUndefined()
  })

  it('C31 exposes native dependency holds to the console', async () => {
    world = makeWorld()
    await new Journal(world.journalRoot).writeIssue('o', 'r', 42, {
      tracked: true,
      paused: false,
      title: 'Blocked by 43',
      overrides: {},
      state: 'OPEN',
      labels: ['stage:test'],
    })
    await writeOwner(world.journalRoot, 'serve')
    await writeOwnerView(world.journalRoot, {
      version: 1,
      at: '2026-11-17T10:00:00.000Z',
      pid: process.pid,
      issues: [
        {
          issue: 'o/r#42',
          tracked: true,
          status: 'dependency',
          color: 'yellow',
          stage: 'Test',
          blockers: ['o/r#43'],
          message: 'blocked by o/r#43',
          dependencies: [{ ref: 'o/r#43', state: 'OPEN', resolved: false }],
          lastPollAt: '2026-11-17T09:59:58.000Z',
        },
      ],
    })
    const deps = { root: world.journalRoot, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js') }
    const state = await handleConsoleRequest(
      { method: 'GET', url: '/api/state', authorization: 'Bearer secret' },
      deps,
    )
    expect(state.status).toBe(200)
    const body = JSON.parse(state.body as string) as {
      issues: {
        issue: string
        effective?: { status: string; blockers?: string[]; dependencies?: unknown[]; message?: string }
      }[]
    }
    expect(body.issues[0].effective).toMatchObject({
      status: 'dependency',
      blockers: ['o/r#43'],
      message: 'blocked by o/r#43',
      dependencies: [{ ref: 'o/r#43', state: 'OPEN', resolved: false }],
    })
    const page = consolePage()
    expect(page).toContain("state = 'blocked by deps'")
    expect(page).toContain("'github-blocked': 'blocked by a GitHub issue'")
    expect(() => new Script(/<script>([\s\S]*)<\/script>/.exec(page)?.[1] ?? '')).not.toThrow()
  })

  it('C32 saves model prices and uses them for stage, planner and PM usage', async () => {
    // Inside the usage charts' recent window, whatever today is.
    const day = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10)
    world = makeWorld()
    const deps = { root: world.journalRoot, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js') }
    const rates = {
      inputUsdPerMillion: 1,
      outputUsdPerMillion: 2,
      cacheReadUsdPerMillion: 0.1,
      cacheWriteUsdPerMillion: 1.25,
    }
    const saved = await handleConsoleRequest(
      {
        method: 'POST',
        url: '/api/pricing',
        authorization: 'Bearer secret',
        body: JSON.stringify({ models: { 'model-a': rates } }),
      },
      deps,
    )
    expect(saved.status).toBe(200)
    const pricing = await handleConsoleRequest(
      { method: 'GET', url: '/api/pricing', authorization: 'Bearer secret' },
      deps,
    )
    expect(JSON.parse(pricing.body as string).book.providers['*'].models['model-a'].default).toEqual(rates)

    const journal = new Journal(world.journalRoot)
    await journal.createRun(
      { owner: 'o', repo: 'r', number: 42 },
      {
        kind: 'headless',
        stage: 'Test',
        sessionId: 'stage-session',
        cwd: '/repo',
        name: 'r#42 Test',
        startedAt: day + 'T09:00:00.000Z',
        endedAt: day + 'T09:10:00.000Z',
        result: {
          subtype: 'success',
          isError: false,
          numTurns: 1,
          durationMs: 1,
          costUsd: 99,
          usage: { inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 },
          modelUsage: {
            'model-a': {
              inputTokens: 1_000_000,
              outputTokens: 0,
              cacheReadTokens: 0,
              cacheCreationTokens: 0,
              costUsd: 99,
            },
          },
        },
      },
    )
    await journal.createGenericRun({
      kind: 'generic',
      sessionId: 'pm-session',
      cwd: '/repo',
      name: 'PM · test',
      project: 'Acme',
      startedAt: day + 'T09:20:00.000Z',
      endedAt: day + 'T09:30:00.000Z',
    })
    const transcript = join(
      process.env.CLAUDE_CONFIG_DIR as string,
      'projects',
      encodeProjectDir('/repo'),
      'pm-session.jsonl',
    )
    mkdirSync(dirname(transcript), { recursive: true })
    writeFileSync(
      transcript,
      `${JSON.stringify({
        type: 'cost-state',
        totalCostUSD: 50,
        modelUsage: {
          'model-a': {
            inputTokens: 2_000_000,
            outputTokens: 0,
            cacheReadInputTokens: 0,
            cacheCreationInputTokens: 0,
            costUSD: 50,
          },
        },
      })}\n`,
    )
    mkdirSync(join(world.journalRoot, 'workers', 'acme'), { recursive: true })
    writeFileSync(
      join(world.journalRoot, 'workers', 'acme', 'planner-ledger.jsonl'),
      `${JSON.stringify({
        version: 1,
        at: day + 'T09:40:00.000Z',
        worker: 'acme',
        status: 'selected',
        issue: 'o/r#43',
        model: 'model-a',
        startedAt: day + 'T09:39:00.000Z',
        usage: { costUsd: 20, inputTokens: 500_000, outputTokens: 0 },
      })}\n`,
    )

    const state = await handleConsoleRequest(
      { method: 'GET', url: '/api/state', authorization: 'Bearer secret' },
      deps,
    )
    expect(state.status).toBe(200)
    const body = JSON.parse(state.body as string) as {
      usage: {
        costBasis: string
        totals: { costUsd: number; reportedCostUsd: number }
        byStage: { stage: string; costUsd: number }[]
        byModel: { model: string; costUsd: number }[]
        charts: { dailyCost: string; dailyTokens: string; byModel: string; byStage: string }
      }
    }
    expect(body.usage.costBasis).toBe('priced')
    expect(body.usage.totals.costUsd).toBeCloseTo(3.5, 6)
    expect(body.usage.totals.reportedCostUsd).toBe(169)
    expect(body.usage.byStage.find((stage) => stage.stage === 'planner')?.costUsd).toBeCloseTo(0.5, 6)
    expect(body.usage.byStage.find((stage) => stage.stage === 'PM')?.costUsd).toBeCloseTo(2, 6)
    expect(body.usage.byModel.find((model) => model.model === 'model-a')?.costUsd).toBeCloseTo(3.5, 6)
    expect(body.usage.charts.dailyCost).toContain('<svg')
    expect(body.usage.charts.dailyCost).toContain('viewBox=')
    expect(body.usage.charts.byModel).toContain('Cost by model')
  })

  it('C36 saves provider prices with time windows and exposes the editor', async () => {
    world = makeWorld()
    const deps = { root: world.journalRoot, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js') }
    const rates = {
      inputUsdPerMillion: 1,
      outputUsdPerMillion: 2,
      cacheReadUsdPerMillion: 0.1,
      cacheWriteUsdPerMillion: 1.25,
    }
    const offPeak = { ...rates, inputUsdPerMillion: 0.3 }
    const saved = await handleConsoleRequest(
      {
        method: 'POST',
        url: '/api/pricing',
        authorization: 'Bearer secret',
        body: JSON.stringify({
          providers: {
            deepseek: {
              windows: [{ name: 'off-peak', from: '00:30', to: '08:30', timezone: 'Asia/Shanghai' }],
              models: {
                'deepseek-v4.1-flash': { default: rates, windows: { 'off-peak': offPeak } },
              },
            },
          },
        }),
      },
      deps,
    )
    expect(saved.status).toBe(200)
    const pricing = await handleConsoleRequest(
      { method: 'GET', url: '/api/pricing', authorization: 'Bearer secret' },
      deps,
    )
    const book = JSON.parse(pricing.body as string).book as {
      version: number
      providers: {
        deepseek: {
          windows: { name: string; from: string; to: string; timezone: string }[]
          models: Record<string, { default: unknown; windows?: Record<string, unknown> }>
        }
      }
    }
    expect(book.version).toBe(2)
    expect(book.providers.deepseek.windows).toEqual([
      { name: 'off-peak', from: '00:30', to: '08:30', timezone: 'Asia/Shanghai' },
    ])
    expect(book.providers.deepseek.models['deepseek-v4.1-flash'].windows?.['off-peak']).toEqual(offPeak)

    const app = readFileSync(join(process.cwd(), 'resources', 'settings', 'settings.js'), 'utf8')
    expect(consolePage()).toContain('/settings.js')
    expect(app).toContain('+ Add window')
    expect(app).toContain('Add model')
    expect(app).toContain("post('/api/pricing'")
    expect(app).toContain('new provider')
  })

  it('C37 filters sessions in the middle pane', () => {
    const page = consolePage()
    for (const id of [
      'pmFilterQuery',
      'pmFilterRepo',
      'pmFilterLive',
    ]) {
      expect(page).toContain(`id="${id}"`)
    }
    expect(page).toContain('softdev-pm-filter')
    expect(page).toContain('No sessions match these filters')
    expect(page).toContain('pmFilter.repo')
    expect(page).not.toContain('Reported <span class="help"')
    expect(readFileSync(join(process.cwd(), 'resources', 'settings', 'settings.js'), 'utf8')).toContain('Model tags such as')
  })

  it('C37d serves a worker\'s pipelines read-only: the Team Manager defaults carry the team prompts', async () => {
    world = makeWorld()
    const previous = process.env.SOFTDEV_MANAGER_CONFIG
    process.env.SOFTDEV_MANAGER_CONFIG = world.configPath
    try {
      const workers = join(dirname(world.configPath), 'workers')
      mkdirSync(workers, { recursive: true })
      writeFileSync(
        join(workers, 'acme-manager.json'),
        JSON.stringify({ version: 1, role: 'manager', project: 'Acme', repos: ['r'], profile: 'claude', model: 'fable', pollSeconds: 30 }),
      )
      const deps = { root: world.journalRoot, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js') }
      const got = await handleConsoleRequest(
        { method: 'GET', url: '/api/worker-pipelines?name=acme-manager', authorization: 'Bearer secret' },
        deps,
      )
      expect(got.status).toBe(200)
      const body = JSON.parse(got.body as string) as { role: string; source: string; pipelines: { id: string }[] }
      expect(body.role).toBe('manager')
      expect(body.source).toBe('default')
      expect(body.pipelines.map((pipeline) => pipeline.id)).toEqual(['human-review', 'decide', 'select-batch', 'attention', 'daily-note', 'default'])
      expect((body as unknown as { instances: unknown[] }).instances).toEqual([])
      const missing = await handleConsoleRequest(
        { method: 'GET', url: '/api/worker-pipelines?name=nobody', authorization: 'Bearer secret' },
        deps,
      )
      expect(missing.status).toBe(400)
    } finally {
      if (previous === undefined) delete process.env.SOFTDEV_MANAGER_CONFIG
      else process.env.SOFTDEV_MANAGER_CONFIG = previous
    }
  })

  it('C37k saves, validates and resets a worker\'s pipelines and offers the step catalogue', async () => {
    world = makeWorld()
    const previous = process.env.SOFTDEV_MANAGER_CONFIG
    process.env.SOFTDEV_MANAGER_CONFIG = world.configPath
    try {
      const config = dirname(world.configPath)
      mkdirSync(join(config, 'workers'), { recursive: true })
      writeFileSync(join(config, 'workers', 'acme-manager.json'), JSON.stringify({ version: 1, role: 'manager', project: 'Acme', repos: ['r'], profile: 'claude', model: 'fable', pollSeconds: 30 }))
      writeFileSync(join(config, 'step-catalogue.json'), JSON.stringify({ steps: [{ kind: 'wireframe', name: 'Wireframe', prompt: 'Draw it for {issue}' }] }))
      const deps = { root: world.journalRoot, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js') }
      const call = (method: string, url: string, body?: unknown) =>
        handleConsoleRequest({ method, url, authorization: 'Bearer secret', ...(body ? { body: JSON.stringify(body) } : {}) }, deps)
      const first = JSON.parse((await call('GET', '/api/worker-pipelines?name=acme-manager')).body as string) as { catalogue: { kind: string; builtin: boolean }[] }
      expect(first.catalogue.map((entry) => entry.kind)).toEqual(['custom', 'decide', 'review', 'wireframe'])
      expect(first.catalogue.find((entry) => entry.kind === 'wireframe')?.builtin).toBe(false)
      const bad = await call('POST', '/api/worker-pipelines', { name: 'acme-manager', pipelines: [{ id: 'x', name: 'X', nodes: [], edges: [{ from: 'a', to: 'b' }] }] })
      expect(bad.status).toBe(400)
      const good = { id: 'mine', name: 'Mine', enabled: true, maxInstances: 2, nodes: [{ id: 'e', type: 'event', kind: 'start', source: 'schedule' }, { id: 's', type: 'step', kind: 'custom', name: 'Do', prompt: 'p', resume: false }], edges: [{ from: 'e', to: 's' }] }
      expect((await call('POST', '/api/worker-pipelines', { name: 'acme-manager', pipelines: [good] })).status).toBe(200)
      const saved = JSON.parse((await call('GET', '/api/worker-pipelines?name=acme-manager')).body as string) as { source: string; pipelines: { id: string }[] }
      expect(saved.source).toBe('custom')
      expect(saved.pipelines.map((pipeline) => pipeline.id)).toEqual(['mine'])
      expect((await call('POST', '/api/worker-pipelines', { name: 'acme-manager', reset: true })).status).toBe(200)
      const back = JSON.parse((await call('GET', '/api/worker-pipelines?name=acme-manager')).body as string) as { source: string }
      expect(back.source).toBe('default')
      writeFileSync(join(config, 'step-catalogue.json'), '{ nope')
      const broken = JSON.parse((await call('GET', '/api/worker-pipelines?name=acme-manager')).body as string) as { catalogue: unknown[]; catalogueError?: string }
      expect(broken.catalogue).toHaveLength(3)
      expect(broken.catalogueError).toContain('step-catalogue.json')
      expect((await call('POST', '/api/worker-pipelines', { name: 'nobody', pipelines: [] })).status).toBe(400)
    } finally {
      if (previous === undefined) delete process.env.SOFTDEV_MANAGER_CONFIG
      else process.env.SOFTDEV_MANAGER_CONFIG = previous
    }
  })

  it('C37e duplicates a collaborator with its pipelines and refuses to duplicate a Team Manager', async () => {
    world = makeWorld()
    const previous = process.env.SOFTDEV_MANAGER_CONFIG
    process.env.SOFTDEV_MANAGER_CONFIG = world.configPath
    try {
      const workers = join(dirname(world.configPath), 'workers')
      mkdirSync(workers, { recursive: true })
      const base = { version: 1, project: 'Acme', repos: ['r'], profile: 'claude', model: 'fable', pollSeconds: 30 }
      writeFileSync(join(workers, 'acme.json'), JSON.stringify(base))
      writeFileSync(join(workers, 'acme-manager.json'), JSON.stringify({ ...base, role: 'manager' }))
      const deps = { root: world.journalRoot, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js') }
      const post = (source: string, target: string) =>
        handleConsoleRequest(
          { method: 'POST', url: '/api/workers/clone', authorization: 'Bearer secret', body: JSON.stringify({ source, target }) },
          deps,
        )
      const copy = await post('acme', 'acme-2')
      expect(copy.status).toBe(200)
      expect(existsSync(join(workers, 'acme-2.json'))).toBe(true)
      const again = await post('acme', 'acme-2')
      expect(again.status).toBe(400)
      expect(again.body).toContain('already exists')
      const manager = await post('acme-manager', 'acme-manager-2')
      expect(manager.status).toBe(400)
      expect(manager.body).toContain('exactly one Team Manager')
      expect(existsSync(join(workers, 'acme-manager-2.json'))).toBe(false)
    } finally {
      if (previous === undefined) delete process.env.SOFTDEV_MANAGER_CONFIG
      else process.env.SOFTDEV_MANAGER_CONFIG = previous
    }
  })

  it('C37f stores the Slack app token privately and never returns it', async () => {
    world = makeWorld()
    const previous = process.env.SOFTDEV_MANAGER_CONFIG
    process.env.SOFTDEV_MANAGER_CONFIG = world.configPath
    delete process.env.SOFTDEV_SLACK_APP_TOKEN
    try {
      const deps = { root: world.journalRoot, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js') }
      const call = (method: string, body?: unknown) =>
        handleConsoleRequest({ method, url: '/api/slack', authorization: 'Bearer secret', ...(body ? { body: JSON.stringify(body) } : {}) }, deps)
      expect(JSON.parse((await call('GET')).body as string)).toMatchObject({ tokenSet: false, status: { state: 'idle' } })
      const saved = await call('POST', { token: 'xapp-1-SECRET-VALUE' })
      expect(saved.status).toBe(200)
      expect(saved.body).not.toContain('SECRET-VALUE')
      expect(JSON.parse(saved.body as string).tokenSet).toBe(true)
      expect(readFileSync(join(dirname(world.configPath), 'slack.env'), 'utf8')).toContain('xapp-1-SECRET-VALUE')
      const audit = (await readAudit(world.journalRoot)).map((event) => JSON.stringify(event)).join('\n')
      expect(audit).toContain('slack.token-set')
      expect(audit).not.toContain('SECRET-VALUE')
      expect((await call('POST', { token: 'xoxb-wrong-kind' })).status).toBe(400)
      expect(JSON.parse((await call('POST', { remove: true })).body as string).tokenSet).toBe(false)
    } finally {
      if (previous === undefined) delete process.env.SOFTDEV_MANAGER_CONFIG
      else process.env.SOFTDEV_MANAGER_CONFIG = previous
    }
  })

  it('C37g creates a Slack channel for a new project and team and archives it when the team is removed', async () => {
    world = makeWorld()
    const previous = { config: process.env.SOFTDEV_MANAGER_CONFIG, app: process.env.SOFTDEV_SLACK_APP_TOKEN, bot: process.env.SOFTDEV_SLACK_BOT_TOKEN }
    process.env.SOFTDEV_MANAGER_CONFIG = world.configPath
    delete process.env.SOFTDEV_SLACK_APP_TOKEN
    delete process.env.SOFTDEV_SLACK_BOT_TOKEN
    try {
      const config = JSON.parse(readFileSync(world.configPath, 'utf8'))
      config.profiles.claude = { ...(config.profiles.claude ?? {}), model: 'sonnet' }
      config.defaultProfile = 'claude'
      writeFileSync(world.configPath, JSON.stringify(config))
      const calls: { method: string; body: Record<string, unknown> }[] = []
      let nextId = 1
      const slackFetch = (async (url: string, init: RequestInit) => {
        const method = String(url).split('/').pop() as string
        const body = JSON.parse(init.body as string)
        calls.push({ method, body })
        if (method === 'conversations.create') {
          return new Response(JSON.stringify(body.name === 'taken-name-team' ? { ok: false, error: 'name_taken' } : { ok: true, channel: { id: `C0CREATED0${nextId++}` } }))
        }
        return new Response(JSON.stringify({ ok: true }))
      }) as unknown as typeof fetch
      const deps = { root: world.journalRoot, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js'), slackFetch }
      const post = (path: string, body: unknown) => handleConsoleRequest({ method: 'POST', url: path, authorization: 'Bearer secret', body: JSON.stringify(body) }, deps)
      const parse = (response: { body: unknown }) => JSON.parse(response.body as string)

      // Slack not set up: nothing is attempted and nothing is said
      const quiet = parse(await post('/api/factory/project', { project: { name: 'Quiet', owner: 'o' } }))
      expect(quiet.warning).toBeUndefined()
      expect(calls).toHaveLength(0)

      // an app token but no bot token: the person is told why no channel was made
      writeSlackToken('xapp-test-token')
      const noBot = parse(await post('/api/factory/project', { project: { name: 'NoBot', owner: 'o' } }))
      expect(noBot.warning).toMatch(/No Slack bot token/)
      expect(calls).toHaveLength(0)

      writeSlackBotToken('xoxb-test-token')
      writeSlackSettings({ inviteUserId: 'U0ABCDEFGH' })
      const created = parse(await post('/api/factory/project', { project: { name: 'Acme', owner: 'o' } }))
      expect(created.warning).toBeUndefined()
      expect(created.project.slackChannel).toBe('C0CREATED01')
      expect(calls[0]).toEqual({ method: 'conversations.create', body: { name: 'acme-project', is_private: false } })
      expect(calls[1]).toEqual({ method: 'conversations.invite', body: { channel: 'C0CREATED01', users: 'U0ABCDEFGH' } })

      const team = parse(await post('/api/factory/team', { projectId: 'acme', team: { name: 'Development' } }))
      expect(team.ok).toBe(true)
      expect(team.warning).toBeUndefined()
      expect(calls.filter((call) => call.method === 'conversations.create')[1].body.name).toBe('acme-development-team')
      expect(calls.filter((call) => call.method === 'conversations.invite')).toHaveLength(2)
      const factory = await readFactory(world.journalRoot)
      expect(factory.projects.find((project) => project.id === 'acme')?.teams[0].settings?.slackChannel).toBe('C0CREATED02')

      // a name already taken: the team is kept and the reason is shown
      await post('/api/factory/project', { project: { name: 'Taken', owner: 'o', id: 'taken' } })
      const taken = parse(await post('/api/factory/team', { projectId: 'taken', team: { name: 'Name', id: 'name' } }))
      expect(taken.ok).toBe(true)
      expect(taken.warning).toMatch(/#taken-name-team already exists/)
      expect((await readFactory(world.journalRoot)).projects.find((project) => project.id === 'taken')?.teams).toHaveLength(1)

      // a channel that failed can be created afterwards, once, for the team that lacks it
      const again = parse(await post('/api/slack/channel', { projectId: 'taken', teamId: 'name' }))
      expect(again.error).toMatch(/already exists/)
      const second = parse(await post('/api/slack/channel', { projectId: 'acme', teamId: 'development' }))
      expect(second.error).toMatch(/already has the Slack channel/)
      expect(parse(await post('/api/slack/channel', { projectId: 'nowhere' })).error).toMatch(/unknown project/)

      // removing the team archives its channel and never claims to delete it
      const removed = parse(await post('/api/factory/team', { projectId: 'acme', delete: 'development' }))
      expect(removed.ok).toBe(true)
      expect(removed.warning).toBeUndefined()
      expect(calls.filter((call) => call.method === 'conversations.archive').map((call) => call.body.channel)).toContain('C0CREATED02')
      expect(calls.some((call) => call.method === 'conversations.delete')).toBe(false)
    } finally {
      for (const [key, value] of [['SOFTDEV_MANAGER_CONFIG', previous.config], ['SOFTDEV_SLACK_APP_TOKEN', previous.app], ['SOFTDEV_SLACK_BOT_TOKEN', previous.bot]] as const) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
  })

  it('C37h saves the Team Manager\'s Slack persona with its settings', async () => {
    world = makeWorld()
    const previous = process.env.SOFTDEV_MANAGER_CONFIG
    process.env.SOFTDEV_MANAGER_CONFIG = world.configPath
    try {
      const workers = join(dirname(world.configPath), 'workers')
      mkdirSync(workers, { recursive: true })
      writeFileSync(join(workers, 'acme-manager.json'), JSON.stringify({ version: 1, role: 'manager', project: 'Acme', projectId: 'acme', teamId: 'development', repos: ['r'], profile: 'claude', model: 'fable', pollSeconds: 30 }))
      await saveProject(world.journalRoot, { name: 'Acme', owner: 'o', repos: ['r'] })
      await saveTeam(world.journalRoot, 'acme', { name: 'Development' })
      const deps = { root: world.journalRoot, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js') }
      const post = await handleConsoleRequest(
        { method: 'POST', url: '/api/factory/team-settings', authorization: 'Bearer secret', body: JSON.stringify({ projectId: 'acme', teamId: 'development', settings: {}, manager: { name: 'acme-manager', displayName: 'TM - Paul', persona: { handle: 'paul', aliases: ['ped'], icon: ':brain:' } } }) },
        deps,
      )
      expect(post.status).toBe(200)
      const got = JSON.parse((await handleConsoleRequest({ method: 'GET', url: '/api/factory/team-settings?projectId=acme&teamId=development', authorization: 'Bearer secret' }, deps)).body as string)
      expect(got.manager.persona).toEqual({ handle: 'paul', aliases: ['ped'], icon: ':brain:' })
      const bad = await handleConsoleRequest(
        { method: 'POST', url: '/api/factory/team-settings', authorization: 'Bearer secret', body: JSON.stringify({ projectId: 'acme', teamId: 'development', settings: {}, manager: { name: 'acme-manager', persona: { handle: 'two words' } } }) },
        deps,
      )
      expect(bad.status).toBe(400)
    } finally {
      if (previous === undefined) delete process.env.SOFTDEV_MANAGER_CONFIG
      else process.env.SOFTDEV_MANAGER_CONFIG = previous
    }
  })

  it('C37i renaming a project renames it in its workers too, and keeps its id', async () => {
    world = makeWorld()
    const previous = process.env.SOFTDEV_MANAGER_CONFIG
    process.env.SOFTDEV_MANAGER_CONFIG = world.configPath
    try {
      const workers = join(dirname(world.configPath), 'workers')
      mkdirSync(workers, { recursive: true })
      const base = { version: 1, project: 'Acme', projectId: 'acme', teamId: 'development', repos: ['r'], profile: 'claude', model: 'fable', pollSeconds: 30 }
      writeFileSync(join(workers, 'acme-manager.json'), JSON.stringify({ ...base, role: 'manager' }))
      writeFileSync(join(workers, 'other.json'), JSON.stringify({ ...base, project: 'Elsewhere', projectId: 'elsewhere' }))
      await saveProject(world.journalRoot, { name: 'Acme', owner: 'o', repos: ['r'] })
      const { writeWorkerState } = await import('../src/core/worker')
      const root = world.journalRoot
      const state = (name: string, project: string, projectId: string, displayName?: string) =>
        writeWorkerState(root, { name, project, projectId, role: 'manager', status: 'stopped', pid: 0, active: [], parked: [], blocked: {}, updatedAt: new Date().toISOString(), ...(displayName ? { displayName } : {}) })
      await state('acme-manager', 'Acme', 'acme', 'Acme Team Manager')
      await state('other', 'Elsewhere', 'elsewhere')
      const deps = { root: world.journalRoot, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js') }
      const res = await handleConsoleRequest(
        { method: 'POST', url: '/api/factory/project', authorization: 'Bearer secret', body: JSON.stringify({ project: { id: 'acme', name: 'Widget', owner: 'o' } }) },
        deps,
      )
      expect(res.status).toBe(200)
      expect((await readFactory(world.journalRoot)).projects[0]).toMatchObject({ id: 'acme', name: 'Widget' })
      expect(JSON.parse(readFileSync(join(workers, 'acme-manager.json'), 'utf8')).project).toBe('Widget')
      expect(JSON.parse(readFileSync(join(workers, 'other.json'), 'utf8')).project).toBe('Elsewhere')
      const { readWorkerState } = await import('../src/core/worker')
      expect(await readWorkerState(world.journalRoot, 'acme-manager')).toMatchObject({ project: 'Widget', displayName: 'Widget Team Manager', projectId: 'acme' })
      expect(await readWorkerState(world.journalRoot, 'other')).toMatchObject({ project: 'Elsewhere' })
      expect((await readAudit(world.journalRoot)).some((event) => event.type === 'project.renamed')).toBe(true)
    } finally {
      if (previous === undefined) delete process.env.SOFTDEV_MANAGER_CONFIG
      else process.env.SOFTDEV_MANAGER_CONFIG = previous
    }
  })

  it('C37l says what to fix before a sprint: tokens, connection, channel, Team Manager, collaborators, board', async () => {
    world = makeWorld()
    const previous = { config: process.env.SOFTDEV_MANAGER_CONFIG, app: process.env.SOFTDEV_SLACK_APP_TOKEN, bot: process.env.SOFTDEV_SLACK_BOT_TOKEN }
    process.env.SOFTDEV_MANAGER_CONFIG = world.configPath
    process.env.SOFTDEV_SLACK_APP_TOKEN = 'xapp-test'
    process.env.SOFTDEV_SLACK_BOT_TOKEN = 'xoxb-test'
    try {
      const workers = join(dirname(world.configPath), 'workers')
      mkdirSync(workers, { recursive: true })
      const base = { version: 1, projectId: 'widget', project: 'Widget', teamId: 'software', repos: ['r'], profile: 'claude', model: 'sonnet', pollSeconds: 30, maxActive: 1, maxWorking: 1 }
      writeFileSync(join(workers, 'tm.json'), JSON.stringify({ ...base, role: 'manager' }))
      writeFileSync(join(workers, 'dev.json'), JSON.stringify(base))
      await saveProject(world.journalRoot, { id: 'widget', name: 'Widget', owner: 'o', repos: ['r'] })
      await saveTeam(world.journalRoot, 'widget', { id: 'software', name: 'Software' })
      await saveTeam(world.journalRoot, 'widget', { id: 'design', name: 'Design' })
      await saveTeamSettings(world.journalRoot, 'widget', 'software', { slackChannel: 'CTEAM00001' })
      const state = (name: string, role: 'issues' | 'manager', status: 'running' | 'paused') => ({ name, project: 'Widget', projectId: 'widget', teamId: 'software', role, status, pid: process.pid, active: [], parked: [], blocked: {}, updatedAt: new Date().toISOString() })
      await writeWorkerState(world.journalRoot, state('tm', 'manager', 'running'))
      await writeWorkerState(world.journalRoot, state('dev', 'issues', 'paused'))
      const slackFetch = (async (url: string | URL | Request) => ({ json: async () => (String(url).endsWith('conversations.info') ? { ok: true, channel: { name: 'widget-software-team', is_member: false } } : { ok: true }) })) as unknown as typeof fetch
      const deps = { root: world.journalRoot, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js'), slackFetch }
      const got = await handleConsoleRequest({ method: 'GET', url: '/api/readiness?projectId=widget', authorization: 'Bearer secret' }, deps)
      expect(got.status).toBe(200)
      const { checks } = JSON.parse(got.body as string) as { checks: { id: string; state: string; detail: string }[] }
      const by = (id: string) => checks.find((entry) => entry.id === id)!
      expect(by('slack-tokens').state).toBe('ok')
      expect(by('slack-connected').state).toBe('bad')
      expect(by('channel-software')).toMatchObject({ state: 'bad' })
      expect(by('channel-software').detail).toContain('/invite')
      expect(by('tm-software').state).toBe('ok')
      expect(by('escalate-software').state).toBe('bad')
      expect(by('escalate-software').detail).toContain('project channel is not set')
      expect(by('models-software')).toMatchObject({ state: 'warn', detail: expect.stringContaining("sonnet reviews work it wrote (dev): the Team Manager's review (tm).") })
      expect(by('collab-dev').state).toBe('warn')
      expect(by('collab-dev').detail).toContain('paused')
      expect(by('board').state).toBe('warn')
      expect(by('repo-rules').state).toBe('warn')
      expect(by('unused-design')).toMatchObject({ state: 'ok', detail: expect.stringContaining('Not in use') })
      const unknown = await handleConsoleRequest({ method: 'GET', url: '/api/readiness?projectId=nope', authorization: 'Bearer secret' }, deps)
      expect(unknown.status).toBe(400)
    } finally {
      for (const [key, value] of [['SOFTDEV_MANAGER_CONFIG', previous.config], ['SOFTDEV_SLACK_APP_TOKEN', previous.app], ['SOFTDEV_SLACK_BOT_TOKEN', previous.bot]] as const) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
  })

  it('C37j gives every collaborator its own Configuration page, listed under its team', () => {
    const page = consolePage()
    expect(page).toContain('function collaboratorPane')
    expect(page).toContain("'collab:' + team.id + ':' + worker.name")
    expect(page).toContain('lvl3')
    expect(page).toContain('data-collab-save')
    expect(page).toContain('saveCollaborator')
    expect(page).toContain('cwScopeHost')
    expect(page).toContain('function mountWorkerPanes')
    expect(page).not.toContain('data-collab-advanced')
    expect(page).toContain('data-collab-delete')
    expect(page).toContain('cwPersonaHandle')
    expect(page).not.toContain('data-config-worker-save')
    expect(page).toContain('cwPersonaAliases')
    expect(page).toContain('function readinessCard')
    expect(page).toContain('/api/readiness')
    expect(page).toContain('tmPersonaAliases')
    expect(page).not.toContain('cwPersonaName')
  })

  it('C37b shows a Team Manager and one-issue collaborators instead of a Work zone', () => {
    const page = consolePage()
    expect(page).not.toContain('data-section="work"')
    expect(page).toContain('function managerItem')
    expect(page).toContain('function collaboratorItem')
    expect(page).toContain('data-team-new-manager')
    expect(page).toContain('Not on a contributor')
  })

  it('C37c teams collapse, a Team Manager starts sessions of its team, and Configuration follows the composition', () => {
    const page = consolePage()
    expect(page).toContain('softdev-teams-collapsed')
    expect(page).toContain('data-team-manager-session')
    expect(page).toContain('function teamSessionsFor')
    expect(page).toContain('data-config-scope')
    expect(page).toContain('Reset to default')
    expect(page).toContain('Contributors')
    expect(page).not.toContain('data-config-tab')
    expect(page).toContain('data-team-head')
    expect(page).toContain('data-team-settings')
    expect(page).toContain('data-config-project-toggle')
    expect(page).toContain('function switchProjectKeepView')
    expect(page).toContain('function pipelinesCard')
    expect(page).toContain('data-worker-duplicate')
    expect(page).toContain('function slackCard')
    expect(page).toContain('function refreshSlackStatus')
    expect(page).toContain('saveSlackBot')
    expect(page).toContain('data-slack-create')
    expect(page).toContain('.no-dirty')
    expect(page).toContain('workerPersonaHandle')
    expect(page).toContain('tmPersonaHandle')
    expect(page).toContain('saveSlackToken')
    expect(page).toContain('tmSlack')
    expect(page).toContain('/api/worker-pipelines')
    expect(page).toContain('data-pipe-act')
    expect(page).toContain('pipeSvg')
  })

  it('C38 shows a live run that already handed off', () => {
    const page = consolePage()
    expect(page).toContain('function handoffDetail')
    expect(page).toContain('handed off to ')
    expect(page).toContain('effective.handoff')
    expect(page).toContain("state = 'handed off'")
    expect(page).toContain('session finishing for ')
  })

  it('C40 serves the transcript of an ended PM session', async () => {
    world = makeWorld()
    const journal = new Journal(world.journalRoot)
    const run = await journal.createGenericRun({
      kind: 'generic',
      sessionId: 'pm-ended',
      cwd: '/repo',
      name: 'PM · o/r#42 · Test',
      project: 'Acme',
      startedAt: '2026-11-17T09:20:00.000Z',
      endedAt: '2026-11-17T09:30:00.000Z',
    })
    const transcript = join(
      process.env.CLAUDE_CONFIG_DIR as string,
      'projects',
      encodeProjectDir('/repo'),
      'pm-ended.jsonl',
    )
    mkdirSync(dirname(transcript), { recursive: true })
    writeFileSync(
      transcript,
      [
        JSON.stringify({ type: 'user', message: { content: 'Fix the failing test.' } }),
        JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'I will update the fixture.' }] } }),
        '',
      ].join('\n'),
    )
    const deps = { root: world.journalRoot, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js') }
    const response = await handleConsoleRequest(
      {
        method: 'GET',
        url: `/api/transcript?runId=${run.runId}`,
        authorization: 'Bearer secret',
      },
      deps,
    )
    expect(response.status).toBe(200)
    expect(response.body).toContain('**You:** Fix the failing test.')
    expect(response.body).toContain('I will update the fixture.')
  })

  it('C41 serves delivery metrics and the dashboard filters', async () => {
    world = makeWorld()
    const journal = new Journal(world.journalRoot)
    await journal.writeIssue('o', 'r', 42, {
      tracked: true,
      paused: false,
      title: 'An issue',
      overrides: {},
      state: 'OPEN',
      labels: ['agent:ready-to-test'],
    })
    const deps = { root: world.journalRoot, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js') }
    const response = await handleConsoleRequest(
      { method: 'GET', url: '/api/metrics?days=7', authorization: 'Bearer secret' },
      deps,
    )
    expect(response.status).toBe(200)
    const body = JSON.parse(response.body as string) as {
      sessions: unknown
      completions: unknown
      charts: { throughput?: string; stageDurations?: string }
    }
    expect(body).toHaveProperty('sessions')
    expect(body).toHaveProperty('completions')
    expect(body.charts.throughput).toContain('<svg')
    const page = consolePage()
    expect(page).toContain('id="dashDays"')
    expect(page).toContain('id="dashRepo"')
    expect(page).toContain('chart-tip')
    expect(page).toContain('loadMetrics')
    expect(page).toContain('Median cycle')
  })

  it('C4 routes authenticated per-issue stop through the owner channel', async () => {
    world = makeWorld()
    const deps = { root: world.journalRoot, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js') }
    const stopped = await handleConsoleRequest(
      {
        method: 'POST',
        url: '/api/issues/stop',
        authorization: 'Bearer secret',
        body: JSON.stringify({ issue: 'o/r#42' }),
      },
      deps,
    )
    expect(stopped.status).toBe(400)
    expect(stopped.body).toContain('softdev-manager is not running')
  })

  it('C29 exposes the selection snapshot, planner decision and unblock action', async () => {
    world = makeWorld()
    await writeWorkerState(world.journalRoot, {
      name: 'acme',
      project: 'Acme',
      status: 'running',
      pid: process.pid,
      active: [],
      parked: [],
      blocked: { 'o/r#41': ['o/r#40'] },
      blockedChecks: {
        'o/r#41': { at: '2026-11-17T10:00:00.000Z', dependencies: [{ issue: 'o/r#40', merged: false }] },
      },
      plannerCooldownUntil: new Date(Date.now() + 60_000).toISOString(),
      updatedAt: '2026-11-17T10:00:00.000Z',
    })
    await writeSelection(world.journalRoot, 'acme', {
      version: 1,
      at: '2026-11-17T10:00:00.000Z',
      open: 2,
      candidates: [{ issue: 'o/r#42', title: 'Next', stage: 'Test' }],
      excluded: [{ issue: 'o/r#41', title: 'Dependent', reason: 'dependency-blocked', detail: 'o/r#40' }],
    })
    await writePlannerDecision(world.journalRoot, 'acme', {
      status: 'selected',
      startedAt: '2026-11-17T09:59:00.000Z',
      finishedAt: '2026-11-17T09:59:30.000Z',
      timeoutMs: 180_000,
      profile: 'claude',
      model: 'claude-opus-5-5',
      effort: 'medium',
      promptSource: 'default',
      prompt: 'choose an issue',
      issue: 'o/r#42',
      reason: 'next',
      dependencies: [],
      durationMs: 30_000,
      usage: { costUsd: 0.25 },
    })
    const deps = { root: world.journalRoot, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js') }

    const response = await handleConsoleRequest(
      { method: 'GET', url: '/api/worker?name=acme', authorization: 'Bearer secret' },
      deps,
    )
    expect(response.status).toBe(200)
    const body = JSON.parse(response.body as string) as {
      selection?: { open: number; candidates: { issue: string }[] }
      plannerDecision?: { status: string; profile: string; model: string }
      worker: { blocked: Record<string, string[]> }
    }
    expect(body.selection).toMatchObject({ open: 2, candidates: [{ issue: 'o/r#42' }] })
    expect(body.plannerDecision).toMatchObject({
      status: 'selected',
      profile: 'claude',
      model: 'claude-opus-5-5',
    })
    expect(body.worker.blocked['o/r#41']).toEqual(['o/r#40'])

    const page = consolePage()
    expect(page).toContain('data-worker-unblock')
    expect(page).toContain('workerSelectionHtml')
    expect(page).toContain('Choice: Claude planner session')
    expect(page).toContain('Closed assignments · ')
    expect(page).toContain('worker-closed-note')
    expect(page).toContain('workerPlannerProfile')
    expect(page).toContain('workerPlannerModel')
    expect(page).toContain('workerPlannerEffort')
    expect(page).toContain('Same as worker')
    expect(page).toContain('No issue is eligible')
    expect(page).toContain('All working slots are in use')
    expect(page).toContain('working assignment')
    expect(page).toContain('those do not hold a slot')
    expect(page).toContain('wstats')
    expect(page).toContain('a.live !== b.live')
    expect(page).toContain('pmPast.map(pmCard)')
    expect(page).not.toContain('pmGroups.slice(0, 8)')
    expect(page).toContain('Resume run')
    expect(page).toContain('Restart stage')
    expect(page).toContain('actionStatus')
    expect(page).toContain('Resuming…')
    expect(page).toContain("issueAction('resume'")
    expect(page).toContain("issueAction('restart'")
    expect(page).toContain("issueAction('continue'")
    expect(() => new Script(/<script>([\s\S]*)<\/script>/.exec(page)?.[1] ?? '')).not.toThrow()

    const unauth = await handleConsoleRequest(
      { method: 'POST', url: '/api/workers/acme/unblock', body: JSON.stringify({ issue: 'o/r#41' }) },
      deps,
    )
    expect(unauth.status).toBe(401)

    const invalid = await handleConsoleRequest(
      {
        method: 'POST',
        url: '/api/workers/acme/unblock',
        authorization: 'Bearer secret',
        body: JSON.stringify({ issue: 'not-a-ref' }),
      },
      deps,
    )
    expect(invalid.status).toBe(400)

    const unblocked = await handleConsoleRequest(
      {
        method: 'POST',
        url: '/api/workers/acme/unblock',
        authorization: 'Bearer secret',
        body: JSON.stringify({ issue: 'o/r#41' }),
      },
      deps,
    )
    expect(unblocked.status).toBe(200)
    const state = await readWorkerState(world.journalRoot, 'acme')
    expect(state?.blocked).toEqual({})
    expect(state?.blockedChecks).toEqual({})
    expect(state?.plannerCooldownUntil).toBeUndefined()
    const events = await readAudit(world.journalRoot, { worker: 'acme' })
    expect(events.find((event) => event.type === 'planner.unblocked')).toMatchObject({
      actor: 'user',
      issue: 'o/r#41',
    })

    const again = await handleConsoleRequest(
      {
        method: 'POST',
        url: '/api/workers/acme/unblock',
        authorization: 'Bearer secret',
        body: JSON.stringify({ issue: 'o/r#41' }),
      },
      deps,
    )
    expect(again.status).toBe(400)
    expect(again.body).toContain('not blocked')
  })

  it('C30 reports a dead worker pid as stopped, not as an error', async () => {
    world = makeWorld()
    await writeWorkerState(world.journalRoot, {
      name: 'acme',
      project: 'Acme',
      status: 'running',
      pid: 2_000_000_000,
      active: [],
      parked: [],
      blocked: {},
      updatedAt: '2026-11-17T10:00:00.000Z',
    })
    const response = await handleConsoleRequest(
      {
        method: 'GET',
        url: '/api/worker?name=acme',
        authorization: 'Bearer secret',
      },
      { root: world.journalRoot, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js') },
    )
    expect(response.status).toBe(200)
    const body = JSON.parse(response.body as string) as { worker: { status: string; error?: string } }
    expect(body.worker.status).toBe('stopped')
    expect(body.worker.error).toBeUndefined()
  })
})


describe('issue run actions', () => {
  it('C33 routes resume and continue through the owner channel instead of 404', async () => {
    world = makeWorld()
    const deps = { root: world.journalRoot, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js') }
    for (const action of ['resume', 'continue']) {
      const response = await handleConsoleRequest(
        {
          method: 'POST',
          url: '/api/issues/' + action,
          authorization: 'Bearer secret',
          body: JSON.stringify({ issue: 'o/r#42' }),
        },
        deps,
      )
      expect(response.status).toBe(400)
      expect(response.body).toContain('not running')
    }
  })
})

describe('MCP connections', () => {
  it('C35 exposes MCP health and the reconnect action', async () => {
    world = makeWorld()
    const health = {
      at: '2026-11-17T10:00:00.000Z',
      servers: [
        {
          name: 'figma-local',
          target: 'https://mcp.figma.com/mcp',
          transport: 'HTTP',
          state: 'connected' as const,
          detail: '✔ Connected',
        },
      ],
    }
    const deps = {
      root: world.journalRoot,
      token: 'secret',
      entry: join(process.cwd(), 'dist', 'cli.js'),
      mcpHealth: async () => health,
    }
    const response = await handleConsoleRequest(
      { method: 'GET', url: '/api/mcp', authorization: 'Bearer secret' },
      deps,
    )
    expect(response.status).toBe(200)
    expect((JSON.parse(response.body as string) as { health: unknown }).health).toEqual(health)

    const missing = await handleConsoleRequest(
      { method: 'POST', url: '/api/mcp/reconnect', authorization: 'Bearer secret', body: '{}' },
      deps,
    )
    expect(missing.status).toBe(400)
    expect(missing.body).toContain('runIds or all')

    const idle = await handleConsoleRequest(
      {
        method: 'POST',
        url: '/api/mcp/reconnect',
        authorization: 'Bearer secret',
        body: JSON.stringify({ all: true }),
      },
      deps,
    )
    expect(idle.status).toBe(400)
    expect(idle.body).toContain('no live sessions')

    const page = consolePage()
    const app = readFileSync(join(process.cwd(), 'resources', 'settings', 'settings.js'), 'utf8')
    expect(app).toContain('MCP servers')
    expect(app).toContain('Reconnect idle sessions')
    expect(app).toContain("post('/api/mcp/reconnect'")
    expect(page).toContain('data-pm-reconnect')
    expect(app).toContain('claude mcp login')
  })
})

describe('issue pause intent', () => {
  it('C34 exposes paused while the current run is still live', async () => {
    world = makeWorld()
    await new Journal(world.journalRoot).writeIssue('o', 'r', 42, {
      tracked: true,
      paused: true,
      title: 'Finishing then stopping',
      overrides: {},
      state: 'OPEN',
      labels: ['stage:test'],
    })
    await writeOwner(world.journalRoot, 'serve')
    await writeOwnerView(world.journalRoot, {
      version: 1,
      at: '2026-11-17T10:00:00.000Z',
      pid: process.pid,
      issues: [
        {
          issue: 'o/r#42',
          tracked: true,
          paused: true,
          status: 'running',
          color: 'green',
          stage: 'Test',
          runId: '20261117T100000Z-test',
          lastPollAt: '2026-11-17T09:59:58.000Z',
        },
      ],
    })
    const deps = { root: world.journalRoot, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js') }
    const state = await handleConsoleRequest(
      { method: 'GET', url: '/api/state', authorization: 'Bearer secret' },
      deps,
    )
    const body = JSON.parse(state.body as string) as {
      issues: { effective?: { status: string; paused?: boolean } }[]
    }
    expect(body.issues[0].effective).toMatchObject({ status: 'running', paused: true })
    const page = consolePage()
    expect(page).toContain('effective.paused')
    expect(page).toContain('pausing after this step')
    expect(page).toContain("action === 'pause' ? 'Pausing after this step.'")
    expect(page).toContain('clearActionStatus')
    expect(page).toContain('canResume')
    expect(page).toContain('latestRun.outcome')
  })
})
