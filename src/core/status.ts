import type { Pipeline, Stage, Verdict } from './config'

export interface IssueComment {
  body: string
  createdAt: string
}

export interface Snapshot {
  state: 'OPEN' | 'CLOSED'
  labels: string[]
  comments: IssueComment[]
  number?: number
  title?: string
  url?: string
  /** GitHub issue type (Feature, Task, Bug, …), when set. */
  type?: string
}

export type RunKind = 'headless' | 'interactive' | 'generic'

export type Outcome = 'handed-off' | 'needs-human' | 'declined' | 'no-handoff' | 'stopped' | 'interrupted' | 'failed' | 'completed'

export interface PermissionDenial {
  tool: string
  input: string
}

/** One native GitHub "blocked by" link, resolved locally into display state. */
export interface IssueDependency {
  ref: string
  state: 'OPEN' | 'CLOSED'
  resolved: boolean
  url?: string
  mergedPullRequests?: number[]
}

/** The result of checking one issue's native GitHub dependencies. */
export interface DependencyCheck {
  at: number
  dependencies: IssueDependency[]
  blockers: string[]
  unknown: boolean
  error?: string
}

/** Token counts from a session's result line. */
export interface TokenUsage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheCreationTokens: number
}

/** One model's share of a session, as Claude Code reports it. */
export interface ModelUsage extends TokenUsage {
  costUsd: number
}

export interface RunResult {
  subtype: string
  isError: boolean
  numTurns: number
  durationMs: number
  costUsd: number
  /** Tokens used by the whole session. */
  usage?: TokenUsage
  /** Per-model usage; absent for older sessions and providers that do not report it. */
  modelUsage?: Record<string, ModelUsage>
  /** The session's last words, cut to 300 characters (for an error: what went wrong). */
  text?: string
}

/** The issue state that caused an automatic PM session to start. */
export interface PmTriggerInfo {
  issue: string
  status: StatusKind
  waiting?: string
  stage?: string
  at: string
}

/** One run, as recorded in `<runId>/meta.json` (§5). */
export interface RunMeta {
  runId: string
  kind: RunKind
  stage?: string
  label?: string
  sessionId: string
  pid?: number
  profile?: string
  /** The profile account whose key this run started with, when the profile has accounts. */
  account?: string
  model?: string
  effort?: string
  permissionMode?: string
  cwd: string
  prompt?: string
  name: string
  /** Factory project this session belongs to (PM sessions and generic work). */
  project?: string
  /** Team whose Team Manager started this session. */
  team?: string
  startedAt: string
  endedAt?: string
  exitCode?: number
  result?: RunResult
  permissionDenials?: PermissionDenial[]
  outcome?: Outcome
  /** When the owner first saw this run's handoff label while its process was still alive. */
  handoffAt?: string
  stoppedByUser?: boolean
  /** An interactive stage session the owner stopped to continue the stage on the fallback (its provider was out). */
  fallbackFor?: 'auth' | 'limit'
  /** The run whose session this run continues (`claude --resume`). */
  resumeOf?: string
  /** When the app told this resumed conversation to carry on (so it does it once). */
  continuedAt?: string
  /** Set when the owner auto-started this PM session for an issue state. */
  pmTrigger?: PmTriggerInfo
  /** The worker (role holder) a stage session worked for, for the usage audit. */
  worker?: string
  /** What ran the session (`agy.ts`); absent: Claude Code. */
  harness?: 'agy'
  /** The agy conversation this run is part of (from its stream), so a later run continues it. */
  conversationId?: string
  /** What a generic session loads and who it speaks for, kept so a resumed session gets the same tools. */
  launch?: { mcp?: string[]; disablePlugins?: string[]; worker?: string; meeting?: { id: string; participant: string }; isolated?: boolean; web?: boolean; notion?: boolean; look?: string; trial?: boolean }
}

export interface Handoff {
  stage: string
  verdict: Verdict
}

/** Delay before each automatic retry of a session that died on a network error. */
export const TRANSIENT_RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000] as const

const TRANSIENT_FAILURE =
  /ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|fetch failed|network error|socket hang up|connection (?:error|reset|refused)|temporarily unavailable|overloaded|\b50[234]\b/i
const PERMANENT_FAILURE = /usage limit|rate limit|quota|credit balance|authentication|invalid api key|permission denied|not authorized|\b40[13]\b|subscription/i
const USAGE_LIMIT = /usage limit|rate limit|quota|credit balance|limit reached|limit exceeded|hit your .*limit|limit .*resets/i

/** A session that reports the provider's usage/rate limit, not a task failure. */
export function isUsageLimit(run: RunMeta): boolean {
  if (run.kind !== 'headless' || run.result?.isError !== true) return false
  return USAGE_LIMIT.test(run.result.text ?? '')
}

/** The provider refuses the credentials: 401/403, a subscription that ended, a login to renew. */
export const PROVIDER_REJECTED = /\b40[13]\b|unauthori[sz]ed|please run \/login|subscription (?:has )?(?:ended|expired|cancel+ed)|(?:no|not have an) active subscription/i
const AUTH_FAILURE = new RegExp(`${PROVIDER_REJECTED.source}|authentication_failed`, 'i')

/** The login is fine but its access token lapsed: a new session refreshes it, so it is retried once before it counts as rejected. */
export const EXPIRED_TOKEN = /access token has expired|\btoken (?:has )?expired|OAuth token has expired/i

export function isExpiredToken(run: RunMeta): boolean {
  if (run.kind !== 'headless' || run.result?.isError !== true) return false
  return EXPIRED_TOKEN.test(run.result.text ?? '')
}

/** A session whose provider key was rejected: another account may work where this one cannot. */
export function isAuthFailure(run: RunMeta): boolean {
  if (run.kind !== 'headless' || run.result?.isError !== true) return false
  return AUTH_FAILURE.test(run.result.text ?? '')
}

/**
 * What a session of any kind (stage or generic) ended on when its provider refused it: a usage limit, a rejected login,
 * or a lapsed token. Undefined for every other ending.
 */
export function providerErrorOf(run: Pick<RunMeta, 'result'>): 'limit' | 'auth' | 'expired' | undefined {
  if (run.result?.isError !== true) return undefined
  const text = run.result.text ?? ''
  if (EXPIRED_TOKEN.test(text)) return 'expired'
  if (USAGE_LIMIT.test(text)) return 'limit'
  return AUTH_FAILURE.test(text) ? 'auth' : undefined
}

/** A headless session that died on a network/provider outage, not on a real task failure. */
export function isTransientFailure(run: RunMeta): boolean {
  if (run.kind !== 'headless' || run.result?.isError !== true) return false
  const text = run.result.text ?? ''
  if (PERMANENT_FAILURE.test(text)) return false
  return TRANSIENT_FAILURE.test(text)
}

const HANDOFF_RE = /^##\s+(.+?):\s+(done|passed|failed|waiting|needs human action)\s*$/i

/** A handoff comment: first line `## <Stage>: done|passed|failed|needs human action`. */
export function parseHandoff(body: string, pipeline: Pipeline): Handoff | null {
  const first = body.split(/\r?\n/, 1)[0] ?? ''
  const match = HANDOFF_RE.exec(first.trim())
  if (!match) return null
  const name = match[1].trim()
  const stage = pipeline.stages.find((s) => s.name.toLowerCase() === name.toLowerCase())
  if (!stage) return null
  return { stage: stage.name, verdict: match[2].toLowerCase() as Verdict }
}

export type StatusKind =
  | 'closed'
  | 'invalid'
  | 'human-review'
  | 'blocked'
  | 'running'
  | 'interrupted'
  | 'paused'
  | 'dependency'
  | 'queued'
  | 'continuing'
  | 'deferred'
  | 'awaiting-you'
  | 'ready'
  | 'elsewhere'

export type StatusColor = 'green' | 'yellow' | 'red' | 'blue' | 'grey'

/**
 * Statuses where the issue is still the worker's assignment but the worker cannot
 * make progress without a person. They stay active, claimed and visible, yet they do
 * not reserve one of the worker's `maxActive` working slots: otherwise two issues
 * waiting on a decision would idle the whole worker. `maxWorking` still caps the
 * live sessions, and the owner's `queued` hold releases a returned issue when a
 * session slot is free.
 */
// Also an item blocked by an open issue (`dependency`) or with no stage to run (`elsewhere`): its holder cannot move it.
export const PASSIVE_ASSIGNMENT_STATUSES = ['paused', 'blocked', 'interrupted', 'invalid', 'dependency', 'elsewhere'] as const
const passiveAssignmentStatuses = new Set<StatusKind>(PASSIVE_ASSIGNMENT_STATUSES)

export function isPassiveAssignment(status: StatusKind | undefined): boolean {
  return status !== undefined && passiveAssignmentStatuses.has(status)
}

export interface IssueStatus {
  status: StatusKind
  color: StatusColor
  stage?: string
  attempt?: number
  quiet?: boolean
  /** The waiting:* label that blocks the issue, when one is present. */
  waitingLabel?: string
  /** Why the status is what it is (invalid labels, deferred reason, warnings). */
  message?: string
  reason?: string
  runId?: string
  /** Native GitHub issues that still block this one. */
  blockers?: string[]
}

export interface DeriveOptions {
  paused?: boolean
  /** Native GitHub dependency check for this issue. */
  dependencies?: DependencyCheck
  /** runId → ISO time the run's `stream.jsonl` last grew. */
  streamLastWriteAt?: Record<string, string>
  /** Last stage label the owner saw, kept after a session removed it. */
  lastStage?: string
}

function byStartedDesc(a: RunMeta, b: RunMeta): number {
  return Date.parse(b.startedAt) - Date.parse(a.startedAt) || b.runId.localeCompare(a.runId)
}

function presentStageLabels(snapshot: Snapshot, pipeline: Pipeline): string[] {
  return snapshot.labels.filter((label) => pipeline.stages.some((s) => s.label === label))
}

function handoffs(snapshot: Snapshot, pipeline: Pipeline): { stage: string; verdict: Verdict; createdAt: string }[] {
  const out: { stage: string; verdict: Verdict; createdAt: string }[] = []
  for (const comment of snapshot.comments) {
    const handoff = parseHandoff(comment.body, pipeline)
    if (handoff) out.push({ ...handoff, createdAt: comment.createdAt })
  }
  return out
}

/** attempt = 1 + max(handoff comments for the stage, ended local runs of the stage). */
export function computeAttempt(
  snapshot: Snapshot,
  pipeline: Pipeline,
  runs: RunMeta[],
  stageName: string,
): number {
  const comments = handoffs(snapshot, pipeline).filter(
    (h) => h.stage === stageName && (h.verdict === 'done' || h.verdict === 'passed' || h.verdict === 'failed'),
  ).length
  const ended = runs.filter(
    (r) => r.stage === stageName && r.endedAt !== undefined && r.resumeOf === undefined,
  ).length
  return 1 + Math.max(comments, ended)
}

/** Derives an issue's status from GitHub's snapshot plus this tool's journal (§6). */
export function deriveStatus(
  snapshot: Snapshot,
  pipeline: Pipeline,
  runs: RunMeta[],
  liveRunIds: Set<string>,
  now: Date,
  quietMinutes: number,
  options: DeriveOptions = {},
): IssueStatus {
  const stageLabels = presentStageLabels(snapshot, pipeline)
  const labelledStage = stageLabels.length === 1 ? pipeline.stages.find((s) => s.label === stageLabels[0]) : undefined
  const newestStageRun = runs.filter((run) => run.kind !== 'generic' && run.stage).sort(byStartedDesc)[0]
  const fallbackStage = options.lastStage ?? newestStageRun?.stage
  const withStage = (status: IssueStatus): IssueStatus => {
    if (labelledStage) status.stage = labelledStage.name
    else if (fallbackStage && (status.status === 'blocked' || status.status === 'paused')) status.stage = fallbackStage
    return status
  }

  if (snapshot.state === 'CLOSED') return withStage({ status: 'closed', color: 'grey' })

  if (stageLabels.length > 1) {
    return { status: 'invalid', color: 'red', message: `two stage labels: ${stageLabels.join(', ')}` }
  }

  if (snapshot.labels.includes(pipeline.labels.done)) return withStage({ status: 'human-review', color: 'blue' })

  const waitingLabel = pipeline.labels.waiting.find((label) => snapshot.labels.includes(label))
  if (waitingLabel) return withStage({ status: 'blocked', color: 'red', waitingLabel })

  const live = runs.filter((r) => liveRunIds.has(r.runId)).sort(byStartedDesc)[0]
  if (live) {
    const status: IssueStatus = { status: 'running', color: 'green', attempt: 1, quiet: false, runId: live.runId }
    if (live.stage) {
      status.stage = live.stage
      status.attempt = computeAttempt(snapshot, pipeline, runs, live.stage)
    }
    const lastWrite = options.streamLastWriteAt?.[live.runId] ?? live.startedAt
    status.quiet = now.getTime() - Date.parse(lastWrite) >= quietMinutes * 60_000
    if ((status.attempt ?? 1) > 1 || status.quiet) status.color = 'yellow'
    return status
  }

  // A session that was stopped or died mid-stage: nothing on GitHub says so, and it
  // can be resumed, so it waits for the person (Resume run / Restart stage).
  const newestRun = runs.filter((r) => r.kind !== 'generic').sort(byStartedDesc)[0]
  const resumable =
    newestRun?.kind === 'headless'
      ? newestRun.outcome === 'stopped' || newestRun.outcome === 'interrupted' || newestRun.outcome === 'failed'
      : newestRun?.kind === 'interactive'
        ? newestRun.endedAt !== undefined && newestRun.outcome === undefined && newestRun.stoppedByUser !== true
        : false
  if (
    newestRun &&
    resumable &&
    (stageLabels.length === 0 || labelledStage?.name === newestRun.stage) &&
    !anyHandoffAfter(snapshot, pipeline, new Date(newestRun.startedAt))
  ) {
    const status: IssueStatus = { status: 'interrupted', color: 'red', runId: newestRun.runId }
    if (newestRun.stage) status.stage = newestRun.stage
    if (newestRun.outcome === 'failed' && newestRun.result?.text) status.reason = newestRun.result.text
    else if (newestRun.kind === 'interactive') status.reason = 'the interactive session ended without a handoff; resume it'
    return status
  }

  if (options.paused) return withStage({ status: 'paused', color: 'red' })

  const dependencyHold = options.dependencies
  if (
    labelledStage &&
    dependencyHold &&
    (dependencyHold.blockers.length > 0 || dependencyHold.unknown)
  ) {
    const blockers = dependencyHold.blockers
    const message = dependencyHold.unknown
      ? `could not verify dependencies${dependencyHold.error ? `: ${dependencyHold.error}` : ''}`
      : `blocked by ${blockers.join(', ')}`
    return {
      status: 'dependency',
      color: 'yellow',
      stage: labelledStage.name,
      ...(blockers.length > 0 ? { blockers } : {}),
      message,
    }
  }

  if (labelledStage && newestRun && newestRun.outcome === 'declined' && newestRun.stage === labelledStage.name) {
    return { status: 'deferred', color: 'yellow', stage: labelledStage.name }
  }

  if (labelledStage) {
    return {
      status: labelledStage.interactive ? 'awaiting-you' : 'ready',
      color: labelledStage.interactive ? 'blue' : 'green',
      stage: labelledStage.name,
    }
  }

  // No stage label because its stage stopped on an open blocker: it waits on that blocker, not "elsewhere".
  if (options.lastStage && dependencyHold && dependencyHold.blockers.length > 0 && !dependencyHold.unknown) {
    return {
      status: 'dependency',
      color: 'yellow',
      ...(options.lastStage ? { stage: options.lastStage } : {}),
      blockers: dependencyHold.blockers,
      message: `blocked by ${dependencyHold.blockers.join(', ')}`,
    }
  }

  return { status: 'elsewhere', color: 'grey' }
}

/** The outcome of a headless run, from the snapshot taken after it ended (§7.4). */
export function classifyOutcome(after: Snapshot, stage: Stage, pipeline: Pipeline, runStartedAt: Date): Outcome {
  if (after.state === 'CLOSED') return 'handed-off'
  if (after.labels.includes(pipeline.labels.done)) return 'handed-off'
  if (presentStageLabels(after, pipeline).some((label) => label !== stage.label)) return 'handed-off'
  if (pipeline.labels.waiting.some((label) => after.labels.includes(label))) return 'needs-human'
  if (after.labels.includes(stage.label)) {
    const handoffAfterRun = handoffs(after, pipeline).some(
      (h) => h.stage === stage.name && Date.parse(h.createdAt) > runStartedAt.getTime(),
    )
    return handoffAfterRun ? 'handed-off' : 'declined'
  }
  return 'no-handoff'
}

/** Whether any handoff comment of any stage was created after the given moment. */
export function anyHandoffAfter(snapshot: Snapshot, pipeline: Pipeline, after: Date): boolean {
  return handoffs(snapshot, pipeline).some((h) => Date.parse(h.createdAt) > after.getTime())
}

/** Whether `stageName` posted a done, passed or failed hand-off after `since` (ever, without a `since`). */
export function stageHandedOff(snapshot: Snapshot, pipeline: Pipeline, stageName: string, since?: string): boolean {
  return handoffs(snapshot, pipeline).some(
    (h) => h.stage === stageName && h.verdict !== 'waiting' && h.verdict !== 'needs human action' && (since === undefined || Date.parse(h.createdAt) > Date.parse(since)),
  )
}

/**
 * Why `stage`'s label must not be put back on the issue, or undefined when it is safe: another stage label is there
 * (the item moved on), or the stage handed off after `since`, the start of the run whose label is restored.
 */
export function restoreRefusal(snapshot: Snapshot, pipeline: Pipeline, stage: Stage, since?: string): string | undefined {
  const other = presentStageLabels(snapshot, pipeline).find((label) => label !== stage.label)
  if (other) return `the issue is at \`${other}\``
  if (since !== undefined && stageHandedOff(snapshot, pipeline, stage.name, since)) return `${stage.name} already handed off`
  return undefined
}

/**
 * Of two stage labels, the one left behind by a stage that has handed off (its hand-off is newer than its last start):
 * the stage of the issue's newest hand-off, else the only one of the two that handed off. Undefined when neither rule
 * names one: that is a person's or the Team Manager's to decide.
 */
export function staleStageLabel(snapshot: Snapshot, pipeline: Pipeline, runs: RunMeta[]): string | undefined {
  const labels = presentStageLabels(snapshot, pipeline)
  if (labels.length !== 2) return undefined
  const handed = labels.filter((label) => {
    const stage = pipeline.stages.find((s) => s.label === label) as Stage
    const lastStart = runs.filter((run) => run.kind !== 'generic' && run.stage === stage.name).sort(byStartedDesc)[0]?.startedAt
    return stageHandedOff(snapshot, pipeline, stage.name, lastStart)
  })
  const newest = handoffs(snapshot, pipeline)
    .filter((h) => h.verdict !== 'waiting' && h.verdict !== 'needs human action')
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0]
  const newestLabel = handed.find((label) => pipeline.stages.find((s) => s.label === label)?.name === newest?.stage)
  return newestLabel ?? (handed.length === 1 ? handed[0] : undefined)
}

export interface TimelineEntry {
  stage: string
  verdict?: Verdict
  outcome?: Outcome
  runId?: string
  kind?: RunKind
  sessionId?: string
  byHand: boolean
  startedAt: string
  endedAt?: string
  profile?: string
  durationMinutes?: number
  running?: boolean
}

/**
 * The issue's stage history (§9.1): every handoff comment and every local run,
 * oldest first. A run and a handoff comment of the same stage are one entry when
 * the comment was created between the run's start and 60 seconds after its end.
 */
export function buildTimeline(
  snapshot: Snapshot,
  runs: RunMeta[],
  pipeline: Pipeline,
  now: Date = new Date(),
): TimelineEntry[] {
  const comments = handoffs(snapshot, pipeline).map((handoff) => ({ ...handoff, used: false }))
  const entries: TimelineEntry[] = []

  const localRuns = runs.filter((r) => r.kind !== 'generic' && r.stage !== undefined).sort(byStartedDesc)
  for (const run of localRuns.slice().reverse()) {
    const startedAt = Date.parse(run.startedAt)
    const endedAt = run.endedAt !== undefined ? Date.parse(run.endedAt) : undefined
    const comment = comments.find(
      (candidate) =>
        !candidate.used &&
        candidate.stage === run.stage &&
        Date.parse(candidate.createdAt) >= startedAt &&
        (endedAt === undefined || Date.parse(candidate.createdAt) <= endedAt + 60_000),
    )
    if (comment) comment.used = true
    const entry: TimelineEntry = {
      stage: run.stage as string,
      byHand: false,
      runId: run.runId,
      kind: run.kind,
      sessionId: run.sessionId,
      startedAt: run.startedAt,
      running: run.endedAt === undefined,
    }
    if (comment) entry.verdict = comment.verdict
    if (run.outcome) entry.outcome = run.outcome
    if (run.profile) entry.profile = run.profile
    if (run.endedAt !== undefined) {
      entry.endedAt = run.endedAt
      const minutes = (Date.parse(run.endedAt) - startedAt) / 60_000
      entry.durationMinutes = Math.max(1, Math.round(minutes))
    } else {
      const minutes = (now.getTime() - startedAt) / 60_000
      entry.durationMinutes = Math.max(1, Math.round(minutes))
    }
    entries.push(entry)
  }

  for (const comment of comments) {
    if (comment.used) continue
    entries.push({
      stage: comment.stage,
      verdict: comment.verdict,
      byHand: true,
      startedAt: comment.createdAt,
    })
  }

  return entries.sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt))
}
