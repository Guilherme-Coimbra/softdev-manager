import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmod, open, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { appendEntry, artifactsOf, closeRoom, createMeeting, deleteMeeting, listMeetings, markReady, MEETING_RETENTION_DAYS, openRoom, personId, readEntries, readMe, readMeeting, relayMarkdown, writeArtifact, writeMe, zipMeeting, type Meeting, type MeetingParticipant } from './meetings'
import { join } from 'node:path'
import { appendAudit, formatAudit, readAudit, type AuditEvent } from './audit'
import { evaluateBudget, readBudget, writeBudget } from './budget'
import { metricsCharts, usageCharts } from './charts'
import { accountToken, fetchOllamaBalance, fetchOllamaUsage, readEditableConfig, saveEditableConfig, writeSecret } from './configEditor'
import { activeAccount, buildEnv, EFFORTS, launchScope, loadPipeline, loadUserConfig, resolveConfigPath, setActiveAccount, type Pipeline } from './config'
import { deleteAdvisorFile, listAdvisorFiles, readSharedInstructions, saveAdvisorFile, writeSharedInstructions } from './advisorContext'
import { consolePage } from './consolePage'
import {
  defaultPmTriggerPrompt,
  defaultTeamId,
  deleteProject,
  deleteTeam,
  findProject,
  placeWorkers,
  projectRootPath,
  readFactory,
  readPmSettings,
  saveProject,
  saveTeam,
  saveTeamSettings,
  writeFactory,
  writePmSettings,
  writeProjectPm,
  type PmSettings,
} from './factory'
import { isWsl } from './platform'
import { readSystemStatus } from './systemStatus'
import { evaluateScope, parseScope, scopeKinds, SCOPE_KINDS } from './scope'
import { ancestorsOf, loadParentMembers } from './scopeData'
import { GhGitHub, type PullRequestSummary, type RepoRef } from './github'
import { Journal, type IssueRef } from './journal'
import { McpHealthChecker, type McpHealth } from './mcp'
import { readMetrics, type Metrics } from './metrics'
import {
  appendNotification,
  deleteNotifications,
  markNotificationsRead,
  markNotificationsUnread,
  readNotificationSettings,
  readNotifications,
  sendSlackNotification,
  writeNotificationSettings,
  DEFAULT_LIMIT_ALERTS,
} from './notifications'
import { readOwnerView } from './ownerView'
import { readPriceBook, writePriceBook } from './pricing'
import { buildIssuePullsView, linkedIssueKeys, type IssuePullsView } from './pullReadiness'
import { readOwner, submitRequest } from './requests'
import { launchOptions, runProcessAlive, trustFolder } from './runner'
import { mkdirSync } from 'node:fs'
import { agyStatus, claudeStatus } from './harnessStatus'
import { sessionApiError, sessionLastActivity, sessionTurnState, transcriptPath } from './sessionUsage'
import { renderTranscript } from './transcript'
import { isAuthFailure, isUsageLimit, type ModelUsage, type RunMeta, type TokenUsage } from './status'
import { summarizeUsage } from './usage'
import { collectUsageRuns } from './usageSources'
import { listInstances } from './instances'
import { archiveSlackChannel, createSlackChannel, inviteToSlackChannel, slackChannelInfo, slackChannelName } from './slackChannels'
import { readSlackBotToken, readSlackSettings, readSlackStatus, readSlackToken, writeSlackBotToken, writeSlackSettings, writeSlackToken } from './slackConfig'
import { effectiveWorkerPipelines, saveWorkerPipelines, workerPipelinesPath } from './pipelines'
import { sprintReadiness } from './readiness'
import { readCatalogue } from './stepCatalogue'
import { assertHandlesFree, personaOf } from './persona'
import { ADVISOR_BRIEF, DEFAULT_BRIEF, roleBrief } from './roleBrief'
import { DEFAULT_GATE, readEscalations, readPeople, savePeople, slackLink } from './people'
import { readWaitingList } from './waitingList'

/**
 * What waits for the founders now: the items of the "Waiting for you" list, each with its open question in the
 * escalations channel when there is one (a question about nothing in particular counts for two days). Questions about
 * items that moved on are not shown.
 */
async function founderWaiting(root: string) {
  const list = await readWaitingList(root)
  const keys = new Set((list.items ?? []).map((item) => item.key))
  const asked = (await readEscalations(root)).filter((entry) => !entry.answeredAt && (entry.issue ? keys.has(entry.issue) : Date.now() - Date.parse(entry.at) < 2 * 24 * 3_600_000))
  return [
    ...asked.reverse(),
    ...(list.items ?? []).filter((item) => !asked.some((entry) => entry.issue === item.key)).map((item) => ({ worker: '', text: `${item.title} (waiting on ${item.role}). The steps are in its latest comment.`, issue: item.key, at: '', channel: '', ts: '' })),
  ]
}
import { AGY_MODELS, agyEfforts } from './agy'
import { billingOf, clearAgyLimitsCache, lastLimitsReading, probeClaude, readAllLimits, saveLimitsReading } from './limits'
import { decisionReadiness, readDecisions, summarizeDecisions } from './decisions'
import { brokenId, dismissBroken, LIMITS, readQuality, resumeLine } from './quality'
import { createAdvisor, ensureTeamManager, renameProjectInWorkers } from './teams'
import {
  cloneWorker,
  createWorker,
  defaultPlannerPrompt,
  deleteWorker,
  effectiveState,
  listWorkerConfigs,
  loadWorkerConfig,
  requestAssignment,
  mutateWorkerState,
  parseWorkerConfig,
  pauseWorker,
  readPlannerDecision,
  readSelection,
  readWorkerState,
  renameWorker,
  saveWorkerConfig,
  startWorker,
  stopWorker,
  updateWorkerState,
  workerDir,
  workerStates,
} from './worker'

/** A worker's config, its repository pipeline, its team, and the pipelines it has (own saved ones, else the generated defaults). */
/** What to paste into the chat of a participant a person holds: their brief, then the meeting (`relayMarkdown`). */
async function relayText(root: string, meeting: Meeting, participant: MeetingParticipant): Promise<string> {
  let brief = `You are ${participant.name}.`
  if (participant.worker) {
    const config = await loadWorkerConfig(participant.worker).catch(() => undefined)
    if (config) {
      const state = (await workerStates(root)).find((entry) => entry.name === participant.worker)
      const project = findProject(await readFactory(root), config.projectId ?? config.project)
      const team = project?.teams.find((entry) => entry.id === (config.teamId ?? defaultTeamId(config.role)))
      brief = roleBrief({ name: personaOf(participant.worker, config, state?.displayName).name, role: config.role, team: team?.name, project: project?.name, template: config.brief, attended: true })
    }
  }
  return relayMarkdown(root, meeting, participant, brief)
}

async function loadEffectivePipelines(deps: ConsoleDeps, name: string) {
  const config = await loadWorkerConfig(name)
  let repoPipeline: Pipeline | undefined
  if (config.role === 'issues') {
    const wanted = new Set(config.repos.map((repo) => repo.toLowerCase()))
    const match = (await configuredRepos(deps)).repos.find((repo) => wanted.has(repo.nameWithOwner.toLowerCase()))
    if (match) {
      try {
        repoPipeline = loadPipeline(match.pipelineFile)
      } catch {
        // No readable pipeline for this repo: the list is empty until it has one.
      }
    }
  }
  const project = findProject(await readFactory(deps.root), config.projectId ?? config.project)
  const team = project?.teams.find((candidate) => candidate.id === (config.teamId ?? defaultTeamId(config.role)))
  const effective = await effectiveWorkerPipelines(name, config, repoPipeline, team?.settings?.manager?.prompts)
  return { config, repoPipeline, team, ...effective }
}

export interface ConsoleDeps {
  root: string
  token: string
  entry: string
  /** Slack Web API calls for creating and archiving channels; tests inject a fake. */
  slackFetch?: typeof fetch
  /** Directory holding console-192.png and console-512.png. */
  assetRoot?: string
  /** The authenticated GitHub CLI used to populate owners and repositories. */
  ghPath?: string
  /** tmux executable used to mirror and control detached interactive sessions. */
  tmuxPath?: string
  /** Raw keystrokes for an attached terminal stream, when one is open. */
  writeTerminal?: (runId: string, data: string) => boolean
  /** Opens an http(s) URL in the machine's default browser (tests inject this). */
  openUrl?: (url: string) => void | Promise<void>
  /** Pull-request cache lifetime in milliseconds (default 60 s; tests use 0). */
  pullCacheTtlMs?: number
  /** Claude Code CLI used for `claude mcp list`; defaults to `claude`. */
  claudePath?: string
  /** Working directory for the MCP health check (project-scoped MCP config). */
  mcpCwd?: string
  /** Test hook: return a fixed MCP health instead of spawning the CLI. */
  mcpHealth?: (refresh: boolean) => Promise<McpHealth>
}

export interface ConsoleRequest {
  method: string
  url: string
  authorization?: string
  body?: string
}

export interface ConsoleResponse {
  status: number
  body: string | Buffer
  contentType: string
}

interface ConsoleIssue {
  issue: string
  title: string
  state?: 'OPEN' | 'CLOSED'
  labels: string[]
  type?: string
  /** Last stage label the owner saw, kept after a session removed it. */
  lastStage?: string
  tracked: boolean
}

interface ConsoleRun {
  issue: string
  runId: string
  kind: string
  stage?: string
  profile?: string
  model?: string
  /** A look on the worker's small model (`looks.ts`). */
  look?: boolean
  /** Permission mode captured when a generic session started. */
  permissionMode?: string
  /** Factory project for PM and generic sessions. */
  project?: string
  startedAt: string
  endedAt?: string
  outcome?: string
  /** Tokens and cost from the session's result line. */
  usage?: TokenUsage
  costUsd?: number
  modelUsage?: Record<string, ModelUsage>
  live: boolean
  /**
   * A live session the app started for a worker: `working` mid-turn, or `idle` (its turn is over; the app ends it after
   * ten quiet minutes, at `closesAt`, unless a reply comes).
   */
  turn?: 'working' | 'idle'
  closesAt?: string
  /** The run this session resumed, when it is a resumed conversation. */
  resumeOf?: string
  /** The session is stuck on a usage limit or a rejected key; the owner switches accounts and resumes it. */
  apiError?: { kind: 'limit' | 'auth'; text: string; at: string }
  /** Never reconciled and its process is gone: the owner was not running. */
  stale: boolean
}

const keyOf = (ref: IssueRef): string => `${ref.owner}/${ref.repo}#${ref.number}`

/** A PM transcript can be tens of MB; the log view only needs the recent tail. */
const TRANSCRIPT_TAIL_BYTES = 8 * 1024 * 1024

async function readTranscriptTail(path: string): Promise<string> {
  const info = await stat(path)
  if (info.size <= TRANSCRIPT_TAIL_BYTES) return readFile(path, 'utf8')
  const handle = await open(path, 'r')
  try {
    const buffer = Buffer.alloc(TRANSCRIPT_TAIL_BYTES)
    await handle.read(buffer, 0, TRANSCRIPT_TAIL_BYTES, info.size - TRANSCRIPT_TAIL_BYTES)
    const text = buffer.toString('utf8')
    const firstNewline = text.indexOf('\n')
    return firstNewline >= 0 ? text.slice(firstNewline + 1) : text
  } finally {
    await handle.close()
  }
}

const issueTypeCache = new Map<string, string>()

/** Delivery metrics scan every issue and run; the dashboard only needs them at this pace. */
const metricsCache = new Map<string, { at: number; value: Metrics }>()
const METRICS_TTL_MS = 30_000
/** GitHub's own view of untracked issues; refreshed once a minute per repository. */
const untrackedStateCache = new Map<string, { at: number; states: Awaited<ReturnType<GhGitHub['issueStates']>> }>()
const UNTRACKED_STATE_TTL_MS = 60_000

interface RepoPullsResult {
  repo: string
  prs: PullRequestSummary[]
  at: number
  error?: string
  stale?: boolean
}

interface PullsResponse {
  at: string
  issues: Record<string, IssuePullsView>
  repos: { repo: string; at: string; count: number; error?: string; stale?: boolean }[]
}

const pullCache = new Map<string, { at: number; prs: PullRequestSummary[] }>()
const pullInFlight = new Map<string, Promise<RepoPullsResult>>()
const PULL_CACHE_TTL_MS = 60_000
const PULL_STALE_MAX_MS = 30 * 60_000

async function repoPulls(
  root: string,
  github: GhGitHub,
  ref: RepoRef,
  ttlMs: number,
): Promise<RepoPullsResult> {
  const repo = `${ref.owner}/${ref.name}`
  const key = `${root}|${repo}`
  const cached = pullCache.get(key)
  if (cached && Date.now() - cached.at < ttlMs) return { repo, prs: cached.prs, at: cached.at }
  const running = pullInFlight.get(key)
  if (running) return running
  const promise = (async (): Promise<RepoPullsResult> => {
    try {
      const prs = await github.listPullRequests(ref, 30)
      const at = Date.now()
      pullCache.set(key, { at, prs })
      return { repo, prs, at }
    } catch (err) {
      const error = (err as Error).message
      if (cached && Date.now() - cached.at < PULL_STALE_MAX_MS) {
        return { repo, prs: cached.prs, at: cached.at, error, stale: true }
      }
      return { repo, prs: [], at: Date.now(), error }
    } finally {
      pullInFlight.delete(key)
    }
  })()
  pullInFlight.set(key, promise)
  return promise
}

async function pullsSnapshot(deps: ConsoleDeps, onlyRepo?: string): Promise<PullsResponse> {
  const journal = new Journal(deps.root)
  const refs = await journal.listIssueRefs()
  const repos = new Map<string, RepoRef>()
  if (onlyRepo) {
    const [owner, name] = onlyRepo.split('/')
    repos.set(onlyRepo, { owner, name })
  } else {
    for (const ref of refs) repos.set(`${ref.owner}/${ref.repo}`, { owner: ref.owner, name: ref.repo })
  }
  const journalKeys = new Set(refs.map(keyOf))
  const github = new GhGitHub(deps.ghPath ?? 'gh', process.env)
  const results = new Map<string, RepoPullsResult>()
  await Promise.all(
    [...repos.entries()].map(async ([repoKey, ref]) => {
      results.set(repoKey, await repoPulls(deps.root, github, ref, deps.pullCacheTtlMs ?? PULL_CACHE_TTL_MS))
    }),
  )

  const grouped = new Map<string, { repo: RepoRef; prs: PullRequestSummary[] }>()
  for (const [repoKey, result] of results) {
    const ref = repos.get(repoKey)
    if (!ref) continue
    for (const pr of result.prs) {
      for (const issue of linkedIssueKeys(pr, ref)) {
        if (!onlyRepo && !journalKeys.has(issue)) continue
        const group = grouped.get(issue) ?? { repo: ref, prs: [] }
        if (!group.prs.some((candidate) => candidate.number === pr.number)) group.prs.push(pr)
        grouped.set(issue, group)
      }
    }
  }

  const issues: Record<string, IssuePullsView> = {}
  for (const [issue, group] of grouped) {
    issues[issue] = buildIssuePullsView(issue, group.prs, group.repo)
  }

  return {
    at: new Date().toISOString(),
    issues,
    repos: [...results.values()].map((result) => ({
      repo: result.repo,
      at: new Date(result.at).toISOString(),
      count: result.prs.length,
      ...(result.error ? { error: result.error } : {}),
      ...(result.stale ? { stale: true } : {}),
    })),
  }
}

async function issues(root: string, ghPath?: string): Promise<ConsoleIssue[]> {
  const journal = new Journal(root)
  const github = ghPath ? new GhGitHub(ghPath, process.env) : undefined
  const refs = await journal.listIssueRefs()
  const entries = new Map<string, Awaited<ReturnType<Journal['readIssue']>>>()
  const missingByRepo = new Map<string, Awaited<ReturnType<Journal['listIssueRefs']>>>()
  const untrackedByRepo = new Map<string, Awaited<ReturnType<Journal['listIssueRefs']>>>()
  for (const ref of refs) {
    const entry = await journal.readIssue(ref.owner, ref.repo, ref.number)
    entries.set(keyOf(ref), entry)
    if (entry && entry.tracked !== true) {
      const repoKey = `${ref.owner}/${ref.repo}`
      untrackedByRepo.set(repoKey, [...(untrackedByRepo.get(repoKey) ?? []), ref])
    }
    const cached = issueTypeCache.get(keyOf(ref))
    if (entry?.type || cached !== undefined) continue
    const repoKey = `${ref.owner}/${ref.repo}`
    missingByRepo.set(repoKey, [...(missingByRepo.get(repoKey) ?? []), ref])
  }
  if (github) {
    for (const [repoKey, repoRefs] of untrackedByRepo) {
      const cacheKey = `${root}|${repoKey}`
      let cached = untrackedStateCache.get(cacheKey)
      if (!cached || Date.now() - cached.at >= UNTRACKED_STATE_TTL_MS) {
        const [owner, name] = repoKey.split('/')
        try {
          cached = { at: Date.now(), states: await github.issueStates({ owner, name }) }
        } catch {
          cached = { at: Date.now(), states: {} }
        }
        untrackedStateCache.set(cacheKey, cached)
      }
      for (const ref of repoRefs) {
        const state = cached.states[ref.number]
        const entry = entries.get(keyOf(ref))
        if (!state || !entry) continue
        const next = { ...entry, title: state.title || entry.title, state: state.state, labels: state.labels }
        const changed =
          next.title !== entry.title ||
          next.state !== entry.state ||
          JSON.stringify(next.labels) !== JSON.stringify(entry.labels)
        if (!changed) continue
        entries.set(keyOf(ref), next)
        await journal.writeIssue(ref.owner, ref.repo, ref.number, next)
      }
    }
    for (const [repoKey, repoRefs] of missingByRepo) {
      const [owner, name] = repoKey.split('/')
      const types = await github.issueTypes({ owner, name })
      for (const ref of repoRefs) {
        const type = types[ref.number] ?? ''
        issueTypeCache.set(keyOf(ref), type)
        const entry = entries.get(keyOf(ref))
        if (type && entry) {
          const next = { ...entry, type }
          entries.set(keyOf(ref), next)
          await journal.writeIssue(ref.owner, ref.repo, ref.number, next)
        }
      }
    }
  }
  const out: ConsoleIssue[] = []
  // An open issue waiting on a role that no worker holds (opened as waiting, say) is still work in progress: shown too.
  const known = new Set(refs.map((ref) => keyOf(ref)))
  for (const [repoKey] of untrackedByRepo) {
    const cached = untrackedStateCache.get(`${root}|${repoKey}`)
    for (const [number, state] of Object.entries(cached?.states ?? {})) {
      const key = `${repoKey}#${number}`
      if (known.has(key) || state.state !== 'OPEN' || !state.labels.includes('waiting')) continue
      out.push({ issue: key, title: state.title, state: 'OPEN', labels: state.labels, tracked: false })
    }
  }
  for (const ref of refs) {
    const entry = entries.get(keyOf(ref))
    const type = entry?.type ?? issueTypeCache.get(keyOf(ref)) ?? ''
    out.push({
      issue: keyOf(ref),
      title: entry?.title ?? '',
      state: entry?.state,
      labels: entry?.labels ?? [],
      ...(type ? { type } : {}),
      ...(entry?.lastStage ? { lastStage: entry.lastStage } : {}),
      tracked: entry?.tracked === true,
    })
  }
  return out
}

interface ConfiguredRepo {
  nameWithOwner: string
  owner: string
  name: string
  path: string
  /** Stage names from the repository pipeline, for per-stage worker defaults. */
  stages: string[]
  /** Full stage definitions for the read-only configuration view. */
  stageDetails: { name: string; label: string; prompt: string; interactive: boolean; types?: string[]; mcp?: string[]; disablePlugins?: string[] }[]
  /** The pipeline file these stages came from. */
  pipelineFile: string
}

/** Invites the person who set their member id; a failure is reported, never fatal. */
async function inviteMe(deps: ConsoleDeps, bot: string, channel: string, name: string): Promise<string | undefined> {
  const who = readSlackSettings().inviteUserId
  if (!who) return undefined
  try {
    await inviteToSlackChannel(bot, channel, [who], deps.slackFetch)
    return undefined
  } catch (err) {
    return `The channel #${name} was created, but you could not be invited to it: ${(err as Error).message}`
  }
}

/**
 * Creates the Slack channel of a new team or project when the bot token is saved. A failure never blocks the
 * team or project: the result carries the reason for the person to see. Without Slack set up it does nothing.
 */
async function provisionChannel(deps: ConsoleDeps, name: string): Promise<{ id?: string; warning?: string }> {
  const bot = readSlackBotToken()
  if (!bot) {
    return readSlackToken()
      ? { warning: `No Slack bot token is saved, so the channel #${name} was not created. Add the bot token in Configuration → Slack, or paste an existing channel id.` }
      : {}
  }
  try {
    const id = await createSlackChannel(bot, name, deps.slackFetch)
    await appendAudit(deps.root, { actor: 'user', type: 'slack.channel-created', message: `#${name} (${id})` })
    const warning = await inviteMe(deps, bot, id, name)
    return { id, ...(warning ? { warning } : {}) }
  } catch (err) {
    return { warning: `The Slack channel #${name} was not created: ${(err as Error).message}` }
  }
}

/** Archives the channels of a removed team or project (Slack apps cannot delete them); returns what to tell the person. */
async function retireChannels(deps: ConsoleDeps, ids: string[]): Promise<string | undefined> {
  const wanted = ids.filter(Boolean)
  if (wanted.length === 0) return undefined
  const bot = readSlackBotToken()
  if (!bot) return `Its Slack channel(s) ${wanted.join(', ')} were left as they are: no Slack bot token is saved to archive them.`
  const problems: string[] = []
  for (const id of wanted) {
    try {
      await archiveSlackChannel(bot, id, deps.slackFetch)
      await appendAudit(deps.root, { actor: 'user', type: 'slack.channel-archived', message: id })
    } catch (err) {
      problems.push(`${id}: ${(err as Error).message}`)
    }
  }
  return problems.length ? `Could not archive its Slack channel(s): ${problems.join('; ')}` : undefined
}

/** Repositories softdev can actually run: they have a local path and pipeline in the user config. */
async function configuredRepos(deps: ConsoleDeps): Promise<{ repos: ConfiguredRepo[]; errors: string[] }> {
  const user = loadUserConfig(resolveConfigPath())
  const github = new GhGitHub(deps.ghPath ?? 'gh', process.env)
  const repos: ConfiguredRepo[] = []
  const errors: string[] = []
  for (const repo of user.repos) {
    try {
      const identity = await github.repoIdentity(repo.path)
      const [owner, name] = identity.split('/')
      if (!owner || !name) throw new Error(`gh returned an unexpected identity ${identity}`)
      let stages: string[] = []
      let stageDetails: ConfiguredRepo['stageDetails'] = []
      const pipelineFile = repo.pipeline ?? join(repo.path, '.softdev', 'pipeline.json')
      try {
        const pipeline = loadPipeline(pipelineFile)
        stages = pipeline.stages.map((stage) => stage.name)
        stageDetails = pipeline.stages.map((stage) => ({
          name: stage.name,
          label: stage.label,
          prompt: stage.prompt,
          interactive: stage.interactive,
          ...(stage.types && stage.types.length ? { types: stage.types } : {}),
          ...(launchScope(pipeline, stage).mcp !== undefined ? { mcp: launchScope(pipeline, stage).mcp } : {}),
          ...(launchScope(pipeline, stage).disablePlugins.length ? { disablePlugins: launchScope(pipeline, stage).disablePlugins } : {}),
        }))
      } catch {
        // A missing or invalid pipeline only means the stage-defaults editor is empty.
      }
      repos.push({ nameWithOwner: identity, owner, name, path: repo.path, stages, stageDetails, pipelineFile })
    } catch (err) {
      errors.push(`${repo.path}: ${(err as Error).message}`)
    }
  }
  return { repos, errors }
}

async function terminalRun(
  deps: ConsoleDeps,
  issueText: string | null,
  runId: string | null,
): Promise<{ issue?: IssueRef; run: RunMeta }> {
  if (!runId) throw new Error('issue and runId are required')
  const journal = new Journal(deps.root)
  let run: RunMeta
  let issue: IssueRef | undefined
  if (issueText) {
    issue = parseIssue(issueText)
    if (!issue) throw new Error('issue and runId are required')
    run = await journal.readRun(issue, runId)
  } else {
    run = await journal.readGenericRun(runId)
  }
  if (run.kind === 'headless') throw new Error('this run is not an interactive session')
  if (run.endedAt) throw new Error('this session has ended')
  return { ...(issue ? { issue } : {}), run }
}

function tmuxExec(deps: ConsoleDeps, sessionId: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      deps.tmuxPath ?? 'tmux',
      ['-L', `softdev-manager-${sessionId}`, ...args],
      { timeout: 4_000, maxBuffer: 2 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) reject(new Error(stderr.trim() || err.message))
        else resolve(stdout)
      },
    )
  })
}

/** A try-out is a person's own terminal: ending it kills the session and marks the run done. */
async function endTrialRun(deps: ConsoleDeps, run: RunMeta): Promise<void> {
  if (run.endedAt !== undefined) return
  try {
    await tmuxExec(deps, run.sessionId, ['kill-server'])
  } catch {
    // The tmux server may already be gone; the journal entry still has to be closed.
  }
  await new Journal(deps.root).updateGenericRun(run.runId, { endedAt: new Date().toISOString(), outcome: 'completed' })
}

function usageFields(run: RunMeta): Pick<ConsoleRun, 'usage' | 'costUsd' | 'modelUsage'> {
  return {
    ...(run.result?.usage ? { usage: run.result.usage } : {}),
    ...(run.result ? { costUsd: run.result.costUsd } : {}),
    ...(run.result?.modelUsage ? { modelUsage: run.result.modelUsage } : {}),
  }
}

function auditKind(type: string): 'selection' | 'assignment' | 'alert' | 'lifecycle' {
  if (type === 'planner.failed' || type === 'assignment.failed') return 'alert'
  if (type.startsWith('planner.')) return 'selection'
  if (type.startsWith('assignment.')) return 'assignment'
  if (/warning|error|failed|blocked/i.test(type)) return 'alert'
  return 'lifecycle'
}

/**
 * Alert storms (a night of `gh` connection warnings) used to push every
 * selection out of a flat 400-event tail. Keep a balanced recent slice so the
 * important categories survive, while the counts still cover all events.
 */

function workerEventCounts(events: AuditEvent[]): {
  selections: number
  completed: number
  alerts: number
  total: number
} {
  return {
    selections: events.filter((event) => event.type === 'planner.selected').length,
    completed: events.filter((event) => event.type === 'assignment.completed').length,
    alerts: events.filter((event) => auditKind(event.type) === 'alert').length,
    total: events.length,
  }
}

/** A live session stuck on an API error, or a stage run that ended on one. */
/** Same rule as the owner's idle close (orchestrator `closeIdleAutomatedSessions`): ten quiet minutes after the turn ends. */
const IDLE_CLOSE_MS = 10 * 60_000
export async function turnOf(run: RunMeta): Promise<{ turn?: 'working' | 'idle'; closesAt?: string }> {
  const state = await sessionTurnState(run).catch(() => undefined)
  if (state !== 'idle') return state ? { turn: 'working' } : {}
  const closes = Boolean(run.launch?.worker) && !run.launch?.meeting
  const last = closes ? await sessionLastActivity(run).catch(() => undefined) : undefined
  return { turn: 'idle', ...(last ? { closesAt: new Date(last + IDLE_CLOSE_MS).toISOString() } : {}) }
}

async function apiErrorOf(run: RunMeta, live: boolean): Promise<ConsoleRun['apiError']> {
  if (live) {
    const error = await sessionApiError(run)
    // A network error is not shown for a person to recover: the app tells the session to carry on by itself.
    if (error && error.kind !== 'other' && error.kind !== 'network' && error.at > Date.parse(run.startedAt)) {
      return { kind: error.kind === 'expired' ? 'auth' : error.kind, text: error.text.slice(0, 300), at: new Date(error.at).toISOString() }
    }
    return undefined
  }
  if (run.result?.isError === true && (isUsageLimit(run) || isAuthFailure(run))) {
    return { kind: isAuthFailure(run) ? 'auth' : 'limit', text: (run.result.text ?? '').slice(0, 300), at: run.endedAt ?? run.startedAt }
  }
  return undefined
}

/**
 * What the console's pickers offer for a provider: its models (agy: the subscription's models, `AGY_MODELS`), their
 * labels, and the efforts each allows (absent: every effort).
 */
interface ProfileChoices {
  model?: string
  effort?: string
  models: string[]
  harness?: 'claude' | 'agy'
  labels?: Record<string, string>
  efforts?: Record<string, string[]>
}

export function profileChoices(profile: { model?: string; effort?: string; models?: string[]; harness?: 'claude' | 'agy' }): ProfileChoices {
  if (profile.harness !== 'agy') return { model: profile.model, effort: profile.effort, models: profile.models ?? [] }
  const base = (model: string) => model.replace(/-(low|medium|high|xhigh)$/, '')
  const models = [...new Set([...AGY_MODELS.map((entry) => entry.id), ...(profile.models ?? []).map(base)])]
  return {
    ...(profile.model ? { model: base(profile.model) } : {}),
    ...(profile.effort ? { effort: profile.effort } : {}),
    models,
    harness: 'agy',
    labels: Object.fromEntries(AGY_MODELS.map((entry) => [entry.id, entry.label])),
    efforts: Object.fromEntries(models.map((model) => [model, agyEfforts(model)])),
  }
}

async function runs(root: string): Promise<ConsoleRun[]> {
  const journal = new Journal(root)
  const out: ConsoleRun[] = []
  for (const ref of await journal.listIssueRefs()) {
    const { runs: issueRuns } = await journal.listRuns(ref)
    for (const run of issueRuns) {
      const live = run.endedAt === undefined && (await runProcessAlive(run))
      out.push({
        issue: keyOf(ref),
        runId: run.runId,
        kind: run.kind,
        stage: run.stage,
        profile: run.profile,
        model: run.model,
        ...(run.permissionMode ? { permissionMode: run.permissionMode } : {}),
        startedAt: run.startedAt,
        endedAt: run.endedAt,
        outcome: run.outcome,
        ...usageFields(run),
        live,
        ...(await apiErrorOf(run, live).then((error) => (error ? { apiError: error } : {}))),
        stale: run.endedAt === undefined && !live,
      })
    }
  }
  const { runs: generic } = await journal.listGenericRuns()
  for (const run of generic) {
    const live = run.endedAt === undefined && (await runProcessAlive(run))
    out.push({
      issue: run.name,
      runId: run.runId,
      kind: run.kind,
      profile: run.profile,
      ...(run.model ? { model: run.model } : {}),
      ...(run.launch?.look ? { look: true } : {}),
      ...(run.permissionMode ? { permissionMode: run.permissionMode } : {}),
      ...(run.project ? { project: run.project } : {}),
      ...(run.team ? { team: run.team } : {}),
      ...(run.resumeOf ? { resumeOf: run.resumeOf } : {}),
      startedAt: run.startedAt,
      endedAt: run.endedAt,
      outcome: run.outcome,
      ...usageFields(run),
      live,
      ...(live && run.harness !== 'agy' ? await turnOf(run) : {}),
      ...(await apiErrorOf(run, live).then((error) => (error ? { apiError: error } : {}))),
      stale: run.endedAt === undefined && !live,
    })
  }
  return out.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
}

export async function ensureConsoleToken(root: string): Promise<string> {
  const file = join(root, 'console-token')
  try {
    return (await readFile(file, 'utf8')).trim()
  } catch {
    const token = randomBytes(24).toString('hex')
    await writeFile(file, `${token}\n`, { mode: 0o600 })
    await chmod(file, 0o600)
    return token
  }
}

function authorized(request: ConsoleRequest, token: string): boolean {
  return request.authorization === `Bearer ${token}`
}

function json(value: unknown, status = 200): ConsoleResponse {
  return { status, body: JSON.stringify(value, null, 2), contentType: 'application/json; charset=utf-8' }
}

function parseIssue(text: string | null): IssueRef | undefined {
  const match = /^([^/#]+)\/([^#]+)#(\d+)$/.exec(text ?? '')
  return match ? { owner: match[1], repo: match[2], number: Number(match[3]) } : undefined
}

/** WSL needs Windows' default-browser association; other hosts use xdg-open. */
function defaultOpenUrl(url: string): void {
  let child
  if (isWsl()) {
    const escaped = url.replace(/'/g, "''")
    child = spawn('powershell.exe', ['-NoProfile', '-Command', `Start-Process '${escaped}'`], {
      detached: true,
      stdio: 'ignore',
    })
  } else {
    child = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' })
  }
  child.on('error', () => {})
  child.unref()
}

const mcpCheckers = new WeakMap<ConsoleDeps, McpHealthChecker>()

function mcpChecker(deps: ConsoleDeps): McpHealthChecker {
  let checker = mcpCheckers.get(deps)
  if (!checker) {
    checker = new McpHealthChecker({
      claudePath: deps.claudePath ?? 'claude',
      cwd: deps.mcpCwd ?? process.cwd(),
    })
    mcpCheckers.set(deps, checker)
  }
  return checker
}

/** The console's HTTP contract, separate from the socket so tests use no network. */
export async function handleConsoleRequest(request: ConsoleRequest, deps: ConsoleDeps): Promise<ConsoleResponse> {
  const url = new URL(request.url, 'http://console.local')
  if (request.method === 'GET' && url.pathname === '/') {
    return { status: 200, body: consolePage(), contentType: 'text/html; charset=utf-8' }
  }
  if (request.method === 'GET' && url.pathname === '/manifest.webmanifest') {
    return {
      status: 200,
      contentType: 'application/manifest+json; charset=utf-8',
      body: JSON.stringify({
        name: 'SoftDevry',
        short_name: 'SoftDevry',
        description: 'SoftDevry software factory: projects, teams, workers, PM sessions and terminals',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        display_override: ['window-controls-overlay'],
        background_color: '#0f1218',
        theme_color: '#0f1218',
        icons: [
          { src: '/console-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: '/console-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
        ],
      }),
    }
  }
  if (request.method === 'GET' && (url.pathname === '/console-192.png' || url.pathname === '/console-512.png')) {
    if (!deps.assetRoot) return json({ error: 'icon not found' }, 404)
    try {
      const body = await readFile(join(deps.assetRoot, url.pathname.slice(1)))
      return { status: 200, contentType: 'image/png', body }
    } catch {
      return json({ error: 'icon not found' }, 404)
    }
  }
  if (request.method === 'GET' && url.pathname === '/icon.svg') {
    if (deps.assetRoot) {
      try {
        const body = await readFile(join(deps.assetRoot, 'icon.svg'))
        return { status: 200, contentType: 'image/svg+xml; charset=utf-8', body }
      } catch {
        // fall through to the embedded icon
      }
    }
    return {
      status: 200,
      contentType: 'image/svg+xml; charset=utf-8',
      body: CONSOLE_ICON,
    }
  }
  if (request.method === 'GET' && ['/xterm.js', '/xterm.css', '/addon-fit.js'].includes(url.pathname)) {
    if (!deps.assetRoot) return json({ error: 'asset not found' }, 404)
    const name = url.pathname.slice(1)
    try {
      const body = await readFile(join(deps.assetRoot, 'xterm', name))
      const contentType = name.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8'
      return { status: 200, contentType, body }
    } catch {
      return json({ error: 'asset not found' }, 404)
    }
  }
  if (request.method === 'GET' && ['/settings.js', '/settings.css'].includes(url.pathname)) {
    if (!deps.assetRoot) return json({ error: 'asset not found' }, 404)
    const name = url.pathname.slice(1)
    try {
      const body = await readFile(join(deps.assetRoot, 'settings', name))
      return { status: 200, contentType: name.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8', body }
    } catch {
      return json({ error: 'asset not found' }, 404)
    }
  }
  if (request.method === 'GET' && url.pathname === '/sw.js') {
    return {
      status: 200,
      contentType: 'text/javascript; charset=utf-8',
      body: `self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});`,
    }
  }
  if (!authorized(request, deps.token)) return json({ error: 'unauthorized' }, 401)

  if (request.method === 'GET' && url.pathname === '/api/state') {
    const owner = await readOwner(deps.root)
    const published = await readOwnerView(deps.root)
    // A snapshot from a dead owner process is stale and must not masquerade as effective state.
    const view = owner && published?.pid === owner.pid ? published : undefined
    const effective = new Map((view?.issues ?? []).map((issue) => [issue.issue, issue]))
    const runList = await runs(deps.root)
    const liveByIssue = new Map(runList.filter((run) => run.live).map((run) => [run.issue, run]))
    const workerList = await workerStates(deps.root)
    const events = await readAudit(deps.root, { tail: 500 })
    const issueList = await issues(deps.root, deps.ghPath)
    const issueByKey = new Map(issueList.map((issue) => [issue.issue, issue]))
    // A human-review issue leaves the worker's active slot, but it is still the
    // worker's work. The latest assignment event says who owns it, so the row can
    // show it (with its GitHub state) without counting it against maxActive.
    const lastWorkerByIssue = new Map<string, string>()
    for (const event of events) {
      if (!event.worker || !event.issue || !event.type.startsWith('assignment.')) continue
      lastWorkerByIssue.set(event.issue, event.worker)
    }
    const workerConfigs = new Map<string, Awaited<ReturnType<typeof loadWorkerConfig>>>()
    for (const worker of workerList) {
      try {
        workerConfigs.set(worker.name, await loadWorkerConfig(worker.name))
      } catch {
        // A worker with an unreadable config is still shown from its state file.
      }
    }
    const placed = placeWorkers(
      await readFactory(deps.root),
      workerList.map((worker) => {
        const config = workerConfigs.get(worker.name)
        return {
          name: worker.name,
          project: config?.project ?? worker.project,
          projectId: config?.projectId ?? worker.projectId,
          role: config?.role ?? worker.role,
          teamId: config?.teamId ?? worker.teamId,
          repos: config?.repos ?? [],
        }
      }),
    )
    if (placed.changed) await writeFactory(deps.root, placed.factory)
    const displayStatus = (key: string): string => {
      const issueView = effective.get(key)
      if (issueView) return issueView.status
      const info = issueByKey.get(key)
      if (!info) return ''
      if (info.state === 'CLOSED') return 'closed'
      const labels = info.labels ?? []
      if (labels.some((label) => label === 'ready-for-review' || label === 'ready-for-human-review')) return 'human-review'
      if (labels.some((label) => label === 'waiting' || label.startsWith('waiting:') || label.includes('needs-human'))) return 'blocked'
      if (labels.some((label) => label.startsWith('stage:') || label.startsWith('agent:ready-to-'))) return 'ready'
      return ''
    }
    const workerCards = workerList.map((worker) => {
      const config = workerConfigs.get(worker.name)
      // What the worker holds, and apart from it the open items it worked on last that went on to review (shown as
      // "in review", not counted as held).
      const active = [...(worker.active ?? [])]
      const reviewing: IssueRef[] = []
      const activeKeys = new Set(active.map(keyOf))
      for (const [issue, owner] of lastWorkerByIssue) {
        if (owner !== worker.name || activeKeys.has(issue)) continue
        const info = issueByKey.get(issue)
        if (!info || info.tracked === false || info.state === 'CLOSED') continue
        if (displayStatus(issue) === 'closed') continue
        const ref = parseIssue(issue)
        if (!ref) continue
        reviewing.push(ref)
        activeKeys.add(issue)
      }
      return {
        ...worker,
        displayName: worker.displayName,
        active,
        reviewing,
        projectId: config?.projectId ?? worker.projectId,
        teamId: config?.teamId ?? worker.teamId ?? defaultTeamId(config?.role ?? worker.role),
        repos: config?.repos ?? [],
        profile: config?.profile,
        model: config?.model,
        effort: config?.effort,
        maxActive: config?.maxActive,
        maxWorking: config?.maxWorking,
        prompts: config?.prompts,
        planner: config?.planner,
        plannerDefault: defaultPlannerPrompt(config?.project ?? worker.project),
      }
    })
    // Only issue-processing workers own an issue.
    const workersByIssue = new Map<string, string[]>()
    for (const worker of workerCards) {
      if ((worker.role ?? 'issues') !== 'issues') continue
      for (const ref of [...(worker.active ?? []), ...worker.reviewing]) {
        const key = keyOf(ref)
        const names = workersByIssue.get(key) ?? []
        const label = worker.displayName || worker.name
        if (!names.includes(label)) names.push(label)
        workersByIssue.set(key, names)
      }
    }
    const pricing = await readPriceBook(deps.root)
    const usage = summarizeUsage(await collectUsageRuns(new Journal(deps.root), pricing))
    const budget = evaluateBudget(await readBudget(deps.root), usage.today, usage.month)
    const notifications = await readNotifications(deps.root, 100)
    return json({
      owner: owner ?? null,
      ...(view ? { ownerViewAt: view.at } : {}),
      workers: workerCards,
      waitingOn: (await readWaitingList(deps.root)).roles ?? {},
      factory: placed.factory,
      usage: { ...usage, budget, charts: usageCharts(usage) },
      notifications,
      pmSessions: runList.filter(
        (run) => run.kind === 'generic' && (Boolean(run.project) || run.issue.startsWith('PM ·')),
      ),
      issues: issueList.map((issue) => {
        let issueView = effective.get(issue.issue)
        const liveRun = liveByIssue.get(issue.issue)
        // A session can be alive even when the owner cannot see it (no pid was recorded,
        // or the owner process is older). Trust the process/session id.
        if (liveRun && (!issueView || issueView.status !== 'running')) {
          issueView = {
            ...(issueView ?? { issue: issue.issue, tracked: issue.tracked, status: 'running', color: 'green' }),
            status: 'running',
            color: 'green',
            ...(liveRun.stage ? { stage: liveRun.stage } : {}),
            runId: liveRun.runId,
          }
        }
        const owners = workersByIssue.get(issue.issue)
        const attributed = owners && owners.length > 0 ? { ...issue, worker: owners.join(', ') } : issue
        return issueView ? { ...attributed, effective: issueView } : attributed
      }),
      runs: runList,
      events,
    })
  }

  if (url.pathname === '/api/budget') {
    if (request.method === 'GET') {
      try {
        return json({ settings: await readBudget(deps.root) })
      } catch (err) {
        return json({ error: (err as Error).message }, 400)
      }
    }
    if (request.method === 'POST') {
      try {
        const body = JSON.parse(request.body ?? '{}') as Record<string, unknown>
        const settings = await writeBudget(deps.root, body)
        await appendAudit(deps.root, {
          actor: 'user',
          type: 'budget.updated',
          message: Object.entries(settings)
            .filter(([key]) => key !== 'version')
            .map(([key, value]) => `${key}=${value}`)
            .join(' ') || 'no limits',
        })
        return json({ ok: true, settings })
      } catch (err) {
        return json({ error: (err as Error).message }, 400)
      }
    }
    return json({ error: 'method not allowed' }, 405)
  }

  if (url.pathname === '/api/config') {
    try {
      const file = resolveConfigPath()
      if (request.method === 'POST') {
        const body = JSON.parse(request.body ?? '{}') as { config?: unknown }
        saveEditableConfig(file, body.config)
        await appendAudit(deps.root, { actor: 'user', type: 'config.updated', message: 'user config saved from Settings' })
      } else if (request.method !== 'GET') {
        return json({ error: 'method not allowed' }, 405)
      }
      return json(readEditableConfig(file))
    } catch (err) {
      return json({ error: (err as Error).message }, 400)
    }
  }

  if (url.pathname === '/api/secrets' && request.method === 'POST') {
    try {
      const body = JSON.parse(request.body ?? '{}') as { envFile?: unknown; name?: unknown; value?: unknown; remove?: unknown }
      if (typeof body.envFile !== 'string' || typeof body.name !== 'string') return json({ error: 'envFile and name are required' }, 400)
      if (body.remove !== true && (typeof body.value !== 'string' || body.value === '')) return json({ error: 'value is required' }, 400)
      writeSecret(resolveConfigPath(), body.envFile, body.name, body.remove === true ? undefined : (body.value as string))
      await appendAudit(deps.root, {
        actor: 'user',
        type: body.remove === true ? 'secret.removed' : 'secret.set',
        message: `${body.name} ${body.remove === true ? 'removed from' : 'written to'} ${body.envFile}`,
      })
      return json(readEditableConfig(resolveConfigPath()))
    } catch (err) {
      return json({ error: (err as Error).message }, 400)
    }
  }

  if (url.pathname === '/api/system-status' && request.method === 'GET') {
    return json(await readSystemStatus())
  }

  if (url.pathname === '/api/ollama-usage' && request.method === 'GET') {
    try {
      const user = loadUserConfig(resolveConfigPath())
      const profile = user.profiles[url.searchParams.get('profile') ?? '']
      if (!profile) return json({ error: 'unknown profile' }, 400)
      const account = url.searchParams.get('account') ?? undefined
      const range = url.searchParams.get('range') ?? '7d'
      if (range !== '24h' && range !== '7d' && range !== '30d') return json({ error: 'range must be 24h, 7d or 30d' }, 400)
      const { token, baseUrl } = accountToken(profile, account)
      if (!token) return json({ error: 'this account has no key yet' }, 400)
      if (!process.env.SOFTDEV_OLLAMA_URL && !(baseUrl ?? '').includes('ollama.com')) {
        return json({ error: 'usage is only available for Ollama Cloud accounts (base URL https://ollama.com)' }, 400)
      }
      // The balance is best effort: the usage numbers stay useful when it is unavailable.
      const [usage, balance] = await Promise.all([
        fetchOllamaUsage(token, range),
        fetchOllamaBalance(token).catch((err: Error) => ({ error: err.message })),
      ])
      return json({ usage, balance })
    } catch (err) {
      return json({ error: (err as Error).message }, 400)
    }
  }

  if (url.pathname === '/api/accounts') {
    try {
      const user = loadUserConfig(resolveConfigPath())
      if (request.method === 'POST') {
        const body = JSON.parse(request.body ?? '{}') as { profile?: unknown; account?: unknown }
        const profile = typeof body.profile === 'string' ? user.profiles[body.profile] : undefined
        if (!profile || typeof body.account !== 'string') return json({ error: 'profile and account are required' }, 400)
        setActiveAccount(profile, body.account)
        await appendAudit(deps.root, {
          actor: 'user',
          type: 'account.switched',
          message: `${body.profile} now uses account ${body.account}`,
        })
      } else if (request.method !== 'GET') {
        return json({ error: 'method not allowed' }, 405)
      }
      // Names only: credentials stay in the env file and are never sent to the page.
      return json({
        accounts: Object.fromEntries(
          Object.entries(user.profiles)
            .filter(([, profile]) => profile.accounts)
            .map(([name, profile]) => [name, { names: Object.keys(profile.accounts!), active: activeAccount(profile) }]),
        ),
      })
    } catch (err) {
      return json({ error: (err as Error).message }, 400)
    }
  }

  if (url.pathname === '/api/pricing') {
    if (request.method === 'GET') {
      try {
        return json({ book: await readPriceBook(deps.root) })
      } catch (err) {
        return json({ error: (err as Error).message }, 400)
      }
    }
    if (request.method === 'POST') {
      try {
        const body = JSON.parse(request.body ?? '{}') as Record<string, unknown>
        const book = await writePriceBook(deps.root, body)
        await appendAudit(deps.root, {
          actor: 'user',
          type: 'pricing.updated',
          message: `${Object.values(book.providers).reduce((sum, provider) => sum + Object.keys(provider.models).length, 0)} priced model(s)`,
        })
        return json({ ok: true, book })
      } catch (err) {
        return json({ error: (err as Error).message }, 400)
      }
    }
    return json({ error: 'method not allowed' }, 405)
  }

  if (url.pathname === '/api/notifications') {
    if (request.method === 'GET') {
      try {
        const limitText = url.searchParams.get('limit')
        const limit = limitText ? Number(limitText) : 100
        return json(await readNotifications(deps.root, Number.isInteger(limit) && limit > 0 ? Math.min(limit, 500) : 100))
      } catch (err) {
        return json({ error: (err as Error).message }, 400)
      }
    }
    return json({ error: 'method not allowed' }, 405)
  }

  if (url.pathname === '/api/notifications/read' && request.method === 'POST') {
    try {
      const body = JSON.parse(request.body ?? '{}') as { ids?: unknown; all?: unknown }
      const ids = Array.isArray(body.ids)
        ? [...new Set(body.ids.filter((id): id is string => typeof id === 'string' && id !== ''))]
        : undefined
      if (ids !== undefined && ids.length === 0) return json({ error: 'ids must not be empty' }, 400)
      await markNotificationsRead(deps.root, body.all === true ? undefined : ids)
      return json({ ok: true, ...(await readNotifications(deps.root, 100)) })
    } catch (err) {
      return json({ error: (err as Error).message }, 400)
    }
  }

  if (url.pathname === '/api/notifications/unread' && request.method === 'POST') {
    try {
      const body = JSON.parse(request.body ?? '{}') as { ids?: unknown; all?: unknown }
      const ids = Array.isArray(body.ids)
        ? [...new Set(body.ids.filter((id): id is string => typeof id === 'string' && id !== ''))]
        : undefined
      if (ids !== undefined && ids.length === 0) return json({ error: 'ids must not be empty' }, 400)
      await markNotificationsUnread(deps.root, body.all === true ? undefined : ids)
      return json({ ok: true, ...(await readNotifications(deps.root, 100)) })
    } catch (err) {
      return json({ error: (err as Error).message }, 400)
    }
  }

  if (url.pathname === '/api/notifications/delete' && request.method === 'POST') {
    try {
      const body = JSON.parse(request.body ?? '{}') as { ids?: unknown; read?: unknown }
      const ids = Array.isArray(body.ids)
        ? [...new Set(body.ids.filter((id): id is string => typeof id === 'string' && id !== ''))]
        : undefined
      const deleteRead = body.read === true
      if (!deleteRead && (!ids || ids.length === 0)) return json({ error: 'ids or read are required' }, 400)
      const deleted = await deleteNotifications(deps.root, {
        ...(ids ? { ids } : {}),
        ...(deleteRead ? { read: true } : {}),
      })
      await appendAudit(deps.root, {
        actor: 'user',
        type: 'notifications.deleted',
        message: `${deleted} notification(s)`,
      })
      return json({ ok: true, deleted, ...(await readNotifications(deps.root, 100)) })
    } catch (err) {
      return json({ error: (err as Error).message }, 400)
    }
  }

  if (url.pathname === '/api/notifications/settings') {
    if (request.method === 'GET') {
      try {
        return json({ settings: await readNotificationSettings(deps.root) })
      } catch (err) {
        return json({ error: (err as Error).message }, 400)
      }
    }
    if (request.method === 'POST') {
      try {
        const body = JSON.parse(request.body ?? '{}') as Record<string, unknown>
        const settings = await writeNotificationSettings(deps.root, body)
        await appendAudit(deps.root, {
          actor: 'user',
          type: 'notifications.settings',
          message: `${settings.enabled ? 'external on' : 'external off'}${settings.slackWebhook ? ' · Slack' : ''}`,
        })
        return json({ ok: true, settings })
      } catch (err) {
        return json({ error: (err as Error).message }, 400)
      }
    }
    return json({ error: 'method not allowed' }, 405)
  }

  if (url.pathname === '/api/notifications/test' && request.method === 'POST') {
    try {
      const settings = await readNotificationSettings(deps.root)
      const item = await appendNotification(deps.root, {
        kind: 'test',
        message: 'Test notification from SoftDevry.',
      })
      if (!settings.enabled || !settings.slackWebhook) {
        return json({
          ok: true,
          sent: false,
          message: 'Saved in the inbox. Add and enable a Slack webhook to send it out.',
          item,
        })
      }
      try {
        await sendSlackNotification(settings.slackWebhook, item)
        await appendAudit(deps.root, { actor: 'user', type: 'notification.sent', message: 'test' })
        return json({ ok: true, sent: true, message: 'Sent to Slack.', item })
      } catch (err) {
        await appendAudit(deps.root, { actor: 'user', type: 'notification.failed', message: (err as Error).message })
        return json({ ok: false, sent: false, error: (err as Error).message, item }, 502)
      }
    } catch (err) {
      return json({ error: (err as Error).message }, 400)
    }
  }

  if (url.pathname === '/api/open-url' && request.method === 'POST') {
    try {
      const body = JSON.parse(request.body ?? '{}') as { url?: unknown }
      const raw = typeof body.url === 'string' ? body.url.trim() : ''
      let target: URL
      try {
        target = new URL(raw)
      } catch {
        return json({ error: 'url must be a valid URL' }, 400)
      }
      if (target.protocol !== 'https:' && target.protocol !== 'http:') {
        return json({ error: 'url must use http or https' }, 400)
      }
      await (deps.openUrl ?? defaultOpenUrl)(target.toString())
      return json({ ok: true })
    } catch (err) {
      return json({ error: (err as Error).message }, 400)
    }
  }

  if (request.method === 'GET' && url.pathname === '/api/metrics') {
    const days = Math.max(1, Math.min(365, Math.round(Number(url.searchParams.get('days')) || 14)))
    const repo = url.searchParams.get('repo') ?? ''
    const key = `${days}|${repo}`
    const cached = metricsCache.get(key)
    if (cached && Date.now() - cached.at < METRICS_TTL_MS) return json(cached.value)
    try {
      const value = await readMetrics(deps.root, { days, ...(repo ? { repo } : {}) })
      const response = { ...value, charts: metricsCharts(value) }
      metricsCache.set(key, { at: Date.now(), value: response })
      return json(response)
    } catch (err) {
      return json({ error: (err as Error).message }, 500)
    }
  }

  if (request.method === 'GET' && url.pathname === '/api/transcript') {
    const issue = parseIssue(url.searchParams.get('issue'))
    const runId = url.searchParams.get('runId')
    if (!runId) return json({ error: 'runId is required' }, 400)
    const journal = new Journal(deps.root)
    if (issue) {
      try {
        return {
          status: 200,
          body: renderTranscript(await journal.readStream(issue, runId)),
          contentType: 'text/plain; charset=utf-8',
        }
      } catch {
        // An interactive run has no stream.jsonl; fall back to its Claude transcript.
        try {
          const run = await journal.readRun(issue, runId)
          const path = await transcriptPath(run.cwd, run.sessionId)
          if (!path) return json({ error: `no transcript for ${keyOf(issue)} ${runId}` }, 404)
          return {
            status: 200,
            body: renderTranscript(await readTranscriptTail(path)),
            contentType: 'text/plain; charset=utf-8',
          }
        } catch {
          return json({ error: `no transcript for ${keyOf(issue)} ${runId}` }, 404)
        }
      }
    }
    try {
      const run = await journal.readGenericRun(runId)
      const path = await transcriptPath(run.cwd, run.sessionId)
      if (!path) return json({ error: `no transcript for ${runId}` }, 404)
      return {
        status: 200,
        body: renderTranscript(await readTranscriptTail(path)),
        contentType: 'text/plain; charset=utf-8',
      }
    } catch {
      return json({ error: `no session ${runId}` }, 404)
    }
  }

  if (url.pathname === '/api/worker' && request.method === 'GET') {
    const name = url.searchParams.get('name') ?? ''
    try {
      const state = await readWorkerState(deps.root, name)
      if (!state) return json({ error: `unknown worker ${name}` }, 404)
      let config: Awaited<ReturnType<typeof loadWorkerConfig>> | null = null
      let configError: string | undefined
      try {
        config = await loadWorkerConfig(name)
      } catch (err) {
        configError = (err as Error).message
      }
      const allEvents = await readAudit(deps.root, { worker: name })
      // The worker's activity: what it and the app did for it, newest last (the page shows the latest 300).
      const events = allEvents.slice(-300)
      const [selection, plannerDecision] = await Promise.all([
        readSelection(deps.root, name),
        readPlannerDecision(deps.root, name),
      ])
      return json({
        worker: effectiveState(state),
        config,
        ...(configError ? { configError } : {}),
        events,
        counts: workerEventCounts(allEvents),
        ...(selection ? { selection } : {}),
        ...(plannerDecision ? { plannerDecision } : {}),
      })
    } catch (err) {
      return json({ error: (err as Error).message }, 400)
    }
  }

  if (request.method === 'GET' && url.pathname === '/api/worker-log') {
    const name = url.searchParams.get('name') ?? ''
    const file = url.searchParams.get('file') ?? ''
    const allowed = new Set(['worker.log', 'planner-last.jsonl', 'actions'])
    if (!allowed.has(file)) return json({ error: 'unsupported worker log file' }, 400)
    if (file === 'actions') {
      const events = await readAudit(deps.root, { worker: name, tail: 300 })
      return { status: 200, body: formatAudit(events), contentType: 'text/plain; charset=utf-8' }
    }
    try {
      const text = await readFile(join(workerDir(deps.root, name), file), 'utf8')
      if (file === 'planner-last.jsonl') {
        return { status: 200, body: renderTranscript(text), contentType: 'text/plain; charset=utf-8' }
      }
      const lines = text.split(/\r?\n/)
      return {
        status: 200,
        body: lines.slice(-Math.min(lines.length, 500)).join('\n'),
        contentType: 'text/plain; charset=utf-8',
      }
    } catch {
      return json({ error: `no ${file} for worker ${name}` }, 404)
    }
  }

  // Meetings (docs/MEETINGS.md): the console lists them, shows one live, lets "you" speak and attach, and opens,
  // closes, zips and deletes them. The owner wakes the AI participants from the files.
  // Who uses this app: a person's name, so meetings know which person participant is "you".
  if (url.pathname === '/api/people') {
    // The people above the project roles and the escalations channel (`people.ts`).
    try {
      if (request.method === 'POST') return json({ ok: true, people: await savePeople(deps.root, JSON.parse(request.body ?? '{}')) })
      return json({ ...(await readPeople(deps.root)), defaultGate: DEFAULT_GATE })
    } catch (err) {
      return json({ error: (err as Error).message }, 400)
    }
  }
  if (url.pathname === '/api/week' && request.method === 'GET') {
    // The founder's week: what waits for them, and each team's line and quality report (`quality.ts`).
    const factory = await readFactory(deps.root)
    const states = await workerStates(deps.root)
    const quality = await readQuality(deps.root)
    const waiting = await founderWaiting(deps.root)
    const teams = factory.projects.flatMap((project) =>
      project.teams
        .filter((team) => quality.teams[`${project.id}/${team.id}`])
        .map((team) => {
          const entry = quality.teams[`${project.id}/${team.id}`]
          const line = entry.line
          const stopped = Boolean(line.stoppedAt && !(line.resumedAt && line.resumedAt > line.stoppedAt))
          return { key: `${project.id}/${team.id}`, name: factory.projects.length > 1 ? `${project.name} · ${team.name}` : team.name, stopped, reason: line.reason, resumedAt: line.resumedAt, report: entry.report ? { ...entry.report, broken: entry.report.broken.map((broken) => ({ ...broken, id: brokenId(broken) })) } : undefined }
        }),
    )
    const user = (() => {
      try {
        return loadUserConfig(resolveConfigPath())
      } catch {
        return undefined
      }
    })()
    const decider = user?.deciderUrl
      ? summarizeDecisions(await readDecisions(deps.root)).map((summary) => ({ ...decisionReadiness(summary), mode: summary.kind === 'tier' ? user.tierDecider ?? 'shadow' : 'shadow' }))
      : []
    return json({
      waiting: waiting.map((entry) => ({ ...entry, who: 'kind' in entry && entry.kind === 'gate' ? 'Approval of a rule change' : states.find((state) => state.name === entry.worker)?.displayName ?? entry.worker, link: entry.ts ? slackLink(entry.channel, entry.ts) : `https://github.com/${(entry.issue ?? '').replace('#', '/issues/')}` })),
      teams,
      limits: LIMITS,
      decider,
    })
  }
  if (url.pathname === '/api/week/dismiss' && request.method === 'POST') {
    // A founder looked at a broken stage session: it no longer counts towards stopping the line.
    const body = JSON.parse(request.body ?? '{}') as { team?: unknown; id?: unknown }
    if (typeof body.team !== 'string' || !body.team.includes('/') || typeof body.id !== 'string' || !body.id) return json({ error: 'say which team and which session' }, 400)
    await dismissBroken(deps.root, body.team, body.id)
    await appendAudit(deps.root, { actor: 'user', type: 'line.dismissed', message: `${body.team}: ${body.id}` })
    return json({ ok: true })
  }
  if (url.pathname === '/api/line/resume' && request.method === 'POST') {
    const team = (JSON.parse(request.body ?? '{}') as { team?: unknown }).team
    if (typeof team !== 'string' || !team.includes('/')) return json({ error: 'say which team' }, 400)
    await resumeLine(deps.root, team, (await readMe(deps.root)) ?? 'the console')
    await appendAudit(deps.root, { actor: 'user', type: 'line.resumed', message: team })
    return json({ ok: true })
  }
  if (url.pathname === '/api/escalations' && request.method === 'GET') {
    // Questions workers asked in the escalations channel that nobody answered yet, newest first.
    const states = await workerStates(deps.root)
    const open = await founderWaiting(deps.root)
    return json({
      escalations: open.map((entry) => ({ ...entry, who: 'kind' in entry && entry.kind === 'gate' ? 'Approval of a rule change' : states.find((state) => state.name === entry.worker)?.displayName ?? entry.worker, link: entry.ts ? slackLink(entry.channel, entry.ts) : `https://github.com/${(entry.issue ?? '').replace('#', '/issues/')}` })),
    })
  }
  if (url.pathname === '/api/me') {
    if (request.method === 'POST') {
      const name = (JSON.parse(request.body ?? '{}') as { name?: unknown }).name
      if (typeof name !== 'string' || !name.trim()) return json({ error: 'name is required' }, 400)
      await writeMe(deps.root, name)
      return json({ ok: true, name: name.trim() })
    }
    return json({ name: (await readMe(deps.root)) ?? '' })
  }
  if (url.pathname === '/api/meetings' && request.method === 'GET') {
    const meetings = await listMeetings(deps.root)
    return json({
      meetings: await Promise.all(
        meetings.map(async (meeting) => ({
          id: meeting.id,
          title: meeting.title,
          project: meeting.project,
          state: meeting.state,
          createdAt: meeting.createdAt,
          chair: meeting.participants.find((entry) => entry.id === meeting.chair)?.name ?? meeting.chair,
          participants: meeting.participants.map((entry) => entry.name),
          scheduledAt: meeting.scheduledAt,
          ready: (meeting.ready ?? []).length,
          entries: (await readEntries(deps.root, meeting.id)).length,
        })),
      ),
      retentionDays: MEETING_RETENTION_DAYS,
    })
  }
  if (url.pathname === '/api/meetings' && request.method === 'POST') {
    try {
      const body = JSON.parse(request.body ?? '{}') as {
        title?: unknown
        project?: unknown
        chair?: unknown
        agenda?: unknown
        record?: unknown
        timeboxMinutes?: unknown
        scheduledAt?: unknown
        organizer?: unknown
        participants?: { kind?: unknown; worker?: unknown; name?: unknown; you?: unknown }[]
      }
      const states = await workerStates(deps.root)
      const participants: MeetingParticipant[] = []
      for (const raw of Array.isArray(body.participants) ? body.participants : []) {
        if (raw.kind === 'ai' && typeof raw.worker === 'string') {
          const state = states.find((entry) => entry.name === raw.worker)
          if (!state) return json({ error: `unknown worker ${raw.worker}` }, 400)
          const config = await loadWorkerConfig(raw.worker).catch(() => undefined)
          participants.push({ id: raw.worker, name: personaOf(raw.worker, config, state.displayName).name, kind: 'ai', worker: raw.worker })
        } else if (raw.kind === 'person' && typeof raw.name === 'string' && raw.name.trim()) {
          participants.push({ id: personId(raw.name), name: raw.name.trim(), kind: 'person', ...(raw.you === true ? { you: true } : {}) })
        }
      }
      const chairRaw = typeof body.chair === 'string' ? body.chair : ''
      const chair = participants.find((entry) => entry.id === chairRaw || entry.worker === chairRaw || entry.name === chairRaw)?.id ?? chairRaw
      const meeting = await createMeeting(deps.root, {
        title: typeof body.title === 'string' ? body.title : '',
        ...(typeof body.project === 'string' && body.project ? { project: body.project } : {}),
        chair,
        participants,
        agenda: typeof body.agenda === 'string' ? body.agenda : '',
        ...(typeof body.record === 'string' ? { record: body.record } : {}),
        ...(typeof body.timeboxMinutes === 'number' && body.timeboxMinutes > 0 ? { timeboxMinutes: body.timeboxMinutes } : {}),
        ...(typeof body.scheduledAt === 'string' && body.scheduledAt ? { scheduledAt: body.scheduledAt } : {}),
        // Who called it: you, or a participant a person holds that you relay (a Project Manager held by a person).
        organizer: (typeof body.organizer === 'string' && participants.find((entry) => entry.id === body.organizer || entry.worker === body.organizer)?.name) || ((await readMe(deps.root)) ?? 'the console'),
      })
      await appendAudit(deps.root, { actor: 'user', type: 'meeting.created', message: meeting.id })
      return json({ ok: true, meeting })
    } catch (err) {
      return json({ error: (err as Error).message }, 400)
    }
  }
  const meetingAction = /^\/api\/meetings\/([a-z0-9-]+)(?:\/(open|close|say|attach|zip|artifact|delete|ready|relay))?$/.exec(url.pathname)
  if (meetingAction) {
    const id = meetingAction[1]
    const action = meetingAction[2] ?? ''
    try {
      const meeting = await readMeeting(deps.root, id)
      const you = meeting.participants.find((entry) => entry.you)
      if (request.method === 'GET' && action === '') {
        const since = Number(url.searchParams.get('since')) || 0
        let artifacts: string[] = []
        try {
          artifacts = (await readdir(artifactsOf(deps.root, id))).sort()
        } catch {
          artifacts = []
        }
        return json({ meeting, entries: await readEntries(deps.root, id, since), artifacts })
      }
      if (request.method === 'GET' && action === 'relay') {
        // What a participant a person holds needs to answer (an Advisor asked in a chat app): who they are, the
        // meeting, what was said and the files. Pasted into their chat; their answer comes back with `say` + `as`.
        const participant = meeting.participants.find((entry) => entry.id === url.searchParams.get('participant'))
        if (!participant) return json({ error: 'unknown participant' }, 400)
        return json({ text: await relayText(deps.root, meeting, participant) })
      }
      if (request.method === 'GET' && action === 'zip') {
        return { status: 200, body: await zipMeeting(deps.root, id), contentType: 'application/zip' }
      }
      if (request.method === 'GET' && action === 'artifact') {
        const name = url.searchParams.get('name') ?? ''
        if (!/^[A-Za-z0-9._-]+$/.test(name) || name.startsWith('.')) return json({ error: 'bad artifact name' }, 400)
        return { status: 200, body: await readFile(join(artifactsOf(deps.root, id), name)), contentType: 'application/octet-stream' }
      }
      if (request.method !== 'POST') return json({ error: 'method not allowed' }, 405)
      const body = JSON.parse(request.body || '{}') as { text?: unknown; to?: unknown; name?: unknown; data?: unknown; participant?: unknown; as?: unknown }
      if (action === 'open') {
        await openRoom(deps.root, id)
        await appendAudit(deps.root, { actor: 'user', type: 'meeting.opened', message: id })
        return json({ ok: true, message: `"${meeting.title}" is open` })
      }
      if (action === 'close') {
        // Closed by you, or by a participant a person holds that you relay (the chair, when a person holds it).
        const by = typeof body.as === 'string' && body.as ? meeting.participants.find((entry) => entry.id === body.as) : undefined
        if (by && by.id !== you?.id) {
          const held = by.kind === 'person' || (by.worker !== undefined && (await workerStates(deps.root)).find((entry) => entry.name === by.worker)?.driver === 'person')
          if (!held) return json({ error: `${by.name} is AI-driven and closes the meeting itself` }, 400)
        }
        await closeRoom(deps.root, id, by?.name ?? you?.name ?? 'the console')
        await appendAudit(deps.root, { actor: 'user', type: 'meeting.closed', message: id })
        return json({ ok: true, message: `"${meeting.title}" is closed` })
      }
      if (action === 'delete') {
        if (meeting.state === 'running') return json({ error: 'close the meeting before deleting it' }, 400)
        await deleteMeeting(deps.root, id)
        await appendAudit(deps.root, { actor: 'user', type: 'meeting.deleted', message: id })
        return json({ ok: true, message: `"${meeting.title}" is deleted` })
      }
      if (action === 'ready') {
        // Who a person holds is ready when that person says so: you, or a participant you mark.
        const wanted = typeof body.participant === 'string' && body.participant ? body.participant : you?.id
        if (!wanted) return json({ error: 'say who is ready' }, 400)
        await markReady(deps.root, id, wanted)
        const who = meeting.participants.find((entry) => entry.id === wanted)?.name ?? wanted
        return json({ ok: true, message: `${who} is ready` })
      }
      if (!you) return json({ error: 'you are not a participant of this meeting' }, 400)
      if (meeting.state !== 'running') return json({ error: `the meeting is ${meeting.state}` }, 400)
      const to = Array.isArray(body.to) ? body.to.filter((entry): entry is string => typeof entry === 'string') : []
      if (action === 'say') {
        const text = typeof body.text === 'string' ? body.text.trim() : ''
        if (!text) return json({ error: 'say something' }, 400)
        // You speak as yourself, or relay a participant a person holds (an Advisor you asked in a chat app).
        const as = typeof body.as === 'string' && body.as && body.as !== you.id ? meeting.participants.find((entry) => entry.id === body.as) : undefined
        if (typeof body.as === 'string' && body.as && body.as !== you.id) {
          if (!as) return json({ error: 'unknown participant' }, 400)
          const held = as.kind === 'person' || (as.worker !== undefined && (await workerStates(deps.root)).find((entry) => entry.name === as.worker)?.driver === 'person')
          if (!held) return json({ error: `${as.name} speaks for themselves (AI-driven); only a participant a person holds can be relayed` }, 400)
        }
        const entry = await appendEntry(deps.root, id, { from: as?.id ?? you.id, ...(to.length ? { to } : {}), text })
        return json({ ok: true, entry })
      }
      if (action === 'attach') {
        if (typeof body.name !== 'string' || typeof body.data !== 'string') return json({ error: 'name and data are required' }, 400)
        const name = await writeArtifact(deps.root, id, body.name, Buffer.from(body.data, 'base64'))
        const entry = await appendEntry(deps.root, id, { from: you.id, ...(to.length ? { to } : {}), text: typeof body.text === 'string' && body.text.trim() ? body.text.trim() : `attached ${name}`, attachment: name })
        return json({ ok: true, entry })
      }
      return json({ error: 'unknown meeting action' }, 404)
    } catch (err) {
      return json({ error: (err as Error).message }, 400)
    }
  }

  if (request.method === 'GET' && url.pathname === '/api/factory') {
    try {
      return json({ factory: await readFactory(deps.root) })
    } catch (err) {
      return json({ error: (err as Error).message }, 400)
    }
  }

  if (url.pathname === '/api/factory/project' && request.method === 'POST') {
    try {
      const body = JSON.parse(request.body ?? '{}') as { delete?: unknown; project?: unknown }
      if (typeof body.delete === 'string' && body.delete) {
        const id = body.delete
        const inUse = (await workerStates(deps.root)).filter(
          (worker) => (worker.projectId ?? worker.project).toLowerCase() === id.toLowerCase(),
        )
        if (inUse.length > 0) {
          return json({ error: `project ${id} still has workers: ${inUse.map((worker) => worker.name).join(', ')}` }, 400)
        }
        const gone = findProject(await readFactory(deps.root), id)
        const channels = gone ? [gone.slackChannel ?? '', ...gone.teams.map((team) => team.settings?.slackChannel ?? '')] : []
        const message = await deleteProject(deps.root, id)
        const warning = await retireChannels(deps, channels)
        return json({ ok: true, message, ...(warning ? { warning } : {}) })
      }
      const projectsBefore = (await readFactory(deps.root)).projects
      const known = new Set(projectsBefore.map((candidate) => candidate.id))
      let project = await saveProject(deps.root, body.project)
      const before = projectsBefore.find((candidate) => candidate.id === project.id)
      if (before && before.name !== project.name) {
        const moved = await renameProjectInWorkers(project.id, before.name, project.name, deps.root)
        await appendAudit(deps.root, { actor: 'user', type: 'project.renamed', message: `${before.name} → ${project.name}${moved.length ? ` (${moved.length} worker(s) updated)` : ''}` })
      }
      let warning: string | undefined
      if (!known.has(project.id) && !project.slackChannel) {
        const made = await provisionChannel(deps, slackChannelName(project.name, 'project'))
        warning = made.warning
        if (made.id) project = await saveProject(deps.root, { id: project.id, name: project.name, owner: project.owner, slackChannel: made.id })
      }
      return json({ ok: true, project, ...(warning ? { warning } : {}) })
    } catch (err) {
      return json({ error: (err as Error).message }, 400)
    }
  }

  if (url.pathname === '/api/factory/team' && request.method === 'POST') {
    try {
      const body = JSON.parse(request.body ?? '{}') as {
        projectId?: unknown
        team?: unknown
        delete?: unknown
      }
      const projectId = typeof body.projectId === 'string' ? body.projectId : ''
      if (!projectId) return json({ error: 'projectId is required' }, 400)
      if (typeof body.delete === 'string' && body.delete) {
        const members = (await workerStates(deps.root)).filter(
          (worker) =>
            (worker.projectId ?? worker.project).toLowerCase() === projectId.toLowerCase() &&
            (worker.teamId ?? defaultTeamId(worker.role)) === body.delete,
        )
        // Deleting a team also deletes its workers; the confirmation is in the UI.
        for (const worker of members) await deleteWorker(worker.name, deps.root)
        const channel = findProject(await readFactory(deps.root), projectId)?.teams.find((team) => team.id === body.delete)?.settings?.slackChannel
        const message = `${await deleteTeam(deps.root, projectId, body.delete)}${members.length ? `; deleted ${members.length} worker(s)` : ''}`
        const warning = await retireChannels(deps, channel ? [channel] : [])
        return json({ ok: true, message, ...(warning ? { warning } : {}) })
      }
      const before = findProject(await readFactory(deps.root), projectId)
      const known = new Set((before?.teams ?? []).map((team) => team.id))
      const team = await saveTeam(deps.root, projectId, body.team)
      if (!known.has(team.id)) {
        // A team always has a Team Manager: if it cannot be created, the team is not kept.
        try {
          const project = findProject(await readFactory(deps.root), projectId)
          if (project) await ensureTeamManager(project, team.id)
        } catch (err) {
          await deleteTeam(deps.root, projectId, team.id)
          throw err
        }
      }
      let warning: string | undefined
      if (!known.has(team.id)) {
        const project = findProject(await readFactory(deps.root), projectId)
        const made = await provisionChannel(deps, slackChannelName(project?.name ?? projectId, team.id, 'team'))
        warning = made.warning
        if (made.id) {
          const current = project?.teams.find((candidate) => candidate.id === team.id)?.settings ?? {}
          await saveTeamSettings(deps.root, projectId, team.id, { ...current, slackChannel: made.id })
        }
      }
      return json({ ok: true, team, ...(warning ? { warning } : {}) })
    } catch (err) {
      return json({ error: (err as Error).message }, 400)
    }
  }

  if (url.pathname === '/api/factory/pm' && request.method === 'POST') {
    try {
      const body = JSON.parse(request.body ?? '{}') as {
        project?: unknown
        name?: unknown
        prompt?: unknown
        profile?: unknown
        model?: unknown
        effort?: unknown
        auto?: unknown
        team?: unknown
        worker?: unknown
      }
      const reference = typeof body.project === 'string' ? body.project : ''
      if (!reference) return json({ error: 'project is required' }, 400)
      const project = findProject(await readFactory(deps.root), reference)
      if (!project) return json({ error: `unknown project ${reference}` }, 400)
      const settings = await readPmSettings(deps.root, project.id)
      const user = loadUserConfig(resolveConfigPath())
      // A Team Manager session: the manager's provider, model and effort, always full auto, limited to the team.
      const teamId = typeof body.team === 'string' ? body.team : ''
      const team = teamId ? project.teams.find((candidate) => candidate.id === teamId) : undefined
      if (teamId && !team) throw new Error(`unknown team ${teamId} in ${project.id}`)
      const members = team
        ? (await listWorkerConfigs()).filter(
            (member) =>
              (member.config.projectId ?? member.config.project).toLowerCase() === project.id.toLowerCase() &&
              (member.config.teamId ?? defaultTeamId(member.config.role)) === team.id,
          )
        : []
      // A session for a worker you start by hand (the Project Manager's, a Team Manager's): its identity and tools.
      const wanted = typeof body.worker === 'string' && body.worker ? body.worker : members.find((member) => member.config.role === 'manager')?.name
      const holder = wanted ? (await listWorkerConfigs()).find((member) => member.name === wanted) : undefined
      if (typeof body.worker === 'string' && body.worker && !holder) throw new Error(`unknown worker ${body.worker}`)
      const managerConfig = holder?.config
      if (team && !managerConfig) throw new Error(`team ${team.id} has no Team Manager`)
      // An AI-driven role works on its own: its sessions start from Slack, labels and meetings. Only a person who holds a
      // role starts that role's sessions by hand.
      // A Project Manager may be given a session by hand (sprint planning); a Team Manager must be held by a person.
      if (holder && holder.config.driver !== 'person' && holder.config.role !== 'pm') {
        const shown = personaOf(holder.name, holder.config).name
        throw new Error(`${shown} is AI-driven: its sessions start by themselves (write to it in Slack). Set it to Person to hold the role yourself.`)
      }
      if (managerConfig && managerConfig.role === 'manager') {
        body.profile = managerConfig.profile
        body.model = managerConfig.model
        if (managerConfig.effort) body.effort = managerConfig.effort
        body.auto = false
      }
      const profile = typeof body.profile === 'string' && body.profile
        ? body.profile
        : settings.profile ?? user.defaultProfile ?? Object.keys(user.profiles)[0]
      if (!profile || !user.profiles[profile]) throw new Error('no configured profile for the PM session')
      const profileConfig = user.profiles[profile]
      // The saved model and effort belong to the saved provider. Under another provider they would be
      // another provider's model name (an Ollama model sent to Claude), so that provider's own apply.
      const defaultsProfile = settings.profile ?? user.defaultProfile ?? Object.keys(user.profiles)[0]
      const defaults = profile === defaultsProfile ? settings : { model: undefined, effort: undefined }
      const model = typeof body.model === 'string' && body.model
        ? body.model
        : defaults.model ?? profileConfig.model ?? profileConfig.models?.[0]
      const effort = typeof body.effort === 'string' && body.effort ? body.effort : defaults.effort ?? profileConfig.effort
      if (effort !== undefined && !(EFFORTS as readonly string[]).includes(effort)) {
        throw new Error(`effort must be one of ${EFFORTS.join(', ')}`)
      }
      const auto = typeof body.auto === 'boolean' ? body.auto : settings.auto
      let cwd = process.cwd()
      try {
        const configured = await configuredRepos(deps)
        cwd = projectRootPath(project, configured.repos, process.cwd())
      } catch {
        // The PM can still run where the console runs; it does not depend on a project file.
      }
      const name = typeof body.name === 'string' && body.name.trim()
        ? body.name.trim()
        : team
          ? `Team Manager · ${team.name} · ${new Date().toISOString().slice(11, 16)}`
          : `PM · ${project.name} · ${new Date().toISOString().slice(11, 16)}`
      const typed = typeof body.prompt === 'string' && body.prompt.trim() ? body.prompt.trim() : undefined
      const holderState = holder ? (await workerStates(deps.root)).find((state) => state.name === holder.name) : undefined
      const holderTeam = holder ? project.teams.find((entry) => entry.id === (holder.config.teamId ?? defaultTeamId(holder.config.role))) : undefined
      const intro = holder
        ? roleBrief({ name: personaOf(holder.name, holder.config, holderState?.displayName).name, role: holder.config.role, team: holderTeam?.name, project: project.name, attended: true, template: holder.config.brief })
        : undefined
      const prompt = [intro, typed].filter(Boolean).join('\n\n') || undefined
      const result = await submitRequest(deps.root, {
        action: 'generic',
        generic: {
          name,
          cwd,
          profile,
          ...(model ? { model } : {}),
          ...(effort ? { effort } : {}),
          project: project.id,
          ...(team ? { team: team.id } : {}),
          ...(holder || (team?.settings?.manager && (team.settings.manager.mcp !== undefined || team.settings.manager.disablePlugins !== undefined))
            ? {
                launch: {
                  ...(team?.settings?.manager?.mcp !== undefined ? { mcp: team.settings.manager.mcp } : {}),
                  ...(team?.settings?.manager?.disablePlugins !== undefined ? { disablePlugins: team.settings.manager.disablePlugins } : {}),
                  ...(holder ? { worker: holder.name } : {}),
                },
              }
            : {}),
          ...(prompt ? { prompt } : {}),
          ...(auto ? { permissionMode: 'bypassPermissions' } : holder ? { permissionMode: 'auto' } : {}),
        },
      })
      return json(result, result.ok ? 200 : 400)
    } catch (err) {
      return json({ error: (err as Error).message }, 400)
    }
  }

  if (url.pathname === '/api/harnesses' && request.method === 'GET') {
    // Can each harness run the workers' sessions (found, signed in, its MCP servers)? For Settings → Connections.
    try {
      const user = loadUserConfig(resolveConfigPath())
      const agy = Object.values(user.profiles).find((profile) => profile.harness === 'agy')
      const out = [await claudeStatus(deps.claudePath ?? user.claudePath ?? 'claude'), ...(agy ? [await agyStatus(agy.command ?? 'agy')] : [])]
      return json({ harnesses: out, slack: { bot: Boolean(readSlackBotToken()), appChannel: (await readNotificationSettings(deps.root)).appChannel ?? null } })
    } catch (err) {
      return json({ error: (err as Error).message }, 400)
    }
  }

  if (url.pathname === '/api/try' && request.method === 'POST') {
    // A try-out session for a provider and model (Settings → Try): an empty folder of the app's, no project, no worker,
    // so a person can ask it anything (can you read my Notion, my Figma?) before work runs on it.
    try {
      const body = JSON.parse(request.body ?? '{}') as { profile?: unknown; model?: unknown; effort?: unknown }
      const user = loadUserConfig(resolveConfigPath())
      const profile = typeof body.profile === 'string' ? body.profile : ''
      const profileConfig = user.profiles[profile]
      if (!profileConfig) return json({ error: `unknown provider ${profile}` }, 400)
      const model = typeof body.model === 'string' && body.model ? body.model : profileConfig.model
      const effort = typeof body.effort === 'string' && body.effort ? body.effort : profileConfig.effort
      const cwd = join(deps.root, 'try', profile.replace(/[^A-Za-z0-9_.-]/g, '_'))
      mkdirSync(cwd, { recursive: true })
      // One try-out per provider folder: an older one still open would fight this one for the same folder.
      for (const earlier of (await new Journal(deps.root).listGenericRuns()).runs) {
        if (earlier.launch?.trial && earlier.cwd === cwd) await endTrialRun(deps, earlier)
      }
      if (profileConfig.harness !== 'agy') trustFolder(cwd, process.env)
      const name = `Try · ${profile}${model ? ` · ${model}` : ''}${effort ? ` · ${effort}` : ''}`
      const result = await submitRequest(deps.root, {
        action: 'generic',
        generic: { name, cwd, profile, ...(model ? { model } : {}), ...(effort ? { effort } : {}), launch: { trial: true }, permissionMode: 'default' },
      })
      if (!result.ok) return json(result, 400)
      const run = (await new Journal(deps.root).listGenericRuns()).runs.filter((entry) => entry.name === name).sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0]
      return json({ ...result, ...(run ? { runId: run.runId, name } : {}) })
    } catch (err) {
      return json({ error: (err as Error).message }, 400)
    }
  }

  if (url.pathname === '/api/try/end' && request.method === 'POST') {
    // The try-out window was closed: its person is done with it, so the session ends and the run is marked done.
    try {
      const runId = (JSON.parse(request.body ?? '{}') as { runId?: unknown }).runId
      if (typeof runId !== 'string' || !runId) return json({ error: 'runId is required' }, 400)
      const run = await new Journal(deps.root).readGenericRun(runId)
      if (!run.launch?.trial) return json({ error: 'that session is not a try-out' }, 400)
      await endTrialRun(deps, run)
      return json({ ok: true, message: 'The try-out ended.' })
    } catch (err) {
      return json({ error: (err as Error).message }, 400)
    }
  }

  if (url.pathname === '/api/advisor-context') {
    // The shared and personal instructions/files an advisor gets, like a Claude Code project's folder.
    const projectIdOf = async (name: unknown): Promise<{ name: string; projectId: string }> => {
      const worker = typeof name === 'string' ? name : ''
      if (!worker) throw new Error('name is required')
      const config = await loadWorkerConfig(worker)
      if (config.role !== 'advisor') throw new Error(`${worker} is not an advisor`)
      return { name: worker, projectId: config.projectId ?? config.project }
    }
    const projectOf = async (raw: unknown): Promise<string> => {
      const id = typeof raw === 'string' ? raw : ''
      if (!id) throw new Error('projectId is required')
      if (!findProject(await readFactory(deps.root), id)) throw new Error(`unknown project ${id}`)
      return id
    }
    try {
      if (request.method === 'GET') {
        const scope = url.searchParams.get('scope') === 'shared' ? 'shared' : 'advisor'
        if (scope === 'shared') {
          const projectId = await projectOf(url.searchParams.get('projectId'))
          return json({ instructions: await readSharedInstructions(deps.root, projectId), files: await listAdvisorFiles(deps.root, projectId) })
        }
        const { name, projectId } = await projectIdOf(url.searchParams.get('name'))
        return json({ files: await listAdvisorFiles(deps.root, projectId, name) })
      }
      const body = JSON.parse(request.body ?? '{}') as {
        projectId?: unknown
        scope?: unknown
        name?: unknown
        instructions?: unknown
        file?: { name?: unknown; data?: unknown }
      }
      const shared = body.scope === 'shared'
      const advisor = shared ? undefined : await projectIdOf(body.name)
      const projectId = shared ? await projectOf(body.projectId) : (advisor as { projectId: string }).projectId
      if (request.method === 'POST') {
        if (shared && typeof body.instructions === 'string') {
          await writeSharedInstructions(deps.root, projectId, body.instructions)
          return json({ ok: true, instructions: body.instructions, files: await listAdvisorFiles(deps.root, projectId) })
        }
        const fileName = typeof body.file?.name === 'string' ? body.file.name : ''
        const encoded = typeof body.file?.data === 'string' ? body.file.data : ''
        if (!fileName || !encoded) return json({ error: 'file name and data are required' }, 400)
        const name = shared ? undefined : (advisor as { name: string }).name
        return json({ ok: true, files: await saveAdvisorFile(deps.root, projectId, name, fileName, Buffer.from(encoded, 'base64')) })
      }
      if (request.method === 'DELETE') {
        const fileName = typeof body.file?.name === 'string' ? body.file.name : ''
        if (!fileName) return json({ error: 'file name is required' }, 400)
        const name = shared ? undefined : (advisor as { name: string }).name
        return json({ ok: true, files: await deleteAdvisorFile(deps.root, projectId, name, fileName) })
      }
      return json({ error: 'method not allowed' }, 405)
    } catch (err) {
      return json({ error: (err as Error).message }, 400)
    }
  }

  if (url.pathname === '/api/pm/rename' && request.method === 'POST') {
    try {
      const body = JSON.parse(request.body ?? '{}') as { runIds?: unknown; name?: unknown }
      const name = typeof body.name === 'string' ? body.name.trim() : ''
      if (!name) return json({ error: 'name is required' }, 400)
      if (name.length > 120 || /[\r\n]/.test(name)) return json({ error: 'name must be one line of 120 characters or fewer' }, 400)
      const runIds = Array.isArray(body.runIds)
        ? [...new Set(body.runIds.filter((runId): runId is string => typeof runId === 'string' && runId !== ''))]
        : []
      if (runIds.length === 0) return json({ error: 'runIds are required' }, 400)
      const journal = new Journal(deps.root)
      for (const runId of runIds) await journal.readGenericRun(runId)
      for (const runId of runIds) await journal.updateGenericRun(runId, { name })
      await appendAudit(deps.root, { actor: 'user', type: 'pm.renamed', message: name })
      return json({ ok: true, message: `renamed ${runIds.length} session(s)` })
    } catch (err) {
      return json({ error: (err as Error).message }, 400)
    }
  }

  if (url.pathname === '/api/pm/delete' && request.method === 'POST') {
    try {
      const runId = (JSON.parse(request.body ?? '{}') as { runId?: unknown }).runId
      if (typeof runId !== 'string' || !runId) return json({ error: 'runId is required' }, 400)
      const journal = new Journal(deps.root)
      const run = await journal.readGenericRun(runId)
      if (run.endedAt === undefined) {
        try {
          await tmuxExec(deps, run.sessionId, ['kill-server'])
        } catch {
          // The tmux server may already be gone; removing the journal is still valid.
        }
      }
      await journal.removeGenericRun(runId)
      await appendAudit(deps.root, { actor: 'user', type: 'pm.deleted', message: run.name })
      return json({ ok: true, message: `deleted ${run.name}` })
    } catch (err) {
      return json({ error: (err as Error).message }, 400)
    }
  }

  if (url.pathname === '/api/pm/resume' && request.method === 'POST') {
    try {
      const runId = (JSON.parse(request.body ?? '{}') as { runId?: unknown }).runId
      if (typeof runId !== 'string' || !runId) return json({ error: 'runId is required' }, 400)
      const result = await submitRequest(deps.root, { action: 'resume-generic', genericResume: { runId } })
      return json(result, result.ok ? 200 : 400)
    } catch (err) {
      return json({ error: (err as Error).message }, 400)
    }
  }

  if (url.pathname === '/api/session/recover' && request.method === 'POST') {
    try {
      const body = JSON.parse(request.body ?? '{}') as { runId?: unknown; issue?: unknown }
      const ref = typeof body.issue === 'string' ? parseIssue(body.issue) : undefined
      if (typeof body.runId !== 'string' && !ref) return json({ error: 'runId or issue is required' }, 400)
      const result = await submitRequest(deps.root, {
        action: 'recover-session',
        ...(ref ? { ref } : {}),
        ...(typeof body.runId === 'string' ? { genericResume: { runId: body.runId } } : {}),
      })
      return json(result, result.ok ? 200 : 400)
    } catch (err) {
      return json({ error: (err as Error).message }, 400)
    }
  }

  if (url.pathname === '/api/pm/complete' && request.method === 'POST') {
    try {
      const body = JSON.parse(request.body ?? '{}') as { runIds?: unknown }
      const runIds = Array.isArray(body.runIds)
        ? [...new Set(body.runIds.filter((id): id is string => typeof id === 'string' && id !== ''))]
        : []
      if (runIds.length === 0) return json({ error: 'runIds are required' }, 400)
      const journal = new Journal(deps.root)
      for (const runId of runIds) {
        const run = await journal.readGenericRun(runId)
        if (run.endedAt === undefined) {
          try {
            await tmuxExec(deps, run.sessionId, ['kill-server'])
          } catch {
            // The tmux server may already be gone; the journal is still updated.
          }
        }
        await journal.updateGenericRun(runId, {
          endedAt: run.endedAt ?? new Date().toISOString(),
          outcome: 'completed',
          stoppedByUser: true,
        })
      }
      await appendAudit(deps.root, {
        actor: 'user',
        type: 'pm.completed',
        message: `${runIds.length} session(s)`,
      })
      return json({ ok: true, message: `marked ${runIds.length} session(s) completed` })
    } catch (err) {
      return json({ error: (err as Error).message }, 400)
    }
  }

  if (url.pathname === '/api/factory/pm-settings') {
    if (request.method === 'GET') {
      try {
        return json({
          settings: await readPmSettings(deps.root, url.searchParams.get('projectId') || undefined),
          defaults: {
            humanReview: { prompt: defaultPmTriggerPrompt('humanReview', false), autoPrompt: defaultPmTriggerPrompt('humanReview', true) },
            needsHuman: { prompt: defaultPmTriggerPrompt('needsHuman', false), autoPrompt: defaultPmTriggerPrompt('needsHuman', true) },
          },
        })
      } catch (err) {
        return json({ error: (err as Error).message }, 400)
      }
    }
    if (request.method === 'POST') {
      try {
        const body = JSON.parse(request.body ?? '{}') as {
          auto?: unknown
          autoStart?: unknown
          profile?: unknown
          model?: unknown
          effort?: unknown
          triggers?: unknown
          mcp?: unknown
          disablePlugins?: unknown
          projectId?: unknown
        }
        const names = (value: unknown): string[] | null | undefined =>
          value === null ? null : Array.isArray(value) && value.every((entry) => typeof entry === 'string') ? [...new Set((value as string[]).map((entry) => entry.trim()).filter(Boolean))] : undefined
        const forProject = typeof body.projectId === 'string' && body.projectId ? body.projectId : ''
        if (forProject) {
          // A project's provider, model, effort and loads are its own; the session mode stays factory-wide.
          const own = await writeProjectPm(deps.root, forProject, {
            ...(typeof body.profile === 'string' ? { profile: body.profile } : {}),
            ...(typeof body.model === 'string' ? { model: body.model } : {}),
            ...(typeof body.effort === 'string' ? { effort: body.effort } : {}),
            ...(names(body.mcp) !== undefined ? { mcp: names(body.mcp) } : {}),
            ...(names(body.disablePlugins) !== undefined ? { disablePlugins: names(body.disablePlugins) } : {}),
          })
          if (typeof body.auto === 'boolean') await writePmSettings(deps.root, { auto: body.auto })
          return json({ ok: true, settings: { ...own, auto: (await readPmSettings(deps.root)).auto } })
        }
        const settings = await writePmSettings(deps.root, {
          ...(typeof body.auto === 'boolean' ? { auto: body.auto } : {}),
          ...(typeof body.autoStart === 'boolean' ? { autoStart: body.autoStart } : {}),
          ...(typeof body.profile === 'string' ? { profile: body.profile } : {}),
          ...(typeof body.model === 'string' ? { model: body.model } : {}),
          ...(typeof body.effort === 'string' ? { effort: body.effort } : {}),
          ...(body.triggers && typeof body.triggers === 'object' ? { triggers: body.triggers as PmSettings['triggers'] } : {}),
          ...(names(body.mcp) !== undefined ? { mcp: names(body.mcp) } : {}),
          ...(names(body.disablePlugins) !== undefined ? { disablePlugins: names(body.disablePlugins) } : {}),
        })
        return json({ ok: true, settings })
      } catch (err) {
        return json({ error: (err as Error).message }, 400)
      }
    }
    return json({ error: 'method not allowed' }, 405)
  }

  if (url.pathname === '/api/launch-options' && request.method === 'GET') return json(launchOptions())

  if (url.pathname === '/api/repos' && request.method === 'GET') {
    try {
      return json(await configuredRepos(deps))
    } catch (err) {
      return json({ error: (err as Error).message }, 400)
    }
  }

  if (url.pathname === '/api/github') {
    try {
      const github = new GhGitHub(deps.ghPath ?? 'gh', process.env)
      const login = await github.viewer()
      const orgs = await github.organizations()
      return json({ authenticated: true, login, owners: [...new Set([login, ...orgs])] })
    } catch (err) {
      return json({
        authenticated: false,
        error: (err as Error).message,
        hint: 'Authenticate GitHub with `gh auth login` on the machine running softdev.',
      })
    }
  }

  if (url.pathname === '/api/github/repos') {
    const owner = url.searchParams.get('owner') ?? ''
    if (!/^[A-Za-z0-9_.-]+$/.test(owner)) return json({ error: 'a valid GitHub owner is required' }, 400)
    try {
      const github = new GhGitHub(deps.ghPath ?? 'gh', process.env)
      return json({ owner, repos: await github.repositories(owner) })
    } catch (err) {
      return json({
        error: (err as Error).message,
        hint: 'Authenticate GitHub with `gh auth login` on the machine running softdev.',
      }, 400)
    }
  }

  if (url.pathname === '/api/mcp' && request.method === 'GET') {
    const refresh = url.searchParams.get('refresh') === '1'
    try {
      const health = deps.mcpHealth
        ? await deps.mcpHealth(refresh)
        : await mcpChecker(deps).get({ refresh })
      return json({ health })
    } catch (err) {
      return json({ error: (err as Error).message }, 400)
    }
  }

  if (url.pathname === '/api/mcp/reconnect' && request.method === 'POST') {
    let body: { runIds?: unknown; all?: unknown; force?: unknown }
    try {
      body = JSON.parse(request.body ?? '{}') as typeof body
    } catch {
      return json({ error: 'invalid JSON body' }, 400)
    }
    const journal = new Journal(deps.root)
    let runIds: string[]
    if (Array.isArray(body.runIds)) {
      runIds = [...new Set(body.runIds.filter((id): id is string => typeof id === 'string' && id !== ''))]
    } else if (body.all === true) {
      runIds = (await journal.listGenericRuns()).runs
        .filter((run) => run.endedAt === undefined)
        .map((run) => run.runId)
    } else {
      return json({ error: 'runIds or all is required' }, 400)
    }
    if (runIds.length === 0) return json({ error: 'no live sessions to reconnect' }, 400)
    const results: { runId: string; ok: boolean; message: string }[] = []
    for (const runId of runIds) {
      try {
        const result = await submitRequest(deps.root, {
          action: 'reconnect-generic',
          genericResume: { runId },
          force: body.force === true,
        })
        results.push({ runId, ok: result.ok, message: result.message })
      } catch (err) {
        results.push({ runId, ok: false, message: (err as Error).message })
      }
    }
    const ok = results.some((result) => result.ok)
    await appendAudit(deps.root, {
      actor: 'user',
      type: 'mcp.reconnect-requested',
      message: `${results.filter((result) => result.ok).length}/${results.length} session(s)`,
    }).catch(() => {})
    return json({ ok, results }, ok ? 200 : 400)
  }

  if (url.pathname === '/api/worker-defaults' && request.method === 'GET') {
    let profiles: Record<string, ProfileChoices> = {}
    try {
      const user = loadUserConfig(resolveConfigPath())
      profiles = Object.fromEntries(Object.entries(user.profiles).map(([key, profile]) => [key, profileChoices(profile)]))
    } catch {
      // The form can still be filled by hand when the user config is unreadable.
    }
    const first = Object.keys(profiles)[0] ?? ''
    const profile = profiles[first]
    return json({
      config: {
        version: 1,
        role: 'issues',
        project: '',
        repos: [],
        profile: first,
        model: profile?.model ?? profile?.models?.[0] ?? '',
        pollSeconds: 30,
        maxActive: 1,
        maxWorking: 1,
      },
      profiles,
      efforts: EFFORTS,
    })
  }

  if (url.pathname === '/api/subscriptions' && request.method === 'GET') {
    // Every subscription's limits (read where the provider shows them, `limits.ts`), its spend, and the budget that
    // applies to pay-as-you-go providers only.
    try {
      const user = loadUserConfig(resolveConfigPath())
      // The owner's last reading, unless a refresh is asked for (agy's screen takes a few seconds to read).
      const last = await lastLimitsReading(deps.root)
      let limits = last && url.searchParams.get('refresh') !== '1' ? last.limits : await readAllLimits(user.profiles, deps.root)
      if (url.searchParams.get('refresh') === '1') {
        clearAgyLimitsCache()
        // Claude's limits are only in the records of unattended runs: an old reading is refreshed with a tiny probe.
        const claude = limits.find((entry) => entry.kind === 'claude')
        if (claude && (!claude.asOf || Date.now() - Date.parse(claude.asOf) > 30 * 60_000)) {
          const name = claude.profile
          await probeClaude(deps.claudePath ?? user.claudePath ?? 'claude', buildEnv(user.profiles[name], process.env), deps.root).catch(() => undefined)
          await appendAudit(deps.root, { actor: 'user', type: 'limits.probe', message: `${name}: a one-line Haiku turn to read the limits` })
        }
        limits = await readAllLimits(user.profiles, deps.root)
      }
      if (!last || url.searchParams.get('refresh') === '1') await saveLimitsReading(deps.root, limits)
      const runs = await collectUsageRuns(new Journal(deps.root), await readPriceBook(deps.root))
      const settings = await readNotificationSettings(deps.root)
      const budget = await readBudget(deps.root)
      const subscriptions = limits.map((entry) => {
        const profile = user.profiles[entry.profile]
        const mine = runs.filter((run) => run.provider === entry.profile && (entry.account === undefined || run.account === entry.account))
        const usage = summarizeUsage(mine)
        return {
          ...entry,
          billing: profile ? billingOf(profile) : 'subscription',
          harness: profile?.harness ?? 'claude',
          spend: { today: usage.today, month: usage.month },
        }
      })
      const paygRuns = runs.filter((run) => run.provider !== undefined && user.profiles[run.provider] && billingOf(user.profiles[run.provider]) === 'payg')
      const payg = summarizeUsage(paygRuns)
      return json({
        subscriptions,
        budget: { settings: budget, status: evaluateBudget(budget, payg.today, payg.month), today: payg.today, month: payg.month },
        thresholds: settings.limitAlerts ?? DEFAULT_LIMIT_ALERTS,
        appChannel: settings.appChannel ?? null,
        fallbacks: user.fallbacks ?? [],
      })
    } catch (err) {
      return json({ error: (err as Error).message }, 400)
    }
  }

  if (url.pathname === '/api/slack/app-channel' && request.method === 'POST') {
    // The app's own channel: created here (and the console's user invited), or an existing one's id saved.
    try {
      const body = JSON.parse(request.body ?? '{}') as { create?: unknown; channel?: unknown; limitAlerts?: unknown }
      if (body.limitAlerts !== undefined) {
        await writeNotificationSettings(deps.root, { limitAlerts: body.limitAlerts })
        return json({ ok: true })
      }
      if (body.create === true) {
        const bot = readSlackBotToken()
        if (!bot) return json({ error: 'save the Slack bot token first (Configuration → project → Slack)' }, 400)
        const name = 'softdev-app'
        const id = await createSlackChannel(bot, name, deps.slackFetch)
        await appendAudit(deps.root, { actor: 'user', type: 'slack.channel-created', message: `#${name} (${id})` })
        const inviteWarning = await inviteMe(deps, bot, id, name)
        await writeNotificationSettings(deps.root, { appChannel: id })
        return json({ ok: true, channel: id, name, ...(inviteWarning ? { warning: inviteWarning } : {}) })
      }
      await writeNotificationSettings(deps.root, { appChannel: typeof body.channel === 'string' ? body.channel : '' })
      return json({ ok: true })
    } catch (err) {
      return json({ error: (err as Error).message }, 400)
    }
  }

  if (url.pathname === '/api/slack/channel' && request.method === 'POST') {
    // Creates the channel of an existing project or team, for when it was not created with it (or failed then).
    try {
      const body = JSON.parse(request.body ?? '{}') as { projectId?: unknown; teamId?: unknown }
      const project = findProject(await readFactory(deps.root), typeof body.projectId === 'string' ? body.projectId : '')
      if (!project) return json({ error: 'unknown project' }, 400)
      const team = typeof body.teamId === 'string' && body.teamId ? project.teams.find((candidate) => candidate.id === body.teamId) : undefined
      if (typeof body.teamId === 'string' && body.teamId && !team) return json({ error: 'unknown team' }, 400)
      const existing = team ? team.settings?.slackChannel : project.slackChannel
      if (existing) return json({ error: `it already has the Slack channel ${existing}` }, 400)
      const bot = readSlackBotToken()
      if (!bot) return json({ error: 'save the Slack bot token first (Configuration → project → Slack)' }, 400)
      const name = team ? slackChannelName(project.name, team.id, 'team') : slackChannelName(project.name, 'project')
      const id = await createSlackChannel(bot, name, deps.slackFetch)
      await appendAudit(deps.root, { actor: 'user', type: 'slack.channel-created', message: `#${name} (${id})` })
      const inviteWarning = await inviteMe(deps, bot, id, name)
      if (team) await saveTeamSettings(deps.root, project.id, team.id, { ...(team.settings ?? {}), slackChannel: id })
      else await saveProject(deps.root, { id: project.id, name: project.name, owner: project.owner, slackChannel: id })
      return json({ ok: true, channel: id, name, ...(inviteWarning ? { warning: inviteWarning } : {}) })
    } catch (err) {
      return json({ error: (err as Error).message }, 400)
    }
  }

  if (url.pathname === '/api/slack') {
    // The Slack app-level token is write-only here: it is stored privately and never sent back to the page.
    try {
      if (request.method === 'POST') {
        const body = JSON.parse(request.body ?? '{}') as { token?: unknown; remove?: unknown; botToken?: unknown; removeBot?: unknown; inviteUserId?: unknown }
        if (body.remove === true) {
          writeSlackToken(undefined)
          await appendAudit(deps.root, { actor: 'user', type: 'slack.token-removed', message: 'Slack app token removed' })
        } else if (typeof body.token === 'string') {
          writeSlackToken(body.token.trim())
          await appendAudit(deps.root, { actor: 'user', type: 'slack.token-set', message: 'Slack app token saved' })
        } else if (typeof body.inviteUserId === 'string') {
          writeSlackSettings({ inviteUserId: body.inviteUserId })
          await appendAudit(deps.root, { actor: 'user', type: 'slack.settings-saved', message: body.inviteUserId.trim() ? 'invite member id saved' : 'invite member id cleared' })
        } else if (body.removeBot === true) {
          writeSlackBotToken(undefined)
          await appendAudit(deps.root, { actor: 'user', type: 'slack.bot-token-removed', message: 'Slack bot token removed' })
        } else if (typeof body.botToken === 'string') {
          writeSlackBotToken(body.botToken.trim())
          await appendAudit(deps.root, { actor: 'user', type: 'slack.bot-token-set', message: 'Slack bot token saved' })
        } else {
          return json({ error: 'send a token, a botToken or remove: true' }, 400)
        }
      } else if (request.method !== 'GET') {
        return json({ error: 'method not allowed' }, 405)
      }
      return json({ ok: true, tokenSet: readSlackToken() !== undefined, botTokenSet: readSlackBotToken() !== undefined, inviteUserId: readSlackSettings().inviteUserId ?? '', status: readSlackStatus(deps.root) })
    } catch (err) {
      return json({ error: (err as Error).message }, 400)
    }
  }

  if (url.pathname === '/api/workers/clone' && request.method === 'POST') {
    // A copy of a collaborator: same team, settings and pipelines, no issues, stopped.
    try {
      const parsed = JSON.parse(request.body ?? '{}') as { source?: unknown; target?: unknown }
      const source = typeof parsed.source === 'string' ? parsed.source : ''
      const target = typeof parsed.target === 'string' ? parsed.target : ''
      if ((await loadWorkerConfig(source)).role === 'manager') {
        return json({ error: 'a team has exactly one Team Manager; add a collaborator instead' }, 400)
      }
      return json({ ok: true, message: await cloneWorker(source, target) })
    } catch (err) {
      return json({ error: (err as Error).message }, 400)
    }
  }

  if (url.pathname === '/api/factory/advisor' && request.method === 'POST') {
    try {
      const body = JSON.parse(request.body ?? '{}') as { projectId?: unknown; name?: unknown; driver?: unknown }
      const project = findProject(await readFactory(deps.root), typeof body.projectId === 'string' ? body.projectId : '')
      if (!project) return json({ error: 'unknown project' }, 400)
      const name = await createAdvisor(project, typeof body.name === 'string' ? body.name : '', body.driver === 'person' ? 'person' : 'ai')
      await appendAudit(deps.root, { actor: 'user', type: 'advisor.created', worker: name })
      // Like any worker, an AI-driven Advisor is on; it does nothing until a meeting asks it.
      if (body.driver !== 'person') await startWorker(name, deps.entry)
      return json({ ok: true, name, message: `Advisor ${typeof body.name === 'string' ? body.name.trim() : name} added` })
    } catch (err) {
      return json({ error: (err as Error).message }, 400)
    }
  }

  if (url.pathname === '/api/workers/create' && request.method === 'POST') {
    try {
      const parsed = JSON.parse(request.body ?? '{}') as { name?: unknown; config?: unknown }
      const name = typeof parsed.name === 'string' ? parsed.name : ''
      return json({ ok: true, message: await createWorker(name, parsed.config) })
    } catch (err) {
      return json({ error: (err as Error).message }, 400)
    }
  }

  if (url.pathname === '/api/issues/assign' && request.method === 'POST') {
    // A person hands an issue to a worker: it takes the issue on its next cycle, as if it had picked it.
    try {
      const body = JSON.parse(request.body ?? '{}') as { issue?: string; worker?: string }
      const ref = parseIssue(body.issue ?? null)
      if (!ref) return json({ ok: false, error: 'a valid issue reference is required' }, 400)
      const name = typeof body.worker === 'string' ? body.worker : ''
      const states = await workerStates(deps.root)
      const state = states.find((candidate) => candidate.name === name)
      if (!state) return json({ ok: false, error: `unknown worker ${name || '(none given)'}` }, 400)
      const config = await loadWorkerConfig(name)
      if (config.role !== 'issues') return json({ ok: false, error: `${name} does not work on issues` }, 400)
      if (!config.repos.some((entry) => entry === ref.repo || entry === `${ref.owner}/${ref.repo}`)) {
        return json({ ok: false, error: `${ref.owner}/${ref.repo} is not one of ${state.displayName || name}'s repositories` }, 400)
      }
      const same = (issue: IssueRef): boolean => keyOf(issue) === keyOf(ref)
      const holder = states.find((candidate) => candidate.name !== name && (candidate.active ?? []).some(same))
      if (holder) return json({ ok: false, error: `${keyOf(ref)} is already assigned to ${holder.displayName || holder.name}` }, 400)
      const label = state.displayName || name
      const added = await requestAssignment(deps.root, name, ref)
      if (!added) return json({ ok: true, message: `${keyOf(ref)} is already assigned to ${label}` })
      await appendAudit(deps.root, { actor: 'user', type: 'assignment.requested', worker: name, issue: keyOf(ref), message: `assigned to ${label}` })
      const when =
        state.status === 'running'
          ? `It takes the issue on its next cycle (within ${config.pollSeconds} seconds).`
          : state.status === 'paused'
            ? 'That worker is paused: it takes the issue when you resume it.'
            : 'That worker is not running: it takes the issue when you start it.'
      return json({ ok: true, message: `Assigned to ${label}. ${when}` })
    } catch (err) {
      return json({ ok: false, error: (err as Error).message }, 400)
    }
  }

  if (url.pathname === '/api/worker-config') {
    if (request.method === 'GET') {
      const name = url.searchParams.get('name') ?? ''
      try {
        const config = await loadWorkerConfig(name)
        const state = await readWorkerState(deps.root, name)
        let profiles: Record<string, { model?: string; effort?: string; models: string[] }> = {}
        try {
          const user = loadUserConfig(resolveConfigPath())
          profiles = Object.fromEntries(
            Object.entries(user.profiles).map(([key, profile]) => [
              key,
              { model: profile.model, effort: profile.effort, models: profile.models ?? [] },
            ]),
          )
        } catch {
          // The worker file can still be edited when the user config is unreadable.
        }
        return json({
          name,
          config: { ...config, ...(state?.displayName ? { displayName: state.displayName } : {}) },
          profiles,
          efforts: EFFORTS,
          briefDefault: config.role === 'advisor' ? ADVISOR_BRIEF : DEFAULT_BRIEF,
        })
      } catch (err) {
        return json({ error: (err as Error).message }, 400)
      }
    }
    if (request.method === 'POST') {
      let name = ''
      let config: unknown
      try {
        const parsed = JSON.parse(request.body ?? '{}') as { name?: unknown; config?: unknown }
        name = typeof parsed.name === 'string' ? parsed.name : ''
        config = parsed.config
      } catch {
        return json({ error: 'invalid JSON body' }, 400)
      }
      try {
        if (typeof config !== 'object' || config === null || Array.isArray(config)) {
          return json({ error: 'config must be an object' }, 400)
        }
        const { displayName, ...workerConfig } = config as Record<string, unknown>
        await assertHandlesFree(name, parseWorkerConfig(workerConfig))
        const saved = await saveWorkerConfig(name, workerConfig)
        const state = await readWorkerState(deps.root, name)
        if (state) {
          const value = typeof displayName === 'string' && displayName.trim() ? displayName.trim() : undefined
          await updateWorkerState(deps.root, name, { displayName: value })
        }
        await appendAudit(deps.root, {
          actor: 'user',
          type: 'worker.config.saved',
          worker: name,
          message: 'saved from console',
        })
        return json({ ok: true, message: 'saved; applies on the next poll', config: saved })
      } catch (err) {
        return json({ error: (err as Error).message }, 400)
      }
    }
    return json({ error: 'method not allowed' }, 405)
  }

  if (url.pathname === '/api/issue-settings') {
    let issue: IssueRef | undefined
    let overrides: Record<string, unknown> | undefined
    if (request.method === 'POST') {
      try {
        const parsed = JSON.parse(request.body ?? '{}') as { issue?: string; overrides?: Record<string, unknown> }
        issue = parseIssue(parsed.issue ?? null)
        overrides = parsed.overrides
      } catch {
        return json({ error: 'invalid JSON body' }, 400)
      }
    } else if (request.method === 'GET') {
      issue = parseIssue(url.searchParams.get('issue'))
    } else {
      return json({ error: 'method not allowed' }, 405)
    }
    if (!issue) return json({ error: 'a valid issue reference is required' }, 400)
    try {
      if (request.method === 'GET') {
        const result = await submitRequest(deps.root, { action: 'settings-info', ref: issue })
        if (!result.ok) return json({ error: result.message }, 400)
        return json(JSON.parse(result.message))
      }
      if (!overrides || typeof overrides !== 'object') return json({ error: 'overrides are required' }, 400)
      const result = await submitRequest(deps.root, {
        action: 'settings',
        ref: issue,
        overrides: overrides as Record<string, { profile?: string; model?: string; effort?: string }>,
      })
      return json(result, result.ok ? 200 : 400)
    } catch (err) {
      return json({ error: (err as Error).message }, 400)
    }
  }

  if (url.pathname === '/api/terminal' && request.method === 'GET') {
    try {
      const { run } = await terminalRun(deps, url.searchParams.get('issue'), url.searchParams.get('runId'))
      const pane = await tmuxExec(deps, run.sessionId, ['capture-pane', '-p', '-J', '-t', 'softdev', '-S', '-300'])
      return { status: 200, body: pane, contentType: 'text/plain; charset=utf-8' }
    } catch (err) {
      return json({ error: (err as Error).message }, 400)
    }
  }

  if (url.pathname === '/api/terminal/input' && request.method === 'POST') {
    try {
      const body = JSON.parse(request.body ?? '{}') as {
        issue?: string
        runId?: string
        text?: unknown
        key?: unknown
        enter?: unknown
        data?: unknown
        resize?: { cols?: unknown; rows?: unknown }
      }
      const { run } = await terminalRun(deps, body.issue ?? null, body.runId ?? null)
      if (typeof body.data === 'string') {
        if (!deps.writeTerminal || !deps.writeTerminal(run.runId, body.data)) {
          return json({ error: 'no terminal stream is attached; reopen the terminal' }, 400)
        }
        return json({ ok: true })
      }
      if (body.resize && typeof body.resize.cols === 'number' && typeof body.resize.rows === 'number') {
        const cols = Math.max(20, Math.min(400, Math.floor(body.resize.cols)))
        const rows = Math.max(5, Math.min(200, Math.floor(body.resize.rows)))
        await tmuxExec(deps, run.sessionId, ['resize-window', '-t', 'softdev', '-x', String(cols), '-y', String(rows)])
        return json({ ok: true })
      }
      const keys = new Set(['Enter', 'Escape', 'C-c', 'Up', 'Down', 'Left', 'Right', 'Tab', 'BSpace'])
      const text = typeof body.text === 'string' ? body.text.slice(0, 4000) : ''
      const key = typeof body.key === 'string' && keys.has(body.key) ? body.key : ''
      if (!text && !key && body.enter !== true) return json({ error: 'data, text, key or enter is required' }, 400)
      if (text) await tmuxExec(deps, run.sessionId, ['send-keys', '-t', 'softdev', '-l', '--', text])
      if (key) await tmuxExec(deps, run.sessionId, ['send-keys', '-t', 'softdev', key === 'Enter' ? 'C-m' : key])
      if (body.enter === true) await tmuxExec(deps, run.sessionId, ['send-keys', '-t', 'softdev', 'C-m'])
      return json({ ok: true })
    } catch (err) {
      return json({ error: (err as Error).message }, 400)
    }
  }

  if (url.pathname === '/api/worker-scope-options' && request.method === 'GET') {
    // What a scope rule can be set to: the real labels, issue types (and later milestones)
    // of the repositories the worker covers.
    const repos = (url.searchParams.get('repos') ?? '').split(',').map((repo) => repo.trim()).filter(Boolean)
    const refs = repos.map((repo) => /^([^/]+)\/([^/]+)$/.exec(repo)).filter((match): match is RegExpExecArray => match !== null)
    const github = new GhGitHub(deps.ghPath ?? 'gh', process.env)
    const options: Record<string, Map<string, string>> = Object.fromEntries(Object.keys(SCOPE_KINDS).map((kind) => [kind, new Map<string, string>()]))
    const problems: string[] = []
    for (const [, owner, name] of refs) {
      try {
        for (const label of await github.labelNames({ owner, name })) options.label.set(label, label)
        for (const type of await github.issueTypeNames(owner)) options.type.set(type, type)
        for (const type of Object.values(await github.issueTypes({ owner, name }, 'open'))) options.type.set(type, type)
        for (const parent of await github.parentCandidates({ owner, name })) {
          options.parent.set(`${owner}/${name}#${parent.number}`, `${parent.title} · #${parent.number} (${parent.subIssues} sub-issues)`)
        }
      } catch (err) {
        problems.push(`${owner}/${name}: ${(err as Error).message}`)
      }
    }
    return json({
      kinds: Object.entries(SCOPE_KINDS).map(([kind, def]) => ({
        kind,
        title: def.title,
        hint: def.hint,
        options: [...options[kind]].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label)),
      })),
      ...(problems.length ? { problems } : {}),
    })
  }

  if (url.pathname === '/api/worker-scope-preview' && request.method === 'POST') {
    // Which open issues a scope lets through right now, and why the rest are left out.
    try {
      const parsed = JSON.parse(request.body ?? '{}') as { repos?: unknown; scope?: unknown }
      const scope = parseScope(parsed.scope ?? []) ?? []
      const repos = Array.isArray(parsed.repos) ? parsed.repos.filter((repo): repo is string => typeof repo === 'string') : []
      const github = new GhGitHub(deps.ghPath ?? 'gh', process.env)
      const parentMembers = await loadParentMembers(github, scope)
      const matches: { issue: string; title: string }[] = []
      const excluded: { issue: string; title: string; detail: string }[] = []
      let open = 0
      for (const repo of repos) {
        const match = /^([^/]+)\/([^/]+)$/.exec(repo)
        if (!match) continue
        const ref = { owner: match[1], name: match[2] }
        const types = scopeKinds(scope).includes('type') ? await github.issueTypes(ref, 'open') : {}
        for (const issue of await github.listOpenIssues(ref)) {
          open += 1
          const key = `${repo}#${issue.number}`
          const verdict = evaluateScope(scope, { labels: issue.labels, ancestors: ancestorsOf(parentMembers, key), ...(types[issue.number] ? { type: types[issue.number] } : {}) })
          const entry = { issue: key, title: issue.title }
          if (verdict.ok) matches.push(entry)
          else excluded.push({ ...entry, detail: verdict.detail })
        }
      }
      return json({ open, matches: matches.slice(0, 50), matchCount: matches.length, excluded: excluded.slice(0, 50), excludedCount: excluded.length })
    } catch (err) {
      return json({ error: (err as Error).message }, 400)
    }
  }

  if (url.pathname === '/api/issues' && request.method === 'GET') {
    const repo = url.searchParams.get('repo') ?? ''
    const match = /^([^/]+)\/([^/]+)$/.exec(repo)
    if (!match) return json({ error: 'repo must be owner/name' }, 400)
    try {
      const github = new GhGitHub(deps.ghPath ?? 'gh', process.env)
      return json({ repo, issues: await github.listOpenIssues({ owner: match[1], name: match[2] }) })
    } catch (err) {
      return json({ error: (err as Error).message }, 400)
    }
  }

  if (url.pathname === '/api/pulls' && request.method === 'GET') {
    const repo = url.searchParams.get('repo') ?? ''
    if (repo && !/^([^/]+)\/([^/]+)$/.test(repo)) return json({ error: 'repo must be owner/name' }, 400)
    try {
      return json(await pullsSnapshot(deps, repo || undefined))
    } catch (err) {
      return json({ error: (err as Error).message }, 500)
    }
  }

  const issueAction = /^\/api\/issues\/(start|open|stop|pause|resume|restart|continue|advance|untrack)$/.exec(url.pathname)
  if (request.method === 'POST' && issueAction) {
    let issue: IssueRef | undefined
    let overrides: Record<string, unknown> | undefined
    try {
      const parsed = JSON.parse(request.body ?? '{}') as { issue?: string; overrides?: Record<string, unknown> }
      issue = parseIssue(parsed.issue ?? null)
      overrides = parsed.overrides
    } catch {
      return json({ error: 'invalid JSON body' }, 400)
    }
    if (!issue) return json({ error: 'a valid issue reference is required' }, 400)
    try {
      const action = issueAction[1] as 'start' | 'open' | 'stop' | 'pause' | 'advance' | 'restart' | 'untrack'
      // The app always opens interactive stages in detached tmux so its Terminal panel can control them.
      const requestAction = action === 'open' ? ('open-detached' as const) : action
      const result = await submitRequest(deps.root, {
        action: requestAction,
        ref: issue,
        ...(action === 'start' && overrides && typeof overrides === 'object'
          ? { overrides: overrides as Record<string, { profile?: string; model?: string; effort?: string }> }
          : {}),
      })
      return json(result, result.ok ? 200 : 400)
    } catch (err) {
      return json({ error: (err as Error).message }, 400)
    }
  }

  const enableAction = /^\/api\/workers\/([^/]+)\/enable$/.exec(url.pathname)
  if (request.method === 'POST' && enableAction) {
    const name = decodeURIComponent(enableAction[1])
    try {
      const enabled = (JSON.parse(request.body ?? '{}') as { enabled?: unknown }).enabled
      if (typeof enabled !== 'boolean') return json({ error: 'enabled must be true or false' }, 400)
      const state = (await workerStates(deps.root)).find((worker) => worker.name === name)
      if (!state) return json({ error: `unknown worker ${name}` }, 400)
      if (enabled) {
        if (state.status !== 'running') await startWorker(name, deps.entry)
        return json({ ok: true, message: `worker ${name} is picking new issues` })
      }
      if (state.status === 'running') await pauseWorker(name)
      return json({
        ok: true,
        message: `worker ${name} is not picking new issues; active issues keep their own on/off state`,
      })
    } catch (err) {
      return json({ error: (err as Error).message }, 400)
    }
  }

  // Who holds the role: an AI (the app runs its sessions) or a person (the app runs none).
  const driverAction = /^\/api\/workers\/([^/]+)\/driver$/.exec(url.pathname)
  if (request.method === 'POST' && driverAction) {
    const name = decodeURIComponent(driverAction[1])
    try {
      const driver = (JSON.parse(request.body ?? '{}') as { driver?: unknown }).driver
      if (driver !== 'ai' && driver !== 'person') return json({ error: 'driver must be ai or person' }, 400)
      const state = (await workerStates(deps.root)).find((worker) => worker.name === name)
      if (!state) return json({ error: `unknown worker ${name}` }, 400)
      const config = await loadWorkerConfig(name)
      const { driver: _old, ...rest } = config
      await saveWorkerConfig(name, driver === 'person' ? { ...rest, driver } : rest)
      await updateWorkerState(deps.root, name, { driver: driver === 'person' ? 'person' : undefined, ...(driver === 'ai' && state.waiting?.startsWith('driven by a person') ? { waiting: undefined } : {}) })
      if (driver === 'ai' && state.status !== 'running' && state.status !== 'paused') await startWorker(name, deps.entry)
      const shown = state.displayName ?? name
      return json({
        ok: true,
        message: driver === 'person' ? `${shown} is held by a person: the app starts no sessions for it` : `${shown} is AI-driven${state.status === 'paused' ? ' (paused: resume it from its menu)' : ''}`,
      })
    } catch (err) {
      return json({ error: (err as Error).message }, 400)
    }
  }

  const renameAction = /^\/api\/workers\/([^/]+)\/rename$/.exec(url.pathname)
  if (request.method === 'POST' && renameAction) {
    const name = decodeURIComponent(renameAction[1])
    try {
      const target = (JSON.parse(request.body ?? '{}') as { name?: unknown }).name
      if (typeof target !== 'string' || !target) return json({ error: 'name is required' }, 400)
      return json({ ok: true, message: await renameWorker(name, target) })
    } catch (err) {
      return json({ error: (err as Error).message }, 400)
    }
  }

  const unblockAction = /^\/api\/workers\/([^/]+)\/unblock$/.exec(url.pathname)
  if (request.method === 'POST' && unblockAction) {
    const name = decodeURIComponent(unblockAction[1])
    try {
      const raw = (JSON.parse(request.body ?? '{}') as { issue?: unknown }).issue
      const issue = typeof raw === 'string' ? parseIssue(raw) : undefined
      if (!issue) return json({ error: 'a valid issue reference is required' }, 400)
      const key = keyOf(issue)
      let removed = false
      await mutateWorkerState(deps.root, name, (state) => {
        if (!(key in state.blocked)) return
        const blocked = { ...state.blocked }
        delete blocked[key]
        const blockedChecks = { ...(state.blockedChecks ?? {}) }
        delete blockedChecks[key]
        removed = true
        return { ...state, blocked, blockedChecks, plannerCooldownUntil: undefined }
      })
      if (!removed) return json({ error: `${key} is not blocked` }, 400)
      await appendAudit(deps.root, {
        actor: 'user',
        type: 'planner.unblocked',
        worker: name,
        issue: key,
        message: 'unblocked from the console',
      })
      return json({ ok: true, message: `${key} is no longer blocked` })
    } catch (err) {
      return json({ error: (err as Error).message }, 400)
    }
  }

  if (url.pathname === '/api/worker-pipelines' && request.method === 'POST') {
    // Saving writes the worker's own pipelines file after the same validation a hand-written one gets; `reset` deletes it so the defaults apply again.
    try {
      const body = JSON.parse(request.body ?? '{}') as { name?: unknown; pipelines?: unknown; reset?: unknown }
      const name = typeof body.name === 'string' ? body.name : ''
      await loadWorkerConfig(name)
      if (body.reset === true) {
        await rm(workerPipelinesPath(name), { force: true })
        await appendAudit(deps.root, { actor: 'user', type: 'pipelines.reset', message: `${name}: pipelines back to the defaults` })
        return json({ ok: true, message: `${name} uses the default pipelines again` })
      }
      const saved = await saveWorkerPipelines(name, { version: 1, pipelines: body.pipelines })
      await appendAudit(deps.root, { actor: 'user', type: 'pipelines.saved', message: `${name}: ${saved.pipelines.length} pipeline(s)` })
      return json({ ok: true, message: `Pipelines of ${name} saved` })
    } catch (err) {
      return json({ error: (err as Error).message }, 400)
    }
  }

  if (url.pathname === '/api/readiness' && request.method === 'GET') {
    // "Can the team run on its own?": read-only checks for whoever starts a sprint.
    try {
      const project = findProject(await readFactory(deps.root), url.searchParams.get('projectId') ?? '')
      if (!project) return json({ error: 'unknown project' }, 400)
      const projectKey = project.id.toLowerCase()
      const states = (await workerStates(deps.root)).map(effectiveState).filter((state) => (state.projectId ?? state.project).toLowerCase() === projectKey)
      const workers = []
      for (const state of states) {
        let found: Awaited<ReturnType<typeof loadEffectivePipelines>> | undefined
        try {
          found = await loadEffectivePipelines(deps, state.name)
        } catch {
          // a worker whose config cannot be read is still listed, without pipelines
        }
        workers.push({ state, ...(found ? { config: found.config } : {}), pipelines: found?.pipelines ?? [], hasOwnPipelines: found?.source === 'custom' })
      }
      const bot = readSlackBotToken()
      const wip = (await configuredRepos(deps)).repos
        .filter((repo) => project.repos.some((entry) => entry === repo.name || entry === repo.nameWithOwner))
        .map((repo) => {
          try {
            return loadPipeline(repo.pipelineFile).wip
          } catch {
            return undefined
          }
        })
        .find((entry) => entry !== undefined)
      const github = new GhGitHub(deps.ghPath ?? 'gh', process.env)
      const checks = await sprintReadiness({
        project,
        workers,
        escalationsChannel: (await readPeople(deps.root)).escalationsChannel,
        appChannel: (await readNotificationSettings(deps.root)).appChannel,
        slack: { appToken: readSlackToken() !== undefined, botToken: bot !== undefined, status: readSlackStatus(deps.root) },
        ...(bot ? { channelInfo: (channel: string) => slackChannelInfo(bot, channel, deps.slackFetch) } : {}),
        board: async () => {
          if (!wip) return { missing: true as const }
          try {
            return { items: await github.wipBoard(wip.org, wip.project, wip.statusField, { ...(wip.scopeField ? { scope: wip.scopeField } : {}), ...(wip.priorityField ? { priority: wip.priorityField } : {}) }) }
          } catch (err) {
            return { error: (err as Error).message }
          }
        },
      })
      return json({ project: project.id, checks })
    } catch (err) {
      return json({ error: (err as Error).message }, 400)
    }
  }
  if (url.pathname === '/api/worker-pipelines' && request.method === 'GET') {
    // The worker's own pipelines, else the defaults today's settings imply, with its instances and the step catalogue.
    try {
      const name = url.searchParams.get('name') ?? ''
      const { config, repoPipeline, source, pipelines } = await loadEffectivePipelines(deps, name)
      const own = (await listInstances(deps.root)).filter((instance) => instance.worker === name).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      const instances = [...own.filter((instance) => instance.state !== 'done'), ...own.filter((instance) => instance.state === 'done').slice(0, 5)]
      const stages = (repoPipeline?.stages ?? []).map((stage) => ({ kind: stage.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''), name: stage.name, prompt: stage.prompt, description: `The ${stage.name} stage of the repository pipeline.`, interactive: stage.interactive, builtin: true }))
      const catalogue = readCatalogue()
      return json({ name, role: config.role, instances, catalogue: [...catalogue.steps, ...stages.filter((stage) => !catalogue.steps.some((known) => known.kind === stage.kind))], ...(catalogue.error ? { catalogueError: catalogue.error } : {}), source, pipelines })
    } catch (err) {
      return json({ error: (err as Error).message }, 400)
    }
  }
  if (url.pathname === '/api/factory/team-settings') {
    try {
      if (request.method === 'GET') {
        const projectId = url.searchParams.get('projectId') ?? ''
        const teamId = url.searchParams.get('teamId') ?? ''
        const project = findProject(await readFactory(deps.root), projectId)
        const team = project?.teams.find((candidate) => candidate.id === teamId)
        if (!project || !team) return json({ error: `unknown team ${teamId} in ${projectId}` }, 400)
        const members = (await listWorkerConfigs()).filter(
          (member) =>
            (member.config.projectId ?? member.config.project).toLowerCase() === project.id.toLowerCase() &&
            (member.config.teamId ?? defaultTeamId(member.config.role)) === team.id,
        )
        const manager = members.find((member) => member.config.role === 'manager')
        return json({
          projectId: project.id,
          teamId: team.id,
          teamName: team.name,
          settings: team.settings ?? {},
          manager: manager
            ? {
                name: manager.name,
                profile: manager.config.profile,
                model: manager.config.model,
                effort: manager.config.effort ?? '',
                light: manager.config.light ?? null,
                plannerPrompt: manager.config.prompts?.planner ?? '',
                plannerDefault: defaultPlannerPrompt(manager.config.project),
                persona: manager.config.persona ?? {},
                displayName: (await readWorkerState(deps.root, manager.name))?.displayName ?? '',
              }
            : null,
          collaborators: members.filter((member) => member.config.role === 'issues').map((member) => member.name),
          defaults: {
            humanReview: defaultPmTriggerPrompt('humanReview', true),
            needsHuman: defaultPmTriggerPrompt('needsHuman', true),
          },
        })
      }
      if (request.method === 'POST') {
        const body = JSON.parse(request.body ?? '{}') as { projectId?: unknown; teamId?: unknown; settings?: unknown; manager?: unknown }
        const projectId = typeof body.projectId === 'string' ? body.projectId : ''
        const teamId = typeof body.teamId === 'string' ? body.teamId : ''
        const settings = await saveTeamSettings(deps.root, projectId, teamId, body.settings ?? {})
        if (body.manager && typeof body.manager === 'object') {
          const given = body.manager as { name?: unknown; profile?: unknown; model?: unknown; effort?: unknown; plannerPrompt?: unknown; persona?: unknown; displayName?: unknown; light?: unknown }
          const managerName = typeof given.name === 'string' ? given.name : ''
          const current = await loadWorkerConfig(managerName)
          if (current.role !== 'manager') throw new Error(`${managerName} is not a Team Manager`)
          const prompts = { ...(current.prompts ?? {}) }
          if (typeof given.plannerPrompt === 'string' && given.plannerPrompt.trim()) prompts.planner = given.plannerPrompt
          else delete prompts.planner
          const nextConfig = {
            ...current,
            ...(typeof given.profile === 'string' && given.profile ? { profile: given.profile } : {}),
            ...(typeof given.model === 'string' && given.model ? { model: given.model } : {}),
            effort: typeof given.effort === 'string' && given.effort ? given.effort : undefined,
            prompts: Object.keys(prompts).length ? prompts : undefined,
            ...(given.persona !== undefined ? { persona: given.persona } : {}),
            ...(given.light !== undefined ? { light: given.light ?? undefined } : {}),
          }
          await assertHandlesFree(managerName, parseWorkerConfig(nextConfig))
          await saveWorkerConfig(managerName, nextConfig)
          if (typeof given.displayName === 'string' && given.displayName.trim() && (await readWorkerState(deps.root, managerName))) {
            await updateWorkerState(deps.root, managerName, { displayName: given.displayName.trim() })
          }
        }
        return json({ ok: true, settings })
      }
    } catch (err) {
      return json({ error: (err as Error).message }, 400)
    }
  }

  const action = /^\/api\/workers\/([^/]+)\/(start|pause|stop|delete)$/.exec(url.pathname)
  if (request.method === 'POST' && action) {
    const name = decodeURIComponent(action[1])
    try {
      if (action[2] === 'delete') {
        const config = await loadWorkerConfig(name).catch(() => undefined)
        if (config?.role === 'manager') {
          const project = findProject(await readFactory(deps.root), config.projectId ?? config.project)
          if (project?.teams.some((team) => team.id === (config.teamId ?? defaultTeamId(config.role)))) {
            return json({ error: 'a team always has a Team Manager: delete the team to remove it' }, 400)
          }
        }
      }
      const message =
        action[2] === 'start'
          ? await startWorker(name, deps.entry)
          : action[2] === 'pause'
            ? await pauseWorker(name)
            : action[2] === 'stop'
              ? await stopWorker(name)
              : await deleteWorker(name, deps.root)
      return json({ ok: true, message })
    } catch (err) {
      return json({ error: (err as Error).message }, 400)
    }
  }

  return json({ error: 'not found' }, 404)
}

const terminalStreams = new Map<string, ChildProcess>()

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

export function createConsoleServer(deps: ConsoleDeps): Server {
  const withTerminal: ConsoleDeps = {
    ...deps,
    writeTerminal: (runId, data) => {
      const child = terminalStreams.get(runId)
      if (!child || !child.stdin || child.stdin.destroyed) return false
      child.stdin.write(data)
      return true
    },
  }
  return createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://console.local')
    if (request.method === 'GET' && url.pathname === '/api/terminal/stream') {
      if (!authorized({ method: request.method, url: request.url ?? '/', authorization: request.headers.authorization }, deps.token)) {
        response.writeHead(401, { 'content-type': 'application/json; charset=utf-8' })
        response.end(JSON.stringify({ error: 'unauthorized' }))
        return
      }
      void (async () => {
        try {
          const { run } = await terminalRun(deps, url.searchParams.get('issue'), url.searchParams.get('runId'))
          const previous = terminalStreams.get(run.runId)
          if (previous) previous.kill('SIGTERM')
          const cols = Math.max(20, Math.min(400, Number(url.searchParams.get('cols')) || 80))
          const rows = Math.max(5, Math.min(200, Number(url.searchParams.get('rows')) || 24))
          const tmuxCommand = [deps.tmuxPath ?? 'tmux', '-L', `softdev-manager-${run.sessionId}`, 'attach-session', '-t', 'softdev']
            .map(shellQuote)
            .join(' ')
          const command = `stty cols ${cols} rows ${rows} 2>/dev/null; exec ${tmuxCommand}`
          const child = spawn('script', ['-qf', '-c', command, '/dev/null'], {
            stdio: ['pipe', 'pipe', 'pipe'],
            // The console may run under systemd with no TERM; tmux refuses to attach
            // without one ("terminal does not support clear"). The browser is xterm.
            env: { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' },
          })
          terminalStreams.set(run.runId, child)
          response.writeHead(200, {
            'content-type': 'application/octet-stream',
            'cache-control': 'no-store',
            'x-accel-buffering': 'no',
          })
          child.stdout?.pipe(response)
          child.stderr?.pipe(response)
          let cleaned = false
          const cleanup = (): void => {
            if (cleaned) return
            cleaned = true
            if (terminalStreams.get(run.runId) === child) terminalStreams.delete(run.runId)
            if (!child.killed) child.kill('SIGTERM')
          }
          request.on('close', cleanup)
          response.on('close', cleanup)
          child.on('error', (err) => {
            response.write(`${err.message}\n`)
            response.end()
            cleanup()
          })
          child.on('exit', () => {
            cleanup()
            if (!response.writableEnded) response.end()
          })
        } catch (err) {
          response.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
          response.end(JSON.stringify({ error: (err as Error).message }))
        }
      })()
      return
    }
    const chunks: Buffer[] = []
    let size = 0
    request.on('data', (chunk: Buffer) => {
      size += chunk.length
      // Meeting attachments come base64 in JSON; everything else is small.
      if (size > (/^\/api\/meetings\/[^/]+\/attach$/.test(url.pathname) ? 20 * 1024 * 1024 : 64 * 1024)) {
        response.writeHead(413, { 'content-type': 'application/json; charset=utf-8' })
        response.end(JSON.stringify({ error: 'request body is too large' }))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => {
      void handleConsoleRequest(
        {
          method: request.method ?? 'GET',
          url: request.url ?? '/',
          authorization: request.headers.authorization,
          body: Buffer.concat(chunks).toString('utf8'),
        },
        withTerminal,
      )
        .then((result) => {
          response.writeHead(result.status, {
            'content-type': result.contentType,
            'cache-control': 'no-store',
            'x-content-type-options': 'nosniff',
          })
          response.end(result.body)
        })
        .catch((err) => {
          response.writeHead(500, { 'content-type': 'application/json; charset=utf-8' })
          response.end(JSON.stringify({ error: (err as Error).message }))
        })
    })
  })
}

const CONSOLE_ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
<rect width="512" height="512" rx="96" fill="#11161d"/>
<path d="M112 336V208h64v128zm112 0V144h64v192zm112 0V240h64v96z" fill="#3b9eff"/>
<circle cx="144" cy="400" r="24" fill="#4fd18b"/>
<circle cx="256" cy="400" r="24" fill="#f0b44c"/>
<circle cx="368" cy="400" r="24" fill="#ff6b6b"/>
</svg>`

export { consolePage }
