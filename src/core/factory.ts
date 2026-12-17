import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { appendAudit } from './audit'
import { expandHome } from './config'

/**
 * A project is the unit a person works in: one GitHub owner/organisation, a
 * catalog of repositories, and the teams and workers that operate on them.
 * The id is stable; the display name can change.
 */
/** What the Team Manager receives for each situation. Empty means the built-in prompt. */
export interface TeamManagerPrompts {
  /** An issue is waiting for a human review. */
  humanReview?: string
  /** An issue is waiting for a human decision. */
  needsHuman?: string
}

/** Settings a team gives its Team Manager and its collaborators. */
export interface TeamSettings {
  /** The Team Manager's own sessions. Provider, model, effort and the selection prompt live in its worker config. */
  manager?: { prompts?: TeamManagerPrompts; mcp?: string[]; disablePlugins?: string[] }
  /** Text put at the start of every stage prompt the collaborators receive. */
  memberPrompt?: string
  /** Collaborators (worker ids) that receive `memberPrompt`; absent means all. */
  memberPromptTo?: string[]
  /** MCP servers the collaborators' stage sessions load (`[]` none); absent keeps the pipeline default. */
  mcp?: string[]
  /** Plugins switched off for the collaborators' stage sessions. */
  disablePlugins?: string[]
  /** Collaborators (worker ids) the `mcp` and `disablePlugins` limits apply to; absent means all. */
  launchTo?: string[]
  /** The team's Slack channel id (`C…`). */
  slackChannel?: string
  /** Who the Team Manager asks when a decision is above it, as it should be written in Slack (`@alex`, or a channel). */
  escalateTo?: string
  /** Wake the Team Manager to choose more work when the team runs low (`nextWork.ts`). Default on. */
  nextWork?: boolean
  /** Items to keep marked as next work per Contributor when the Team Manager is asked ahead (`nextWork.ts`). Default 2. */
  nextWorkPerContributor?: number
  /** Wake the Team Manager when code finds something to look at: a new issue, a stuck item, a long wait (`teamSignals.ts`). Default on. */
  signals?: boolean
  /** Local time (HH:MM) the Team Manager writes the daily note; `false` turns it off. Default 09:00. */
  dailyNoteAt?: string | false
}

export interface FactoryTeam {
  id: string
  name: string
  description?: string
  settings?: TeamSettings
  createdAt: string
}

/** A project's own project-manager defaults; they win over the factory-wide pm.json. */
export interface ProjectPmSettings {
  profile?: string
  model?: string
  effort?: string
  mcp?: string[]
  disablePlugins?: string[]
}

export interface FactoryProject {
  id: string
  name: string
  /** GitHub owner or organisation that owns the project's repositories. */
  owner: string
  /** The project's repository catalog. Workers receive a subset. */
  repos: string[]
  /**
   * Directory PM/advisor sessions start in. When unset, the common parent of the
   * project's local repositories is used, so a PM is project-general and not
   * tied to one repository.
   */
  rootPath?: string
  /** This project's project-manager provider, model, effort and what its sessions load. */
  pm?: ProjectPmSettings
  /** The project's Slack channel id (`C…`). */
  slackChannel?: string
  /** Local time (HH:MM) of the Project Manager's daily look at the sprints; `false` turns it off. Default 08:30. */
  dailyLookAt?: string | false
  teams: FactoryTeam[]
  createdAt: string
  updatedAt: string
}

export interface Factory {
  version: 1
  projects: FactoryProject[]
  updatedAt: string
}

export interface PmTriggerPrompt {
  /** Prompt for a normal (advise-only) triggered session. */
  prompt?: string
  /** Prompt for a full-auto triggered session. */
  autoPrompt?: string
}

/** Project-manager defaults. Full auto applies to sessions created while it is on. */
export interface PmSettings {
  version: 1
  auto: boolean
  /** Create a PM session when an issue needs a person (human review or needs-human). */
  autoStart: boolean
  profile?: string
  model?: string
  effort?: string
  /** MCP servers PM/advisor sessions load (`[]` none); absent loads everything configured. */
  mcp?: string[]
  /** Plugins switched off for PM/advisor sessions. */
  disablePlugins?: string[]
  triggers?: {
    humanReview?: PmTriggerPrompt
    needsHuman?: PmTriggerPrompt
  }
}

export function pmSettingsPath(root: string): string {
  return join(root, 'pm.json')
}

export function defaultPmSettings(): PmSettings {
  return { version: 1, auto: false, autoStart: false }
}

/** The built-in prompt shown for a PM trigger when no override is configured. */
/**
 * The built-in prompt of the Default pipeline, used when no specific pipeline takes a message: just the message, for
 * the worker to act on as it sees fit with its usual instructions (what a collaborator or the Team Manager is, and
 * how it works, is in those instructions and the repository rules, not here).
 */
export function defaultRequestPrompt(): string {
  return [
    'From: {sender}, in Slack (channel {channel}, thread {thread})',
    'Issue: {issue} {title}',
    '',
    '{message}',
    '',
    'Read what was already said (the issue, the thread), do what is asked within your role, and answer in that thread.',
  ].join('\n')
}
/** The built-in prompt for the Team Manager's review of an issue a collaborator says is complete. */
export function defaultReviewPrompt(): string {
  return defaultPmTriggerPrompt('humanReview', true)
}
/** The built-in prompt for the Team Manager's "select the next batch" request, asked for in the team's Slack channel. */
export function defaultBatchPrompt(): string {
  return [
    'Why you are asked: {message} (from {sender}; Slack channel {channel}, thread {thread} when there is one).',
    "Choose the team's next work as the repository's Next work rule says. Say in the team channel what you chose and why, in that thread when there is one. If nothing can be chosen, tell whoever plans the work, as the rules say.",
  ].join('\n')
}
/** The Team Manager is woken because code found something to look at (`teamSignals.ts`). */
export function defaultAttentionPrompt(): string {
  return [
    'These items may need you:',
    '{message}',
    'For each, do what the repository rules ask of the Team Manager (a new issue, one holder per item, waiting items), or nothing if they ask nothing. Say only what is needed, in the item\'s thread in the team channel.',
  ].join('\n')
}

/** Once a day at the team's hour. */
export function defaultDailyNotePrompt(): string {
  return 'Write today\'s daily note on the Sprint page as the repository rules say (Daily notes). If no sprint is open, there is no note to write.'
}

/** The Project Manager's daily look (once a day, on its cheaper model when it has one). */
export function defaultDailyLookPrompt(): string {
  return [
    'Your daily look as Project Manager of {project}.',
    "Read the project's sprints and milestones in the company records. If the rules say something of yours is due now (preparing or planning the next sprint, a sprint that should have started, a review, a retrospective, the project's status), prepare it and call the meeting it needs, as the rules say.",
    "A meeting or decision that needs another role happens only with that role. If they haven't answered or missed it, ask them what to do and wait. Never hold it or decide it for them.",
    'If nothing is due, end without posting anything.',
  ].join('\n')
}

export function defaultPmTriggerPrompt(kind: 'humanReview' | 'needsHuman', auto: boolean): string {
  if (!auto) {
    return [
      `${kind === 'humanReview' ? 'A review is needed' : 'A decision is needed'} on {issue} ({title}): {url}`,
      'Review it and tell the user what to do. Advise only: do not write to GitHub, Notion or the repositories.',
    ].join('\n')
  }
  // Short on purpose: the session knows its role (the brief before this prompt) and reads the rules in the repository.
  return kind === 'humanReview'
    ? [
        '{issue} ({title}) is ready for review: {url}',
        'Review and accept it as the repository\'s Review and acceptance rules say, unless you are its author. Write the review on the pull request with `gh pr review --comment` (everyone here shares one GitHub account, so GitHub refuses approve and request-changes), and give the author a summary in the item\'s thread.',
      ].join('\n')
    : [
        '{issue} ({title}) is waiting at {stage}: {url}',
        'Handle it as the repository\'s Waiting rules say: read the latest waiting comment and the item\'s thread, then comment the outcome on the issue and answer in the thread, or ask one level up ({escalate}) and wait for the answer in that thread.',
      ].join('\n')
}
export async function readPmSettings(root: string, projectId?: string): Promise<PmSettings> {
  const base = await readGlobalPmSettings(root)
  if (!projectId) return base
  const own = findProject(await readFactory(root), projectId)?.pm
  if (!own) return base
  const { profile, model, effort, mcp, disablePlugins, ...rest } = base
  return {
    ...rest,
    ...((own.profile ?? profile) ? { profile: own.profile ?? profile } : {}),
    ...((own.model ?? model) ? { model: own.model ?? model } : {}),
    ...((own.effort ?? effort) ? { effort: own.effort ?? effort } : {}),
    ...((own.mcp ?? mcp) ? { mcp: own.mcp ?? mcp } : {}),
    ...((own.disablePlugins ?? disablePlugins) ? { disablePlugins: own.disablePlugins ?? disablePlugins } : {}),
  }
}

/** Writes one project's project-manager defaults; `null` or an empty text returns a field to the factory-wide value. */
export async function writeProjectPm(
  root: string,
  projectId: string,
  patch: { profile?: string; model?: string; effort?: string; mcp?: string[] | null; disablePlugins?: string[] | null },
): Promise<PmSettings> {
  const factory = await readFactory(root)
  const project = findOrThrow(factory, projectId)
  const next: Record<string, unknown> = { ...(project.pm ?? {}) }
  for (const key of ['profile', 'model', 'effort'] as const) {
    if (patch[key] === undefined) continue
    if (patch[key]) next[key] = patch[key]
    else delete next[key]
  }
  for (const key of ['mcp', 'disablePlugins'] as const) {
    if (patch[key] === undefined) continue
    if (patch[key] === null) delete next[key]
    else next[key] = patch[key]
  }
  const pm = parseProjectPm(next, 'project.pm')
  if (Object.keys(pm).length) project.pm = pm
  else delete project.pm
  project.updatedAt = new Date().toISOString()
  await writeFactory(root, factory)
  return readPmSettings(root, projectId)
}

async function readGlobalPmSettings(root: string): Promise<PmSettings> {
  try {
    const raw = JSON.parse(await readFile(pmSettingsPath(root), 'utf8')) as Partial<PmSettings>
    return {
      version: 1,
      auto: raw.auto === true,
      autoStart: raw.autoStart === true,
      ...(typeof raw.profile === 'string' && raw.profile ? { profile: raw.profile } : {}),
      ...(typeof raw.model === 'string' && raw.model ? { model: raw.model } : {}),
      ...(typeof raw.effort === 'string' && raw.effort ? { effort: raw.effort } : {}),
      ...(raw.triggers && typeof raw.triggers === 'object' ? { triggers: raw.triggers } : {}),
      ...(Array.isArray(raw.mcp) ? { mcp: raw.mcp.filter((name): name is string => typeof name === 'string') } : {}),
      ...(Array.isArray(raw.disablePlugins) ? { disablePlugins: raw.disablePlugins.filter((name): name is string => typeof name === 'string') } : {}),
    }
  } catch {
    return defaultPmSettings()
  }
}

/** `mcp` and `disablePlugins` may be `null` in a patch to go back to the default (everything loads / nothing off). */
export async function writePmSettings(
  root: string,
  patch: Partial<Omit<PmSettings, 'mcp' | 'disablePlugins'>> & { mcp?: string[] | null; disablePlugins?: string[] | null },
): Promise<PmSettings> {
  const current = await readPmSettings(root)
  const next: PmSettings = {
    version: 1,
    auto: patch.auto === undefined ? current.auto : patch.auto === true,
    autoStart: patch.autoStart === undefined ? current.autoStart : patch.autoStart === true,
    ...((patch.profile ?? current.profile) ? { profile: patch.profile ?? current.profile } : {}),
    ...((patch.model ?? current.model) ? { model: patch.model ?? current.model } : {}),
    ...((patch.effort ?? current.effort) ? { effort: patch.effort ?? current.effort } : {}),
    ...((patch.triggers ?? current.triggers) ? { triggers: patch.triggers ?? current.triggers } : {}),
    ...(((patch.mcp === undefined ? current.mcp : patch.mcp) ?? undefined) ? { mcp: (patch.mcp === undefined ? current.mcp : patch.mcp) as string[] } : {}),
    ...(((patch.disablePlugins === undefined ? current.disablePlugins : patch.disablePlugins) ?? undefined) ? { disablePlugins: (patch.disablePlugins === undefined ? current.disablePlugins : patch.disablePlugins) as string[] } : {}),
  }
  const file = pmSettingsPath(root)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(`${file}.tmp`, JSON.stringify(next, null, 2))
  await rename(`${file}.tmp`, file)
  return next
}

/** The worker facts the factory needs to place a worker without reading a config twice. */
export interface FactoryWorker {
  name: string
  project: string
  projectId?: string
  role?: string
  teamId?: string
  repos: string[]
}

const ID = /^[a-z0-9][a-z0-9-]*$/

export function factoryPath(root: string): string {
  return join(root, 'factory.json')
}

export function assertFactoryId(id: string, what = 'id'): void {
  if (!ID.test(id)) throw new Error(`${what} must use lowercase letters, numbers and dashes`)
}

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
}

export function defaultTeamId(role: string | undefined): string {
  return role === 'advisor' ? 'advisory' : role === 'pm' ? 'management' : 'development'
}

function titleOf(id: string): string {
  return id
    .split('-')
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join(' ')
}

function needString(value: unknown, what: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${what} must be a non-empty string`)
  return value.trim()
}

function parseTeam(raw: unknown, file: string): FactoryTeam {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error(`${file}: team must be an object`)
  const value = raw as Record<string, unknown>
  for (const key of Object.keys(value)) {
    if (!['id', 'name', 'description', 'settings', 'createdAt'].includes(key)) throw new Error(`${file}: team.${key}: unknown key`)
  }
  const id = needString(value.id, `${file}: team.id`)
  assertFactoryId(id, `${file}: team.id`)
  if (value.description !== undefined && typeof value.description !== 'string') {
    throw new Error(`${file}: team.description must be a string`)
  }
  return {
    id,
    name: needString(value.name, `${file}: team.name`),
    ...(typeof value.description === 'string' && value.description.trim() ? { description: value.description.trim() } : {}),
    ...(value.settings !== undefined ? { settings: parseTeamSettings(value.settings, `${file}: team.settings`) } : {}),
    createdAt: typeof value.createdAt === 'string' ? value.createdAt : new Date().toISOString(),
  }
}

function names(value: unknown, what: string): string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string' || !entry.trim())) {
    throw new Error(`${what} must be a list of names`)
  }
  return [...new Set((value as string[]).map((entry) => entry.trim()))]
}

function text(value: unknown, what: string): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw new Error(`${what} must be text`)
  return value.trim() ? value : undefined
}

/** Validates team settings from a file or the console; empty prompts and unset lists are dropped. */
export function parseTeamSettings(raw: unknown, what = 'team settings'): TeamSettings {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error(`${what} must be an object`)
  const value = raw as Record<string, unknown>
  for (const key of Object.keys(value)) {
    if (!['manager', 'memberPrompt', 'memberPromptTo', 'mcp', 'disablePlugins', 'launchTo', 'slackChannel', 'escalateTo', 'nextWork', 'nextWorkPerContributor', 'signals', 'dailyNoteAt'].includes(key)) {
      throw new Error(`${what}.${key}: unknown key`)
    }
  }
  const out: TeamSettings = {}
  if (value.manager !== undefined && value.manager !== null) {
    if (typeof value.manager !== 'object' || Array.isArray(value.manager)) throw new Error(`${what}.manager must be an object`)
    const manager = value.manager as Record<string, unknown>
    for (const key of Object.keys(manager)) {
      if (!['prompts', 'mcp', 'disablePlugins'].includes(key)) throw new Error(`${what}.manager.${key}: unknown key`)
    }
    const prompts: TeamManagerPrompts = {}
    if (manager.prompts !== undefined && manager.prompts !== null) {
      if (typeof manager.prompts !== 'object' || Array.isArray(manager.prompts)) throw new Error(`${what}.manager.prompts must be an object`)
      const given = manager.prompts as Record<string, unknown>
      for (const key of Object.keys(given)) {
        if (!['humanReview', 'needsHuman'].includes(key)) throw new Error(`${what}.manager.prompts.${key}: unknown key`)
      }
      const humanReview = text(given.humanReview, `${what}.manager.prompts.humanReview`)
      const needsHuman = text(given.needsHuman, `${what}.manager.prompts.needsHuman`)
      if (humanReview) prompts.humanReview = humanReview
      if (needsHuman) prompts.needsHuman = needsHuman
    }
    const mcp = names(manager.mcp ?? undefined, `${what}.manager.mcp`)
    const disablePlugins = names(manager.disablePlugins ?? undefined, `${what}.manager.disablePlugins`)
    if (Object.keys(prompts).length || mcp || disablePlugins) {
      out.manager = { ...(Object.keys(prompts).length ? { prompts } : {}), ...(mcp ? { mcp } : {}), ...(disablePlugins ? { disablePlugins } : {}) }
    }
  }
  const memberPrompt = text(value.memberPrompt, `${what}.memberPrompt`)
  if (memberPrompt) out.memberPrompt = memberPrompt
  const memberPromptTo = names(value.memberPromptTo ?? undefined, `${what}.memberPromptTo`)
  if (memberPromptTo?.length) out.memberPromptTo = memberPromptTo
  const mcp = names(value.mcp ?? undefined, `${what}.mcp`)
  if (mcp) out.mcp = mcp
  const disablePlugins = names(value.disablePlugins ?? undefined, `${what}.disablePlugins`)
  if (disablePlugins?.length) out.disablePlugins = disablePlugins
  const launchTo = names(value.launchTo ?? undefined, `${what}.launchTo`)
  if (launchTo?.length) out.launchTo = launchTo
  const slackChannel = parseSlackChannel(value.slackChannel, `${what}.slackChannel`)
  if (slackChannel) out.slackChannel = slackChannel
  if (value.escalateTo !== undefined && typeof value.escalateTo !== 'string') throw new Error(`${what}.escalateTo must be text`)
  if (typeof value.escalateTo === 'string' && value.escalateTo.trim()) out.escalateTo = value.escalateTo.trim()
  if (value.nextWork !== undefined && typeof value.nextWork !== 'boolean') throw new Error(`${what}.nextWork must be true or false`)
  if (value.nextWork === false) out.nextWork = false
  if (value.nextWorkPerContributor !== undefined) {
    const per = value.nextWorkPerContributor
    if (typeof per !== 'number' || !Number.isInteger(per) || per < 1 || per > 10) throw new Error(`${what}.nextWorkPerContributor must be a whole number from 1 to 10`)
    out.nextWorkPerContributor = per
  }
  if (value.signals !== undefined && typeof value.signals !== 'boolean') throw new Error(`${what}.signals must be true or false`)
  if (value.signals === false) out.signals = false
  if (value.dailyNoteAt !== undefined && value.dailyNoteAt !== false && (typeof value.dailyNoteAt !== 'string' || !/^\d{1,2}:\d{2}$/.test(value.dailyNoteAt))) {
    throw new Error(`${what}.dailyNoteAt must be a time (HH:MM) or false`)
  }
  if (value.dailyNoteAt !== undefined) out.dailyNoteAt = value.dailyNoteAt as string | false
  return out
}

/** A Slack channel id such as `C0123456789`; empty clears it. Events carry ids, not names, so names are refused. */
export function parseSlackChannel(value: unknown, what: string): string | undefined {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value !== 'string' || !/^[CG][A-Z0-9]{8,}$/.test(value.trim())) {
    throw new Error(`${what} must be a Slack channel id such as C0123456789 (channel details → About), not a name`)
  }
  return value.trim()
}

export async function saveTeamSettings(root: string, projectId: string, teamId: string, raw: unknown): Promise<TeamSettings> {
  assertFactoryId(teamId, 'team.id')
  const settings = parseTeamSettings(raw)
  const factory = await readFactory(root)
  const project = findOrThrow(factory, projectId)
  const team = project.teams.find((candidate) => candidate.id === teamId)
  if (!team) throw new Error(`unknown team ${teamId} in ${projectId}`)
  if (Object.keys(settings).length) team.settings = settings
  else delete team.settings
  project.updatedAt = new Date().toISOString()
  await writeFactory(root, factory)
  await appendAudit(root, { actor: 'user', type: 'team.settings-saved', message: `${project.id}/${team.id}` })
  return settings
}

function parseProjectPm(raw: unknown, what: string): ProjectPmSettings {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error(`${what} must be an object`)
  const value = raw as Record<string, unknown>
  for (const key of Object.keys(value)) {
    if (!['profile', 'model', 'effort', 'mcp', 'disablePlugins'].includes(key)) throw new Error(`${what}.${key}: unknown key`)
  }
  const out: ProjectPmSettings = {}
  for (const key of ['profile', 'model', 'effort'] as const) {
    const entry = text(value[key], `${what}.${key}`)
    if (entry) out[key] = entry.trim()
  }
  const mcp = names(value.mcp ?? undefined, `${what}.mcp`)
  if (mcp) out.mcp = mcp
  const disablePlugins = names(value.disablePlugins ?? undefined, `${what}.disablePlugins`)
  if (disablePlugins?.length) out.disablePlugins = disablePlugins
  return out
}

function parseProject(raw: unknown, file: string): FactoryProject {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error(`${file}: project must be an object`)
  const value = raw as Record<string, unknown>
  for (const key of Object.keys(value)) {
    if (!['id', 'name', 'owner', 'repos', 'rootPath', 'pm', 'slackChannel', 'dailyLookAt', 'teams', 'createdAt', 'updatedAt'].includes(key)) {
      throw new Error(`${file}: project.${key}: unknown key`)
    }
  }
  const id = needString(value.id, `${file}: project.id`)
  assertFactoryId(id, `${file}: project.id`)
  if (!Array.isArray(value.repos) || value.repos.some((repo) => typeof repo !== 'string' || !repo.trim())) {
    throw new Error(`${file}: project.repos must be an array of repository names`)
  }
  if (value.rootPath !== undefined && typeof value.rootPath !== 'string') {
    throw new Error(`${file}: project.rootPath must be a string`)
  }
  if (!Array.isArray(value.teams)) throw new Error(`${file}: project.teams must be an array`)
  const slackChannel = parseSlackChannel(value.slackChannel, `${file}: project.slackChannel`)
  return {
    id,
    name: needString(value.name, `${file}: project.name`),
    owner: needString(value.owner, `${file}: project.owner`),
    repos: [...new Set((value.repos as string[]).map((repo) => repo.trim()))],
    ...(typeof value.rootPath === 'string' && value.rootPath.trim()
      ? { rootPath: expandHome(value.rootPath.trim()) }
      : {}),
    ...(value.pm !== undefined ? { pm: parseProjectPm(value.pm, `${file}: project.pm`) } : {}),
    ...(slackChannel ? { slackChannel } : {}),
    ...(value.dailyLookAt === false || (typeof value.dailyLookAt === 'string' && /^\d{1,2}:\d{2}$/.test(value.dailyLookAt)) ? { dailyLookAt: value.dailyLookAt as string | false } : {}),
    teams: value.teams.map((team) => parseTeam(team, file)),
    createdAt: typeof value.createdAt === 'string' ? value.createdAt : new Date().toISOString(),
    updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : new Date().toISOString(),
  }
}

function normalize(raw: unknown, file: string): Factory {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error(`${file}: must be an object`)
  const value = raw as Record<string, unknown>
  for (const key of Object.keys(value)) {
    if (!['version', 'projects', 'updatedAt'].includes(key)) throw new Error(`${file}: ${key}: unknown key`)
  }
  if (value.version !== 1) throw new Error(`${file}: version must be 1`)
  if (!Array.isArray(value.projects)) throw new Error(`${file}: projects must be an array`)
  const projects = value.projects.map((project) => parseProject(project, file))
  const ids = new Set<string>()
  for (const project of projects) {
    if (ids.has(project.id)) throw new Error(`${file}: duplicate project id ${project.id}`)
    ids.add(project.id)
    const teamIds = new Set<string>()
    for (const team of project.teams) {
      if (teamIds.has(team.id)) throw new Error(`${file}: duplicate team id ${team.id} in ${project.id}`)
      teamIds.add(team.id)
    }
  }
  return {
    version: 1,
    projects,
    updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : new Date().toISOString(),
  }
}

function empty(): Factory {
  return { version: 1, projects: [], updatedAt: new Date().toISOString() }
}

export async function readFactory(root: string): Promise<Factory> {
  const file = factoryPath(root)
  try {
    return normalize(JSON.parse(await readFile(file, 'utf8')), file)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return empty()
    throw err
  }
}

export async function writeFactory(root: string, factory: Factory): Promise<void> {
  const file = factoryPath(root)
  const next = { ...factory, version: 1 as const, updatedAt: new Date().toISOString() }
  await mkdir(dirname(file), { recursive: true })
  await writeFile(`${file}.tmp`, JSON.stringify(next, null, 2))
  await rename(`${file}.tmp`, file)
}

/** Finds a project by id, display name or owner, case-insensitively. */
export function findProject(factory: Factory, value: string): FactoryProject | undefined {
  const needle = value.trim().toLowerCase()
  return factory.projects.find(
    (project) =>
      project.id === needle || project.name.toLowerCase() === needle || project.owner.toLowerCase() === needle,
  )
}

export interface ProjectLocalRepo {
  path: string
  nameWithOwner?: string
  name?: string
}

function repoMatches(project: FactoryProject, repo: ProjectLocalRepo): boolean {
  const short = repo.name ?? repo.nameWithOwner?.split('/').pop()
  return project.repos.some((entry) => {
    if (entry === repo.nameWithOwner || entry === repo.name) return true
    const entryShort = entry.includes('/') ? entry.slice(entry.indexOf('/') + 1) : entry
    return short !== undefined && entryShort === short
  })
}

/** The deepest directory shared by every path; for a single path, its parent. */
export function commonParent(paths: string[]): string | undefined {
  const unique = [...new Set(paths.map((path) => resolve(path)))]
  if (unique.length === 0) return undefined
  if (unique.length === 1) return dirname(unique[0])
  const split = unique.map((path) => path.split(sep).filter(Boolean))
  const first = split[0]
  let index = 0
  while (index < first.length && split.every((parts) => parts[index] === first[index])) index += 1
  if (index === 0) return undefined
  const joined = first.slice(0, index).join(sep)
  return sep === '/' ? `/${joined}` : joined
}

/**
 * The directory a PM/advisor session starts in: the project's configured
 * `rootPath`, otherwise the common parent of its local repositories. Never a
 * single repository, so a PM is project-general.
 */
export function projectRootPath(
  project: FactoryProject,
  repos: ProjectLocalRepo[],
  fallback: string = process.cwd(),
): string {
  if (project.rootPath) return expandHome(project.rootPath)
  const paths = repos.filter((repo) => repoMatches(project, repo)).map((repo) => repo.path)
  return commonParent(paths) ?? fallback
}

function ensureTeam(project: FactoryProject, teamId: string): FactoryTeam {
  const existing = project.teams.find((team) => team.id === teamId)
  if (existing) return existing
  const team: FactoryTeam = {
    id: teamId,
    name: titleOf(teamId),
    createdAt: new Date().toISOString(),
  }
  project.teams.push(team)
  return team
}

/**
 * Places every worker in a project and team. Existing installs have no factory
 * file, so this derives projects from worker configs and preserves hand-written
 * factories. Returns the factory and whether anything changed.
 */
export function placeWorkers(factory: Factory, workers: FactoryWorker[]): { factory: Factory; changed: boolean } {
  let changed = false
  const now = new Date().toISOString()
  // Existing full repository names let older short-name configs join the same project.
  const fullRepos = new Map<string, string>()
  for (const project of factory.projects) {
    for (const repo of project.repos) {
      if (!repo.includes('/')) continue
      fullRepos.set(repo.slice(repo.indexOf('/') + 1), repo)
    }
  }
  for (const project of factory.projects) {
    const normalized = [...new Set(project.repos.map((repo) => (!repo.includes('/') && fullRepos.has(repo) ? fullRepos.get(repo) as string : repo)))]
    if (normalized.length !== project.repos.length || normalized.some((repo, index) => repo !== project.repos[index])) {
      project.repos = normalized
      changed = true
    }
  }
  for (const worker of workers) {
    const reference = worker.projectId || worker.project
    let project = findProject(factory, reference)
    const repos = worker.repos.map((repo) => (!repo.includes('/') && fullRepos.has(repo) ? fullRepos.get(repo) as string : repo))
    if (!project) {
      const id = worker.projectId ?? slugify(worker.project)
      if (!id) continue
      const repoOwner = repos
        .map((repo) => (repo.includes('/') ? repo.split('/')[0] : ''))
        .find(Boolean)
      project = {
        id,
        name: worker.project,
        owner: repoOwner ?? worker.project,
        repos: [],
        teams: [],
        createdAt: now,
        updatedAt: now,
      }
      factory.projects.push(project)
      changed = true
    }
    if (project.owner === project.name) {
      const repoOwner = repos.map((repo) => (repo.includes('/') ? repo.split('/')[0] : '')).find(Boolean)
      if (repoOwner) {
        project.owner = repoOwner
        changed = true
      }
    }
    for (const repo of repos) {
      if (repo && !project.repos.includes(repo)) {
        project.repos.push(repo)
        changed = true
      }
    }
    const teamId = worker.teamId ?? defaultTeamId(worker.role)
    // A Project Manager belongs to the project, not to a team; an Advisor is outside the company.
    if (worker.role !== 'pm' && worker.role !== 'advisor' && !project.teams.some((team) => team.id === teamId)) {
      ensureTeam(project, teamId)
      changed = true
    }
  }
  // Worker configs that named the GitHub owner and configs that named the project
  // used to create two projects. Merge same-owner projects, keeping a referenced id.
  const usedIds = new Set(workers.map((worker) => worker.projectId).filter(Boolean))
  const byOwner = new Map<string, FactoryProject[]>()
  for (const project of factory.projects) {
    const key = project.owner.toLowerCase()
    byOwner.set(key, [...(byOwner.get(key) ?? []), project])
  }
  const removed = new Set<string>()
  for (const group of byOwner.values()) {
    if (group.length < 2) continue
    const keep = group.find((project) => usedIds.has(project.id)) ?? group[0]
    for (const project of group) {
      if (project.id === keep.id) continue
      for (const repo of project.repos) if (!keep.repos.includes(repo)) keep.repos.push(repo)
      for (const team of project.teams) if (!keep.teams.some((candidate) => candidate.id === team.id)) keep.teams.push(team)
      removed.add(project.id)
      changed = true
    }
    keep.updatedAt = now
  }
  if (removed.size) factory.projects = factory.projects.filter((project) => !removed.has(project.id))
  return { factory, changed }
}

function findOrThrow(factory: Factory, id: string): FactoryProject {
  const project = factory.projects.find((candidate) => candidate.id === id)
  if (!project) throw new Error(`unknown project ${id}`)
  return project
}

export interface ProjectInput {
  id?: string
  name: string
  owner: string
  repos?: string[]
}

export async function saveProject(root: string, raw: unknown): Promise<FactoryProject> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('project must be an object')
  const input = raw as Record<string, unknown>
  const name = needString(input.name, 'project.name')
  const owner = needString(input.owner, 'project.owner')
  const id = typeof input.id === 'string' && input.id.trim() ? input.id.trim() : slugify(name)
  assertFactoryId(id, 'project.id')
  const repos =
    input.repos === undefined
      ? undefined
      : Array.isArray(input.repos) && input.repos.every((repo) => typeof repo === 'string' && repo.trim())
        ? [...new Set((input.repos as string[]).map((repo) => repo.trim()))]
        : (() => {
            throw new Error('project.repos must be an array of repository names')
          })()
  if (input.rootPath !== undefined && input.rootPath !== null && typeof input.rootPath !== 'string') {
    throw new Error('project.rootPath must be a string')
  }
  const rootPath =
    typeof input.rootPath === 'string' && input.rootPath.trim()
      ? expandHome(input.rootPath.trim())
      : input.rootPath === undefined
        ? undefined
        : ''
  const factory = await readFactory(root)
  const existing = factory.projects.find((project) => project.id === id)
  const now = new Date().toISOString()
  const project: FactoryProject = existing
    ? {
        ...existing,
        name,
        owner,
        ...(repos ? { repos } : {}),
        updatedAt: now,
      }
    : {
        id,
        name,
        owner,
        repos: repos ?? [],
        teams: [],
        createdAt: now,
        updatedAt: now,
      }
  if (rootPath !== undefined) {
    if (rootPath) project.rootPath = rootPath
    else delete project.rootPath
  }
  if (input.slackChannel !== undefined) {
    const channel = parseSlackChannel(input.slackChannel, 'project.slackChannel')
    if (channel) project.slackChannel = channel
    else delete project.slackChannel
  }
  if (existing) factory.projects = factory.projects.map((candidate) => (candidate.id === id ? project : candidate))
  else factory.projects.push(project)
  await writeFactory(root, factory)
  await appendAudit(root, {
    actor: 'user',
    type: existing ? 'project.updated' : 'project.created',
    message: `${project.id} (${project.name})`,
  })
  return project
}

export async function deleteProject(root: string, id: string): Promise<string> {
  assertFactoryId(id, 'project.id')
  const factory = await readFactory(root)
  const project = findOrThrow(factory, id)
  factory.projects = factory.projects.filter((candidate) => candidate.id !== id)
  await writeFactory(root, factory)
  await appendAudit(root, { actor: 'user', type: 'project.deleted', message: `${project.id} (${project.name})` })
  return `project ${id} deleted`
}

export async function saveTeam(root: string, projectId: string, raw: unknown): Promise<FactoryTeam> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('team must be an object')
  const input = raw as Record<string, unknown>
  const name = needString(input.name, 'team.name')
  const id = typeof input.id === 'string' && input.id.trim() ? input.id.trim() : slugify(name)
  assertFactoryId(id, 'team.id')
  if (input.description !== undefined && typeof input.description !== 'string') {
    throw new Error('team.description must be a string')
  }
  const factory = await readFactory(root)
  const project = findOrThrow(factory, projectId)
  const existing = project.teams.find((team) => team.id === id)
  const team: FactoryTeam = existing
    ? { ...existing, name, ...(typeof input.description === 'string' ? { description: input.description.trim() } : {}) }
    : {
        id,
        name,
        ...(typeof input.description === 'string' && input.description.trim()
          ? { description: input.description.trim() }
          : {}),
        createdAt: new Date().toISOString(),
      }
  project.teams = existing ? project.teams.map((candidate) => (candidate.id === id ? team : candidate)) : [...project.teams, team]
  project.updatedAt = new Date().toISOString()
  await writeFactory(root, factory)
  await appendAudit(root, {
    actor: 'user',
    type: existing ? 'team.updated' : 'team.created',
    message: `${project.id}/${team.id} (${team.name})`,
  })
  return team
}

export async function deleteTeam(root: string, projectId: string, teamId: string): Promise<string> {
  assertFactoryId(teamId, 'team.id')
  const factory = await readFactory(root)
  const project = findOrThrow(factory, projectId)
  const team = project.teams.find((candidate) => candidate.id === teamId)
  if (!team) throw new Error(`unknown team ${teamId} in ${projectId}`)
  project.teams = project.teams.filter((candidate) => candidate.id !== teamId)
  project.updatedAt = new Date().toISOString()
  await writeFactory(root, factory)
  await appendAudit(root, { actor: 'user', type: 'team.deleted', message: `${project.id}/${team.id} (${team.name})` })
  return `team ${projectId}/${teamId} deleted`
}
