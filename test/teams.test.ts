import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { collaboratorsOf, createAdvisor, ensureTeamManager, hasTeamManager, managerOf, migrateToTeams, planTeamMigration } from '../src/core/teams'
import { teamLaunchFor } from '../src/core/teamLaunch'
import { parseTeamSettings, placeWorkers, saveProject, saveTeam, saveTeamSettings, readFactory } from '../src/core/factory'
import { listWorkerConfigs, parseWorkerConfig, readWorkerState, saveWorkerConfig, writeWorkerState, type WorkerConfig } from '../src/core/worker'

const issuesConfig = (patch: Partial<WorkerConfig> = {}): WorkerConfig =>
  parseWorkerConfig({
    version: 1,
    project: 'Acme',
    projectId: 'acme',
    teamId: 'development',
    repos: ['o/api'],
    profile: 'claude',
    model: 'sonnet',
    scope: [{ kind: 'label', values: ['stage:prepare'] }],
    maxActive: 2,
    maxWorking: 2,
    ...patch,
  })

const saved = { config: process.env.SOFTDEV_MANAGER_CONFIG, data: process.env.XDG_DATA_HOME }
let dir = ''

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sdm-teams-'))
  mkdirSync(join(dir, 'cfg', 'workers'), { recursive: true })
  process.env.SOFTDEV_MANAGER_CONFIG = join(dir, 'cfg', 'config.json')
  process.env.XDG_DATA_HOME = join(dir, 'data')
})

afterEach(() => {
  if (saved.config === undefined) delete process.env.SOFTDEV_MANAGER_CONFIG
  else process.env.SOFTDEV_MANAGER_CONFIG = saved.config
  if (saved.data === undefined) delete process.env.XDG_DATA_HOME
  else process.env.XDG_DATA_HOME = saved.data
})

describe('teams', () => {
  it('T1 accepts the manager role', () => {
    expect(issuesConfig({ role: 'manager' }).role).toBe('manager')
    expect(() => parseWorkerConfig({ ...issuesConfig(), role: 'boss' })).toThrow(/issues, manager, pm or advisor/)
  })

  it('T2 plans a manager and one collaborator per slot, keeping the source', () => {
    const plans = planTeamMigration([{ name: 'acme', config: issuesConfig() }])
    expect(plans).toHaveLength(1)
    const [plan] = plans
    expect(plan.source).toBe('acme')
    expect(plan.manager.name).toBe('acme-manager')
    expect(plan.manager.config.role).toBe('manager')
    expect(plan.manager.config.scope).toEqual([{ kind: 'label', values: ['stage:prepare'] }])
    expect(plan.first.maxActive).toBe(1)
    expect(plan.extra.map((entry) => entry.name)).toEqual(['acme-2'])
    expect(plan.extra[0].config.maxActive).toBe(1)
    expect(plan.extra[0].config.role).toBe('issues')
  })

  it('T3 leaves a team that already has a manager alone', () => {
    const members = [
      { name: 'acme', config: issuesConfig({ maxActive: 1 }) },
      { name: 'acme-manager', config: issuesConfig({ role: 'manager' }) },
    ]
    expect(planTeamMigration(members)).toEqual([])
    expect(managerOf(members, members[0].config)?.name).toBe('acme-manager')
    expect(collaboratorsOf(members, members[0].config).map((member) => member.name)).toEqual(['acme'])
  })

  it('T4 migrates once, mirrors the source status and loses no active issue', async () => {
    const root = join(dir, 'data', 'softdev-manager')
    await saveWorkerConfig('acme', issuesConfig())
    const issue = { owner: 'o', repo: 'api', number: 7 }
    await writeWorkerState(root, {
      name: 'acme',
      project: 'Acme',
      status: 'paused',
      pid: process.pid,
      active: [issue],
      parked: [],
      blocked: {},
      updatedAt: new Date().toISOString(),
    })
    const started: string[] = []
    const paused: string[] = []
    const options = {
      entry: '/x/cli.js',
      start: async (name: string) => {
        started.push(name)
        return 'ok'
      },
      pause: async (name: string) => {
        paused.push(name)
        return 'ok'
      },
    }
    expect(await migrateToTeams(options)).toEqual(['acme-manager', 'acme-2'])
    expect(started).toEqual(['acme-manager', 'acme-2'])
    expect(paused).toEqual(['acme-manager', 'acme-2'])
    expect((await readWorkerState(root, 'acme'))?.active).toEqual([issue])
    const configs = await listWorkerConfigs()
    expect(configs.map((entry) => `${entry.name}:${entry.config.role}:${entry.config.maxActive}`).sort()).toEqual([
      'acme-2:issues:1',
      'acme-manager:manager:1',
      'acme:issues:1',
    ])
    expect(await hasTeamManager(configs[0].config)).toBe(configs[0].config.role === 'issues')
    expect(await migrateToTeams(options)).toEqual([]) // idempotent
    expect(readFileSync(join(dir, 'cfg', 'workers', 'acme.json'), 'utf8')).toContain('"maxActive": 1')
  })

  it('T5 gives a team a Team Manager once, and refuses without a provider', async () => {
    const project = { id: 'demo', name: 'Demo', owner: 'acme', repos: ['acme/app'], teams: [], createdAt: '', updatedAt: '' }
    await expect(ensureTeamManager(project, 'core')).rejects.toThrow() // no user config yet
    writeFileSync(join(dir, 'cfg', 'config.json'), JSON.stringify({ repos: [], profiles: { claude: { model: 'sonnet' } }, defaultProfile: 'claude' }))
    expect(await ensureTeamManager(project, 'core')).toBe('demo-core-manager')
    expect(await ensureTeamManager(project, 'core')).toBeUndefined()
    const [manager] = await listWorkerConfigs()
    expect(manager.config).toMatchObject({ role: 'manager', teamId: 'core', projectId: 'demo', repos: ['acme/app'], profile: 'claude', model: 'sonnet' })
  })

  it('T5b adds an Advisor outside every team, with no repositories, and the project gets no team for it', async () => {
    const project = { id: 'demo', name: 'Demo', owner: 'acme', repos: ['acme/app'], teams: [], createdAt: '', updatedAt: '' }
    writeFileSync(join(dir, 'cfg', 'config.json'), JSON.stringify({ repos: [], profiles: { claude: { model: 'sonnet' } }, defaultProfile: 'claude' }))
    expect(await createAdvisor(project, 'Mary Smith', 'person')).toBe('demo-advisor-mary-smith')
    const [advisor] = await listWorkerConfigs()
    expect(advisor.config).toMatchObject({ role: 'advisor', repos: [], driver: 'person', persona: { name: 'Mary Smith' } })
    expect(await readWorkerState(join(dir, 'data', 'softdev-manager'), advisor.name)).toMatchObject({ displayName: 'Mary Smith', driver: 'person' })
    const placed = placeWorkers({ version: 1, projects: [project], updatedAt: '' }, [{ name: advisor.name, project: 'Demo', projectId: 'demo', role: 'advisor', teamId: 'advisory', repos: [] }])
    expect(placed.factory.projects[0].teams).toEqual([])
    await expect(createAdvisor(project, '  ', 'ai')).rejects.toThrow('needs a name')
  })

  it('T6 validates and stores team settings', async () => {
    expect(parseTeamSettings({ memberPrompt: '  ', mcp: [], manager: { prompts: { humanReview: '' } } })).toEqual({ mcp: [] })
    expect(() => parseTeamSettings({ nope: 1 })).toThrow(/unknown key/)
    expect(parseTeamSettings({ nextWorkPerContributor: 3 })).toEqual({ nextWorkPerContributor: 3 })
    for (const bad of [0, 1.5, '2', 11]) expect(() => parseTeamSettings({ nextWorkPerContributor: bad })).toThrow(/nextWorkPerContributor/)
    expect(() => parseTeamSettings({ manager: { prompts: { other: 'x' } } })).toThrow(/unknown key/)
    const root = join(dir, 'data', 'softdev-manager')
    mkdirSync(root, { recursive: true })
    await saveProject(root, { id: 'demo', name: 'Demo', owner: 'acme', repos: ['acme/app'] })
    await saveTeam(root, 'demo', { name: 'Core' })
    await saveTeamSettings(root, 'demo', 'core', { memberPrompt: 'Frontend only', launchTo: ['dev-1'], manager: { prompts: { needsHuman: 'Decide.' } } })
    expect((await readFactory(root)).projects[0].teams[0].settings).toEqual({
      memberPrompt: 'Frontend only',
      launchTo: ['dev-1'],
      manager: { prompts: { needsHuman: 'Decide.' } },
    })
    await saveTeamSettings(root, 'demo', 'core', {})
    expect((await readFactory(root)).projects[0].teams[0].settings).toBeUndefined()
  })

  it('T7 gives a stage session the prompt and limits of the team holding the issue, for the chosen members', async () => {
    const root = join(dir, 'data', 'softdev-manager')
    mkdirSync(root, { recursive: true })
    await saveProject(root, { id: 'demo', name: 'Demo', owner: 'acme', repos: ['acme/app'] })
    await saveTeam(root, 'demo', { name: 'Core' })
    await saveTeamSettings(root, 'demo', 'core', { memberPrompt: 'Frontend only', memberPromptTo: ['dev-1'], mcp: ['notion'], disablePlugins: ['figma'], launchTo: ['dev-1'] })
    const base = { project: 'Demo', projectId: 'demo', teamId: 'core', role: 'issues' as const, status: 'running' as const, pid: 1, parked: [], blocked: {}, updatedAt: '' }
    await writeWorkerState(root, { ...base, name: 'dev-1', active: [{ owner: 'acme', repo: 'app', number: 1 }] })
    await writeWorkerState(root, { ...base, name: 'dev-2', active: [], requested: [{ owner: 'acme', repo: 'app', number: 2 }] } as never)
    expect(teamLaunchFor(root, { owner: 'acme', repo: 'app', number: 1 })).toEqual({ prompt: 'Frontend only', mcp: ['notion'], disablePlugins: ['figma'] })
    expect(teamLaunchFor(root, { owner: 'acme', repo: 'app', number: 2 })).toBeUndefined() // dev-2 is not in either list
    expect(teamLaunchFor(root, { owner: 'acme', repo: 'app', number: 3 })).toBeUndefined() // nobody holds it
  })
})
