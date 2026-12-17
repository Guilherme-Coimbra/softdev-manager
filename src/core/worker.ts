import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, open, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { appendAudit, formatAudit, readAudit } from './audit'
import { EFFORTS, resolveConfigPath, type StageDefaults } from './config'
import { withFileLock } from './fileLock'
import type { BlockedCheck, PlannerDecision, SelectionSnapshot } from './selection'
import { resolveJournalRoot, type IssueRef } from './journal'
import { readOwner } from './requests'
import { parseScope, type ScopeRule } from './scope'

/** A same-day working window; `days` uses 0 = Sunday … 6 = Saturday. */
export interface ActiveHours {
  from: string
  to: string
  timezone: string
  days: number[]
}

/** `manager` is a team's Team Manager: it picks issues and hands them to the team's collaborators (`issues` workers). */
export type WorkerRole = 'issues' | 'advisor' | 'manager' | 'pm'

/** How a worker appears in Slack (docs/SLACK.md): the name and icon on its messages, and the handle it is addressed by. */
export interface WorkerPersona {
  /** Normally absent: the worker's name in Slack is its display name. */
  name?: string
  /** The main word people write after `@`. */
  handle?: string
  /** Other words that also reach this worker (`@dan` for `@david`). */
  aliases?: string[]
  icon?: string
}

export interface WorkerConfig {
  version: 1
  /** What the worker does. Issues is the default for existing configs. */
  role: WorkerRole
  /** Stable project reference; falls back to `project` for older configs. */
  projectId?: string
  /** Stable team reference inside the project; defaults by role. */
  teamId?: string
  project: string
  repos: string[]
  /** Only issues carrying every one of these labels are candidates (a sprint scope, for example). */
  requiredLabels?: string[]
  /** Which issues the worker may pick (labels, issue types, …); every rule must match. */
  scope?: ScopeRule[]
  profile: string
  model: string
  effort?: string
  stages?: Record<string, StageDefaults>
  /** Editable prompts for the worker's LLM moments. */
  prompts?: { planner?: string }
  /** Planner provider/model/effort; falls back to the worker defaults. */
  planner?: { profile?: string; model?: string; effort?: string }
  /** New issue selection is paused outside this window; running sessions continue. */
  activeHours?: ActiveHours
  /** How many issues this worker may have assigned, including ones waiting for a person. */
  maxActive: number
  /** How many assigned issues may have a live session at once. */
  maxWorking: number
  pollSeconds: number
  persona?: WorkerPersona
  /**
   * Who holds the role: an AI (the app runs its sessions) or a person (the app runs none; requests to it stay in Slack
   * and meetings for that person, and the app says they are waiting). Default `ai`.
   */
  driver?: WorkerDriver
  /** The worker's brief: a template that starts each of its sessions (`roleBrief.ts`). Absent: the default. */
  brief?: string
  /** An Advisor may search and read the web in meetings (WebSearch, WebFetch); default on. */
  web?: boolean
  /** An Advisor may read and write Notion through the Notion MCP server; default on. */
  notion?: boolean
  /**
   * A cheaper provider and model for small jobs the app knows are small (an answer by reaction, the daily look, the
   * daily note, a look at what needs attention). Absent: the worker's own.
   */
  light?: { profile: string; model: string; effort?: string }
  /** The model for work that needs strong reasoning (a Project Manager's planning), chosen by the app by task. */
  strong?: { profile: string; model: string; effort?: string }
}

export type WorkerDriver = 'ai' | 'person'

/** Whether the app works for this worker now: AI-driven and switched on (not paused, stopped or failed). */
export function aiWorking(state: Pick<WorkerState, 'status' | 'driver'>): boolean {
  return state.status === 'running' && state.driver !== 'person'
}

export type WorkerStatus = 'running' | 'paused' | 'stopped' | 'error'

export interface WorkerState {
  /** Stable worker id, also the config file and journal directory name. */
  name: string
  /** Editable name shown in the app; falls back to the id. */
  displayName?: string
  project: string
  projectId?: string
  teamId?: string
  role?: WorkerRole
  status: WorkerStatus
  pid: number
  active: IssueRef[]
  parked: IssueRef[]
  /** Why each parked issue was last parked, keyed by `owner/repo#number`. */
  parkedReasons?: Record<string, string>
  /** Issues a person assigned by hand; the worker takes them on its next cycle, as if it had picked them. */
  requested?: IssueRef[]
  /** Issues the planner chose although their prerequisite pull requests are not merged. */
  blocked: Record<string, string[]>
  /** Last dependency check per blocked issue, so the console can show what is missing. */
  blockedChecks?: Record<string, BlockedCheck>
  lastAssignment?: string
  /** Why the worker is running but not selecting work (for example outside working hours). */
  waiting?: string
  /** Mirrors the config's `driver`, so the owner and console read it with the state. */
  driver?: WorkerDriver
  /** After a planner decline, do not ask the planner again before this ISO time. */
  plannerCooldownUntil?: string
  error?: string
  warning?: string
  updatedAt: string
}

const WORKER_NAME = /^[a-z0-9][a-z0-9-]*$/
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

export function assertWorkerName(name: string): void {
  if (!WORKER_NAME.test(name)) throw new Error('worker name must use lowercase letters, numbers and dashes')
}

/** A display name is free text, but it must not be empty or break the row. */
export function assertWorkerDisplayName(name: string): void {
  if (!name.trim()) throw new Error('worker name must not be empty')
  if (name.length > 80) throw new Error('worker name must be 80 characters or fewer')
  if (/[\r\n]/.test(name)) throw new Error('worker name must be one line')
}

export function workerDir(root: string, name: string): string {
  assertWorkerName(name)
  return join(root, 'workers', name)
}

export function workerConfigPath(name: string): string {
  assertWorkerName(name)
  return join(dirname(resolveConfigPath()), 'workers', `${name}.json`)
}

/** The worker's own pipelines (docs/PIPELINES.md); a folder, so the workers listing never mistakes it for a config. */
export function workerPipelinesPath(name: string): string {
  assertWorkerName(name)
  return join(dirname(resolveConfigPath()), 'workers', name, 'pipelines.json')
}

function minutesOf(hhmm: string): number {
  const [hour, minute] = hhmm.split(':').map(Number)
  return hour * 60 + minute
}

function parseActiveHours(value: unknown, file: string): ActiveHours | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${file}: activeHours must be an object`)
  }
  const hours = value as Record<string, unknown>
  for (const key of Object.keys(hours)) {
    if (!['from', 'to', 'timezone', 'days'].includes(key)) throw new Error(`${file}: activeHours.${key}: unknown key`)
  }
  if (typeof hours.from !== 'string' || !HHMM.test(hours.from)) {
    throw new Error(`${file}: activeHours.from must be HH:MM`)
  }
  if (typeof hours.to !== 'string' || !HHMM.test(hours.to)) {
    throw new Error(`${file}: activeHours.to must be HH:MM`)
  }
  const from = hours.from
  const to = hours.to
  if (minutesOf(from) === minutesOf(to)) {
    throw new Error(`${file}: activeHours.from and activeHours.to must differ`)
  }
  if (typeof hours.timezone !== 'string' || !hours.timezone) {
    throw new Error(`${file}: activeHours.timezone must be a non-empty string`)
  }
  const timezone = hours.timezone
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: timezone })
  } catch {
    throw new Error(`${file}: activeHours.timezone is not a valid IANA time zone`)
  }
  if (!Array.isArray(hours.days) || hours.days.length === 0) {
    throw new Error(`${file}: activeHours.days must be a non-empty array`)
  }
  const days = new Set<number>()
  for (const day of hours.days) {
    if (!Number.isInteger(day) || day < 0 || day > 6) throw new Error(`${file}: activeHours.days must contain 0-6`)
    days.add(day as number)
  }
  return { from, to, timezone, days: [...days].sort((a, b) => a - b) }
}

function parseLight(value: unknown, file: string): WorkerConfig['light'] | undefined {
  if (value === undefined || value === null) return undefined
  const light = value as Record<string, unknown>
  if (typeof light !== 'object' || typeof light.profile !== 'string' || !light.profile || typeof light.model !== 'string' || !light.model) {
    throw new Error(`${file}: light needs a profile and a model`)
  }
  return { profile: light.profile, model: light.model, ...(typeof light.effort === 'string' && light.effort ? { effort: light.effort } : {}) }
}

function parseWorkerPrompts(value: unknown, file: string): { planner?: string } | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${file}: prompts must be an object`)
  }
  const prompts = value as Record<string, unknown>
  for (const key of Object.keys(prompts)) {
    if (key !== 'planner') throw new Error(`${file}: prompts.${key}: unknown key`)
  }
  return typeof prompts.planner === 'string' ? { planner: prompts.planner } : {}
}

function parseWorkerPlanner(value: unknown, file: string): { profile?: string; model?: string; effort?: string } | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${file}: planner must be an object`)
  }
  const planner = value as Record<string, unknown>
  for (const key of Object.keys(planner)) {
    if (!['profile', 'model', 'effort'].includes(key)) throw new Error(`${file}: planner.${key}: unknown key`)
  }
  for (const key of ['profile', 'model'] as const) {
    if (planner[key] !== undefined && (typeof planner[key] !== 'string' || !planner[key].trim())) {
      throw new Error(`${file}: planner.${key} must be a non-empty string`)
    }
  }
  if (planner.effort !== undefined && !(EFFORTS as readonly string[]).includes(planner.effort as string)) {
    throw new Error(`${file}: planner.effort must be one of ${EFFORTS.join(', ')}`)
  }
  return {
    ...(typeof planner.profile === 'string' ? { profile: planner.profile.trim() } : {}),
    ...(typeof planner.model === 'string' ? { model: planner.model.trim() } : {}),
    ...(typeof planner.effort === 'string' ? { effort: planner.effort } : {}),
  }
}

function parsePersona(raw: unknown, file: string): WorkerPersona | undefined {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${file}: persona must be an object`)
  const value = raw as Record<string, unknown>
  for (const key of Object.keys(value)) if (!['name', 'handle', 'aliases', 'icon'].includes(key)) throw new Error(`${file}: persona.${key}: unknown key`)
  const out: WorkerPersona = {}
  const text = (key: 'name' | 'handle' | 'icon'): string | undefined => {
    const entry = value[key]
    if (entry === undefined || entry === null || entry === '') return undefined
    if (typeof entry !== 'string') throw new Error(`${file}: persona.${key} must be text`)
    return entry.trim() || undefined
  }
  const name = text('name')
  if (name) {
    if (name.length > 80) throw new Error(`${file}: persona.name is at most 80 characters`)
    out.name = name
  }
  const handle = text('handle')
  if (handle) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,30}$/.test(handle)) throw new Error(`${file}: persona.handle is one word of letters, numbers, - and _ (it is what people write after @)`)
    out.handle = handle
  }
  if (value.aliases !== undefined && value.aliases !== null) {
    if (!Array.isArray(value.aliases) || value.aliases.some((entry) => typeof entry !== 'string')) throw new Error(`${file}: persona.aliases must be a list of words`)
    const aliases = [...new Set((value.aliases as string[]).map((entry) => entry.trim().replace(/^@/, '')).filter(Boolean))].filter((entry) => entry.toLowerCase() !== handle?.toLowerCase())
    for (const alias of aliases) {
      if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,30}$/.test(alias)) throw new Error(`${file}: persona.aliases: "${alias}" is not one word of letters, numbers, - and _`)
    }
    if (aliases.length > 10) throw new Error(`${file}: persona.aliases: at most 10`)
    if (aliases.length) out.aliases = aliases
  }
  const icon = text('icon')
  if (icon) {
    if (!/^:[a-z0-9_+-]+:$/.test(icon) && !/^https:\/\/\S+$/.test(icon)) throw new Error(`${file}: persona.icon is an emoji like :robot_face: or an https image address`)
    out.icon = icon
  }
  return Object.keys(out).length ? out : undefined
}

/** Validates a worker config (file or a console edit) and returns the normalized form. */
export function parseWorkerConfig(raw: unknown, file = 'worker config'): WorkerConfig {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error(`${file}: must be an object`)
  const value = raw as Record<string, unknown>
  const allowed = [
    'version',
    'role',
    'projectId',
    'teamId',
    'project',
    'repos',
    'requiredLabels',
    'scope',
    'profile',
    'model',
    'effort',
    'stages',
    'prompts',
    'planner',
    'activeHours',
    'auto', // the old advisor's merge settings: still read, no longer used
    'maxActive',
    'maxWorking',
    'pollSeconds',
    'persona',
    'driver',
    'brief',
    'web',
    'notion',
    'light',
    'strong',
  ]
  for (const key of Object.keys(value)) if (!allowed.includes(key)) throw new Error(`${file}: ${key}: unknown key`)
  if (value.version !== 1) throw new Error(`${file}: version must be 1`)
  if (value.role !== undefined && value.role !== 'issues' && value.role !== 'advisor' && value.role !== 'manager' && value.role !== 'pm') {
    throw new Error(`${file}: role must be issues, manager, pm or advisor`)
  }
  if (value.driver !== undefined && value.driver !== 'ai' && value.driver !== 'person') throw new Error(`${file}: driver must be ai or person`)
  if (typeof value.project !== 'string' || !value.project.trim()) {
    throw new Error(`${file}: project must be a non-empty string`)
  }
  for (const key of ['projectId', 'teamId'] as const) {
    if (value[key] !== undefined) {
      if (typeof value[key] !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(value[key] as string)) {
        throw new Error(`${file}: ${key} must use lowercase letters, numbers and dashes`)
      }
    }
  }
  if (!Array.isArray(value.repos) || value.repos.some((repo) => typeof repo !== 'string' || !repo)) {
    throw new Error(`${file}: repos must be an array of repository names`)
  }
  if (
    value.requiredLabels !== undefined &&
    (!Array.isArray(value.requiredLabels) ||
      value.requiredLabels.some((label) => typeof label !== 'string' || !label.trim()))
  ) {
    throw new Error(`${file}: requiredLabels must be an array of non-empty labels`)
  }
  if (typeof value.profile !== 'string' || !value.profile) throw new Error(`${file}: profile must be a non-empty string`)
  if (typeof value.model !== 'string' || !value.model) throw new Error(`${file}: model must be a non-empty string`)
  if (value.effort !== undefined) {
    if (typeof value.effort !== 'string' || !(EFFORTS as readonly string[]).includes(value.effort)) {
      throw new Error(`${file}: effort must be one of ${EFFORTS.join(', ')}`)
    }
  }
  if (value.stages !== undefined && (typeof value.stages !== 'object' || value.stages === null || Array.isArray(value.stages))) {
    throw new Error(`${file}: stages must be an object`)
  }
  if (value.pollSeconds !== undefined && (typeof value.pollSeconds !== 'number' || value.pollSeconds <= 0)) {
    throw new Error(`${file}: pollSeconds must be a positive number`)
  }
  if (value.maxActive !== undefined && (!Number.isInteger(value.maxActive) || (value.maxActive as number) < 1)) {
    throw new Error(`${file}: maxActive must be a positive integer`)
  }
  if (value.maxWorking !== undefined && (!Number.isInteger(value.maxWorking) || (value.maxWorking as number) < 1)) {
    throw new Error(`${file}: maxWorking must be a positive integer`)
  }
  return {
    version: 1,
    role: (value.role as WorkerRole | undefined) ?? 'issues',
    ...(typeof value.projectId === 'string' ? { projectId: value.projectId } : {}),
    ...(typeof value.teamId === 'string' ? { teamId: value.teamId } : {}),
    project: value.project,
    repos: value.repos as string[],
    ...(Array.isArray(value.requiredLabels)
      ? { requiredLabels: [...new Set((value.requiredLabels as string[]).map((label) => label.trim()))] }
      : {}),
    ...(value.scope !== undefined ? { scope: parseScope(value.scope, file) } : {}),
    profile: value.profile,
    model: value.model,
    effort: typeof value.effort === 'string' ? value.effort : undefined,
    stages: value.stages as Record<string, StageDefaults> | undefined,
    prompts: parseWorkerPrompts(value.prompts, file),
    planner: parseWorkerPlanner(value.planner, file),
    activeHours: parseActiveHours(value.activeHours, file),
    maxActive: (value.maxActive as number | undefined) ?? 1,
    maxWorking: (value.maxWorking as number | undefined) ?? (value.maxActive as number | undefined) ?? 1,
    pollSeconds: (value.pollSeconds as number | undefined) ?? 30,
    ...(parsePersona(value.persona, file) ? { persona: parsePersona(value.persona, file) } : {}),
    ...(value.driver === 'person' ? { driver: 'person' as const } : {}),
    ...(typeof value.brief === 'string' && value.brief.trim() ? { brief: value.brief } : {}),
    ...(value.web === false ? { web: false } : {}),
    ...(value.notion === false ? { notion: false } : {}),
    ...(parseLight(value.light, file) ? { light: parseLight(value.light, file) } : {}),
    ...(parseLight(value.strong, file) ? { strong: parseLight(value.strong, file) } : {}),
  }
}

/** The planner prompt shown and used when the worker has no override. */
export function defaultPlannerPrompt(project: string): string {
  return `You are the planner for project ${project}. Choose the next issue for an autonomous worker.

Read the issues and any linked project documents you need with the available read-only tools. Prioritize according to the project's sprint and conventions. Never choose an issue whose prerequisite pull request is not merged. Do not write to GitHub, Notion, files, or any external service.`
}

/** Every valid worker config, by worker id; a file that does not parse is skipped. */
export async function listWorkerConfigs(): Promise<{ name: string; config: WorkerConfig }[]> {
  const dir = join(dirname(resolveConfigPath()), 'workers')
  let files: string[]
  try {
    files = await readdir(dir)
  } catch {
    return []
  }
  const out: { name: string; config: WorkerConfig }[] = []
  for (const file of files.sort()) {
    if (!file.endsWith('.json')) continue
    const name = file.slice(0, -'.json'.length)
    try {
      out.push({ name, config: await loadWorkerConfig(name) })
    } catch {
      // an invalid config is reported by its own worker
    }
  }
  return out
}

export async function loadWorkerConfig(name: string): Promise<WorkerConfig> {
  const file = workerConfigPath(name)
  const raw = JSON.parse(await readFile(file, 'utf8')) as unknown
  return parseWorkerConfig(raw, file)
}

/** Saves a console or CLI edit after the same validation a hand-written file gets. */
export async function saveWorkerConfig(name: string, raw: unknown): Promise<WorkerConfig> {
  const config = parseWorkerConfig(raw)
  await writeJson(workerConfigPath(name), config)
  return config
}

/** Whether `now` is inside the configured working window (always true when unset). */
export function activeHoursState(
  hours: ActiveHours | undefined,
  now: Date = new Date(),
): { active: boolean; reason?: string } {
  if (!hours) return { active: true }
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: hours.timezone,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now)
  const part = (type: string): string => parts.find((candidate) => candidate.type === type)?.value ?? ''
  const day = WEEKDAYS.indexOf(part('weekday'))
  const minutes = Number(part('hour')) * 60 + Number(part('minute'))
  const from = minutesOf(hours.from)
  const to = minutesOf(hours.to)
  // A window whose end is earlier than its start runs overnight. `days` names
  // the day the window starts, so a 22:00–07:00 Monday window also covers
  // Tuesday before 07:00.
  const previousDay = (day + 6) % 7
  const active =
    from < to
      ? hours.days.includes(day) && minutes >= from && minutes < to
      : (hours.days.includes(day) && minutes >= from) || (hours.days.includes(previousDay) && minutes < to)
  return active ? { active: true } : { active: false, reason: `outside working hours (${hours.from}–${hours.to} ${hours.timezone})` }
}

async function writeJson(file: string, value: unknown): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  await writeFile(`${file}.tmp`, JSON.stringify(value, null, 2))
  await rename(`${file}.tmp`, file)
}

async function readJson<T>(file: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as T
  } catch {
    return undefined
  }
}

const statePath = (root: string, name: string): string => join(workerDir(root, name), 'state.json')
const selectionPath = (root: string, name: string): string => join(workerDir(root, name), 'selection.json')
const decisionPath = (root: string, name: string): string => join(workerDir(root, name), 'planner-decision.json')

/** Last eligibility scan, written by the worker and rendered by the console. */
export async function readSelection(root: string, name: string): Promise<SelectionSnapshot | undefined> {
  const value = await readJson<SelectionSnapshot>(selectionPath(root, name))
  return value?.version === 1 && Array.isArray(value.candidates) && Array.isArray(value.excluded)
    ? value
    : undefined
}

export async function writeSelection(root: string, name: string, snapshot: SelectionSnapshot): Promise<void> {
  await writeJson(selectionPath(root, name), snapshot)
}

/** Last planner round, including its prompt and raw result. */
export async function readPlannerDecision(
  root: string,
  name: string,
): Promise<PlannerDecision | undefined> {
  const value = await readJson<PlannerDecision>(decisionPath(root, name))
  return value?.version === 1 && typeof value.status === 'string' ? value : undefined
}

export async function writePlannerDecision(
  root: string,
  name: string,
  decision: Omit<PlannerDecision, 'version' | 'worker'>,
): Promise<void> {
  await writeJson(decisionPath(root, name), { version: 1, worker: name, ...decision })
}

export async function readWorkerState(root: string, name: string): Promise<WorkerState | undefined> {
  const state = await readJson<WorkerState & { active?: IssueRef | IssueRef[] }>(statePath(root, name))
  if (!state) return undefined
  return {
    ...state,
    active: Array.isArray(state.active) ? state.active : state.active ? [state.active] : [],
  }
}

export async function writeWorkerState(root: string, state: WorkerState): Promise<void> {
  await writeJson(statePath(root, state.name), { ...state, updatedAt: new Date().toISOString() })
}

/**
 * Reads, merges and writes worker state under a cross-process lock. Every patch uses this
 * so a console action (rename, unblock, toggle) cannot be lost to a worker tick.
 */
export async function mutateWorkerState(
  root: string,
  name: string,
  mutate: (state: WorkerState) => WorkerState | void,
): Promise<WorkerState> {
  return withFileLock(
    statePath(root, name),
    async () => {
      const current = await readWorkerState(root, name)
      if (!current) throw new Error(`worker ${name} has no state`)
      const next = { ...(mutate(current) ?? current), name, updatedAt: new Date().toISOString() }
      await writeJson(statePath(root, name), next)
      return next
    },
    'worker state',
  )
}

/** Queues a hand assignment for a worker; its next cycle takes it. Returns false when it was already queued or assigned. */
export async function requestAssignment(root: string, name: string, ref: IssueRef): Promise<boolean> {
  let added = false
  await mutateWorkerState(root, name, (state) => {
    const key = `${ref.owner}/${ref.repo}#${ref.number}`
    const same = (issue: IssueRef): boolean => `${issue.owner}/${issue.repo}#${issue.number}` === key
    if (state.active.some(same) || (state.requested ?? []).some(same)) return state
    added = true
    return { ...state, requested: [...(state.requested ?? []), ref] }
  })
  return added
}

/** Takes (and clears) the hand assignments waiting for a worker. */
export async function takeRequestedAssignments(root: string, name: string): Promise<IssueRef[]> {
  let taken: IssueRef[] = []
  await mutateWorkerState(root, name, (state) => {
    taken = state.requested ?? []
    if (taken.length === 0) return state
    return { ...state, requested: [] }
  })
  return taken
}

export async function updateWorkerState(
  root: string,
  name: string,
  patch: Partial<Omit<WorkerState, 'name' | 'pid'>>,
): Promise<WorkerState> {
  return mutateWorkerState(root, name, (current) => ({ ...current, ...patch }))
}

function alive(pid: number): boolean {
  // pid 0 means "this process group" to process.kill; never treat it as a worker.
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

export async function startWorker(name: string, entry: string, options: { readyMs?: number } = {}): Promise<string> {
  const root = resolveJournalRoot()
  if (!(await readOwner(root))) throw new Error('softdev-manager is not running; start softdev serve first')
  await loadWorkerConfig(name)
  const current = await readWorkerState(root, name)
  // A controller recorded as stopped is not running, even while its killed process is still being reaped.
  if (current && current.status !== 'stopped' && alive(current.pid)) {
    if (current.status === 'paused' || current.status === 'error') {
      await updateWorkerState(root, name, {
        status: 'running',
        error: undefined,
        plannerCooldownUntil: undefined,
      })
      await appendAudit(root, { actor: 'user', type: 'worker.resumed', worker: name })
      return `worker ${name} resumed`
    }
    throw new Error(`worker ${name} is already ${current.status}`)
  }
  const dir = workerDir(root, name)
  await mkdir(dir, { recursive: true })
  const log = await open(join(dir, 'worker.log'), 'a')
  const child = spawn(process.execPath, [entry, 'worker', 'run', name], {
    detached: true,
    stdio: ['ignore', log.fd, log.fd],
  })
  await log.close()
  child.unref()
  // A busy machine can take half a minute to bring a controller up; 5 s left restarted workers half-started.
  const deadline = Date.now() + (options.readyMs ?? 30_000)
  while (Date.now() < deadline) {
    const state = await readWorkerState(root, name)
    if (state && state.pid === child.pid && state.status === 'running') return `worker ${name} started (pid ${child.pid})`
    if (!alive(child.pid as number)) throw new Error(`worker ${name} exited during startup; see ${join(dir, 'worker.log')}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error(`worker ${name} did not report ready; see ${join(dir, 'worker.log')}`)
}

/** Creates a stopped worker from the console's creation form. */
export async function createWorker(name: string, raw: unknown): Promise<string> {
  assertWorkerName(name)
  const root = resolveJournalRoot()
  if (existsSync(workerConfigPath(name)) || (await readWorkerState(root, name))) {
    throw new Error(`worker ${name} already exists`)
  }
  const config = parseWorkerConfig(raw)
  await saveWorkerConfig(name, config)
  await writeWorkerState(root, {
    name,
    project: config.project,
    ...(config.projectId ? { projectId: config.projectId } : {}),
    ...(config.teamId ? { teamId: config.teamId } : {}),
    // Shown at once by the console, before the worker first runs.
    ...(config.persona?.name ? { displayName: config.persona.name } : {}),
    ...(config.driver === 'person' ? { driver: 'person' as const } : {}),
    role: config.role,
    status: 'stopped',
    pid: 0,
    active: [],
    parked: [],
    blocked: {},
    updatedAt: new Date().toISOString(),
  })
  await appendAudit(root, { actor: 'user', type: 'worker.created', worker: name, message: 'created from console' })
  return `worker ${name} created (stopped)`
}

/** Stops a worker, archives its state/reports/memory, and removes its config. */
export async function deleteWorker(name: string, root = resolveJournalRoot()): Promise<string> {
  assertWorkerName(name)
  const state = await readWorkerState(root, name)
  if (!state && !existsSync(workerConfigPath(name))) throw new Error(`unknown worker ${name}`)
  if (state && alive(state.pid)) await stopWorker(name, root)
  const archive = join(root, 'workers', 'archive')
  await mkdir(archive, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const dir = workerDir(root, name)
  if (existsSync(dir)) await rename(dir, join(archive, `${name}-${stamp}`))
  await rm(workerConfigPath(name), { force: true })
  await rm(dirname(workerPipelinesPath(name)), { recursive: true, force: true })
  await appendAudit(root, { actor: 'user', type: 'worker.deleted', worker: name, message: `archived ${stamp}` })
  return `worker ${name} deleted; state archived`
}

/** Copies a worker config for a second worker (Developer2) and leaves it stopped. */
export async function cloneWorker(source: string, target: string): Promise<string> {
  assertWorkerName(source)
  assertWorkerName(target)
  if (source === target) throw new Error('worker clone needs a different target name')
  const root = resolveJournalRoot()
  if (existsSync(workerConfigPath(target)) || (await readWorkerState(root, target))) {
    throw new Error(`worker ${target} already exists`)
  }
  const config = await loadWorkerConfig(source)
  await saveWorkerConfig(target, config)
  if (existsSync(workerPipelinesPath(source))) {
    await mkdir(dirname(workerPipelinesPath(target)), { recursive: true })
    await copyFile(workerPipelinesPath(source), workerPipelinesPath(target))
  }
  await writeWorkerState(root, {
    name: target,
    project: config.project,
    ...(config.projectId ? { projectId: config.projectId } : {}),
    ...(config.teamId ? { teamId: config.teamId } : {}),
    role: config.role,
    status: 'stopped',
    pid: 0,
    active: [],
    parked: [],
    blocked: {},
    updatedAt: new Date().toISOString(),
  })
  await appendAudit(root, {
    actor: 'user',
    type: 'worker.created',
    worker: target,
    message: `cloned from ${source}`,
  })
  return `worker ${target} created from ${source} (stopped)`
}

/** Changes only the display name. The worker id, config file and journal directory stay put. */
export async function renameWorker(name: string, target: string): Promise<string> {
  assertWorkerName(name)
  const displayName = target.trim()
  assertWorkerDisplayName(displayName)
  const root = resolveJournalRoot()
  const state = await readWorkerState(root, name)
  if (!state && !existsSync(workerConfigPath(name))) throw new Error(`unknown worker ${name}`)
  if (!state) throw new Error(`worker ${name} has no state; start it once before renaming`)
  const value = displayName === name ? undefined : displayName
  await updateWorkerState(root, name, { displayName: value })
  await appendAudit(root, {
    actor: 'user',
    type: 'worker.renamed',
    worker: name,
    message: value ? `shown as ${value}` : 'uses its id',
  })
  return value ? `worker ${name} is now shown as ${value}` : `worker ${name} uses its id again`
}

export async function pauseWorker(name: string): Promise<string> {
  const root = resolveJournalRoot()
  const state = await readWorkerState(root, name)
  if (!state) throw new Error(`unknown worker ${name}`)
  if (!alive(state.pid)) throw new Error(`worker ${name} is not running`)
  if (state.status === 'paused') return `worker ${name} is already paused`
  await updateWorkerState(root, name, { status: 'paused' })
  await appendAudit(root, { actor: 'user', type: 'worker.paused', worker: name })
  return `worker ${name} paused; its stage sessions keep running`
}

export async function stopWorker(name: string, root = resolveJournalRoot()): Promise<string> {
  const state = await readWorkerState(root, name)
  if (!state) throw new Error(`unknown worker ${name}`)
  await appendAudit(root, { actor: 'user', type: 'worker.stop-requested', worker: name })
  if (alive(state.pid)) process.kill(state.pid, 'SIGTERM')
  const deadline = Date.now() + 5000
  while (alive(state.pid) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10))
  if (alive(state.pid)) throw new Error(`worker ${name} did not stop`)
  if ((await readWorkerState(root, name))?.status !== 'stopped') await updateWorkerState(root, name, { status: 'stopped' })
  return `worker ${name} stopped; its stage sessions keep running`
}

/**
 * Restarts a worker controller so it runs the installed build: a Node process keeps the
 * code it started with, so a deploy alone does not update it. Its stage sessions are
 * detached and keep running. A worker that was not running stays stopped.
 */
export async function restartWorker(
  name: string,
  entry: string,
  root = resolveJournalRoot(),
  options: { readyMs?: number; lateMs?: number } = {},
): Promise<string> {
  const state = await readWorkerState(root, name)
  if (!state) throw new Error(`unknown worker ${name}`)
  // A worker whose process is gone but whose state says it should run (a boot ended it) is started, not skipped.
  if (state.status === 'stopped' || (state.status === 'error' && !alive(state.pid))) return `worker ${name} was not running; left stopped`
  const paused = state.status === 'paused'
  await appendAudit(root, { actor: 'user', type: 'worker.restart-requested', worker: name })
  if (alive(state.pid)) process.kill(state.pid, 'SIGTERM')
  const deadline = Date.now() + 20_000
  while (alive(state.pid) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100))
  if (alive(state.pid)) process.kill(state.pid, 'SIGKILL')
  const reaped = Date.now() + 5_000
  while (alive(state.pid) && Date.now() < reaped) await new Promise((resolve) => setTimeout(resolve, 100))
  await updateWorkerState(root, name, { status: 'stopped' })
  let started: string
  try {
    started = await startWorker(name, entry, { readyMs: options.readyMs })
  } catch (err) {
    if (!paused || !(err as Error).message.includes('did not report ready')) throw err
    // Still starting, only slowly: wait for it, so a worker that was paused is never left running.
    const until = Date.now() + (options.lateMs ?? 90_000)
    let up = false
    while (Date.now() < until && !up) {
      const current = await readWorkerState(root, name)
      up = current !== undefined && current.status === 'running' && alive(current.pid)
      if (!up) await new Promise((resolve) => setTimeout(resolve, 250))
    }
    if (!up) throw err
    started = `worker ${name} started (slowly)`
  }
  if (paused) await pauseWorker(name)
  return `worker ${name} restarted (${started})${paused ? ' and paused again' : ''}`
}

/**
 * Restarts every worker controller that is running or should be (its state says running or paused, its process is
 * gone); the result has one line per worker.
 */
export async function restartRunningWorkers(entry: string, root = resolveJournalRoot()): Promise<string[]> {
  const lines: string[] = []
  for (const name of (await readdir(join(root, 'workers')).catch(() => [] as string[])).sort()) {
    const state = await readWorkerState(root, name).catch(() => undefined) // raw: `workerStates` shows a dead 'running' worker as stopped
    if (!state || (state.status === 'stopped' || (state.status === 'error' && !alive(state.pid)))) continue
    lines.push(await restartWorker(state.name, entry, root))
  }
  return lines
}

export interface WorkerSupervisorOptions {
  root?: string
  start?: (name: string, entry: string) => Promise<string>
  pause?: (name: string) => Promise<string>
  /** How long a worker must be gone before it is restarted (a stop or restart in progress ends sooner). */
  graceMs?: number
}

/**
 * Keeps worker controllers alive. A controller that was running (or paused) when its process
 * disappeared (a crash, a reboot, an out-of-memory kill) is started again, paused again if it
 * had been paused. A worker a person stopped has status `stopped` and is left alone. A
 * worker that keeps dying is restarted at most five times an hour, then left for a person.
 * Returns a function to call periodically; it reports the workers it restarted.
 */
export function workerSupervisor(entry: string, options: WorkerSupervisorOptions = {}): (now?: number) => Promise<string[]> {
  const root = options.root ?? resolveJournalRoot()
  const start = options.start ?? startWorker
  const pause = options.pause ?? pauseWorker
  const grace = options.graceMs ?? 45_000
  const goneSince = new Map<string, number>()
  const restarts = new Map<string, number[]>()
  return async (now = Date.now()) => {
    const restarted: string[] = []
    let names: string[]
    try {
      names = await readdir(join(root, 'workers'))
    } catch {
      return restarted
    }
    for (const name of names.sort()) {
      const state = await readWorkerState(root, name) // raw: `workerStates` shows a dead 'running' worker as stopped
      if (!state || (state.status !== 'running' && state.status !== 'paused') || alive(state.pid)) {
        goneSince.delete(name)
        continue
      }
      const since = goneSince.get(name) ?? now
      goneSince.set(name, since)
      if (now - since < grace) continue
      const recent = (restarts.get(name) ?? []).filter((at) => now - at < 3_600_000)
      if (recent.length >= 5) continue
      restarts.set(name, [...recent, now])
      goneSince.delete(name)
      try {
        await updateWorkerState(root, name, { status: 'stopped' })
        const message = await start(name, entry)
        if (state.status === 'paused') await pause(name)
        await appendAudit(root, {
          actor: 'owner',
          type: 'worker.restarted-by-owner',
          worker: name,
          message: `its process (pid ${state.pid}) was gone; ${message}${state.status === 'paused' ? ' (kept paused)' : ''}`,
        })
        restarted.push(name)
      } catch (err) {
        // Keep what the worker should be doing, so the next round tries again (a GitHub outage at start passes).
        await updateWorkerState(root, name, { status: state.status }).catch(() => undefined)
        await appendAudit(root, {
          actor: 'owner',
          type: 'worker.restart-failed',
          worker: name,
          message: (err as Error).message,
        })
      }
    }
    return restarted
  }
}

/**
 * At the owner's start (after a boot every controller is gone): starts at once, without the supervisor's grace, every
 * AI-driven worker whose state says it should run (`running`, or `paused`, which is started and paused again). A
 * person-held worker left `running` by a dead process is corrected to `stopped`: the app runs nothing for it. A start
 * that fails keeps the status, so the supervisor tries again. Returns one line per worker it acted on.
 */
export async function startWorkersAtOwnerStart(
  entry: string,
  options: Omit<WorkerSupervisorOptions, 'graceMs'> = {},
): Promise<string[]> {
  const root = options.root ?? resolveJournalRoot()
  const start = options.start ?? startWorker
  const pause = options.pause ?? pauseWorker
  const lines: string[] = []
  let names: string[]
  try {
    names = await readdir(join(root, 'workers'))
  } catch {
    return lines
  }
  for (const name of names.sort()) {
    const state = await readWorkerState(root, name).catch(() => undefined)
    if (!state || (state.status !== 'running' && state.status !== 'paused') || alive(state.pid)) continue
    const driver = (await loadWorkerConfig(name).then((config) => config.driver).catch(() => undefined)) ?? state.driver
    if (driver === 'person') {
      await updateWorkerState(root, name, { status: 'stopped' })
      await appendAudit(root, { actor: 'owner', type: 'worker.stale-corrected', worker: name, message: `its process (pid ${state.pid}) was gone and a person holds the role; shown as stopped` })
      lines.push(`worker ${name} was not running; shown as stopped`)
      continue
    }
    try {
      await updateWorkerState(root, name, { status: 'stopped' })
      const message = await start(name, entry)
      if (state.status === 'paused') await pause(name)
      await appendAudit(root, {
        actor: 'owner',
        type: 'worker.started-at-owner-start',
        worker: name,
        message: `its process (pid ${state.pid}) was gone; ${message}${state.status === 'paused' ? ' (kept paused)' : ''}`,
      })
      lines.push(message)
    } catch (err) {
      await updateWorkerState(root, name, { status: state.status }).catch(() => undefined)
      await appendAudit(root, { actor: 'owner', type: 'worker.restart-failed', worker: name, message: (err as Error).message })
    }
  }
  return lines
}

export function effectiveState(state: WorkerState): WorkerState {
  return state.status === 'running' && !alive(state.pid)
    ? { ...state, status: 'stopped', error: undefined }
    : state
}

function describeWorker(state: WorkerState): string {
  const active = state.active.length
    ? `; active ${state.active.map((issue) => `${issue.owner}/${issue.repo}#${issue.number}`).join(', ')}`
    : ''
  const parked =
    state.parked.length > 0
      ? `; parked ${state.parked
          .map((issue) => {
            const key = `${issue.owner}/${issue.repo}#${issue.number}`
            const reason = state.parkedReasons?.[key]
            return `${issue.repo}#${issue.number}${reason ? ` (${reason})` : ''}`
          })
          .join(', ')}`
      : ''
  const last = state.lastAssignment ? `; last ${state.lastAssignment}` : ''
  const waiting = state.waiting ? `; waiting: ${state.waiting}` : ''
  return `worker ${state.displayName || state.name} (${state.project}): ${state.status}${active}${parked}${last}${waiting}${state.error ? `; ${state.error}` : ''}${state.warning ? `; ${state.warning}` : ''}`
}

export async function workerStatus(name: string, json: boolean): Promise<string> {
  const state = await readWorkerState(resolveJournalRoot(), name)
  if (!state) throw new Error(`unknown worker ${name}`)
  const effective = effectiveState(state)
  return json ? JSON.stringify(effective, null, 2) : describeWorker(effective)
}

export async function workerStates(root = resolveJournalRoot()): Promise<WorkerState[]> {
  let names: string[]
  try {
    names = await readdir(join(root, 'workers'))
  } catch {
    names = []
  }
  const states: WorkerState[] = []
  for (const name of names.sort()) {
    const state = await readWorkerState(root, name)
    if (state) states.push(effectiveState(state))
  }
  return states
}

export async function listWorkers(json: boolean): Promise<string> {
  const states = await workerStates()
  return json ? JSON.stringify(states, null, 2) : states.length > 0 ? states.map(describeWorker).join('\n') : 'no workers'
}

export async function workerEvents(name: string, tail: number | undefined, json: boolean): Promise<string> {
  const events = await readAudit(resolveJournalRoot(), { worker: name, tail })
  if (json) return JSON.stringify(events, null, 2)
  return events.length === 0 ? 'no events' : formatAudit(events)
}
