import { lineStopped } from './quality'
import { defaultTeamId } from './factory'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { appendAudit } from './audit'
import {
  acquireClaim,
  DEFAULT_CLAIM_LEASE_MS,
  readClaim,
  releaseClaim,
  renewClaim,
} from './claims'
import { modelFor, reloadUserConfig, type StageDefaults, type UserConfig } from './config'
import { DependencyChecker, type DependencySource } from './dependencies'
import type { GitHub } from './github'
import { failoverOnProviderError } from './accountFailover'
import { resolveJournalRoot, type IssueRef, type Journal } from './journal'
import { resolveExecutable } from './loginEnv'
import type { ResolvedRepo } from './orchestrator'
import { readOwnerView } from './ownerView'
import { submitRequest } from './requests'
import {
  evaluateSelection,
  selectionCounts,
  type BlockedCheck,
  type PlannerDecision,
  type PlannerDecisionStatus,
  type PlannerUsage,
  type SelectionExcluded,
  type SelectionSnapshot,
  type SelectionVerdict,
} from './selection'
import { deriveStatus, isPassiveAssignment, type IssueStatus, type Snapshot, type StatusKind } from './status'
import type { Runner } from './runner'
import { effectiveScope, scopeKinds } from './scope'
import { collaboratorsOf, hasTeamManager, type TeamMember } from './teams'
import { stageOverrideFor, readWorkerPipelines, usesIssueTypes } from './pipelines'
import { cachedIssueType, loadIssueTypes } from './issueTypes'
import { githubPickupTriggers, pickupAllowed, pickupNeedsBoard, pickupNeedsTypes } from './connectors'
import { ancestorsOf, loadParentMembers } from './scopeData'
import {
  activeHoursState,
  defaultPlannerPrompt,
  loadWorkerConfig,
  effectiveState,
  listWorkerConfigs,
  mutateWorkerState,
  readWorkerState,
  requestAssignment,
  takeRequestedAssignments,
  updateWorkerState,
  workerDir,
  writePlannerDecision,
  writeSelection,
  writeWorkerState,
  type WorkerConfig,
} from './worker'

const PLANNER_TIMEOUT_MS = 300_000
const PLANNER_DECLINE_COOLDOWN_MS = 5 * 60_000
const MAX_PLANNER_ROUNDS = 3
const PROMPT_LIMIT = 20_000
const RAW_LIMIT = 4_000

export interface WorkerRuntimeDeps {
  config: UserConfig
  repos: ResolvedRepo[]
  journal: Journal
  runner: Runner
  github: GitHub
  clock?: () => Date
  /** Shared native-dependency checker; tests may inject a short-TTL instance. */
  dependencies?: DependencySource
}

const dependencyCheckers = new WeakMap<GitHub, DependencyChecker>()

function dependencyChecker(deps: WorkerRuntimeDeps): DependencySource {
  if (deps.dependencies) return deps.dependencies
  let checker = dependencyCheckers.get(deps.github)
  if (!checker) {
    checker = new DependencyChecker(deps.github)
    dependencyCheckers.set(deps.github, checker)
  }
  return checker
}

interface Candidate {
  ref: IssueRef
  repo: ResolvedRepo
  title: string
  stage: string
}

export interface PlannerChoice {
  issue: string | null
  reason: string
  dependencies: string[]
}
const keyOf = (ref: IssueRef): string => `${ref.owner}/${ref.repo}#${ref.number}`

function repoFor(config: WorkerConfig, deps: WorkerRuntimeDeps, name: string): ResolvedRepo {
  const matches = deps.repos.filter((repo) => repo.name === name || `${repo.owner}/${repo.name}` === name)
  if (matches.length !== 1) throw new Error(`worker ${config.project}: no single configured repository named ${name}`)
  return matches[0]
}

async function issueStatus(
  deps: WorkerRuntimeDeps,
  ref: IssueRef,
): Promise<{ status: IssueStatus; snapshot: Snapshot }> {
  const repo = deps.repos.find((candidate) => candidate.owner === ref.owner && candidate.name === ref.repo)
  if (!repo) throw new Error(`repository ${ref.owner}/${ref.repo} is not configured`)
  const snapshot = await deps.github.snapshot({ owner: ref.owner, name: ref.repo }, ref.number)
  const entry = await deps.journal.readIssue(ref.owner, ref.repo, ref.number)
  const { runs } = await deps.journal.listRuns(ref)
  const live = new Set<string>()
  for (const run of runs) if (!run.endedAt && (await deps.runner.isAlive(run))) live.add(run.runId)
  const status = deriveStatus(snapshot, repo.pipeline, runs, live, new Date(), deps.config.quietMinutes, { paused: entry?.paused })
  if (status.status === 'interrupted') {
    const owner = (await readOwnerView(deps.journal.root))?.issues.find((issue) => issue.issue === keyOf(ref))
    if (owner?.status === 'continuing' && owner.runId === status.runId) {
      return { snapshot, status: { ...status, status: 'continuing', color: owner.color, reason: owner.reason } }
    }
  }
  return { snapshot, status }
}

interface ScanResult {
  open: number
  candidates: Candidate[]
  excluded: SelectionExcluded[]
}

async function scanCandidates(
  config: WorkerConfig,
  deps: WorkerRuntimeDeps,
  parked: IssueRef[],
  blocked: Record<string, string[]>,
  workerName: string,
): Promise<ScanResult> {
  const parkedKeys = new Set(parked.map(keyOf))
  const scope = effectiveScope(config)
  const parentMembers = await loadParentMembers(deps.github, scope)
  // The worker's own pipelines say which issues it takes: a start or resume trigger on GitHub has to fit (docs/PIPELINES.md).
  const triggers = githubPickupTriggers((await readWorkerPipelines(workerName).catch(() => undefined))?.pipelines ?? [])
  // Column, Scope and Priority are fields of the project board; read it once per scan, only when a trigger asks.
  let board: Map<string, { column: string; scope?: string; priority?: string }> | { error: string } | undefined
  if (pickupNeedsBoard(triggers)) {
    const wip = config.repos.map((name) => repoFor(config, deps, name).pipeline.wip).find((entry) => entry !== undefined)
    if (!wip) board = { error: 'a trigger filters on the project board, but the repository pipeline file has no wip (project) settings' }
    else {
      try {
        board = new Map()
        for (const item of await deps.github.wipBoard(wip.org, wip.project, wip.statusField, { ...(wip.scopeField ? { scope: wip.scopeField } : {}), ...(wip.priorityField ? { priority: wip.priorityField } : {}) })) {
          board.set(`${item.repo.toLowerCase()}#${item.number}`, { column: item.column, ...(item.scope ? { scope: item.scope } : {}), ...(item.priority ? { priority: item.priority } : {}) })
        }
      } catch (err) {
        board = { error: `the project board could not be read: ${(err as Error).message}` }
      }
    }
  }
  const now = Date.now()
  const out: ScanResult = { open: 0, candidates: [], excluded: [] }
  for (const name of config.repos) {
    const repo = repoFor(config, deps, name)
    // Issue types need their own call, so ask only when the scope has a type rule.
    const types = scopeKinds(scope).includes('type') || pickupNeedsTypes(triggers)
      ? await deps.github.issueTypes({ owner: repo.owner, name: repo.name }, 'open')
      : {}
    for (const issue of await deps.github.listOpenIssues({ owner: repo.owner, name: repo.name })) {
      const ref = { owner: repo.owner, repo: repo.name, number: issue.number }
      const key = keyOf(ref)
      out.open += 1
      const entry = await deps.journal.readIssue(ref.owner, ref.repo, ref.number)
      const claim = await readClaim(deps.journal.root, ref)
      const claimedBy =
        claim && claim.worker !== workerName && Date.parse(claim.expiresAt) > now ? claim.worker : undefined
      const facts = {
        issue: key,
        title: issue.title,
        labels: issue.labels,
        pipeline: repo.pipeline,
        scope,
        ...(Object.keys(parentMembers).length ? { ancestors: ancestorsOf(parentMembers, key) } : {}),
        ...(types[issue.number] ? { type: types[issue.number] } : {}),
        parked: parkedKeys.has(key),
        blockedDependencies: blocked[key],
        tracked: entry?.tracked === true,
        claimedBy,
      }
      let verdict: SelectionVerdict = evaluateSelection(facts)
      if (verdict.eligible) {
        const onBoard = board && 'error' in board ? undefined : board?.get(`${repo.owner}/${repo.name}#${issue.number}`.toLowerCase())
        const fits = board && 'error' in board
          ? { ok: false as const, detail: board.error }
          : pickupAllowed(triggers, { labels: issue.labels, ...(types[issue.number] ? { type: types[issue.number] } : {}), assignees: issue.assignees ?? [], ...(onBoard ?? {}) })
        if (!fits.ok) verdict = { eligible: false, reason: 'label', detail: fits.detail }
      }
      if (verdict.eligible) {
        const check = await dependencyChecker(deps).check(
          { owner: ref.owner, name: ref.repo },
          issue.number,
        )
        verdict = evaluateSelection({
          ...facts,
          githubBlocked: check.blockers,
          githubBlockedUnknown: check.unknown && check.blockers.length === 0,
        })
        if (!verdict.eligible && check.unknown && check.error) {
          verdict = { ...verdict, detail: `dependency check failed: ${check.error}` }
        }
      }
      if (verdict.eligible) {
        out.candidates.push({ ref, repo, title: issue.title, stage: verdict.stage })
      } else {
        out.excluded.push({
          issue: key,
          title: issue.title,
          reason: verdict.reason,
          ...(verdict.detail ? { detail: verdict.detail } : {}),
          ...(verdict.blockers ? { blockers: verdict.blockers } : {}),
        })
      }
    }
  }
  return out
}

function plannerPrompt(config: WorkerConfig, available: Candidate[]): string {
  const custom = config.prompts?.planner?.trim()
  const intro = custom || defaultPlannerPrompt(config.project)
  return `${intro}

Candidates already passing local state and native GitHub dependency checks:
${available.map((candidate) => `- ${keyOf(candidate.ref)} [${candidate.stage}] ${candidate.title}`).join('\n')}

Do not inspect dependency links for every candidate. Read only what you need, inspect at most five candidates, then verify only the chosen issue's prerequisites and return promptly.

Return only JSON: {"issue":"owner/repo#number"|null,"reason":"short explanation","dependencies":["owner/repo#number"]}.
List every prerequisite issue that must have a merged pull request before the selected issue may start. Return issue null if every candidate is blocked.`
}

export interface PlannerSettings {
  profile: string
  model: string
  effort?: string
  env: Record<string, string>
  cwd: string
}

function plannerSettings(config: WorkerConfig, deps: WorkerRuntimeDeps): PlannerSettings {
  const planner = config.planner ?? {}
  const profileName = planner.profile ?? config.profile
  const profile = deps.config.profiles[profileName]
  if (!profile) throw new Error(`worker planner: unknown profile ${profileName}`)
  const effort = planner.effort ?? config.effort
  return {
    profile: profileName,
    model: modelFor(profile, planner.model ?? config.model),
    ...(effort ? { effort } : {}),
    env: deps.runner.sessionEnv(profile),
    cwd: repoFor(config, deps, config.repos[0]).path,
  }
}

interface PlannerResultLine {
  is_error?: boolean
  result?: unknown
  total_cost_usd?: number
  duration_ms?: number
  usage?: {
    input_tokens?: number
    output_tokens?: number
    cache_read_input_tokens?: number
    cache_creation_input_tokens?: number
  }
}

export interface PlannerRunResult {
  choice: PlannerChoice
  raw: string
  usage?: PlannerUsage
  durationMs: number
}

export interface PlannerRunOptions {
  claudePath: string
  settings: PlannerSettings
  prompt: string
  name: string
  root: string
  timeoutMs?: number
  spawn?: typeof spawn
}

function plannerUsage(line: PlannerResultLine): PlannerUsage | undefined {
  const usage: PlannerUsage = {}
  if (typeof line.total_cost_usd === 'number') usage.costUsd = line.total_cost_usd
  if (typeof line.usage?.input_tokens === 'number') usage.inputTokens = line.usage.input_tokens
  if (typeof line.usage?.output_tokens === 'number') usage.outputTokens = line.usage.output_tokens
  if (typeof line.usage?.cache_read_input_tokens === 'number') {
    usage.cacheReadTokens = line.usage.cache_read_input_tokens
  }
  if (typeof line.usage?.cache_creation_input_tokens === 'number') {
    usage.cacheCreationTokens = line.usage.cache_creation_input_tokens
  }
  return Object.keys(usage).length > 0 ? usage : undefined
}

async function writePlannerStream(root: string, name: string, text: string): Promise<void> {
  const dir = workerDir(root, name)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'planner-last.jsonl'), text)
}

/** Append-only planner spend ledger; the last decision file alone cannot hold history. */
async function appendPlannerLedger(root: string, name: string, decision: PlannerDecision): Promise<void> {
  if (decision.status === 'running' || !decision.usage) return
  const dir = workerDir(root, name)
  await mkdir(dir, { recursive: true })
  const entry = {
    version: 1,
    at: new Date().toISOString(),
    worker: name,
    status: decision.status,
    issue: decision.issue,
    reason: decision.reason,
    profile: decision.profile,
    model: decision.model,
    ...(decision.effort ? { effort: decision.effort } : {}),
    startedAt: decision.startedAt,
    finishedAt: decision.finishedAt,
    ...(decision.durationMs !== undefined ? { durationMs: decision.durationMs } : {}),
    usage: decision.usage,
    ...(decision.error ? { error: decision.error } : {}),
  }
  await appendFile(join(dir, 'planner-ledger.jsonl'), `${JSON.stringify(entry)}\n`)
}

export async function runPlanner(options: PlannerRunOptions): Promise<PlannerRunResult> {
  const { settings, prompt, name, root } = options
  const timeoutMs = options.timeoutMs ?? PLANNER_TIMEOUT_MS
  const spawnFn = options.spawn ?? spawn
  const started = Date.now()
  const argv = [
    '-p', prompt,
    '--output-format', 'stream-json',
    '--verbose',
    '--session-id', randomUUID(),
    '--permission-mode', 'plan',
    '--permission-prompts', 'none',
    '-n', `${name} planner`,
    '--model', settings.model,
  ]
  if (settings.effort) argv.push('--effort', settings.effort)

  let stdout = ''
  let stderr = ''
  let stream: string
  try {
    stream = await new Promise<string>((resolve, reject) => {
    let settled = false
    const pending: { timer?: NodeJS.Timeout; kill?: NodeJS.Timeout } = {}
    const settle = (error?: Error): void => {
      if (settled) return
      settled = true
      if (pending.timer) clearTimeout(pending.timer)
      if (error) reject(error)
      else resolve(stdout)
    }
    const child = spawnFn(resolveExecutable(options.claudePath, settings.env), argv, {
      cwd: settings.cwd,
      env: settings.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    child.stdout?.on('data', (chunk: Buffer) => void (stdout += chunk.toString()))
    child.stderr?.on('data', (chunk: Buffer) => void (stderr += chunk.toString()))
    child.on('error', (err) => {
      if (pending.kill) clearTimeout(pending.kill)
      settle(err)
    })
    child.on('close', (code) => {
      if (pending.kill) clearTimeout(pending.kill)
      if (code === 0) settle()
      else settle(new Error(`planner exited ${code}: ${stderr.trim()}`))
    })
    pending.timer = setTimeout(() => {
      child.kill('SIGTERM')
      pending.kill = setTimeout(() => child.kill('SIGKILL'), 2_000)
      pending.kill.unref()
      settle(new Error(`planner timed out after ${timeoutMs} ms`))
    }, timeoutMs)
    })
  } catch (err) {
    if (stdout) await writePlannerStream(root, name, stdout).catch(() => {})
    throw err
  }

  await writePlannerStream(root, name, stream).catch(() => {})

  let result: PlannerResultLine | undefined
  for (const line of stream.split(/\r?\n/)) {
    try {
      const parsed = JSON.parse(line) as PlannerResultLine & { type?: string }
      if (parsed.type === 'result') result = parsed
    } catch {
      // ignore partial and unknown lines
    }
  }
  if (!result || result.is_error || typeof result.result !== 'string') {
    throw new Error(result?.is_error && typeof result.result === 'string' ? `planner failed: ${result.result}` : 'planner returned no successful result')
  }
  const parsed = parsePlannerJson(result.result) as Partial<PlannerChoice>
  if (
    (typeof parsed.issue !== 'string' && parsed.issue !== null) ||
    typeof parsed.reason !== 'string' ||
    !Array.isArray(parsed.dependencies) ||
    parsed.dependencies.some((entry) => typeof entry !== 'string')
  ) {
    throw new Error('planner result must contain issue, reason and dependencies')
  }
  const usage = plannerUsage(result)
  return {
    choice: {
      issue: parsed.issue ?? null,
      reason: parsed.reason,
      dependencies: parsed.dependencies as string[],
    },
    raw: result.result,
    ...(usage ? { usage } : {}),
    durationMs: Date.now() - started,
  }
}

/**
 * The planner is asked for JSON, but Claude sometimes writes a short rationale
 * before a fenced JSON block. Accept a bare object, a fenced block, or the first
 * object inside prose.
 */
export function parsePlannerJson(text: string): unknown {
  const cleaned = text.trim()
  const candidates: string[] = []
  for (const match of cleaned.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) candidates.push(match[1].trim())
  candidates.push(cleaned.replace(/^```(?:json)?\s*/, '').replace(/\s*```$/, ''))
  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  if (start >= 0 && end > start) candidates.push(cleaned.slice(start, end + 1))
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate)
    } catch {
      // try the next shape
    }
  }
  throw new Error(`planner result is not JSON: ${cleaned.slice(0, 200)}`)
}

function parseRef(text: string): IssueRef {
  const match = /^([^/#]+)\/([^#]+)#(\d+)$/.exec(text)
  if (!match) throw new Error(`planner returned an invalid issue reference: ${text}`)
  return { owner: match[1], repo: match[2], number: Number(match[3]) }
}

function capText(text: string, limit: number): { text: string; truncated: boolean } {
  return text.length > limit
    ? { text: text.slice(0, limit), truncated: true }
    : { text, truncated: false }
}

/** Checks every dependency so the console can show which one is still missing. */
async function checkDependencies(
  deps: WorkerRuntimeDeps,
  references: string[],
): Promise<{ merged: boolean; dependencies: BlockedCheck['dependencies'] }> {
  const checks: BlockedCheck['dependencies'] = []
  let merged = true
  for (const text of references) {
    let ref: IssueRef
    try {
      ref = parseRef(text)
    } catch {
      checks.push({ issue: text, merged: false, error: 'invalid issue reference' })
      merged = false
      continue
    }
    const pullRequests = await deps.github.mergedPullRequests({ owner: ref.owner, name: ref.repo }, ref.number)
    const ok = pullRequests.length > 0
    checks.push({ issue: text, merged: ok })
    if (!ok) merged = false
  }
  return { merged, dependencies: checks }
}

/**
 * A planner dependency must be a real ref in a configured repo and cannot point at the
 * selected issue. Invalid dependencies are a planner failure, never a permanent block.
 */
function validateDependencies(
  config: WorkerConfig,
  deps: WorkerRuntimeDeps,
  selected: string,
  references: string[],
): string | undefined {
  for (const text of references) {
    let ref: IssueRef
    try {
      ref = parseRef(text)
    } catch {
      return `planner returned an invalid dependency reference: ${text}`
    }
    if (keyOf(ref) === selected) return `planner made ${selected} depend on itself`
    try {
      repoFor(config, deps, `${ref.owner}/${ref.repo}`)
    } catch {
      return `planner dependency ${text} is not in a configured repository`
    }
  }
  return undefined
}

function coversIssue(config: WorkerConfig, ref: IssueRef): boolean {
  return config.repos.some((entry) => entry === ref.repo || entry === `${ref.owner}/${ref.repo}`)
}

/** The team's running collaborators that hold no issue and have none waiting to be taken. */
const PERSON_DRIVEN = 'driven by a person: the app starts no sessions for it'

/**
 * Whether a Contributor takes another item. A waiting assignment does not reserve a slot (as in the worker's own
 * planner): a Contributor whose items all wait takes more work meanwhile, up to twice its limit in all, so a run of items
 * that each wait on someone does not pile up on one person. An item that waits on another open issue (or has no stage
 * to run) is not counted in that cap: it waits on work, not on a person, and must not keep its holder idle.
 * `statuses` holds, per active item, the worker's own reason and the owner's view.
 */
export function hasFreeSlot(statuses: (StatusKind | undefined)[][], held: number, maxActive: number): boolean {
  const waiting = statuses.filter((pair) => pair.some((status) => isPassiveAssignment(status))).length
  const onWork = statuses.filter((pair) => pair.some((status) => status === 'dependency' || status === 'elsewhere')).length
  return held - waiting < maxActive && held - onWork < 2 * maxActive
}

async function freeCollaborators(manager: WorkerConfig, root: string): Promise<{ free: TeamMember[]; running: number }> {
  const free: TeamMember[] = []
  // The owner's view knows what the worker's own check does not (an item blocked by an open issue).
  const ownerView: Record<string, StatusKind> = {}
  try {
    const view = JSON.parse(await readFile(join(root, 'owner-view.json'), 'utf8')) as { issues?: { issue: string; status: StatusKind }[] }
    for (const entry of view.issues ?? []) ownerView[entry.issue] = entry.status
  } catch {
    // no view yet
  }
  let running = 0
  for (const member of collaboratorsOf(await listWorkerConfigs(), manager)) {
    const state = await readWorkerState(root, member.name)
    if (!state || effectiveState(state).status !== 'running' || member.config.driver === 'person') continue
    running += 1
    // A waiting assignment does not reserve a slot (as in the worker's own planner): a Contributor whose items all wait
    // on someone takes more work meanwhile.
    const statuses = state.active.map((issue) => [state.parkedReasons?.[keyOf(issue)] as StatusKind | undefined, ownerView[keyOf(issue)]])
    const held = state.active.length + state.parked.length + (state.requested ?? []).length
    if (!statuses.some((pair) => pair.includes('continuing')) && hasFreeSlot(statuses, held, member.config.maxActive)) free.push(member)
  }
  return { free, running }
}

async function finishAssignment(deps: WorkerRuntimeDeps, name: string, ref: IssueRef): Promise<void> {
  const { snapshot } = await issueStatus(deps, ref)
  const root = resolveJournalRoot()
  const current = await readWorkerState(root, name)
  const parkedReasons = { ...(current?.parkedReasons ?? {}) }
  delete parkedReasons[keyOf(ref)]
  await updateWorkerState(root, name, {
    active: (current?.active ?? []).filter((issue) => keyOf(issue) !== keyOf(ref)),
    parked: (current?.parked ?? []).filter((issue) => keyOf(issue) !== keyOf(ref)),
    parkedReasons,
    lastAssignment: keyOf(ref),
    plannerCooldownUntil: undefined,
  })
  await releaseClaim(root, ref, name)
  await appendAudit(root, {
    actor: 'worker',
    type: 'assignment.completed',
    worker: name,
    issue: keyOf(ref),
    message: snapshot.title ?? '',
  })
}

/** Takes an issue a person assigned to this worker: the same steps as a planner pick, minus the planner. */
/** Start failures that pass by themselves: the request is kept for the next cycle. */
const TRANSIENT_START = ['did not answer in time', 'softdev-manager is not running', 'lock timeout']

async function assignByHand(
  name: string,
  config: WorkerConfig,
  deps: WorkerRuntimeDeps,
  state: { active: IssueRef[] },
  ref: IssueRef,
): Promise<void> {
  const root = resolveJournalRoot()
  const key = keyOf(ref)
  const fail = async (message: string): Promise<void> => {
    await appendAudit(root, { actor: 'worker', type: 'assignment.failed', worker: name, issue: key, message })
    await updateWorkerState(root, name, { warning: message })
  }
  const repo = deps.repos.find((candidate) => candidate.owner === ref.owner && candidate.name === ref.repo)
  const covered = config.repos.some((entry) => entry === ref.repo || entry === `${ref.owner}/${ref.repo}`)
  if (!repo || !covered) return fail(`${key} is not in this worker's repositories`)
  const claim = await acquireClaim(
    deps.journal.root,
    ref,
    { worker: name, role: config.role, project: config.project },
    DEFAULT_CLAIM_LEASE_MS,
  )
  if (!claim) return fail(`${key} is held by another worker`)
  if (usesIssueTypes((await readWorkerPipelines(name).catch(() => undefined))?.pipelines ?? [])) await loadIssueTypes(deps.github, ref).catch(() => undefined)
  const overrides: Record<string, StageDefaults> = {}
  for (const stage of repo.pipeline.stages) {
    overrides[stage.name] = await stageOverrideFor(name, config, stage.name, cachedIssueType(ref))
  }
  try {
    const started = await submitRequest(root, { action: 'start', ref, overrides, autonomous: true })
    if (!started.ok) throw new Error(capText(started.message, 2_000).text)
  } catch (err) {
    await releaseClaim(deps.journal.root, ref, name)
    const message = capText((err as Error).message, 2_000).text
    // The app was busy or restarting: the item stays asked for and is taken on the next cycle.
    if (TRANSIENT_START.some((text) => message.includes(text))) await requestAssignment(root, name, ref).catch(() => undefined)
    return fail(message)
  }
  state.active = [...state.active, ref]
  await updateWorkerState(root, name, { active: state.active, error: undefined })
  await appendAudit(root, { actor: 'user', type: 'assignment.started', worker: name, issue: key, message: 'assigned by you' })
}

async function tick(name: string, config: WorkerConfig, deps: WorkerRuntimeDeps): Promise<void> {
  const root = resolveJournalRoot()
  const state = await readWorkerState(root, name)
  if (!state) return
  // A Project Manager holds no issues: it is reached through Slack, meetings and the sessions started for it. An
  // Advisor is outside the company: it only speaks in the meetings it is invited to.
  if (config.role === 'pm' || config.role === 'advisor') {
    if ((config.driver ?? 'ai') !== (state.driver ?? 'ai')) await updateWorkerState(root, name, { driver: config.driver === 'person' ? 'person' : undefined })
    return
  }
  const claimOwner = { worker: name, role: config.role, project: config.project }
  const statuses = new Map<string, IssueStatus>()
  const reasons = { ...(state.parkedReasons ?? {}) }
  let housekeepingChanged = false
  // Older state moved human-action issues to `parked`, which freed the active slot and let the
  // worker pick more work. They are still assignments: bring them back into `active` and count them.
  for (const issue of [...state.parked]) {
    if (!(await renewClaim(root, issue, name))) {
      await acquireClaim(root, issue, claimOwner, DEFAULT_CLAIM_LEASE_MS)
    }
    const { status } = await issueStatus(deps, issue)
    statuses.set(keyOf(issue), status)
    if (status.status === 'human-review' || status.status === 'closed') {
      await finishAssignment(deps, name, issue)
      housekeepingChanged = true
    } else if (!state.active.some((candidate) => keyOf(candidate) === keyOf(issue))) {
      state.active.push(issue)
      housekeepingChanged = true
    }
    state.parked = state.parked.filter((candidate) => keyOf(candidate) !== keyOf(issue))
    housekeepingChanged = true
  }
  for (const issue of [...state.active]) {
    if (!(await renewClaim(root, issue, name))) {
      await acquireClaim(root, issue, claimOwner, DEFAULT_CLAIM_LEASE_MS)
    }
    const { status } = await issueStatus(deps, issue)
    statuses.set(keyOf(issue), status)
    if (status.status === 'human-review' || status.status === 'closed') {
      await finishAssignment(deps, name, issue)
      state.active = state.active.filter((candidate) => keyOf(candidate) !== keyOf(issue))
      delete reasons[keyOf(issue)]
      housekeepingChanged = true
    } else if (isPassiveAssignment(status.status)) {
      // Keep the assignment active. Blocked/interrupted/invalid consume a selection slot;
      // a paused issue stays assigned but is excluded from the maxActive count below.
      if (reasons[keyOf(issue)] !== status.status) {
        reasons[keyOf(issue)] = status.status
        housekeepingChanged = true
        await appendAudit(root, {
          actor: 'worker',
          type: 'assignment.waiting',
          worker: name,
          issue: keyOf(issue),
          stage: status.stage,
          message: status.status,
        })
      }
    } else if (reasons[keyOf(issue)] !== undefined) {
      delete reasons[keyOf(issue)]
      housekeepingChanged = true
    }
  }
  if (housekeepingChanged) {
    await updateWorkerState(root, name, { active: state.active, parked: state.parked, parkedReasons: reasons })
  }
  if ((config.driver ?? 'ai') !== (state.driver ?? 'ai')) await updateWorkerState(root, name, { driver: config.driver === 'person' ? 'person' : undefined })
  if (state.status !== 'running') return
  // A person holds the role: the app picks nothing and starts nothing for it.
  if (config.driver === 'person') {
    if (state.waiting !== PERSON_DRIVEN) await updateWorkerState(root, name, { waiting: PERSON_DRIVEN })
    return
  }
  if ([...statuses.values()].some((status) => status.status === 'continuing')) return
  // Issues a person assigned by hand are taken like a pick, whatever the working hours say.
  for (const ref of await takeRequestedAssignments(root, name)) await assignByHand(name, config, deps, state, ref)
  // A collaborator whose team has a Team Manager works only on what it is handed.
  if (await hasTeamManager(config)) return
  const schedule = activeHoursState(config.activeHours, deps.clock?.() ?? new Date())
  if (!schedule.active) {
    if (state.waiting !== schedule.reason) await updateWorkerState(root, name, { waiting: schedule.reason })
    return
  }
  if (state.waiting) await updateWorkerState(root, name, { waiting: undefined })
  const blocked = { ...(state.blocked ?? {}) }
  const checks: Record<string, BlockedCheck> = { ...(state.blockedChecks ?? {}) }
  const unblocked: string[] = []
  let checksChanged = false
  for (const [issue, dependencies] of Object.entries(blocked)) {
    const check = await checkDependencies(deps, dependencies)
    const next = { at: new Date().toISOString(), dependencies: check.dependencies }
    const previous = checks[issue]
    if (!previous || JSON.stringify(previous.dependencies) !== JSON.stringify(next.dependencies)) {
      checks[issue] = next
      checksChanged = true
    }
    if (check.merged) {
      delete blocked[issue]
      delete checks[issue]
      unblocked.push(issue)
      checksChanged = true
    }
  }
  if (unblocked.length > 0 || checksChanged) {
    await mutateWorkerState(root, name, (current) => {
      const nextBlocked = { ...(current.blocked ?? {}) }
      for (const issue of unblocked) delete nextBlocked[issue]
      const nextChecks: Record<string, BlockedCheck> = {}
      for (const issue of Object.keys(nextBlocked)) {
        if (checks[issue]) nextChecks[issue] = checks[issue]
      }
      return {
        ...current,
        blocked: nextBlocked,
        blockedChecks: nextChecks,
        ...(unblocked.length > 0 ? { plannerCooldownUntil: undefined } : {}),
      }
    })
  }
  for (const issue of unblocked) {
    await appendAudit(root, {
      actor: 'worker',
      type: 'planner.dependency-unblocked',
      worker: name,
      issue,
      message: 'every dependency has a merged pull request',
    })
  }

  // Re-read here: a completion, an unblock or a manual start may have cleared the
  // cooldown while this tick was doing housekeeping.
  const fresh = await readWorkerState(root, name)
  if (fresh?.status !== 'running') return
  const cooldown = fresh.plannerCooldownUntil ? Date.parse(fresh.plannerCooldownUntil) : NaN
  if (Number.isFinite(cooldown) && cooldown > (deps.clock?.() ?? new Date()).getTime()) return
  if (fresh.plannerCooldownUntil) {
    await updateWorkerState(root, name, { plannerCooldownUntil: undefined })
  }
  // Passive assignments stay visible, claimed and active but do not reserve a
  // working slot: paused, waiting on a person, interrupted (Resume/Restart) and
  // invalid (two stage labels). The worker keeps `maxActive` issues that can make
  // progress and `maxWorking` live sessions; a returned passive issue is started by
  // the owner, queued there when the session cap is full.
  const passiveAssignments = state.active.filter((issue) =>
    isPassiveAssignment(statuses.get(keyOf(issue))?.status),
  ).length
  let activeAssignments = state.active.length - passiveAssignments
  let working = state.active.filter((issue) => statuses.get(keyOf(issue))?.status === 'running').length
  const isManager = config.role === 'manager'
  const capacity = isManager ? await freeCollaborators(config, root) : { free: [], running: 0 }
  let free: TeamMember[] = capacity.free
  if (isManager && free.length === 0) {
    await updateWorkerState(root, name, {
      waiting: capacity.running === 0 ? 'no contributor is running' : 'every running contributor has an issue',
    })
    return
  }
  let rounds = 0
  while (
    (isManager ? free.length > 0 : activeAssignments < config.maxActive && working < config.maxWorking) &&
    rounds < MAX_PLANNER_ROUNDS
  ) {
    rounds += 1
    const scan = await scanCandidates(config, deps, state.parked, blocked, name)
    const snapshot: SelectionSnapshot = {
      version: 1,
      at: new Date().toISOString(),
      open: scan.open,
      candidates: scan.candidates.map((candidate) => ({
        issue: keyOf(candidate.ref),
        title: candidate.title,
        stage: candidate.stage,
      })),
      excluded: scan.excluded,
    }
    await writeSelection(root, name, snapshot).catch(() => {})
    if (scan.candidates.length === 0) break
    // A Team Manager hands the items marked as next work to free contributors by a rule, not a model: the oldest
    // marked item first, to the first free contributor that works in its repository. Choosing what is next is the
    // Team Manager's session (the Next work rule); handing it out costs nothing.
    if (isManager) {
      // A stopped line hands out nothing until a founder resumes it (`quality.ts`).
      const teamKey = `${config.projectId ?? config.project}/${config.teamId ?? defaultTeamId(config.role)}`
      if (await lineStopped(root, teamKey)) break
      const ordered = [...scan.candidates].sort((a, b) => a.ref.number - b.ref.number || keyOf(a.ref).localeCompare(keyOf(b.ref)))
      for (const candidate of ordered) {
        if (!free.length) break
        const target = free.find((member) => coversIssue(member.config, candidate.ref))
        if (!target) continue
        if (!(await acquireClaim(deps.journal.root, candidate.ref, { worker: target.name, role: 'issues', project: config.project }, DEFAULT_CLAIM_LEASE_MS))) continue
        await requestAssignment(root, target.name, candidate.ref)
        free = free.filter((member) => member.name !== target.name)
        await appendAudit(root, {
          actor: 'owner',
          type: 'assignment.handed',
          worker: name,
          issue: keyOf(candidate.ref),
          stage: candidate.stage,
          message: `handed to ${target.name} (the oldest item marked as next work goes first)`,
        })
      }
      break
    }
    const counts = selectionCounts(snapshot)
    const parts = [`${counts.eligible} eligible of ${counts.open} open`]
    const reasonLabels: Record<string, string> = {
      parked: 'parked',
      label: 'outside the scope',
      'github-blocked': 'blocked by a GitHub issue',
      'dependency-blocked': 'blocked by dependencies',
      tracked: 'already tracked',
      claimed: 'claimed by another worker',
      'waiting-label': 'waiting on a person',
      'done-label': 'done',
      'stage-missing': 'without a stage label',
      'stage-ambiguous': 'with too many stage labels',
    }
    for (const [reason, count] of Object.entries(counts.byReason)) {
      if (count > 0) parts.push(`${count} ${reasonLabels[reason] ?? reason}`)
    }
    await appendAudit(root, {
      actor: 'worker',
      type: 'worker.selecting',
      worker: name,
      message: parts.join(' · '),
      data: { open: counts.open, eligible: counts.eligible, excluded: counts.byReason },
    })

    const settings = plannerSettings(config, deps)
    const prompt = plannerPrompt(config, scan.candidates)
    const promptSource = config.prompts?.planner?.trim() ? 'custom' : 'default'
    const promptPart = capText(prompt, PROMPT_LIMIT)
    const startedAt = new Date().toISOString()
    const decisionBase: Omit<PlannerDecision, 'version' | 'worker' | 'status' | 'finishedAt'> = {
      startedAt,
      timeoutMs: PLANNER_TIMEOUT_MS,
      profile: settings.profile,
      model: settings.model,
      ...(settings.effort ? { effort: settings.effort } : {}),
      promptSource,
      prompt: promptPart.text,
      ...(promptPart.truncated ? { promptTruncated: true } : {}),
      issue: null,
      reason: '',
      dependencies: [] as string[],
    }
    let ledgerWritten = false
    const recordDecision = async (
      status: PlannerDecisionStatus,
      patch: Record<string, unknown> = {},
    ): Promise<void> => {
      const decision = {
        ...decisionBase,
        status,
        finishedAt: new Date().toISOString(),
        ...patch,
      }
      await writePlannerDecision(root, name, decision).catch(() => {})
      if (!ledgerWritten && status !== 'running' && decision.usage) {
        ledgerWritten = true
        await appendPlannerLedger(root, name, { version: 1, worker: name, ...decision }).catch(() => {})
      }
    }
    await writePlannerDecision(root, name, { ...decisionBase, status: 'running' }).catch(() => {})

    let result: PlannerRunResult
    try {
      result = await runPlanner({
        claudePath: deps.config.claudePath,
        settings,
        prompt,
        name,
        root,
        timeoutMs: PLANNER_TIMEOUT_MS,
      })
    } catch (err) {
      const message = capText((err as Error).message, 2_000).text
      await recordDecision('failed', { error: message })
      await appendAudit(root, { actor: 'planner', type: 'planner.failed', worker: name, message })
      await updateWorkerState(root, name, { warning: message })
      await failoverOnProviderError({ root, profileName: settings.profile, profile: deps.config.profiles[settings.profile], message, who: `${name} planner` }).catch(() => undefined)
      return
    }
    if ((await readWorkerState(root, name))?.status !== 'running') return

    const choice = result.choice
    const raw = capText(result.raw, RAW_LIMIT)
    const resultPatch = {
      ...(raw.text ? { raw: raw.text } : {}),
      ...(raw.truncated ? { rawTruncated: true } : {}),
      ...(result.usage ? { usage: result.usage } : {}),
      durationMs: result.durationMs,
    }
    if (choice.issue === null) {
      const cooldownUntil = new Date(
        (deps.clock?.() ?? new Date()).getTime() + PLANNER_DECLINE_COOLDOWN_MS,
      ).toISOString()
      await recordDecision('declined', {
        issue: null,
        reason: choice.reason,
        dependencies: choice.dependencies,
        cooldownUntil,
        ...resultPatch,
      })
      await appendAudit(root, {
        actor: 'planner',
        type: 'planner.declined',
        worker: name,
        message: choice.reason,
        data: { dependencies: choice.dependencies, cooldownUntil },
      })
      await updateWorkerState(root, name, { plannerCooldownUntil: cooldownUntil })
      break
    }
    const selected = scan.candidates.find((candidate) => keyOf(candidate.ref) === choice.issue)
    if (!selected) {
      await recordDecision('rejected', {
        issue: choice.issue,
        reason: choice.reason,
        dependencies: choice.dependencies,
        ...resultPatch,
      })
      const message = `planner selected an ineligible issue: ${choice.issue}`
      await appendAudit(root, {
        actor: 'planner',
        type: 'planner.rejected',
        worker: name,
        issue: choice.issue,
        message: choice.reason,
      })
      await updateWorkerState(root, name, { warning: message })
      continue
    }
    const selectedKey = keyOf(selected.ref)
    const invalid = validateDependencies(config, deps, selectedKey, choice.dependencies)
    if (invalid) {
      await recordDecision('failed', {
        issue: selectedKey,
        reason: choice.reason,
        dependencies: choice.dependencies,
        error: invalid,
        ...resultPatch,
      })
      await appendAudit(root, { actor: 'planner', type: 'planner.failed', worker: name, issue: selectedKey, message: invalid })
      await updateWorkerState(root, name, { warning: invalid })
      return
    }
    let dependencyCheck: Awaited<ReturnType<typeof checkDependencies>>
    try {
      dependencyCheck = await checkDependencies(deps, choice.dependencies)
    } catch (err) {
      const message = capText((err as Error).message, 2_000).text
      await recordDecision('failed', {
        issue: selectedKey,
        reason: choice.reason,
        dependencies: choice.dependencies,
        error: message,
        ...resultPatch,
      })
      await appendAudit(root, { actor: 'planner', type: 'planner.failed', worker: name, issue: selectedKey, message })
      await updateWorkerState(root, name, { warning: message })
      return
    }
    if (!dependencyCheck.merged) {
      await recordDecision('blocked', {
        issue: selectedKey,
        reason: choice.reason,
        dependencies: choice.dependencies,
        ...resultPatch,
      })
      await mutateWorkerState(root, name, (current) => {
        const nextBlocked = { ...(current.blocked ?? {}) }
        nextBlocked[selectedKey] = choice.dependencies
        const nextChecks = { ...(current.blockedChecks ?? {}) }
        nextChecks[selectedKey] = {
          at: new Date().toISOString(),
          dependencies: dependencyCheck.dependencies,
        }
        return { ...current, blocked: nextBlocked, blockedChecks: nextChecks }
      })
      blocked[selectedKey] = choice.dependencies
      await appendAudit(root, {
        actor: 'planner',
        type: 'planner.dependency-blocked',
        worker: name,
        issue: selectedKey,
        message: choice.reason,
        data: { dependencies: choice.dependencies, checks: dependencyCheck.dependencies },
      })
      return
    }

    const native = await dependencyChecker(deps).check(
      { owner: selected.ref.owner, name: selected.ref.repo },
      selected.ref.number,
      { maxAgeMs: 0 },
    )
    if (native.blockers.length > 0 || native.unknown) {
      const message = native.unknown
        ? `could not verify GitHub dependencies${native.error ? `: ${native.error}` : ''}`
        : `blocked by ${native.blockers.join(', ')}`
      await recordDecision('blocked', {
        issue: selectedKey,
        reason: choice.reason,
        dependencies: choice.dependencies,
        ...(native.blockers.length > 0 ? { githubBlockers: native.blockers } : {}),
        ...(native.unknown ? { error: message } : {}),
        ...resultPatch,
      })
      await appendAudit(root, {
        actor: 'planner',
        type: 'planner.github-blocked',
        worker: name,
        issue: selectedKey,
        message,
        data: { blockers: native.blockers, unknown: native.unknown },
      })
      continue
    }

    await recordDecision('selected', {
      issue: selectedKey,
      reason: choice.reason,
      dependencies: choice.dependencies,
      ...resultPatch,
    })

    if (isManager) {
      const target = free.find((member) => coversIssue(member.config, selected.ref))
      if (!target) {
        await appendAudit(root, {
          actor: 'planner',
          type: 'planner.no-collaborator',
          worker: name,
          issue: selectedKey,
          message: 'no free contributor covers this repository',
        })
        await updateWorkerState(root, name, { warning: `no free collaborator covers ${selectedKey}` })
        return
      }
      // The claim is taken for the collaborator, so nobody else picks the issue before it starts.
      if (!(await acquireClaim(deps.journal.root, selected.ref, { worker: target.name, role: 'issues', project: config.project }, DEFAULT_CLAIM_LEASE_MS))) {
        await appendAudit(root, { actor: 'planner', type: 'planner.claim-lost', worker: name, issue: selectedKey, message: 'another worker claimed this issue' })
        continue
      }
      await requestAssignment(root, target.name, selected.ref)
      free = free.filter((member) => member.name !== target.name)
      await appendAudit(root, {
        actor: 'planner',
        type: 'assignment.handed',
        worker: name,
        issue: selectedKey,
        stage: selected.stage,
        message: `handed to ${target.name}: ${choice.reason}`,
      })
      continue
    }
    const claim = await acquireClaim(
      deps.journal.root,
      selected.ref,
      { worker: name, role: config.role, project: config.project },
      DEFAULT_CLAIM_LEASE_MS,
    )
    if (!claim) {
      await appendAudit(root, {
        actor: 'planner',
        type: 'planner.claim-lost',
        worker: name,
        issue: selectedKey,
        message: 'another worker claimed this issue',
      })
      continue
    }
    await appendAudit(root, {
      actor: 'planner',
      type: 'planner.selected',
      worker: name,
      issue: selectedKey,
      stage: selected.stage,
      message: choice.reason,
      data: { reason: choice.reason, dependencies: choice.dependencies },
    })
    if (usesIssueTypes((await readWorkerPipelines(name).catch(() => undefined))?.pipelines ?? [])) await loadIssueTypes(deps.github, selected.ref).catch(() => undefined)
    const overrides: Record<string, StageDefaults> = {}
    for (const stage of selected.repo.pipeline.stages) {
      overrides[stage.name] = await stageOverrideFor(name, config, stage.name, cachedIssueType(selected.ref))
    }
    let started: Awaited<ReturnType<typeof submitRequest>>
    try {
      started = await submitRequest(root, { action: 'start', ref: selected.ref, overrides, autonomous: true })
    } catch (err) {
      await releaseClaim(deps.journal.root, selected.ref, name)
      const message = capText((err as Error).message, 2_000).text
      await recordDecision('failed', {
        issue: selectedKey,
        reason: choice.reason,
        dependencies: choice.dependencies,
        error: message,
        ...resultPatch,
      })
      await appendAudit(root, { actor: 'worker', type: 'assignment.failed', worker: name, issue: selectedKey, message })
      await updateWorkerState(root, name, { warning: message })
      return
    }
    if (!started.ok) {
      await releaseClaim(deps.journal.root, selected.ref, name)
      const message = capText(started.message, 2_000).text
      await recordDecision('failed', {
        issue: selectedKey,
        reason: choice.reason,
        dependencies: choice.dependencies,
        error: message,
        ...resultPatch,
      })
      await appendAudit(root, { actor: 'worker', type: 'assignment.failed', worker: name, issue: selectedKey, message })
      await updateWorkerState(root, name, { warning: message })
      return
    }
    state.active = [...state.active, selected.ref]
    activeAssignments += 1
    working += 1
    await updateWorkerState(root, name, { active: state.active, error: undefined })
    await appendAudit(root, {
      actor: 'worker',
      type: 'assignment.started',
      worker: name,
      issue: selectedKey,
      stage: selected.stage,
    })
  }
}

/** Runs the worker controller. It is not an owner: stage actions go through the owner's request channel. */
export async function runWorker(name: string, deps: WorkerRuntimeDeps): Promise<number> {
  let config = await loadWorkerConfig(name)
  const root = resolveJournalRoot()
  const previous = await readWorkerState(root, name)
  await writeWorkerState(root, {
    name,
    ...(previous?.displayName ? { displayName: previous.displayName } : {}),
    project: config.project,
    ...(config.projectId ? { projectId: config.projectId } : {}),
    ...(config.teamId ? { teamId: config.teamId } : {}),
    ...(config.driver === 'person' ? { driver: 'person' as const } : {}),
    role: config.role,
    status: 'running',
    pid: process.pid,
    active: previous?.active ?? [],
    parked: previous?.parked ?? [],
    parkedReasons: previous?.parkedReasons ?? {},
    blocked: previous?.blocked ?? {},
    ...(previous?.blockedChecks ? { blockedChecks: previous.blockedChecks } : {}),
    lastAssignment: previous?.lastAssignment,
    updatedAt: new Date().toISOString(),
  })
  await appendAudit(root, {
    actor: 'worker',
    type: 'worker.started',
    worker: name,
    message: `pid ${process.pid}`,
  })

  let stopping = false
  const stop = new Promise<void>((resolve) => {
    process.once('SIGINT', resolve)
    process.once('SIGTERM', resolve)
  })
  void stop.then(() => {
    stopping = true
  })

  const runOnce = async (current: WorkerConfig): Promise<void> => {
    try {
      await tick(name, current, deps)
      const state = await readWorkerState(root, name)
      if (state?.warning) await updateWorkerState(root, name, { warning: undefined })
    } catch (err) {
      const message = (err as Error).message
      if (
        message.includes('softdev-manager is not running') ||
        message.includes('did not answer in time') ||
        message.includes('lock timeout') ||
        message.startsWith('gh ')
      ) {
        await updateWorkerState(root, name, { status: 'running', warning: message })
        await appendAudit(root, { actor: 'worker', type: 'worker.warning', worker: name, message })
      } else {
        await updateWorkerState(root, name, { status: 'error', error: message })
        await appendAudit(root, { actor: 'worker', type: 'worker.error', worker: name, message })
      }
    }
  }

  // Reload the config every cycle so console edits (and pollSeconds) apply without a restart.
  let superseded = false
  while (!stopping) {
    let usable = true
    let delay = config.pollSeconds * 1000
    try {
      reloadUserConfig(deps.config)
      config = await loadWorkerConfig(name)
      if (!['issues', 'manager', 'pm', 'advisor'].includes(config.role ?? 'issues')) throw new Error('worker role changed; restart it to run the new role')
      delay = config.pollSeconds * 1000
      const state = await readWorkerState(root, name)
      // Another controller took this worker over (a restart left this one behind): two would act on stale views twice.
      if (state?.pid && state.pid !== process.pid) {
        await appendAudit(root, { actor: 'worker', type: 'worker.superseded', worker: name, message: `pid ${process.pid} stops: pid ${state.pid} runs this worker` }).catch(() => undefined)
        superseded = true
        break
      }
      if (
        state &&
        (state.project !== config.project ||
          state.projectId !== config.projectId ||
          state.teamId !== config.teamId ||
          state.role !== config.role)
      ) {
        await updateWorkerState(root, name, {
          project: config.project,
          projectId: config.projectId,
          teamId: config.teamId,
          role: config.role,
        })
      }
      if (state?.status === 'error' && state.error?.startsWith('invalid worker config')) {
        await updateWorkerState(root, name, { status: 'running', error: undefined })
      }
    } catch (err) {
      usable = false
      const message = `invalid worker config: ${(err as Error).message}`
      await updateWorkerState(root, name, { status: 'error', error: message })
      await appendAudit(root, { actor: 'worker', type: 'worker.error', worker: name, message })
      delay = 5000
    }
    if (usable) await runOnce(config)
    await Promise.race([new Promise<void>((resolve) => setTimeout(resolve, delay)), stop])
  }
  // The worker's claims and state belong to the controller that took over.
  if (superseded) return 0
  const finalState = await readWorkerState(root, name)
  for (const issue of [...(finalState?.parked ?? [])]) await releaseClaim(root, issue, name)
  for (const issue of [...(finalState?.active ?? [])]) await releaseClaim(root, issue, name)
  await updateWorkerState(root, name, { status: 'stopped' })
  await appendAudit(root, { actor: 'worker', type: 'worker.stopped', worker: name })
  return 0
}
