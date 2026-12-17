import { appendAudit } from './audit'
import { loadUserConfig, resolveConfigPath } from './config'
import { defaultTeamId, readFactory, type FactoryProject } from './factory'
import { resolveJournalRoot } from './journal'
import {
  createWorker,
  listWorkerConfigs,
  mutateWorkerState,
  pauseWorker,
  readWorkerState,
  saveWorkerConfig,
  startWorker,
  writeWorkerState,
  type WorkerConfig,
} from './worker'

/**
 * A team is one Team Manager (`manager` worker) plus its collaborators (`issues`
 * workers that each hold one issue). Membership is by project and team id.
 */
export interface TeamMember {
  name: string
  config: WorkerConfig
}

export function teamKey(config: WorkerConfig): string {
  return `${config.projectId ?? config.project}/${config.teamId ?? defaultTeamId(config.role)}`
}

export function managerOf(members: TeamMember[], config: WorkerConfig): TeamMember | undefined {
  return members.find((member) => member.config.role === 'manager' && teamKey(member.config) === teamKey(config))
}

export function collaboratorsOf(members: TeamMember[], config: WorkerConfig): TeamMember[] {
  return members.filter((member) => member.config.role === 'issues' && teamKey(member.config) === teamKey(config))
}

/** True when the worker's team has a Team Manager, so the worker takes only the issues it is handed. */
export async function hasTeamManager(config: WorkerConfig): Promise<boolean> {
  if (config.role !== 'issues') return false
  return managerOf(await listWorkerConfigs(), config) !== undefined
}

export interface TeamMigrationPlan {
  /** The existing worker that becomes the team's first collaborator. */
  source: string
  manager: { name: string; config: WorkerConfig }
  /** The first collaborator's own config, now holding one issue. */
  first: WorkerConfig
  /** Extra collaborators, cloned from the source. */
  extra: { name: string; config: WorkerConfig }[]
}

/**
 * Plans the move from "one worker holding several issues" to "a Team Manager plus
 * one collaborator per slot". A team that already has a manager is left alone.
 * Selection settings (scope, labels, planner, working hours) go to the manager; the
 * source keeps them too, as a fallback should the manager ever be deleted.
 */
export function planTeamMigration(members: TeamMember[]): TeamMigrationPlan[] {
  const plans: TeamMigrationPlan[] = []
  const used = new Set(members.map((member) => member.name))
  const seen = new Set<string>()
  for (const member of members) {
    if (member.config.role !== 'issues') continue
    const key = teamKey(member.config)
    if (seen.has(key)) continue
    seen.add(key)
    if (managerOf(members, member.config)) continue
    const group = collaboratorsOf(members, member.config)
    // One team, one manager: the first worker (by id) is the source of its settings and slot count.
    const source = group[0]
    const { config } = source
    const teamId = config.teamId ?? defaultTeamId(config.role)
    const slots = Math.max(config.maxActive, group.length)
    const managerName = freeName(used, `${source.name}-manager`)
    const manager: WorkerConfig = {
      ...config,
      role: 'manager',
      teamId,
      stages: undefined,
      maxActive: 1,
      maxWorking: 1,
    }
    const first: WorkerConfig = { ...config, teamId, maxActive: 1, maxWorking: 1 }
    const extra: { name: string; config: WorkerConfig }[] = []
    for (let index = group.length + 1; index <= slots; index += 1) {
      extra.push({ name: freeName(used, `${source.name}-${index}`), config: { ...first } })
    }
    plans.push({ source: source.name, manager: { name: managerName, config: manager }, first, extra })
  }
  return plans
}

function freeName(used: Set<string>, wanted: string): string {
  let name = wanted
  for (let index = 2; used.has(name); index += 1) name = `${wanted}-${index}`
  used.add(name)
  return name
}

export interface TeamMigrationOptions {
  entry: string
  /** Overridable for tests. */
  start?: (name: string, entry: string) => Promise<string>
  pause?: (name: string) => Promise<string>
}

/**
 * Applies the migration once, for workers that are running or paused. New workers start in the source worker's state:
 * running, paused or stopped. Returns the names it created.
 */
export async function migrateToTeams(options: TeamMigrationOptions): Promise<string[]> {
  const root = resolveJournalRoot()
  const start = options.start ?? startWorker
  const pause = options.pause ?? pauseWorker
  const created: string[] = []
  for (const plan of planTeamMigration(await listWorkerConfigs())) {
    const sourceState = await readWorkerState(root, plan.source)
    // Only a worker that is live (running or paused) is migrated; a stopped or never-run one stays a standalone worker until a manager is added.
    if (!sourceState || (sourceState.status !== 'running' && sourceState.status !== 'paused')) continue
    // The manager is saved first: the moment the source sees a manager it stops picking issues itself.
    for (const entry of [plan.manager, ...plan.extra]) {
      await saveWorkerConfig(entry.name, entry.config)
      await writeWorkerState(root, {
        name: entry.name,
        ...(entry.config.role === 'manager' ? { displayName: `${entry.config.project} Team Manager` } : {}),
        project: entry.config.project,
        ...(entry.config.projectId ? { projectId: entry.config.projectId } : {}),
        ...(entry.config.teamId ? { teamId: entry.config.teamId } : {}),
        role: entry.config.role,
        status: 'stopped',
        pid: 0,
        active: [],
        parked: [],
        blocked: {},
        updatedAt: new Date().toISOString(),
      })
      created.push(entry.name)
      await appendAudit(root, {
        actor: 'owner',
        type: 'team.migrated',
        worker: entry.name,
        message: `${entry.config.role === 'manager' ? 'Team Manager' : 'collaborator'} created from ${plan.source}`,
      })
      if (sourceState && (sourceState.status === 'running' || sourceState.status === 'paused')) {
        try {
          await start(entry.name, options.entry)
          if (sourceState.status === 'paused') await pause(entry.name)
        } catch (err) {
          await appendAudit(root, { actor: 'owner', type: 'worker.restart-failed', worker: entry.name, message: (err as Error).message })
        }
      }
    }
    await saveWorkerConfig(plan.source, plan.first)
  }
  return created
}

/**
 * Every team has a Team Manager. This creates one (stopped) for a team that lacks it:
 * the project's repositories, the default provider and model; the person then sets its
 * prompts. Returns the new worker's id, or undefined when the team already has a manager.
 */
export async function ensureTeamManager(project: FactoryProject, teamId: string): Promise<string | undefined> {
  const members = await listWorkerConfigs()
  const probe = { projectId: project.id, project: project.name, teamId } as WorkerConfig
  if (managerOf(members, probe)) return undefined
  const user = loadUserConfig(resolveConfigPath())
  const profileName = user.defaultProfile ?? Object.keys(user.profiles)[0]
  const profile = profileName ? user.profiles[profileName] : undefined
  const model = profile?.model ?? profile?.models?.[0]
  if (!profileName || !model) throw new Error('a Team Manager needs a provider with a model: add one in Configuration first')
  const used = new Set(members.map((member) => member.name))
  const name = freeName(used, `${project.id}-${teamId}-manager`)
  await createWorker(name, {
    version: 1,
    role: 'manager',
    projectId: project.id,
    project: project.name,
    teamId,
    repos: project.repos,
    profile: profileName,
    model,
    ...(profile?.effort ? { effort: profile.effort } : {}),
    maxActive: 1,
    maxWorking: 1,
    pollSeconds: 30,
  })
  return name
}

/** Every project has a Project Manager (the company's roles): a worker of role `pm`, reached in the project channel. */
export async function ensureProjectManager(project: FactoryProject): Promise<string | undefined> {
  const members = await listWorkerConfigs()
  if (members.some((member) => member.config.role === 'pm' && (member.config.projectId ?? member.config.project).toLowerCase() === project.id.toLowerCase())) return undefined
  const user = loadUserConfig(resolveConfigPath())
  const profileName = user.defaultProfile ?? Object.keys(user.profiles)[0]
  const profile = profileName ? user.profiles[profileName] : undefined
  const model = profile?.model ?? profile?.models?.[0]
  if (!profileName || !model) throw new Error('a Project Manager needs a provider with a model: add one in Configuration first')
  const name = freeName(new Set(members.map((member) => member.name)), `${project.id}-pm`)
  await createWorker(name, {
    version: 1,
    role: 'pm',
    projectId: project.id,
    project: project.name,
    teamId: 'management',
    repos: project.repos,
    profile: profileName,
    model,
    ...(profile?.effort ? { effort: profile.effort } : {}),
    maxActive: 1,
    maxWorking: 1,
    pollSeconds: 30,
  })
  return name
}

/**
 * Adds an Advisor to a project: someone outside the company the founders consult (docs/MEETINGS.md, Advisors). It
 * has no repositories, no team and no Slack; it speaks only in the meetings it is invited to. AI-driven, it runs on a
 * model with no tools; Person-driven, you relay it (copy the meeting for it, paste its answer).
 */
export async function createAdvisor(project: FactoryProject, displayName: string, driver: 'ai' | 'person'): Promise<string> {
  const shown = displayName.trim()
  if (!shown) throw new Error('an Advisor needs a name')
  const members = await listWorkerConfigs()
  const user = loadUserConfig(resolveConfigPath())
  const profileName = user.defaultProfile ?? Object.keys(user.profiles)[0]
  const profile = profileName ? user.profiles[profileName] : undefined
  const model = profile?.model ?? profile?.models?.[0]
  if (!profileName || !model) throw new Error('an Advisor needs a provider with a model: add one in Configuration first')
  const slug = shown.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'advisor'
  const name = freeName(new Set(members.map((member) => member.name)), `${project.id}-advisor-${slug}`)
  await createWorker(name, {
    version: 1,
    role: 'advisor',
    projectId: project.id,
    project: project.name,
    teamId: 'advisory',
    repos: [],
    profile: profileName,
    model,
    ...(profile?.effort ? { effort: profile.effort } : {}),
    driver,
    persona: { name: shown },
    maxActive: 1,
    maxWorking: 1,
    pollSeconds: 30,
  })
  return name
}

/** Gives every team of every project a Team Manager (teams made before the rule, or by hand). */
export async function ensureTeamManagers(): Promise<string[]> {
  const created: string[] = []
  const factory = await readFactory(resolveJournalRoot())
  for (const project of factory.projects) {
    for (const team of project.teams) {
      try {
        const name = await ensureTeamManager(project, team.id)
        if (name) created.push(name)
      } catch {
        // No provider yet: the manager is created when the team is next saved.
      }
    }
    try {
      const name = await ensureProjectManager(project)
      if (name) created.push(name)
    } catch {
      // No provider yet.
    }
  }
  return created
}

/**
 * After a project is renamed: its workers carry the project's name too (their config and state), so they follow it.
 * The project id, and with it every reference to the project, stays the same.
 */
export async function renameProjectInWorkers(projectId: string, oldName: string, newName: string, root = resolveJournalRoot()): Promise<string[]> {
  const changed: string[] = []
  for (const { name, config } of await listWorkerConfigs()) {
    if ((config.projectId ?? config.project).toLowerCase() !== projectId.toLowerCase()) continue
    if (config.project !== newName) {
      await saveWorkerConfig(name, { ...config, project: newName })
      changed.push(name)
    }
    const state = await readWorkerState(root, name)
    if (state && (state.project !== newName || state.displayName === `${oldName} Team Manager`)) {
      // Under the state file's lock: the worker process updates it too.
      await mutateWorkerState(root, name, (current) => ({
        ...current,
        project: newName,
        ...(current.displayName === `${oldName} Team Manager` ? { displayName: `${newName} Team Manager` } : {}),
      }))
    }
  }
  return changed
}
