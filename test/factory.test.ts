import { afterEach, describe, expect, it, onTestFinished } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { handleConsoleRequest } from '../src/core/console'
import {
  commonParent,
  defaultPmTriggerPrompt,
  defaultTeamId,
  deleteProject,
  deleteTeam,
  findProject,
  placeWorkers,
  projectRootPath,
  readFactory,
  readPmSettings,
  writePmSettings,
  saveProject,
  saveTeam,
} from '../src/core/factory'
import { processRequests, writeOwner, type Request } from '../src/core/requests'
import { Journal } from '../src/core/journal'
import { writeWorkerState } from '../src/core/worker'
import { makeWorld } from './helpers'

let root: string | undefined

function makeRoot(): string {
  root = mkdtempSync(join(tmpdir(), 'sdm-factory-'))
  return root
}

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true })
  root = undefined
})

describe('factory projects and teams', () => {
  it('F1 derives a project and team placement from existing worker configs', () => {
    const empty = { version: 1 as const, projects: [], updatedAt: new Date().toISOString() }
    const placed = placeWorkers(empty, [
      {
        name: 'developer-1',
        project: 'Acme',
        role: 'issues',
        repos: ['acme-org/api'],
      },
      {
        name: 'advisor',
        project: 'Acme',
        role: 'advisor',
        repos: ['acme-org/api'],
      },
    ])
    expect(placed.changed).toBe(true)
    expect(placed.factory.projects).toHaveLength(1)
    const project = placed.factory.projects[0]
    expect(project.id).toBe('acme')
    expect(project.owner).toBe('acme-org')
    expect(project.repos).toEqual(['acme-org/api'])
    // an Advisor is outside the company: it gets no team
    expect(project.teams.map((team) => team.id)).toEqual(['development'])
    expect(defaultTeamId('issues')).toBe('development')
    expect(defaultTeamId('advisor')).toBe('advisory')

    const again = placeWorkers(placed.factory, [
      { name: 'developer-1', project: 'Acme', role: 'issues', repos: ['acme-org/api'] },
    ])
    expect(again.changed).toBe(false)
  })

  it('F2 saves projects and teams, validates ids, and refuses unknown references', async () => {
    const dir = makeRoot()
    const project = await saveProject(dir, {
      id: 'demo',
      name: 'Demo',
      owner: 'acme',
      repos: ['acme/app', 'acme/docs', 'acme/app'],
    })
    expect(project.repos).toEqual(['acme/app', 'acme/docs'])
    expect(findProject(await readFactory(dir), 'Demo')?.id).toBe('demo')

    const team = await saveTeam(dir, 'demo', { name: 'Core Development', description: 'Backend' })
    expect(team.id).toBe('core-development')
    expect((await readFactory(dir)).projects[0].teams).toEqual([expect.objectContaining({ id: 'core-development' })])

    await expect(saveProject(dir, { id: '..', name: 'Bad', owner: 'acme' })).rejects.toThrow('project.id')
    await expect(saveTeam(dir, 'missing', { name: 'Core' })).rejects.toThrow('unknown project')
    await expect(saveTeam(dir, 'demo', { name: '..' })).rejects.toThrow('team.id')

    await deleteTeam(dir, 'demo', 'core-development')
    expect((await readFactory(dir)).projects[0].teams).toEqual([])
    await deleteProject(dir, 'demo')
    expect((await readFactory(dir)).projects).toEqual([])
  })

  it('F5 joins short repository names and merges projects that share an owner', () => {
    const existing = {
      version: 1 as const,
      updatedAt: new Date().toISOString(),
      projects: [
        {
          id: 'acme',
          name: 'Acme',
          owner: 'Acme',
          repos: ['api'],
          teams: [{ id: 'development', name: 'Development', createdAt: new Date().toISOString() }],
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        {
          id: 'acme-org',
          name: 'acme-org',
          owner: 'acme-org',
          repos: ['acme-org/api'],
          teams: [{ id: 'advisory', name: 'Advisory', createdAt: new Date().toISOString() }],
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ],
    }
    const placed = placeWorkers(existing, [
      { name: 'acme', project: 'Acme', role: 'issues', repos: ['api', 'widgets'] },
      { name: 'advisor', project: 'acme-org', role: 'advisor', repos: ['acme-org/api'] },
    ])
    expect(placed.changed).toBe(true)
    expect(placed.factory.projects).toHaveLength(1)
    const project = placed.factory.projects[0]
    expect(project.owner).toBe('acme-org')
    expect(project.repos).toContain('acme-org/api')
    expect(project.teams.map((team) => team.id).sort()).toEqual(['advisory', 'development'])
  })

  it('F6 starts a PM session through the owner request channel', async () => {
    const dir = makeRoot()
    const previous = process.env.SOFTDEV_MANAGER_CONFIG
    process.env.SOFTDEV_MANAGER_CONFIG = join(dir, 'config.json')
    writeFileSync(process.env.SOFTDEV_MANAGER_CONFIG, JSON.stringify({ repos: [], profiles: { claude: {} }, defaultProfile: 'claude' }))
    try {
      const project = await saveProject(dir, { id: 'demo', name: 'Demo', owner: 'acme', repos: ['acme/app'] })
      const deps = { root: dir, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js') }
      await writeOwner(dir, 'serve')
      let captured: Request | undefined
      const timer = setInterval(() => {
        void processRequests(dir, async (request) => {
          captured = request
          return 'started'
        })
      }, 10)
      try {
        const response = await handleConsoleRequest(
          {
            method: 'POST',
            url: '/api/factory/pm',
            authorization: 'Bearer secret',
            body: JSON.stringify({ project: project.id }),
          },
          deps,
        )
        expect(response.status).toBe(200)
        expect(JSON.parse(response.body as string)).toMatchObject({ ok: true, message: 'started' })
      } finally {
        clearInterval(timer)
      }
      expect(captured?.action).toBe('generic')
      expect(captured?.generic).toMatchObject({ project: 'demo', profile: 'claude' })
      expect(captured?.generic?.cwd).toBe(process.cwd())
      expect(captured?.generic?.prompt).toBeUndefined()
      expect(captured?.generic?.permissionMode).toBeUndefined()
    } finally {
      if (previous === undefined) delete process.env.SOFTDEV_MANAGER_CONFIG
      else process.env.SOFTDEV_MANAGER_CONFIG = previous
    }
  })

  it('F6b a PM session started under another provider does not inherit the saved provider\'s model', async () => {
    const dir = makeRoot()
    const previous = process.env.SOFTDEV_MANAGER_CONFIG
    process.env.SOFTDEV_MANAGER_CONFIG = join(dir, 'config.json')
    writeFileSync(
      process.env.SOFTDEV_MANAGER_CONFIG,
      JSON.stringify({
        repos: [],
        profiles: { claude: {}, ollama: { env: { ANTHROPIC_BASE_URL: 'https://ollama.com' }, model: 'glm-5.3-flash', effort: 'low' } },
        defaultProfile: 'claude',
      }),
    )
    try {
      const project = await saveProject(dir, { id: 'demo', name: 'Demo', owner: 'acme', repos: ['acme/app'] })
      await writePmSettings(dir, { profile: 'ollama', model: 'deepseek-v4.1-flash:cloud[1m]', effort: 'medium' })
      const deps = { root: dir, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js') }
      await writeOwner(dir, 'serve')
      const captured: Request[] = []
      const timer = setInterval(() => {
        void processRequests(dir, async (request) => {
          captured.push(request)
          return 'started'
        })
      }, 10)
      try {
        for (const profile of ['claude', 'ollama', undefined]) {
          const response = await handleConsoleRequest(
            { method: 'POST', url: '/api/factory/pm', authorization: 'Bearer secret', body: JSON.stringify({ project: project.id, ...(profile ? { profile } : {}) }) },
            deps,
          )
          expect(response.status).toBe(200)
        }
      } finally {
        clearInterval(timer)
      }
      // Claude was chosen: no model or effort carried over from the Ollama defaults.
      expect(captured[0].generic).toMatchObject({ profile: 'claude' })
      expect(captured[0].generic?.model).toBeUndefined()
      expect(captured[0].generic?.effort).toBeUndefined()
      // The saved provider keeps its saved model, whether chosen or implied.
      expect(captured[1].generic).toMatchObject({ profile: 'ollama', model: 'deepseek-v4.1-flash:cloud[1m]', effort: 'medium' })
      expect(captured[2].generic).toMatchObject({ profile: 'ollama', model: 'deepseek-v4.1-flash:cloud[1m]', effort: 'medium' })
    } finally {
      if (previous === undefined) delete process.env.SOFTDEV_MANAGER_CONFIG
      else process.env.SOFTDEV_MANAGER_CONFIG = previous
    }
  })

  it('F7 resumes and deletes a PM session through the console API', async () => {
    const dir = makeRoot()
    const deps = { root: dir, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js') }
    const journal = new Journal(dir)
    const meta = await journal.createGenericRun({
      kind: 'generic',
      sessionId: '33333333-3333-4333-8333-333333333333',
      cwd: '/tmp',
      name: 'PM · Demo · 09:00',
      project: 'demo',
      startedAt: '2026-11-13T09:00:00.000Z',
      endedAt: '2026-11-13T09:10:00.000Z',
    })
    await writeOwner(dir, 'serve')
    let captured: Request | undefined
    const timer = setInterval(() => {
      void processRequests(dir, async (request) => {
        captured = request
        return 'resumed'
      })
    }, 10)
    try {
      const response = await handleConsoleRequest(
        {
          method: 'POST',
          url: '/api/pm/resume',
          authorization: 'Bearer secret',
          body: JSON.stringify({ runId: meta.runId }),
        },
        deps,
      )
      expect(response.status).toBe(200)
      expect(JSON.parse(response.body as string)).toMatchObject({ ok: true, message: 'resumed' })
    } finally {
      clearInterval(timer)
    }
    expect(captured?.action).toBe('resume-generic')
    expect(captured?.genericResume).toEqual({ runId: meta.runId })

    const deleted = await handleConsoleRequest(
      {
        method: 'POST',
        url: '/api/pm/delete',
        authorization: 'Bearer secret',
        body: JSON.stringify({ runId: meta.runId }),
      },
      deps,
    )
    expect(deleted.status).toBe(200)
    await expect(journal.readGenericRun(meta.runId)).rejects.toThrow()
  })

  it('F11 renames all runs of a PM session through the console API', async () => {
    const dir = makeRoot()
    const deps = { root: dir, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js') }
    const journal = new Journal(dir)
    const first = await journal.createGenericRun({
      kind: 'generic',
      sessionId: '11111111-1111-4111-8111-111111111111',
      cwd: '/tmp',
      name: 'PM · old',
      project: 'demo',
      startedAt: '2026-11-13T09:00:00.000Z',
      endedAt: '2026-11-13T09:10:00.000Z',
    })
    const second = await journal.createGenericRun({
      kind: 'generic',
      sessionId: '22222222-2222-4222-8222-222222222222',
      cwd: '/tmp',
      name: 'PM · old',
      project: 'demo',
      startedAt: '2026-11-13T10:00:00.000Z',
      endedAt: '2026-11-13T10:10:00.000Z',
    })
    const renamed = await handleConsoleRequest(
      {
        method: 'POST',
        url: '/api/pm/rename',
        authorization: 'Bearer secret',
        body: JSON.stringify({ runIds: [first.runId, second.runId], name: 'PM · sprint triage' }),
      },
      deps,
    )
    expect(renamed.status).toBe(200)
    expect((await journal.readGenericRun(first.runId)).name).toBe('PM · sprint triage')
    expect((await journal.readGenericRun(second.runId)).name).toBe('PM · sprint triage')
  })

  it('F8b stores what PM sessions load, and null goes back to the default', async () => {
    const dir = makeRoot()
    await writePmSettings(dir, { mcp: ['notion-local'], disablePlugins: ['figma'] })
    expect(await readPmSettings(dir)).toMatchObject({ mcp: ['notion-local'], disablePlugins: ['figma'] })
    await writePmSettings(dir, { auto: true })
    expect(await readPmSettings(dir)).toMatchObject({ mcp: ['notion-local'], auto: true })
    await writePmSettings(dir, { mcp: [] })
    expect((await readPmSettings(dir)).mcp).toEqual([])
    await writePmSettings(dir, { mcp: null, disablePlugins: null })
    const cleared = await readPmSettings(dir)
    expect(cleared.mcp).toBeUndefined()
    expect(cleared.disablePlugins).toBeUndefined()
  })

  it('F8 stores PM mode, auto-start and trigger prompts in pm.json', async () => {
    const dir = makeRoot()
    await writePmSettings(dir, {
      auto: true,
      autoStart: true,
      triggers: {
        humanReview: { prompt: 'Review {issue}', autoPrompt: 'Merge {issue}' },
        needsHuman: { prompt: 'Help {issue}', autoPrompt: 'Act on {issue}' },
      },
    })
    const settings = await readPmSettings(dir)
    expect(settings).toMatchObject({ auto: true, autoStart: true })
    expect(settings.triggers?.humanReview).toEqual({ prompt: 'Review {issue}', autoPrompt: 'Merge {issue}' })
    await writePmSettings(dir, { auto: false })
    expect((await readPmSettings(dir)).triggers?.needsHuman?.autoPrompt).toBe('Act on {issue}')
  })

  it('F8b full-auto prompts point at the repository rules instead of restating them', () => {
    const review = defaultPmTriggerPrompt('humanReview', true)
    expect(review).toContain('Review and acceptance rules')
    expect(review).toContain('gh pr review --comment')
    expect(review).not.toContain('Merge a ready pull request')
    expect(defaultPmTriggerPrompt('needsHuman', true)).toContain('Waiting rules')
    expect(defaultPmTriggerPrompt('humanReview', false)).toContain('Advise only')
  })

  it('F9 derives the PM working directory from the project root, never one repository', async () => {
    const dir = makeRoot()
    const project = await saveProject(dir, {
      id: 'acme',
      name: 'Acme',
      owner: 'acme-org',
      repos: ['acme-org/api', 'acme-org/widgets'],
    })
    const repos = [
      { path: '/home/me/dev/acme/api', nameWithOwner: 'acme-org/api', name: 'api' },
      { path: '/home/me/dev/acme/widgets', nameWithOwner: 'acme-org/widgets', name: 'widgets' },
      { path: '/home/me/dev/other/app', nameWithOwner: 'acme/app', name: 'app' },
    ]
    expect(project.rootPath).toBeUndefined()
    expect(projectRootPath(project, repos, '/fallback')).toBe('/home/me/dev/acme')
    expect(commonParent(['/home/me/dev/acme/api'])).toBe('/home/me/dev/acme')
    expect(projectRootPath({ ...project, rootPath: '~/dev/acme' }, [], '/fallback')).toBe(
      join(homedir(), 'dev', 'acme'),
    )
    expect(projectRootPath(project, [], '/fallback')).toBe('/fallback')

    const rooted = await saveProject(dir, {
      id: 'acme',
      name: 'Acme',
      owner: 'acme-org',
      rootPath: '/srv/acme',
    })
    expect(projectRootPath(rooted, repos, '/fallback')).toBe('/srv/acme')
    expect((await readFactory(dir)).projects[0].rootPath).toBe('/srv/acme')

    await saveProject(dir, { id: 'acme', name: 'Acme', owner: 'acme-org', rootPath: '' })
    expect((await readFactory(dir)).projects[0].rootPath).toBeUndefined()
  })

  it('F10 starts PM sessions in the project root, not in one repository', async () => {
    const world = makeWorld()
    const previousConfig = process.env.SOFTDEV_MANAGER_CONFIG
    const previousGh = process.env.FAKE_GH_STATE
    process.env.SOFTDEV_MANAGER_CONFIG = world.configPath
    process.env.FAKE_GH_STATE = world.ghStatePath
    try {
      const deps = {
        root: world.journalRoot,
        token: 'secret',
        entry: join(process.cwd(), 'dist', 'cli.js'),
        ghPath: world.ghPath,
      }
      await saveProject(world.journalRoot, { id: 'demo', name: 'Demo', owner: 'o', repos: ['o/r'] })
      await writeOwner(world.journalRoot, 'serve')
      const captured: Request[] = []
      const timer = setInterval(() => {
        void processRequests(world.journalRoot, async (request) => {
          captured.push(request)
          return 'started'
        })
      }, 10)
      const start = async () => {
        const response = await handleConsoleRequest(
          {
            method: 'POST',
            url: '/api/factory/pm',
            authorization: 'Bearer secret',
            body: JSON.stringify({ project: 'demo' }),
          },
          deps,
        )
        expect(response.status).toBe(200)
      }
      try {
        await start()
        expect(captured.at(-1)?.generic?.cwd).toBe(dirname(world.repoPath))
        await saveProject(world.journalRoot, {
          id: 'demo',
          name: 'Demo',
          owner: 'o',
          rootPath: world.root,
        })
        await start()
        expect(captured.at(-1)?.generic?.cwd).toBe(world.root)
      } finally {
        clearInterval(timer)
      }
    } finally {
      world.cleanup()
      if (previousConfig === undefined) delete process.env.SOFTDEV_MANAGER_CONFIG
      else process.env.SOFTDEV_MANAGER_CONFIG = previousConfig
      if (previousGh === undefined) delete process.env.FAKE_GH_STATE
      else process.env.FAKE_GH_STATE = previousGh
    }
  })

  it('F4 exposes factories through the console API and protects projects in use', async () => {
    const base = makeRoot()
    // The journal root the worker functions resolve must be the one the console reads.
    const savedData = process.env.XDG_DATA_HOME
    process.env.XDG_DATA_HOME = join(base, 'xdg')
    const dir = join(base, 'xdg', 'softdev-manager')
    mkdirSync(dir, { recursive: true })
    onTestFinished(() => {
      if (savedData === undefined) delete process.env.XDG_DATA_HOME
      else process.env.XDG_DATA_HOME = savedData
    })
    // A new team gets its Team Manager, which needs a provider and model from the user config.
    const savedConfig = process.env.SOFTDEV_MANAGER_CONFIG
    mkdirSync(join(base, 'cfg'), { recursive: true })
    writeFileSync(join(base, 'cfg', 'config.json'), JSON.stringify({ repos: [], profiles: { claude: { model: 'sonnet' } }, defaultProfile: 'claude' }))
    process.env.SOFTDEV_MANAGER_CONFIG = join(base, 'cfg', 'config.json')
    onTestFinished(() => {
      if (savedConfig === undefined) delete process.env.SOFTDEV_MANAGER_CONFIG
      else process.env.SOFTDEV_MANAGER_CONFIG = savedConfig
    })
    const deps = { root: dir, token: 'secret', entry: join(process.cwd(), 'dist', 'cli.js') }
    const auth = { authorization: 'Bearer secret' }

    const created = await handleConsoleRequest(
      {
        method: 'POST',
        url: '/api/factory/project',
        ...auth,
        body: JSON.stringify({ project: { id: 'demo', name: 'Demo', owner: 'acme', repos: ['acme/app'] } }),
      },
      deps,
    )
    expect(created.status).toBe(200)
    const team = await handleConsoleRequest(
      {
        method: 'POST',
        url: '/api/factory/team',
        ...auth,
        body: JSON.stringify({ projectId: 'demo', team: { name: 'Core' } }),
      },
      deps,
    )
    expect(team.status).toBe(200)
    expect(JSON.parse(team.body as string).team.id).toBe('core')

    await writeWorkerState(dir, {
      name: 'developer-1',
      project: 'Demo',
      projectId: 'demo',
      teamId: 'core',
      role: 'issues',
      status: 'stopped',
      pid: 0,
      active: [],
      parked: [],
      blocked: {},
      updatedAt: new Date().toISOString(),
    })

    const state = await handleConsoleRequest({ method: 'GET', url: '/api/state', ...auth }, deps)
    expect(state.status).toBe(200)
    const body = JSON.parse(state.body as string) as {
      factory: { projects: { id: string; teams: { id: string }[] }[] }
      workers: { name: string; role?: string; projectId?: string; teamId?: string }[]
    }
    expect(body.workers.find((worker) => worker.name === 'developer-1')).toMatchObject({ projectId: 'demo', teamId: 'core' })
    expect(body.workers.find((worker) => worker.name === 'demo-core-manager')).toMatchObject({ role: 'manager', teamId: 'core' })
    expect(body.factory.projects[0].teams.map((entry) => entry.id)).toContain('core')

    const refusedProject = await handleConsoleRequest(
      {
        method: 'POST',
        url: '/api/factory/project',
        ...auth,
        body: JSON.stringify({ delete: 'demo' }),
      },
      deps,
    )
    expect(refusedProject.status).toBe(400)
    expect(refusedProject.body).toContain('still has workers')

    const deletedTeam = await handleConsoleRequest(
      {
        method: 'POST',
        url: '/api/factory/team',
        ...auth,
        body: JSON.stringify({ projectId: 'demo', delete: 'core' }),
      },
      deps,
    )
    expect(deletedTeam.status).toBe(200)
    expect(deletedTeam.body).toContain('deleted 2 worker')
    expect((await readFactory(dir)).projects[0].teams.map((entry) => entry.id)).not.toContain('core')
  })
})
