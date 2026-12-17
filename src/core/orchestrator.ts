import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { AsyncLocalStorage } from 'node:async_hooks'
import { mkdirSync } from 'node:fs'
import { lookup } from 'node:dns/promises'
import { appendAudit, readAudit } from './audit'
import {
  EFFORTS,
  reloadUserConfig,
  resolveRunSettings,
  stageByName,
  type ModelFallback,
  type Pipeline,
  type Profile,
  type Stage,
  type StageDefaults,
  type UserConfig,
} from './config'
import { failoverAccount, LIMIT_WAIT_MS, limitWaitMs } from './accountFailover'
import { ProviderQuota, quotaKey, type QuotaOutage } from './providerQuota'
import { DependencyChecker, type DependencySource } from './dependencies'
import type { GitHub } from './github'
import { linkedIssueKeys } from './pullReadiness'
import { readWoken, reviewWakeFor, threadNamesReview, writeWoken } from './reviewWake'
import { defaultDailyLookPrompt, defaultTeamId, findProject, projectRootPath, readFactory, type FactoryProject } from './factory'
import { evaluateBudget, hasBudgetLimit, readBudget, type BudgetStatus } from './budget'
import { nextWake, pmTriggerDecision, pmTriggerName, readPmTriggers, writePmTriggers } from './pmTriggers'
import { fallbackRequestMatch, observationFits, pipelineFor, slackPipelineFor } from './connectors'
import { addPending, readPending, removePending } from './slackPending'
import { fileSlackStore, isPerson, parseRequest, SlackConnector, type SlackMessage, type SlackOptions, type SlackRequest } from './slack'
import { readSlackBotToken, readSlackToken, readSlackUserToken, writeSlackStatus } from './slackConfig'
import { addressesWorker, deliverable, resolveIssueKey, scopeOfChannel, slackNote } from './slackRoute'
import { collaboratorStepFor, holderUsesIssueTypes } from './teamLaunch'
import { cachedIssueType, loadIssueTypes } from './issueTypes'
import { authorOf, bodyOf, itemThread, noteAsker, rememberThread, threadOf } from './slackThreads'
import { archiveEndedInstances, closeInstance, closeQueuedInstances, collaboratorDesired, listInstances, listInstancesFor, openInstance, type PipelineInstance, runningCount, syncInstances } from './instances'
import { collaboratorDefaultPipelines, effectiveWorkerPipelines, pipelineForIssue, readWorkerPipelines, resumeMessageFor, usesIssueTypes, type WorkerPipeline } from './pipelines'
import type { WipCheckRequest, WipCheckResult, WipLiveRun } from './wip'
import type { IssueEntry, IssueRef, Journal } from './journal'
import { appendNotification, notifyForKind, readNotificationSettings, sendSlackNotification, type NotificationItem, DEFAULT_LIMIT_ALERTS } from './notifications'
import { writeOwnerView } from './ownerView'
import { parseResetTime, sessionApiError, sessionCost, sessionLastActivity, sessionTurnState } from './sessionUsage'
import { aiWorking, effectiveState, listWorkerConfigs, loadWorkerConfig, mutateWorkerState, requestAssignment, workerStates, type WorkerConfig } from './worker'
import { readClaim, releaseClaim } from './claims'
import { catchUp, noteSeen, slackApi, type SlackApi } from './slackCatchUp'
import { allReady, appendEntry, asksPeople, closeRoom, listMeetings, markReady, openRoom, purgeMeetings, readEntries, updateMeeting, wakes, type Meeting, type MeetingParticipant } from './meetings'
import { finalStageName, firedState, NEXT_WORK_PER_CONTRIBUTOR, nextWorkDecision, poolFingerprint, readNextWork, restReason, writeNextWork } from './nextWork'
import { DOWN_ALERT_MS, readHeartbeat, writeHeartbeat } from './heartbeat'
import { billingOf, readAllLimits, readLimitAlerts, saveLimitsReading, trustAgyFolder, writeLimitAlerts } from './limits'
import { appendDecision, appendOutcome, askDecider, CHEAP_COST_USD, TIER_CHOICES, TIER_TASK, type ModelAnswer } from './decisions'
import { agyConversationId, parseAgyResult } from './agy'
import { finishLook, handoverPrompt, LOOK_RULES, newLookToken, pendingHandovers, pruneLooks, readLook, recordLook } from './looks'
import { forWorker } from './workerSafe'
import { assessQuality, brokenRuns, lineStopped, qualityMessage, readQuality, writeQuality, type MergedPull, type QualityInput } from './quality'
import { answerEscalation, DEFAULT_GATE, type Escalation, gatedFiles, peopleNamed, readEscalations, readPeople, recordEscalation } from './people'
import { afterFiring, dailyNoteDue, DEFAULT_DAILY_LOOK_AT, DEFAULT_DAILY_NOTE_AT, findSignals, localDay, readTeamSignals, signalLines, signalsDecision, takeBatch, writeTeamSignals, type SignalIssue } from './teamSignals'
import { handlesOf, personaOf } from './persona'
import { severityMark, type Severity } from './severity'
import { isPassiveAssignment, PASSIVE_ASSIGNMENT_STATUSES } from './status'
import { cleanEscalations, issuesNamed } from './escalationCleanup'
import { STALL_QUIET_MS, stallReport } from './stall'
import { healthDue, healthLine } from './health'
import { cleanFinishedBuilds, DISK_CRITICAL_GB, diskLevel, pruneDockerCaches } from './diskGuard'
import { memoryCritical, memoryLowReason, stopBuildDaemons, type MemoryReading } from './memoryGuard'
import { namesFounder, readWaitingList, waitingListText, waitsOn, writeWaitingList, type WaitingItem } from './waitingList'
import { roleBrief } from './roleBrief'
import { runActor, sameName, stageRunner, type RunnerCandidate } from './reviewers'
import { projectAdvisorDir, readAdvisorContext, writeAdvisorInstructions } from './advisorContext'
import type { HeadlessRunRequest, Runner } from './runner'
import { notificationFor, stageSettingsRows } from './view'
import { readPriceBook } from './pricing'
import { summarizeUsage } from './usage'
import { collectUsageRuns } from './usageSources'
import {
  anyHandoffAfter,
  buildTimeline,
  classifyOutcome,
  computeAttempt,
  deriveStatus,
  restoreRefusal,
  staleStageLabel,
  isTransientFailure,
  isAuthFailure,
  isExpiredToken,
  isUsageLimit,
  providerErrorOf,
  TRANSIENT_RETRY_DELAYS_MS,
  type DependencyCheck,
  type IssueDependency,
  type IssueStatus,
  type Outcome,
  type PmTriggerInfo,
  type RunMeta,
  type Snapshot,
  type TimelineEntry,
} from './status'

export interface ResolvedRepo {
  owner: string
  name: string
  path: string
  pipeline: Pipeline
}

export interface IssueView {
  ref: IssueRef
  title: string
  url?: string
  tracked: boolean
  /** The issue's auto-follow toggle is off. */
  paused?: boolean
  status: IssueStatus
  /** A live stage run whose handoff already moved the issue on; the process is still finishing. */
  handoff?: { at: string; to: string }
  /** Native GitHub dependencies checked on this poll. */
  dependencies?: IssueDependency[]
  dependencyError?: string
  timeline: TimelineEntry[]
  lastPollAt?: string
  warning?: string
}

export type OrchestratorEvent =
  | { type: 'status'; ref: IssueRef; status: IssueStatus }
  | { type: 'view'; ref: IssueRef; view: IssueView }
  | { type: 'warning'; ref?: IssueRef; message: string }
  | { type: 'error'; ref?: IssueRef; message: string }
  | { type: 'run-started'; ref: IssueRef; runId: string }
  | { type: 'run-ended'; ref: IssueRef; runId: string; outcome: Outcome }

export type PreCheckResult = WipCheckResult

export interface OrchestratorDeps {
  repos: ResolvedRepo[]
  github: GitHub
  journal: Journal
  runner: Runner
  config: UserConfig
  pollMs?: number
  livenessMs?: number
  /** Full refresh of tracked and untracked issues so closed ones reach the archive. */
  archivePollMs?: number
  clock?: () => Date
  onEvent?: (event: OrchestratorEvent) => void
  /** The WIP pre-check of §7.6; when absent every start is allowed. */
  preCheck?: (request: WipCheckRequest) => Promise<WipCheckResult>
  /** Shared native-dependency checker; tests may inject a short-TTL instance. */
  dependencies?: DependencySource
  /** Overrides for the Slack connection (the socket and the way to open it); tests use fakes. */
  slack?: Partial<Pick<SlackOptions, 'openConnection' | 'socket' | 'backoffMs'>>
  /** Slack's web API for catching up after a reconnection; tests give a fake. */
  slackApi?: SlackApi
  /** Whether the network is back (a live session that could not reach its API is told to carry on only then). */
  networkUp?: () => Promise<boolean>
  /** How often the meeting rooms are checked for someone to wake. Default three seconds. */
  meetingMs?: number
  /** How often the next-work check runs (`nextWork.ts`); 0 turns it off. Default two minutes. */
  nextWorkIntervalMs?: number
  /** How often waiting reviews have their pull request read (`reviewWake.ts`); 0 turns it off. Default three minutes. */
  reviewWakeIntervalMs?: number
  /** How long comments read from an item's pull requests are reused (default two minutes). */
  pullCommentsEveryMs?: number
  /** How often the founders' waiting list is read (`waitingList.ts`); 0 turns it off. Default five minutes. */
  waitingListIntervalMs?: number
  /** How often old escalation threads are cleaned (default 6 h; 0 turns it off). */
  escalationCleanupMs?: number
  /** No stage session for this long while items are open counts as stalled (default 2 h; 0 turns it off). */
  stallQuietMs?: number
  /** The computer's memory now (src/core/memoryGuard.ts); none: the guard is off (tests). */
  memory?: () => MemoryReading | undefined
  /** Free disk space in GB that limits WSL (src/core/diskGuard.ts); none: the guard is off (tests). */
  diskFree?: () => Promise<number | undefined>
  /** The hour (UTC) the daily health line is posted in the app channel; off when unset. */
  healthHourUtc?: number
  /** Send a still-open wait on the team back to its Team Manager after this long (default 12 h; 0 turns it off). */
  remindWaitingMs?: number
  /** How long one task may hold the owner's lock before the next ones go on (default 10 minutes). */
  lockLimitMs?: number
  /** How often the quality of each team's work is measured (`quality.ts`); 0 turns it off. */
  qualityIntervalMs?: number
  /** For tests: how the decision model is reached (`decisions.ts`). */
  decisionFetch?: typeof fetch
  /** How often subscription limits are read (default 15 minutes; 0 turns it off). */
  limitsIntervalMs?: number
  /** How often team signals and the daily note are checked (`teamSignals.ts`); 0 turns the check off. */
  signalsIntervalMs?: number
}

/**
 * Work a Project Manager should do on its strong model: a plan, a sprint, a roadmap, architecture or strategy.
 * A plain question or a status check stays on the normal model; planning is the exception, not the rule.
 */
const PLANNING_TEXT = /\b(sprint|plan|planning|roadmap|milestone|scope|prioriti[sz]e?|architecture|strategy|retro(?:spective)?|kick-?off|sprint goal|capacity|estimate|breakdown|strategic)\b/i
/**
 * A worker answers Slack requests at one desk: while one of its request sessions is open, a new request goes into that
 * session instead of starting another. Otherwise several sessions on related messages
 * could each do the whole job.
 */
export function deskSession<T extends { slack?: { channel: string; threadTs: string }; updatedAt?: string; startedAt?: string }>(open: T[]): T | undefined {
  return open.filter((instance) => instance.slack).sort((a, b) => (b.updatedAt ?? b.startedAt ?? '').localeCompare(a.updatedAt ?? a.startedAt ?? ''))[0]
}

export function deskNote(channel: string, thread: string, about: string, content: string): string {
  return `Another Slack message${about ? ` ${about}` : ''} arrived (channel ${channel}, thread ${thread}); answer it in that thread. Check first whether the work it asks for is already done or in hand here, so nothing is done twice: ${content}`
}

export function wantsStrong(...texts: (string | undefined)[]): boolean {
  const text = texts.filter(Boolean).join(' ')
  return text.length >= 12 && PLANNING_TEXT.test(text)
}

const PM_IDLE_COMPLETE_MS = 5 * 60_000
/** How often the Slack channels are read again, and how far back (`sweepSlack`). */
const SLACK_SWEEP_MS = 5 * 60_000
const SLACK_SWEEP_LOOKBACK_S = 3 * 3600
/** An interactive stage session whose stage already moved on is closed once it has been quiet this long. */
const HANDED_OFF_IDLE_MS = 5 * 60_000
/** Put before the stage prompt when a stopped interactive stage session continues fresh on its fallback. */
export const INTERACTIVE_FALLBACK_NOTE =
  'This stage was started in an earlier session, which stopped before it finished. Its work is kept: ' +
  "uncommitted changes stay in the item's worktree, and its commits on the branch. First read the issue's current labels " +
  'and comments, and the state of its branch and worktree, then continue the stage from where it stopped and hand off ' +
  'as the stage instructions say.'
/**
 * Put before the stage prompt when a session could not be resumed because its provider is out, and the stage starts
 * fresh elsewhere. A message the resume would have carried follows it.
 */
export const RESUME_FALLBACK_NOTE =
  "This stage was started in an earlier session, which stopped before it finished. Its work is " +
  "kept: uncommitted changes stay in the item's worktree, and its commits on the branch. First read the issue's current " +
  'labels and comments, and the state of its branch and worktree, then continue the stage from where it stopped and hand ' +
  'off as the stage instructions say.'
/** Before the message a resume would have carried, in the fresh start that replaces it. */
export const RESUME_FALLBACK_MESSAGE =
  'The earlier session stopped to wait for an answer, and this came in for it. Read it with the issue, and go on as the ' +
  "repository's Waiting rules say for an answered wait:"
export const GENERIC_RESUME_FALLBACK_NOTE =
  'This job was started in an earlier session, which stopped before it finished. First read the ' +
  'current state (the item, its pull request, its thread): part of the work may be done. Then go on from there.'
const GENERIC_RESUME_FALLBACK_MESSAGE = 'This came in for the earlier session:'
/** Added to the prompt of a session that continues one cut off before it finished. */
export const AUTH_FALLBACK_NOTE = 'A session before this one was cut off. Read the current state first; part of the work may be done.'
/** Typed into a session that was interrupted and resumed. */
export const NUDGE_MESSAGE = 'The previous turn was interrupted. The conversation has been resumed. Please continue exactly where you left off.'
/** What the Team Manager is told when a stage has ended without handing off too many times in a row. */
export function stuckMessage(key: string, stageName: string, lastWords: string, tries: number): string {
  const why = forWorker(lastWords).trim().slice(-1200)
  return `${key} is stuck at ${stageName}: ${tries} sessions in a row ended without handing off, so the app stopped retrying it. The last session said:\n\n${why || '(nothing)'}\n\nMove it: if another Contributor must do this stage (for example a reviewer other than the author), hand it to them with "@<name> ${key} <what to do>" in the item's thread; the app takes it from its holder. Otherwise answer what it waits on, or ask whoever must act.`
}
/** A generic session that ends this soon on a provider error did nothing: its job is started again (`genericRefused`). */
const GENERIC_AT_ONCE_MS = 2 * 60_000
/** How often a provider that rejected its login (subscription ended) is tried again by one stage. */
const AUTH_RETRY_MS = 60 * 60_000
/** A session the app started for an AI-driven worker that finished its turn is ended after this long quiet. */
const AUTOMATED_IDLE_CLOSE_MS = 10 * 60_000
/** A headless session that is still running this long after its handoff has nothing left to do (it was found polling CI for 13 hours). */
const HEADLESS_AFTER_HANDOFF_MS = 10 * 60_000
/** A closed issue is unambiguous, so its idle triggered PM closes sooner. */
const PM_CLOSED_IDLE_COMPLETE_MS = 60_000
/** A generic session must be quiet this long before an MCP reconnect restarts it. */
const MCP_RECONNECT_IDLE_MS = 2 * 60_000
/** Worker slot/config cache; a session cap does not need a config read on every poll. */
const WORKER_GATE_TTL_MS = 10_000

const keyOf = (ref: IssueRef): string => `${ref.owner}/${ref.repo}#${ref.number}`

/** Run ids are only unique inside one issue's journal folder. */
const resolveRef = (key: string): IssueRef => {
  const [owner, rest] = key.split('/')
  const [repo, number] = rest.split('#')
  return { owner, repo, number: Number(number) }
}
/** An issue key (`owner/repo#number`): jobs about an issue are tried again by what started them. */
const ISSUE_KEY = /^[^/\s]+\/[^#\s]+#\d+$/
const liveKey = (ref: IssueRef, runId: string): string => `${keyOf(ref)}/${runId}`

/** Builds the "needs human action" comment of §7.4. */
/** States in which an item has a stage someone can run, so a Slack message may hand it to a Contributor. */
const HANDOVER_STATUSES = new Set<string>(['ready', 'deferred', 'awaiting-you', 'interrupted', 'running', 'queued', 'blocked'])
/** Whether a Slack message may hand an item in this state to a Contributor (an untracked item has no state yet). */
export function mayHandOver(status: string | undefined): boolean {
  return status === undefined || HANDOVER_STATUSES.has(status)
}

/**
 * Whether the Slack message being handled reached someone: a session got it, one started, or it was kept for the
 * item's next session. A person's message that reached nobody goes to the channel's manager, else the app says so.
 */
const slackDelivery = new AsyncLocalStorage<{ delivered: boolean; prefer?: string }>()
function markDelivered(): void {
  const context = slackDelivery.getStore()
  if (context) context.delivered = true
}
/** Who should get a person's message if nothing else took it (a worker whose thread it was). */
function preferFallback(worker: string): void {
  const context = slackDelivery.getStore()
  if (context && !context.prefer) context.prefer = worker
}

type PlacedComment = { body: string; createdAt: string; where?: string }

/**
 * A comment a person wrote, by its form: stages and managers start theirs with a `## …` heading. "Picked by <name>"
 * notes and Slack messages the app copied onto the issue are not answers (the Slack message is delivered by itself).
 */
export function personComment(body: string): boolean {
  const text = body.trim()
  if (!text || text.startsWith('## ')) return false
  return !/^Picked by \S+\.?$/i.test(text) && !text.startsWith('Message from Slack')
}

function commentText(comment: PlacedComment): string {
  return comment.where ? `(on ${comment.where}) ${comment.body.trim()}` : comment.body.trim()
}

/** What the Team Manager reads about an item with two stage labels that the app cannot settle. */
export function twoStagesMessage(key: string, labels: string[]): string {
  return `${key} has two stage labels (${labels.map((label) => `\`${label}\``).join(', ')}), so nobody can take it. Read its comments, decide which stage it is at, remove the other label, and say so in the item's thread.`
}

export function repairComment(run: RunMeta, stage: Stage, pipeline: Pipeline): string {
  const resultText = run.result ? run.result.subtype : 'no result (the process died)'
  const exitCode = run.exitCode !== undefined ? String(run.exitCode) : 'unknown'
  const denials = run.permissionDenials ?? []
  const refused =
    denials.length === 0
      ? '- Refused commands: none'
      : ['- Refused commands:', ...denials.map((denial) => `  - ${denial.tool}: ${denial.input.slice(0, 200)}`)].join(
          '\n',
        )
  return [
    `## ${stage.name}: waiting`,
    '',
    `softdev-manager: the ${stage.name} session ended without handing off, so the stage label was put back and the issue is waiting for a person.`,
    '',
    `- Result: ${resultText}, exit code ${exitCode}`,
    refused,
    `- Session: \`${run.sessionId}\` (run from ${run.cwd})`,
    '',
    `Remove \`${pipeline.labels.repairWaiting}\` or comment \`/resume\` to run the stage again.`,
  ].join('\n')
}

/**
 * The loop of §7.1 for every journal issue: snapshot, derive, act. It acts only
 * on tracked issues and makes exactly the writes of §7.4.
 */
/**
 * Why an interrupted stage run is worth resuming by itself. `transient`: a network or
 * provider outage. `lost`: the process disappeared without a result (a crash, a kill, a
 * reboot). `limit`: the provider refused it on a usage limit or a rejected key, which only
 * helps when the profile has another account to move to.
 */
type RetryKind = 'transient' | 'lost' | 'limit'

/**
 * How often each kind is retried before giving up. A limit is never given up on: it ends
 * when the window resets (or credit arrives), which can take hours, so the owner keeps
 * waiting and trying. An outage gets about three hours, a vanished process a few tries.
 */
const MAX_RETRY_ATTEMPTS: Record<RetryKind, number> = { transient: 12, lost: 5, limit: Number.POSITIVE_INFINITY }

/** How often a live session that could not reach its API is told to carry on before it is left for a person (~3 h). */
const MAX_NETWORK_NUDGES = 12

/** Where a stage runs: a provider profile, and its model and effort when set. */
type RunTarget = { profile: string; model?: string; effort?: string }

/**
 * How `launch` starts a stage: on which settings, and whether it resumes a session (with a message) or starts fresh.
 * `asked`: a person asked for this resume, which runs as asked even when every model is out.
 */
type LaunchHow = { profileName?: string; model?: string; effort?: string; resume?: { runId: string; sessionId: string }; message?: string; note?: string; asked?: boolean }

function sameModel(a: { profile?: string; model?: string }, b: { profile?: string; model?: string }): boolean {
  return a.profile === b.profile && (a.model ?? undefined) === (b.model ?? undefined)
}

export class Orchestrator {
  private readonly views = new Map<string, IssueView>()
  private readonly liveRuns = new Map<string, { meta: RunMeta; ref: IssueRef }>()
  private readonly liveGeneric = new Map<string, RunMeta>()
  private readonly autonomous = new Set<string>()
  /** Per issue, the newest comment already handed to a waiting session (also kept on the issue entry for restarts). */
  private readonly woken = new Map<string, string>()
  private readonly pendingRepairs = new Map<string, { run: RunMeta; ref: IssueRef }>()
  private readonly issueLocks = new Map<string, Promise<void>>()
  /** Issues whose last run is being classified: no new run may start meanwhile. */
  private readonly finishing = new Set<string>()
  /** Why a stage is waiting for a free WIP column, per issue. */
  private readonly deferred = new Map<string, { stage: string; reason: string }>()
  /** Runs whose outcome could not be classified yet (the gh call failed). */
  private readonly unclassified = new Map<string, { run: RunMeta; ref: IssueRef }[]>()
  /** Network-killed runs waiting for an automatic resume, keyed by issue. */
  private readonly transientRetries = new Map<
    string,
    { runId: string; stage: string; attempts: number; nextAt: number; kind: RetryKind; restoreLabel: boolean; withAccounts: boolean }
  >()
  /**
   * Stage runs the machine stopping cut off (found ended or dead at the owner's start), keyed by issue. Each keeps its
   * worker's slot ahead of new work and resumes as soon as the slot is free, oldest run first.
   */
  private readonly restartResumes = new Map<string, { runId: string; startedAt: string }>()
  private readonly providerQuota: ProviderQuota
  /** `to`: where the stage was chosen to continue (`retryChoice`); absent, its run's fallback. */
  private readonly quotaContinuations = new Map<string, { ref: IssueRef; runId: string; restoreLabel: boolean; nextAt?: number; to?: RunTarget }>()
  /** The budget file and the journal summary are read at most this often. */
  private budgetCache?: { at: number; status?: BudgetStatus }
  /** The last budget notification, so a reached limit alerts once per day. */
  private lastBudgetNotice?: string
  private readonly clock: () => Date
  private pollTimer?: NodeJS.Timeout
  private livenessTimer?: NodeJS.Timeout
  private archiveTimer?: NodeJS.Timeout
  private pmTimer?: NodeJS.Timeout
  private meetingTimer?: NodeJS.Timeout
  private meetingRouting = false
  private meetingsPurgedAt = 0
  private polling = false
  /** Per live PM session: when its transcript was last checked for API errors and when it was restarted for one. */
  /** Per item, until when its "every model is out" notice holds. */
  private readonly allOutNoticed = new Map<string, number>()
  private readonly apiErrorWatch = new Map<string, { checkedAt: number; restarts: number[]; waitUntil: number; waiting: boolean; nudges: number; lastNudge?: number; tokenRetried?: true }>()
  /** When each conversation was last resumed by the app on its own, to cap loops. */
  private readonly autoResumes = new Map<string, number[]>()
  private checking = false
  private starting: Promise<void> = Promise.resolve()
  private halted = false
  private readonly dependencies: DependencySource
  /** Last native-dependency hold state, for transition audits only. */
  private readonly dependencyHeld = new Map<string, boolean>()
  /** Last session-cap queue state, for transition audits only. */
  private readonly queuedHeld = new Map<string, boolean>()
  /** Live run (issue-scoped key) → when its handoff label was first seen. */
  private readonly handoffSince = new Map<string, string>()
  private readonly closedAfterHandoff = new Set<string>()
  /** Issue → owning worker and its session cap, refreshed briefly. */
  private workerGateCache?: {
    at: number
    owners: Map<string, { worker: string; maxWorking: number }>
  }

  constructor(private readonly deps: OrchestratorDeps) {
    this.clock = deps.clock ?? (() => new Date())
    this.providerQuota = new ProviderQuota(deps.journal.root)
    this.dependencies =
      deps.dependencies ?? new DependencyChecker(deps.github, { now: () => this.clock().getTime() })
  }

  repoFor(ref: IssueRef): ResolvedRepo | undefined {
    return this.deps.repos.find((repo) => repo.owner === ref.owner && repo.name === ref.repo)
  }

  private memoryWasLow = false
  private daemonsStoppedAt = 0

  /** Why no new session starts now (memory low), said once in the app channel per low spell. */
  async memoryGuard(): Promise<string | undefined> {
    const reading = this.deps.memory?.()
    const reason = memoryLowReason(reading)
    const now = this.clock().getTime()
    if (memoryCritical(reading) && now - this.daemonsStoppedAt > 10 * 60 * 1000) {
      this.daemonsStoppedAt = now
      const stopped = await stopBuildDaemons().catch(() => 0)
      if (stopped) {
        await appendAudit(this.deps.journal.root, { actor: 'owner', type: 'memory.freed', message: `${stopped} build daemon(s) stopped: ${reason}` }).catch(() => undefined)
        await this.postToApp(`Memory was nearly gone, so the app stopped ${stopped} build background process(es). A build that was running in one runs again. ${reason}.`, 2).catch(() => undefined)
      }
    }
    if (reason && !this.memoryWasLow) {
      this.memoryWasLow = true
      await appendAudit(this.deps.journal.root, { actor: 'owner', type: 'memory.low', message: reason }).catch(() => undefined)
      await this.postToApp(`The computer is low on memory. No new session starts until memory is free again; running ones go on. ${reason}.`, 2).catch(() => undefined)
    } else if (!reason && this.memoryWasLow) {
      this.memoryWasLow = false
      await appendAudit(this.deps.journal.root, { actor: 'owner', type: 'memory.ok', message: 'memory is free again; new sessions start' }).catch(() => undefined)
      await this.postToApp('Memory is free again: new sessions start.', 1).catch(() => undefined)
    }
    return reason
  }

  /**
   * The current machine-wide budget status. A missing budget or a cached answer
   * cheaper than a journal scan; a finished run invalidates the cache.
   */
  private async currentBudget(): Promise<BudgetStatus | undefined> {
    const now = this.clock().getTime()
    if (this.budgetCache && now - this.budgetCache.at < 15_000) return this.budgetCache.status
    const settings = await readBudget(this.deps.journal.root)
    if (!hasBudgetLimit(settings)) {
      this.budgetCache = { at: now, status: undefined }
      return undefined
    }
    // Use the same records and price book as the console, so a USD ceiling tracks
    // the computed cost and includes planner rounds and ended PM/interactive sessions.
    const book = await readPriceBook(this.deps.journal.root)
    // A budget is for what is paid per token: a fixed-price subscription has the provider's limits instead.
    const payg = new Set(Object.entries(this.deps.config.profiles).filter(([, profile]) => billingOf(profile) === 'payg').map(([name]) => name))
    const summary = summarizeUsage((await collectUsageRuns(this.deps.journal, book)).filter((run) => run.provider !== undefined && payg.has(run.provider)), this.clock())
    const status = evaluateBudget(settings, summary.today, summary.month)
    this.budgetCache = { at: now, status }
    return status
  }

  private invalidateBudget(): void {
    this.budgetCache = undefined
  }

  /** Always records in-app; sends to Slack only when configured and enabled for the kind. */
  private async recordNotification(input: Omit<NotificationItem, 'id' | 'at' | 'read'>): Promise<void> {
    try {
      const item = await appendNotification(this.deps.journal.root, input)
      await appendAudit(this.deps.journal.root, {
        actor: 'owner',
        type: 'notification.created',
        ...(input.issue ? { issue: input.issue } : {}),
        ...(input.stage ? { stage: input.stage } : {}),
        message: input.message,
      })
      const settings = await readNotificationSettings(this.deps.journal.root)
      if (!settings.enabled || !settings.slackWebhook || !notifyForKind(settings, input.kind)) return
      try {
        await sendSlackNotification(settings.slackWebhook, item)
        await appendAudit(this.deps.journal.root, {
          actor: 'owner',
          type: 'notification.sent',
          ...(input.issue ? { issue: input.issue } : {}),
          message: 'Slack',
        })
      } catch (err) {
        await appendAudit(this.deps.journal.root, {
          actor: 'owner',
          type: 'notification.failed',
          ...(input.issue ? { issue: input.issue } : {}),
          message: (err as Error).message,
        })
      }
    } catch {
      // A notification must never affect the pipeline.
    }
  }

  private noteBudgetReached(budget: BudgetStatus): void {
    const key = `${budget.limit ?? 'budget'}:${this.clock().toISOString().slice(0, 10)}`
    if (this.lastBudgetNotice === key) return
    this.lastBudgetNotice = key
    void this.recordNotification({
      kind: 'budget',
      message: budget.reason ?? 'usage budget reached',
    })
  }

  viewState(): IssueView[] {
    return [...this.views.values()].sort((a, b) =>
      `${a.ref.owner}/${a.ref.repo}#${a.ref.number}`.localeCompare(`${b.ref.owner}/${b.ref.repo}#${b.ref.number}`),
    )
  }

  getStatus(ref: IssueRef): IssueStatus | undefined {
    return this.views.get(keyOf(ref))?.status
  }

  liveRunIds(ref: IssueRef): string[] {
    return [...this.liveRuns.values()]
      .filter((live) => keyOf(live.ref) === keyOf(ref))
      .map((live) => live.meta.runId)
  }

  /** Start-up reconciliation (§7.5), then the polling loop. */
  /**
   * A worker owns its active issues. The autonomy set lives in memory, so an owner
   * restart must rebuild it from worker state; otherwise a worker-assigned interactive
   * stage (Prepare) falls back to "needs you" after every owner restart.
   */
  private async adoptWorkerAssignments(): Promise<void> {
    try {
      for (const state of await workerStates(this.deps.journal.root)) {
        for (const issue of state.active) this.autonomous.add(keyOf(issue))
      }
    } catch {
      // worker state is best effort; the normal poll still works
    }
  }

  /**
   * Which issues a worker owns and how many of its sessions may run at once.
   * `maxWorking` has always been a selection throttle in the worker; the owner also
   * uses it as a hard cap so a resumed or label-driven issue cannot create one more
   * live session than the worker was configured to run.
   */
  private async workerGate(): Promise<Map<string, { worker: string; maxWorking: number }>> {
    const now = this.clock().getTime()
    if (this.workerGateCache && now - this.workerGateCache.at < WORKER_GATE_TTL_MS) {
      return this.workerGateCache.owners
    }
    const owners = new Map<string, { worker: string; maxWorking: number }>()
    try {
      for (const state of await workerStates(this.deps.journal.root)) {
        let config: Awaited<ReturnType<typeof loadWorkerConfig>>
        try {
          config = await loadWorkerConfig(state.name)
        } catch {
          continue
        }
        if (config.role !== 'issues') continue
        for (const issue of state.active) {
          owners.set(keyOf(issue), { worker: state.name, maxWorking: config.maxWorking })
        }
      }
    } catch {
      // Worker state is best effort; an unreadable file must not stop the owner.
    }
    this.workerGateCache = { at: now, owners }
    return owners
  }

  /** The owning worker and its live-session count when the cap is reached. */
  private async workerCapacity(
    ref: IssueRef,
    continuing = false,
  ): Promise<{ worker: string; working: number; maxWorking: number; continuation?: boolean; restart?: boolean } | undefined> {
    const owners = await this.workerGate()
    let owner = owners.get(keyOf(ref))
    // A worker claims a new pick before it asks the owner to start it. The pick
    // joins the active list after the request returns, so consult its claim too
    // while a continuation is waiting for that worker.
    if (!owner && this.quotaContinuations.size > 0) {
      const claim = await readClaim(this.deps.journal.root, ref)
      if (claim?.role === 'issues' && Date.parse(claim.expiresAt) > this.clock().getTime()) {
        owner = [...owners.values()].find(({ worker }) => worker === claim.worker)
      }
    }
    if (!owner) return undefined
    let working = 0
    for (const live of this.liveRuns.values()) {
      if (owners.get(keyOf(live.ref))?.worker === owner.worker) working += 1
    }
    const continuation = !continuing && [...this.quotaContinuations.keys()].some((key) => owners.get(key)?.worker === owner.worker)
    // A run a restart cut off keeps its worker's slot: new work waits, and older cut-off runs go first.
    const own = this.restartResumes.get(keyOf(ref))
    const restart = [...this.restartResumes.entries()].some(
      ([key, entry]) => key !== keyOf(ref) && owners.get(key)?.worker === owner.worker && (!own || entry.startedAt < own.startedAt),
    )
    return working >= owner.maxWorking || continuation || restart ? { ...owner, working, continuation, restart } : undefined
  }

  private queuedStatus(
    stage: string | undefined,
    capacity: { worker: string; working: number; maxWorking: number; continuation?: boolean; restart?: boolean },
  ): IssueStatus {
    return {
      status: 'queued',
      color: 'yellow',
      ...(stage ? { stage } : {}),
      reason: capacity.continuation
        ? `waiting for worker ${capacity.worker} to continue an in-progress stage on its fallback`
        : capacity.restart && capacity.working < capacity.maxWorking
          ? `waiting for worker ${capacity.worker} to resume a stage the restart cut off`
          : `waiting for a free session on worker ${capacity.worker} (${capacity.working}/${capacity.maxWorking} running)`,
    }
  }

  /**
   * A stage session writes its handoff label before it exits (run notes and cleanup
   * follow). Report that window so the console can say the stage is handed off and
   * the process is still finishing, instead of appearing stuck.
   */
  private handoffOf(
    repo: ResolvedRepo,
    snapshot: Snapshot,
    runs: RunMeta[],
    liveIds: Set<string>,
  ): { runId: string; to: string } | undefined {
    const live = runs.filter((run) => liveIds.has(run.runId) && run.stage !== undefined)
    if (live.length !== 1) return undefined
    const run = live[0]
    const stage = run.stage ? stageByName(repo.pipeline, run.stage) : undefined
    if (!stage) return undefined
    const next = repo.pipeline.stages.find(
      (candidate) => candidate.name !== stage.name && snapshot.labels.includes(candidate.label),
    )
    if (next) return { runId: run.runId, to: next.name }
    if (snapshot.labels.includes(repo.pipeline.labels.done)) return { runId: run.runId, to: 'ready for review' }
    return undefined
  }

  /**
   * An interactive stage session stays at its prompt after it finishes, so when the stage label moved
   * on (the session handed off, or a person or a PM moved it) the issue would look "running" for ever
   * and the next stage would never start. Once the session has been quiet, close it.
   */
  private async closeIdleHandedOffSession(ref: IssueRef, run: RunMeta, to: string, handoffAt: string): Promise<void> {
    if (run.kind === 'headless' && run.endedAt === undefined) {
      const handedOffAt = Date.parse(handoffAt)
      if (!Number.isFinite(handedOffAt) || this.clock().getTime() - handedOffAt < HEADLESS_AFTER_HANDOFF_MS) return
      if (this.closedAfterHandoff.has(run.runId) || run.pid === undefined) return
      this.closedAfterHandoff.add(run.runId)
      try {
        // Not `stop`: that marks the run as stopped by a person. The GitHub labels already say it was handed off.
        process.kill(run.pid, 'SIGTERM')
      } catch {
        // already gone
      }
      await appendAudit(this.deps.journal.root, {
        actor: 'owner',
        type: 'run.closed-after-handoff',
        issue: keyOf(ref),
        ...(run.stage ? { stage: run.stage } : {}),
        message: `${run.stage ?? 'the stage'} moved on to ${to} ${Math.round(HEADLESS_AFTER_HANDOFF_MS / 60_000)} minutes ago and its session was still running, so it was ended to free its slot`,
      })
      return
    }
    if (run.kind !== 'interactive' || run.endedAt !== undefined) return
    const lastActivity = (await sessionLastActivity(run)) ?? 0
    const quietSince = Math.max(lastActivity, Date.parse(handoffAt))
    if (!Number.isFinite(quietSince) || this.clock().getTime() - quietSince < HANDED_OFF_IDLE_MS) return
    try {
      // Marked first, so the session is not taken for one that was cut off and resumed.
      await this.deps.journal.updateRun(ref, run.runId, { outcome: 'handed-off' })
      await this.deps.runner.stopDetachedSession(run.sessionId)
    } catch {
      // The tmux server may already be gone; the liveness check ends the run either way.
    }
    await appendAudit(this.deps.journal.root, {
      actor: 'owner',
      type: 'run.interactive-closed',
      issue: keyOf(ref),
      ...(run.stage ? { stage: run.stage } : {}),
      message: `${run.stage ?? 'the stage'} moved on to ${to} and its session was idle for ${Math.round(HANDED_OFF_IDLE_MS / 60_000)} minutes, so it was closed`,
    })
  }

  /**
   * Said once when the app comes back after being down a long time (a reboot of the computer, a crash it could not
   * restart from): the founders learn that work stopped and resumed, and for how long, when AI workers were on.
   */
  /**
   * Says something about the app itself in its own channel (`appChannel`), mentioning the people above the roles so
   * their phone rings; without that channel it goes nowhere but Notifications. Company channels are not used for it.
   */
  /** Edits the app channel's message `ts` (posted less than a day ago), else posts a new one; returns its ts. */
  private async upsertAppMessage(ts: string | undefined, postedAt: string | undefined, text: string, level: Severity = 1): Promise<string | undefined> {
    text = `${severityMark(level)} ${text}`
    const settings = await readNotificationSettings(this.deps.journal.root)
    const bot = readSlackBotToken()
    if (!settings.appChannel || !bot) return ts
    const api = this.deps.slackApi ?? slackApi(bot)
    const recent = postedAt && this.clock().getTime() - Date.parse(postedAt) < 24 * 3_600_000
    if (ts && recent) {
      const updated = await api('chat.update', { channel: settings.appChannel, ts, text }).catch(() => undefined)
      if (updated?.ok === true) return ts
    }
    const people = await readPeople(this.deps.journal.root)
    const mentions = people.people.map((person) => `<@${person.slackUserId}>`).join(' ')
    const posted = await api('chat.postMessage', { channel: settings.appChannel, text: `${mentions} ${text}`.trim() }).catch(() => undefined)
    return posted?.ok === true && typeof posted.ts === 'string' ? posted.ts : ts
  }

  private async postToApp(text: string, level: Severity = 1, mention = true): Promise<void> {
    text = `${severityMark(level)} ${text}`
    const settings = await readNotificationSettings(this.deps.journal.root)
    const bot = readSlackBotToken()
    if (!settings.appChannel || !bot) return
    const people = await readPeople(this.deps.journal.root)
    const mentions = mention ? people.people.map((person) => `<@${person.slackUserId}>`).join(' ') : ''
    await (this.deps.slackApi ?? slackApi(bot))('chat.postMessage', { channel: settings.appChannel, text: `${mentions} ${text}`.trim() }).catch(() => undefined)
  }

  /**
   * Warns in the app channel when a subscription's limit passes a threshold (80% and 90% by default), once per limit
   * window, so models or providers can be changed before work stops (`limits.ts`).
   */
  private async checkLimits(): Promise<void> {
    const interval = this.deps.limitsIntervalMs ?? 15 * 60_000
    if (interval <= 0) return
    const now = this.clock().getTime()
    if (now - this.limitsCheckedAt < interval) return
    this.limitsCheckedAt = now
    const root = this.deps.journal.root
    const settings = await readNotificationSettings(root)
    const thresholds = settings.limitAlerts ?? DEFAULT_LIMIT_ALERTS
    const told = await readLimitAlerts(root)
    let changed = false
    const reading = await readAllLimits(this.deps.config.profiles, root)
    await saveLimitsReading(root, reading).catch(() => undefined)
    for (const entry of reading) {
      for (const window of entry.windows) {
        const passed = thresholds.filter((threshold) => window.usedPercent >= threshold).pop()
        if (passed === undefined) continue
        const key = `${entry.profile}/${entry.account ?? ''}/${window.label}/${window.resetsAt ?? this.clock().toISOString().slice(0, 10)}/${passed}`
        if (told.includes(key)) continue
        told.push(key)
        changed = true
        const name = `${entry.profile}${entry.account ? ` · ${entry.account}` : ''}`
        const message = `${name}: ${window.label} limit at ${window.usedPercent}%${window.resetsAt ? ` (resets ${window.resetsAt.slice(0, 16).replace('T', ' ')} UTC)` : ''}. Change the model or provider of the work that uses it before it stops, or set a fallback (Settings → Fallbacks).`
        await appendAudit(root, { actor: 'owner', type: 'limit.near', message })
        await this.recordNotification({ kind: 'budget', title: `${name} near its limit`, message })
        await this.postToApp(message, passed >= 90 ? 2 : 1)
      }
    }
    if (changed) await writeLimitAlerts(root, told)
  }

  private async reportDowntime(): Promise<void> {
    const root = this.deps.journal.root
    const last = await readHeartbeat(root)
    const now = this.clock()
    if (!last || now.getTime() - Date.parse(last) < DOWN_ALERT_MS) return
    const hours = Math.round(((now.getTime() - Date.parse(last)) / 3_600_000) * 10) / 10
    const message = `The app was not running from ${last.slice(0, 16).replace('T', ' ')} to ${now.toISOString().slice(0, 16).replace('T', ' ')} UTC (about ${hours} h). It runs again.`
    await appendAudit(root, { actor: 'owner', type: 'owner.downtime', message })
    const working = (await workerStates(root)).some((worker) => worker.status === 'running' && aiWorking(worker))
    if (!working) return
    await this.recordNotification({ kind: 'escalation', title: 'The app was down', message })
    await this.postToApp(`${message} Work that was waiting resumes on its own.`, 3)
  }

  /**
   * `afterRecovery` runs once the journal is reconciled, before the first full poll: after a boot that poll reads every
   * issue from GitHub and can take many minutes, and requests and worker controllers must not wait for it.
   */
  async start(afterRecovery?: () => void | Promise<void>): Promise<void> {
    await this.reportDowntime().catch(() => undefined)
    this.halted = false
    await this.reconcile()
    await this.adoptWorkerAssignments()
    await afterRecovery?.()
    await this.pollAllSafely()
    this.pollTimer = setInterval(() => void this.pollAllSafely(true), this.deps.pollMs ?? 30_000)
    this.livenessTimer = setInterval(() => void this.checkLivenessSafely(), this.deps.livenessMs ?? 2_000)
    // Closed issues are untracked and therefore skipped by the active-only poll.
    this.archiveTimer = setInterval(() => void this.pollAllSafely(), this.deps.archivePollMs ?? 5 * 60_000)
    this.pmTimer = setInterval(() => void this.checkPmTriggers(), 15_000)
    this.meetingTimer = setInterval(() => void this.routeMeetings(), this.deps.meetingMs ?? 3_000)
    void this.checkPmTriggers()
  }

  /** Stops starting new runs (used by `run --once`); `start()` clears it. */
  stopStarting(): void {
    this.halted = true
  }

  async stop(): Promise<void> {
    this.slack?.stop()
    this.slack = undefined
    this.slackToken = undefined
    if (this.pollTimer) clearInterval(this.pollTimer)
    if (this.livenessTimer) clearInterval(this.livenessTimer)
    if (this.archiveTimer) clearInterval(this.archiveTimer)
    if (this.pmTimer) clearInterval(this.pmTimer)
    if (this.meetingTimer) clearInterval(this.meetingTimer)
    this.meetingTimer = undefined
    this.pollTimer = undefined
    this.livenessTimer = undefined
    this.archiveTimer = undefined
    this.pmTimer = undefined
  }

  /** §7.5: finish or adopt every journal run that has no `endedAt` yet. */
  async reconcile(): Promise<void> {
    for (const ref of await this.deps.journal.listIssueRefs()) {
      const { runs } = await this.deps.journal.listRuns(ref)
      for (const run of runs) {
        if (run.endedAt !== undefined) {
          if (this.outageOf(run)?.probe === liveKey(ref, run.runId)) {
            await this.handleStageQuota(ref, run)
          }
          continue
        }
        await this.adoptRun(ref, run)
      }
      const last = runs.filter((run) => run.kind !== 'generic').at(-1)
      // Cut off at an earlier start and not resumed yet (the slot was taken, the owner stopped again): still in line.
      if (last?.kind === 'headless' && last.outcome === 'interrupted' && last.result?.isError !== true) await this.noteRestartCut(ref, last)
      if (last?.outcome === 'failed' && (isUsageLimit(last) || isAuthFailure(last)) && this.outageOf(last) &&
          this.outageFallback(last) && this.deps.config.autoResume &&
          (await this.deps.journal.readIssue(ref.owner, ref.repo, ref.number))?.tracked) {
        this.quotaContinuations.set(keyOf(ref), { ref, runId: last.runId, restoreLabel: false })
      }
    }
    let quotaChanged = false
    for (const outage of this.providerQuota.values()) {
      if (typeof outage.probe === 'string' && !this.liveRuns.has(outage.probe)) {
        delete outage.probe
        quotaChanged = true
      }
    }
    if (quotaChanged) this.saveProviderQuota()
    const { runs: genericRuns } = await this.deps.journal.listGenericRuns()
    for (const run of genericRuns) {
      if (run.endedAt !== undefined) continue
      if (await this.deps.runner.isAlive(run)) {
        this.liveGeneric.set(run.runId, run)
        continue
      }
      await this.endLostGenericSession(run.runId, run)
    }
  }

  /**
   * A PM/advisor session whose process is gone without anyone ending it. When its last
   * turn did not finish (it died mid-turn, or the provider refused the request) it is
   * recorded as interrupted and, unless `autoResume` is off, resumed with its whole
   * conversation. A session that had answered and sat idle just ended, so it is left alone.
   */
  private async endLostGenericSession(runId: string, meta: RunMeta): Promise<void> {
    let current: RunMeta
    try {
      current = await this.deps.journal.readGenericRun(runId)
    } catch {
      return // a broken generic session is not fatal
    }
    if (current.endedAt !== undefined) return // a person (or a restart) already ended it
    if (current.harness === 'agy') {
      await this.endAgyTurn(current)
      return
    }
    const state = await sessionTurnState(meta)
    const interrupted = state === 'unfinished' || state === 'error'
    try {
      await this.deps.journal.updateGenericRun(runId, {
        endedAt: this.clock().toISOString(),
        ...(interrupted ? { outcome: 'interrupted' as const } : {}),
      })
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') this.emit({ type: 'error', message: (err as Error).message })
      return
    }
    if (!interrupted) return
    await appendAudit(this.deps.journal.root, {
      actor: 'owner',
      type: 'session.interrupted',
      message: `${meta.name}: its process ended mid-turn${this.deps.config.autoResume ? '; resuming it' : ' (auto-resume is off)'}`,
    })
    if (!this.deps.config.autoResume || !this.mayAutoResume(meta.sessionId)) return
    try {
      await this.resumeGeneric(runId)
    } catch (err) {
      await appendAudit(this.deps.journal.root, {
        actor: 'owner',
        type: 'session.resume-failed',
        message: `${meta.name}: ${(err as Error).message}`,
      })
    }
  }

  /**
   * Gives an agy session a message (`agy.ts`): during a turn it waits for the turn's end (`endAgyTurn`); otherwise the
   * conversation continues with it as the next turn. Returns the new run, if one started.
   */
  private async continueAgy(run: RunMeta, text: string): Promise<RunMeta | undefined> {
    if (run.endedAt === undefined && this.liveGeneric.has(run.runId)) {
      this.agyPending.set(run.runId, [...(this.agyPending.get(run.runId) ?? []), text])
      return undefined
    }
    return (await this.resumeGenericRun(run.runId, text)).meta
  }

  /**
   * An agy worker session's turn ended (its process exits after each turn, `agy.ts`). The conversation id is kept for
   * the next turn; a turn cut off before its result is resumed (as a Claude session would be); replies that came during
   * the turn are given now, in one next turn.
   */
  private async endAgyTurn(run: RunMeta): Promise<void> {
    const root = this.deps.journal.root
    // A try-out is a person's own terminal: when they close it, it is over.
    if (run.launch?.trial) {
      await this.deps.journal.updateGenericRun(run.runId, { endedAt: this.clock().toISOString(), outcome: 'completed' }).catch(() => undefined)
      return
    }
    const stream = await readFile(this.deps.runner.agyStreamPath(run.runId), 'utf8').catch(() => '')
    const result = parseAgyResult(stream)
    const conversation = agyConversationId(stream)
    const interrupted = !result
    await this.deps.journal.updateGenericRun(run.runId, {
      endedAt: this.clock().toISOString(),
      ...(conversation ? { conversationId: conversation } : {}),
      ...(result ? { result } : {}),
      outcome: interrupted ? 'interrupted' : result.isError ? 'failed' : 'completed',
    }).catch(() => undefined)
    if (result && providerErrorOf({ result }) && this.clock().getTime() - Date.parse(run.startedAt) < GENERIC_AT_ONCE_MS) {
      this.agyPending.delete(run.runId)
      await this.genericRefused({ ...run, result })
      return
    }
    if (run.launch?.look) {
      const handedOver = (await pendingHandovers(root)).some((handover) => handover.token === run.launch?.look)
      await this.tierOutcome(run, handedOver).catch(() => undefined)
    }
    const pending = this.agyPending.get(run.runId)
    this.agyPending.delete(run.runId)
    if (pending?.length) {
      await this.resumeGenericRun(run.runId, pending.join('\n\n')).catch((err: Error) => appendAudit(root, { actor: 'owner', type: 'session.resume-failed', message: `${run.name}: ${err.message}` }))
      return
    }
    if (!interrupted) return
    await appendAudit(root, { actor: 'owner', type: 'session.interrupted', message: `${run.name}: its turn ended without a result${this.deps.config.autoResume ? '; resuming it' : ' (auto-resume is off)'}` })
    if (!this.deps.config.autoResume || !this.mayAutoResume(run.sessionId)) return
    await this.resumeGenericRun(run.runId).catch((err: Error) => appendAudit(root, { actor: 'owner', type: 'session.resume-failed', message: `${run.name}: ${err.message}` }))
  }

  /**
   * A generic session its provider refused at once (e.g. a model out of quota): otherwise its open instance and
   * trigger would keep the item handled for ever. The outage is remembered,
   * and the job's instance and trigger are cleared, so the next check starts it again on a model with room.
   */
  private async genericRefused(run: RunMeta): Promise<void> {
    const root = this.deps.journal.root
    const kind = providerErrorOf(run)
    if (kind === 'limit' || kind === 'auth') await this.rememberQuota(undefined, run, kind).catch(() => undefined)
    // Under the launch lock, so the review check never writes back the trigger it read before; not awaited, so the
    // liveness check that found the ended turn does not wait for that check.
    void this.exclusive(async () => {
      for (const instance of await listInstances(root)) {
        if (instance.runId === run.runId && instance.state !== 'done') await closeInstance(root, instance.id, this.clock())
      }
      const issue = run.pmTrigger?.issue
      if (!issue) return
      const triggers = await readPmTriggers(root)
      if (!triggers.issues[issue]) return
      delete triggers.issues[issue]
      await writePmTriggers(root, triggers)
    }, 'clearing a refused session').catch(() => undefined)
    await appendAudit(root, {
      actor: 'owner',
      type: 'session.refused',
      ...(run.launch?.worker ? { worker: run.launch.worker } : {}),
      ...(run.pmTrigger ? { issue: run.pmTrigger.issue } : {}),
      message: `${run.name}: ${[run.profile, run.model].filter(Boolean).join(' · ')} refused it at once (${(run.result?.text ?? '').slice(0, 120)}); it starts again on a model with room`,
    })
  }

  /** At most three automatic resumes an hour per conversation, so a session that cannot run does not loop. */
  private mayAutoResume(sessionId: string): boolean {
    const now = this.clock().getTime()
    const recent = (this.autoResumes.get(sessionId) ?? []).filter((at) => now - at < 3_600_000)
    if (recent.length >= 3) return false
    this.autoResumes.set(sessionId, [...recent, now])
    return true
  }

  /**
   * A conversation the app resumed starts at an empty prompt. If its last turn was cut off,
   * tell it to carry on, once. A session that had finished its turn needs nothing.
   */
  private async continueResumedSession(meta: RunMeta): Promise<void> {
    if (!meta.resumeOf || meta.continuedAt) return
    const state = await sessionTurnState(meta)
    if (state === undefined) return
    meta.continuedAt = this.clock().toISOString()
    try {
      await this.deps.journal.updateGenericRun(meta.runId, { continuedAt: meta.continuedAt })
    } catch {
      // the nudge below is still right
    }
    if (state === 'idle') return
    this.nudge(meta.sessionId)
    await appendAudit(this.deps.journal.root, {
      actor: 'owner',
      type: 'session.continued',
      message: `${meta.name}: told the resumed conversation to carry on`,
    })
  }

  private async adoptRun(ref: IssueRef, run: RunMeta): Promise<void> {
    if (await this.deps.runner.isAlive(run)) {
      this.liveRuns.set(liveKey(ref, run.runId), { meta: run, ref })
      return
    }
    const repo = this.repoFor(ref)
    if (run.kind !== 'headless' || !repo) {
      try {
        await this.deps.journal.updateRun(ref, run.runId, { endedAt: this.clock().toISOString() })
      } catch {
        // ignored
      }
      // An interactive stage that was open when the computer restarted: continue the same conversation.
      if (this.deps.config.resumeAfterRestart && this.deps.config.autoResume) {
        await this.resumeAfterRestart(ref, run)
      }
      return
    }
    const finished = await this.deps.runner.finish(run, ref)
    this.invalidateBudget()
    await this.handleStageQuota(ref, finished)
    const stage = finished.stage ? stageByName(repo.pipeline, finished.stage) : undefined
    let snapshot: Snapshot | undefined
    try {
      snapshot = await this.deps.github.snapshot({ owner: ref.owner, name: ref.repo }, ref.number)
    } catch (err) {
      this.emit({ type: 'warning', ref, message: `gh failed: ${(err as Error).message}` })
    }
    if (!snapshot || !stage) return
    const startedAt = new Date(run.startedAt)
    const outcome = this.outcomeOf(finished, stage, repo, snapshot)
    try {
      await this.deps.journal.updateRun(ref, run.runId, { outcome })
    } catch {
      // ignored
    }
    // Its process ended mid-turn while the owner was not there (the machine stopped): resumed when its slot is free.
    if (outcome === 'interrupted' && !finished.result) await this.noteRestartCut(ref, finished)
    if (outcome === 'no-handoff' && !anyHandoffAfter(snapshot, repo.pipeline, startedAt)) {
      // A restart cut the session off: continue it, when the person asked the app to do that. The run is marked
      // interrupted so `resumeRun` finds it, and waits its turn for the worker's slot like the runs cut off mid-turn.
      if (this.deps.config.resumeAfterRestart && this.deps.config.autoResume) {
        try {
          await this.deps.journal.updateRun(ref, run.runId, { outcome: 'interrupted' })
          await this.noteRestartCut(ref, { ...finished, outcome: 'interrupted' })
          return
        } catch {
          // not marked: the repair below
        }
      }
      await this.repair(ref, repo, finished, snapshot)
    }
  }

  /** Puts a stage run the machine stopping cut off in line for its worker's next slot (tracked issues, auto-resume on). */
  private async noteRestartCut(ref: IssueRef, run: RunMeta): Promise<void> {
    if (!this.deps.config.autoResume) return
    if (!(await this.deps.journal.readIssue(ref.owner, ref.repo, ref.number))?.tracked) return
    this.restartResumes.set(keyOf(ref), { runId: run.runId, startedAt: run.startedAt })
  }

  /** Resumes the session of a run that a restart cut off, once (a failure is reported and falls through). */
  private async resumeAfterRestart(ref: IssueRef, run: RunMeta): Promise<boolean> {
    try {
      await this.resumeRun(ref)
      await appendAudit(this.deps.journal.root, {
        actor: 'owner',
        type: 'session.resumed-after-restart',
        issue: keyOf(ref),
        stage: run.stage,
        message: `${run.name}: the computer restarted while it ran; continued the same session`,
      })
      return true
    } catch (err) {
      await appendAudit(this.deps.journal.root, {
        actor: 'owner',
        type: 'session.resume-failed',
        issue: keyOf(ref),
        stage: run.stage,
        message: `${run.name}: could not continue after the restart (${(err as Error).message})`,
      })
      return false
    }
  }

  /** Polls every listed issue, or with `activeOnly` just those the loop still works on. */
  async pollAll(activeOnly = false): Promise<void> {
    const reload = reloadUserConfig(this.deps.config)
    if (reload.error) this.emit({ type: 'error', message: `config not reloaded: ${reload.error}` })
    await this.checkLiveness()
    await this.watchLiveSessionErrors().catch((err: Error) => this.emit({ type: 'error', message: `session watch: ${err.message}` }))
    await this.closeIdleAutomatedSessions().catch((err: Error) => this.emit({ type: 'warning', message: `idle sessions: ${err.message}` }))
    await this.sweepSlack().catch((err: Error) => this.emit({ type: 'warning', message: `slack sweep: ${err.message}` }))
    await this.updateWaitingList().catch((err: Error) => this.emit({ type: 'warning', message: `waiting list: ${err.message}` }))
    await this.memoryGuard().catch(() => undefined)
    await this.diskGuard().catch((err: Error) => this.emit({ type: 'warning', message: `disk guard: ${err.message}` }))
    await this.archiveInstances().catch((err: Error) => this.emit({ type: 'warning', message: `instance archive: ${err.message}` }))
    await this.dailyHealth().catch((err: Error) => this.emit({ type: 'warning', message: `health line: ${err.message}` }))
    await this.reconcileEscalations().catch((err: Error) => this.emit({ type: 'warning', message: `escalation answers: ${err.message}` }))
    await this.cleanOldEscalations().catch((err: Error) => this.emit({ type: 'warning', message: `escalation cleanup: ${err.message}` }))
    await this.actOnHandovers().catch((err: Error) => this.emit({ type: 'warning', message: `looks: ${err.message}` }))
    const refs = await this.deps.journal.listIssueRefs()
    // Quota continuations first, then the runs a restart cut off, oldest first: each takes its worker's next slot.
    const rank = (ref: IssueRef): [number, string] => {
      const key = keyOf(ref)
      if (this.quotaContinuations.has(key)) return [0, '']
      const cut = this.restartResumes.get(key)
      return cut ? [1, cut.startedAt] : [2, '']
    }
    refs.sort((a, b) => {
      const [ra, sa] = rank(a)
      const [rb, sb] = rank(b)
      return ra - rb || sa.localeCompare(sb)
    })
    for (const ref of refs) {
      if (activeOnly && !(await this.isActive(ref))) continue
      await this.pollIssue(ref)
    }
  }

  private async isActive(ref: IssueRef): Promise<boolean> {
    const key = keyOf(ref)
    if (this.liveRunIds(ref).length > 0 || this.pendingRepairs.has(key) || this.unclassified.has(key)) return true
    return (await this.deps.journal.readIssue(ref.owner, ref.repo, ref.number))?.tracked === true
  }

  private async pollAllSafely(activeOnly = false): Promise<void> {
    if (this.polling) return
    this.polling = true
    try {
      await writeHeartbeat(this.deps.journal.root, this.clock()).catch(() => undefined)
      await this.refreshPersonHeld()
      await this.pollAll(activeOnly)
      await this.drainQueued().catch((err) => this.emit({ type: 'error', message: (err as Error).message }))
    } catch (err) {
      this.emit({ type: 'error', message: (err as Error).message })
    } finally {
      this.polling = false
    }
  }

  private async checkLivenessSafely(): Promise<void> {
    try {
      await this.checkLiveness()
    } catch (err) {
      this.emit({ type: 'error', message: (err as Error).message })
    }
  }

  private readonly quietChecked = new Map<string, number>()

  /**
   * A stage session that has given its result and handed off or put its item in waiting, but stays alive because a
   * server it started in the background (a dev server) still runs, is ended after 5 quiet minutes. Otherwise it
   * counts as running for ever and an answer on the issue never wakes it.
   */
  private async endIfOnlyBackgroundLeft(live: { ref: IssueRef; meta: RunMeta }): Promise<void> {
    if (live.meta.kind !== 'headless' || live.meta.harness === 'agy' || live.meta.pid === undefined) return
    const now = this.clock().getTime()
    if (now - (this.quietChecked.get(live.meta.runId) ?? 0) < 60_000) return
    this.quietChecked.set(live.meta.runId, now)
    const status = this.views.get(keyOf(live.ref))?.status
    // Its item waits, or moved to another stage: the session's work is over.
    const labels = status?.status === 'blocked' || status?.waitingLabel !== undefined || (status?.stage !== undefined && status.stage !== live.meta.stage)
    if (!labels) return
    const path = this.deps.journal.streamPath(live.ref.owner, live.ref.repo, live.ref.number, live.meta.runId)
    const info = await stat(path).catch(() => undefined)
    if (!info || now - info.mtimeMs < 5 * 60_000) return
    const stream = await this.deps.journal.readStream(live.ref, live.meta.runId).catch(() => '')
    if (!/"type":"result"/.test(stream)) return
    try {
      process.kill(live.meta.pid, 'SIGTERM')
    } catch {
      return
    }
    await appendAudit(this.deps.journal.root, { actor: 'owner', type: 'run.ended-after-result', issue: keyOf(live.ref), stage: live.meta.stage, message: 'the session had given its result and only a background task kept it alive; ended so an answer can wake it' })
  }

  /** Every 2 seconds (§7.2 step 4): finish runs whose process is gone. */
  async checkLiveness(): Promise<void> {
    if (this.checking) return
    this.checking = true
    try {
      let endedStageRun = false
      for (const [runId, live] of [...this.liveRuns.entries()]) {
        if (await this.deps.runner.isAlive(live.meta)) {
          await this.endIfOnlyBackgroundLeft(live).catch(() => undefined)
          continue
        }
        endedStageRun = true
        const key = keyOf(live.ref)
        this.finishing.add(key)
        try {
          // The finish, the classification and the repair are one critical
          // section with the polls, so a poll never acts on a half-repaired issue.
          await this.withIssueLock(live.ref, async () => {
            if (live.meta.kind === 'headless') {
              const finished = await this.deps.runner.finish(live.meta, live.ref)
              this.invalidateBudget()
              await this.handleEndedRun(live.ref, finished)
            } else {
              await this.deps.journal.updateRun(live.ref, live.meta.runId, { endedAt: this.clock().toISOString() })
            }
          })
        } catch (err) {
          this.emit({ type: 'error', ref: live.ref, message: (err as Error).message })
        } finally {
          this.liveRuns.delete(runId)
          this.finishing.delete(key)
        }
        await this.pollIssue(live.ref)
      }
      // A finished stage session frees its worker's slot. Poll queued issues now,
      // rather than waiting for the next 30 s cycle, so a queued stage starts at once.
      if (endedStageRun) {
        for (const { ref } of this.quotaContinuations.values()) await this.pollIssue(ref)
        for (const view of [...this.views.values()]) {
          if (view.status.status === 'queued') await this.pollIssue(view.ref)
        }
      }
      for (const [runId, meta] of [...this.liveGeneric.entries()]) {
        if (await this.deps.runner.isAlive(meta)) continue
        this.liveGeneric.delete(runId)
        await this.endLostGenericSession(runId, meta)
      }
    } finally {
      this.checking = false
    }
  }

  private async handleEndedRun(ref: IssueRef, finished: RunMeta): Promise<void> {
    await this.handleStageQuota(ref, finished)
    const repo = this.repoFor(ref)
    if (!repo) return
    let snapshot: Snapshot | undefined
    try {
      snapshot = await this.deps.github.snapshot({ owner: ref.owner, name: ref.repo }, ref.number)
    } catch (err) {
      this.emit({ type: 'warning', ref, message: `gh failed: ${(err as Error).message}` })
    }
    if (!snapshot) {
      // A failed gh call never changes state: classify at the next poll (§7.1).
      const key = keyOf(ref)
      this.unclassified.set(key, [...(this.unclassified.get(key) ?? []), { run: finished, ref }])
      return
    }
    await this.classifyEndedRun(ref, repo, finished, snapshot)
  }

  private async classifyEndedRun(
    ref: IssueRef,
    repo: ResolvedRepo,
    finished: RunMeta,
    snapshot: Snapshot,
  ): Promise<Outcome> {
    const stage = finished.stage ? stageByName(repo.pipeline, finished.stage) : undefined
    const outcome = this.outcomeOf(finished, stage, repo, snapshot)
    try {
      await this.deps.journal.updateRun(ref, finished.runId, { outcome })
    } catch {
      // ignored
    }
    this.emit({ type: 'run-ended', ref, runId: finished.runId, outcome })
    if (outcome === 'no-handoff' && stage) await this.repair(ref, repo, finished, snapshot)
    return outcome
  }

  private async handleStageQuota(ref: IssueRef, finished: RunMeta): Promise<void> {
    // A lapsed access token is retried once on the same provider (`retryKindOf`), not marked out.
    if (await this.firstExpiredToken(ref, finished)) {
      await this.finishQuotaProbe(ref, finished)
      return
    }
    if (isUsageLimit(finished) || isAuthFailure(finished)) {
      const target = await this.switchStageAccount(ref, finished)
      // No account works: the provider (out of quota, or its login rejected) is remembered as out and the stage
      // continues on the configured fallback.
      if (!target) await this.rememberQuota(ref, finished, isUsageLimit(finished) ? 'limit' : 'auth')
      else await this.finishQuotaProbe(ref, finished)
      if (!target && this.outageFallback(finished) && this.deps.config.autoResume && finished.stage) {
        this.quotaContinuations.set(keyOf(ref), { ref, runId: finished.runId, restoreLabel: false })
      } else {
        await this.pauseForUsageLimit(ref, finished)
      }
      if (target) {
        const timer = setTimeout(() => void this.resumeOrContinue(ref, { automatic: true }).catch(() => undefined), 1000)
        timer.unref()
      }
    } else {
      await this.finishQuotaProbe(ref, finished)
    }
  }

  /** A stage run hit a usage limit or had its key rejected: move to a working account and continue the issue. */
  private async switchStageAccount(ref: IssueRef, run: RunMeta): Promise<string | undefined> {
    const profileName = run.profile
    const profile = profileName ? this.deps.config.profiles[profileName] : undefined
    if (!profileName || !profile || Object.keys(profile.accounts ?? {}).length < 1) return
    const used = run.account
    return failoverAccount({
      root: this.deps.journal.root,
      profileName,
      profile,
      used,
      why: `account ${used ?? 'in use'} ${isAuthFailure(run) ? 'was rejected' : 'reached its limit'}`,
      now: this.clock().getTime(),
      issue: keyOf(ref),
    })
  }

  /**
   * A live session keeps the key it started with, so when its transcript ends on a usage
   * limit or a rejected key it cannot recover by itself. Move to a working account and
   * restart it with `--resume`, which keeps the conversation, then tell it to carry on.
   * PM/advisor sessions and interactive stage sessions are both covered. At most three
   * restarts an hour per session so a broken setup cannot loop.
   */
  /**
   * A look that found work handed it over (`looks.ts`): the look is ended and the same step starts on the worker's
   * normal model, told what the look found. A look whose worker or project is gone is dropped.
   */
  private async actOnHandovers(): Promise<void> {
    const root = this.deps.journal.root
    await pruneLooks(root, this.clock()).catch(() => undefined)
    for (const handover of await pendingHandovers(root)) {
      const look = await readLook(root, handover.token)
      if (!look) {
        await finishLook(root, handover.token)
        continue
      }
      const factory = await readFactory(root)
      const project = findProject(factory, look.projectId)
      const config = await loadWorkerConfig(look.worker).catch(() => undefined)
      const run = [...this.liveGeneric.values()].find((meta) => meta.launch?.look === look.token && meta.endedAt === undefined)
      if (run) {
        try {
          await this.deps.runner.stopDetachedSession(run.sessionId)
        } catch {
          // already gone
        }
        this.liveGeneric.delete(run.runId)
        await this.deps.journal.updateGenericRun(run.runId, { endedAt: this.clock().toISOString(), outcome: 'completed' }).catch(() => undefined)
        await this.tierOutcome(run, true).catch(() => undefined)
      }
      for (const instance of await listInstances(root)) {
        if (instance.worker === look.worker && instance.key === look.key && instance.state !== 'done' && (!run || instance.runId === run.runId)) await closeInstance(root, instance.id).catch(() => undefined)
      }
      await finishLook(root, look.token)
      if (!project || !config) continue
      const team = project.teams.find((entry) => entry.id === look.teamId)
      const launched = await this.launchManagerStep({
        manager: look.worker,
        managerConfig: config,
        managerSettings: team?.settings?.manager,
        project,
        teamId: look.teamId,
        match: look.match as NonNullable<ReturnType<typeof pipelineFor>>,
        key: look.key,
        sessionName: `${look.sessionName} · work`,
        cwd: look.cwd,
        context: look.context,
        extraPrompt: handoverPrompt(handover.what),
      })
      await appendAudit(root, { actor: 'owner', worker: look.worker, type: 'look.handed-over', message: `${look.sessionName}: the look found work (${launched} on the normal model): ${handover.what.slice(0, 200)}` })
    }
  }

  /**
   * A session the app started for an AI-driven worker (a Slack request, a review, a team event) stays open at its
   * prompt after its answer. Nobody types into it, so once its turn has finished and it has been quiet for ten minutes it
   * is ended; a later reply in its thread resumes the same conversation. Meeting sessions end with their meeting, and a
   * session a person started (a role a person holds) is theirs to end.
   */
  private async closeIdleAutomatedSessions(): Promise<void> {
    const states = await workerStates(this.deps.journal.root)
    for (const run of [...this.liveGeneric.values()]) {
      if (run.endedAt !== undefined || !run.launch?.worker || run.launch.meeting) continue
      const worker = states.find((entry) => entry.name === run.launch?.worker)
      if (!worker || worker.driver === 'person') continue
      if ((await sessionTurnState(run).catch(() => undefined)) !== 'idle') continue
      const last = (await sessionLastActivity(run).catch(() => undefined)) ?? Date.parse(run.startedAt)
      if (this.clock().getTime() - last < AUTOMATED_IDLE_CLOSE_MS) continue
      try {
        await this.deps.runner.stopDetachedSession(run.sessionId)
      } catch {
        // already gone
      }
      this.liveGeneric.delete(run.runId)
      await this.deps.journal.updateGenericRun(run.runId, { endedAt: this.clock().toISOString(), outcome: 'completed' }).catch(() => undefined)
      await this.tierOutcome(run, false).catch(() => undefined)
      // A team event (next work, attention, daily note) has no conversation to come back to: its instance is done.
      for (const instance of await listInstances(this.deps.journal.root)) {
        if (instance.runId === run.runId && instance.state !== 'done' && /^(next-work|attention|daily-note):/.test(instance.key)) await closeInstance(this.deps.journal.root, instance.id).catch(() => undefined)
      }
      await appendAudit(this.deps.journal.root, { actor: 'owner', worker: run.launch.worker, type: 'session.idle-closed', message: `${run.name}: answered and quiet for ${Math.round(AUTOMATED_IDLE_CLOSE_MS / 60_000)} minutes; a reply resumes it` })
    }
  }

  private async watchLiveSessionErrors(): Promise<void> {
    const now = this.clock().getTime()
    const sessions: { meta: RunMeta; ref?: IssueRef }[] = [
      ...[...this.liveGeneric.values()].map((meta) => ({ meta })),
      ...[...this.liveRuns.values()].filter((live) => live.meta.kind === 'interactive').map((live) => ({ meta: live.meta, ref: live.ref })),
    ]
    // One stuck session must never stop the others from being looked at.
    for (const { meta, ref } of sessions) {
      await this.watchOneSession(meta, ref, now).catch((err: Error) =>
        this.emit({ type: 'error', message: `session watch ${meta.name}: ${err.message}` }),
      )
    }
  }

  private async watchOneSession(meta: RunMeta, ref: IssueRef | undefined, now: number): Promise<void> {
    const state = this.apiErrorWatch.get(meta.runId) ?? { checkedAt: 0, restarts: [], waitUntil: 0, waiting: false, nudges: 0 }
    this.apiErrorWatch.set(meta.runId, state)
    if (now - state.checkedAt < 20_000) return
    state.checkedAt = now
    const profile = meta.profile ? this.deps.config.profiles[meta.profile] : undefined
    const hasAccounts = Object.keys(profile?.accounts ?? {}).length > 0
    const handledSince = Math.max(Date.parse(meta.startedAt), state.restarts[state.restarts.length - 1] ?? 0, state.lastNudge ?? 0)
    const error = await sessionApiError(meta)
    if (!error || error.kind === 'other' || error.at <= handledSince) {
      state.waiting = false
      state.waitUntil = 0
      if (!ref && state.lastNudge === undefined) await this.continueResumedSession(meta)
      return
    }
    if (now < state.waitUntil) return
    // The API could not be reached (e.g. EAI_AGAIN): transient. The same session is told to carry on after a short wait, once the
    // network is back, with a longer wait each time.
    if (error.kind === 'network') {
      if (!state.waiting) {
        state.waiting = true
        state.waitUntil = now + TRANSIENT_RETRY_DELAYS_MS[Math.min(state.nudges, TRANSIENT_RETRY_DELAYS_MS.length - 1)]
        return
      }
      if (state.nudges >= MAX_NETWORK_NUDGES) return
      if (!(await this.networkUp())) {
        state.waitUntil = now + 30_000
        return
      }
      state.nudges += 1
      state.lastNudge = now
      state.waiting = false
      state.waitUntil = 0
      this.nudge(meta.sessionId)
      await appendAudit(this.deps.journal.root, { actor: 'owner', type: 'session.continued', message: `${meta.name}: could not reach its API; the network is back, told it to carry on` })
      return
    }
    const kind = error.kind === 'expired' ? 'auth' as const : error.kind
    // A lapsed access token is refreshed by the next request: the same session is told to carry on once, after a
    // short wait. Refused again after that, it is a rejected login.
    if (error.kind === 'expired' && !state.tokenRetried) {
      if (!state.waiting) {
        state.waiting = true
        state.waitUntil = now + TRANSIENT_RETRY_DELAYS_MS[0]
        return
      }
      state.tokenRetried = true
      state.lastNudge = now
      state.waiting = false
      state.waitUntil = 0
      this.nudge(meta.sessionId)
      return
    }

    const resetRetryAt = error.resetsAt === undefined ? undefined : error.resetsAt + 30_000
    // Its provider rejects the login and there is no other account: it starts again on the fallback.
    if (kind === 'auth' && !hasAccounts && await this.sessionOnFallback(meta, ref)) return
    // A stage on a limit whose provider is out until a reset far away continues on the fallback instead of waiting.
    const farReset = kind === 'limit' && ref !== undefined && (this.outageOf(meta)?.retryAt ?? 0) - now > LIMIT_WAIT_MS
    if (farReset && !hasAccounts && await this.stageSessionOnFallback(meta, ref, 'limit')) return
    if (!hasAccounts || !meta.profile || !profile || (state.waiting && resetRetryAt !== undefined)) {
      // The session has no alternative account, or we waited for its account to reset.
      if (kind !== 'limit' || state.nudges >= 12) return
      if (!state.waiting) {
        state.waiting = true
        state.waitUntil = resetRetryAt ?? now + LIMIT_WAIT_MS
        await appendAudit(this.deps.journal.root, {
          actor: 'owner',
          type: 'session.waiting',
          message: `${meta.name}: reached its limit and its profile has no other account; trying again in ${Math.max(0, Math.round((state.waitUntil - now) / 60_000))} minutes`,
        })
        return
      }
      state.nudges += 1
      state.lastNudge = now
      state.waiting = false
      state.waitUntil = 0
      this.nudge(meta.sessionId)
      return
    }

    state.restarts = state.restarts.filter((at) => now - at < 3_600_000)
    if (state.restarts.length >= 3) return
    try {
      await this.recoverLiveSession(meta, ref, kind, false)
      state.restarts.push(now)
      state.waiting = false
    } catch (err) {
      if (kind === 'auth' && await this.sessionOnFallback(meta, ref)) return
      if (farReset && await this.stageSessionOnFallback(meta, ref, 'limit')) return
      // No account has room right now: wait for the earliest reset instead of trying every poll.
      state.waitUntil = resetRetryAt ?? now + (await limitWaitMs(profile, now))
      if (!state.waiting) {
        state.waiting = true
        await appendAudit(this.deps.journal.root, {
          actor: 'owner',
          type: 'session.waiting',
          message: `${meta.name}: ${(err as Error).message}; trying again in ${Math.max(1, Math.round((state.waitUntil - now) / 60_000))} minutes`,
        })
      }
    }
  }

  /**
   * A live session whose provider rejected its login, with no account that works: the provider is remembered as out
   * (the app is told once), and a generic session starts again on the configured fallback, with its first prompt.
   * An interactive stage session continues its stage there (`stageSessionOnFallback`). Returns whether it was moved.
   */
  private async sessionOnFallback(meta: RunMeta, ref: IssueRef | undefined): Promise<boolean> {
    await this.rememberQuota(ref, meta, 'auth')
    if (ref) return this.stageSessionOnFallback(meta, ref, 'auth')
    const fallback = this.outageFallback(meta)
    if (!fallback || meta.kind !== 'generic') return false
    try {
      await this.deps.runner.stopDetachedSession(meta.sessionId)
    } catch {
      // the tmux server may already be gone
    }
    this.liveGeneric.delete(meta.runId)
    await this.deps.journal.updateGenericRun(meta.runId, { endedAt: this.clock().toISOString(), outcome: 'stopped' })
    await this.launchGeneric({
      name: meta.name,
      cwd: meta.cwd,
      profile: fallback.profile,
      ...(fallback.model ? { model: fallback.model } : {}),
      ...(fallback.effort ? { effort: fallback.effort } : {}),
      ...(meta.permissionMode ? { permissionMode: meta.permissionMode } : {}),
      ...(meta.project ? { project: meta.project } : {}),
      ...(meta.team ? { team: meta.team } : {}),
      ...(meta.launch ? { launch: meta.launch } : {}),
      ...(meta.pmTrigger ? { pmTrigger: meta.pmTrigger } : {}),
      prompt: [meta.prompt, AUTH_FALLBACK_NOTE].filter(Boolean).join('\n\n'),
    })
    await appendAudit(this.deps.journal.root, {
      actor: 'owner',
      type: 'session.fallback',
      ...(meta.launch?.worker ? { worker: meta.launch.worker } : {}),
      message: `${meta.name}: ${meta.profile} rejected the login; started again on ${fallback.profile} · ${fallback.model}`,
    })
    return true
  }

  /**
   * An interactive stage session whose provider is out (login rejected, or a limit far from its reset) with no account
   * that works: the session is stopped (its files are left as they are) and the stage becomes a quota continuation, so
   * it shows "continuing on" the fallback and starts there when its worker has a slot (`continueOnFallback`). The
   * label, holder and claim are not touched.
   */
  private async stageSessionOnFallback(meta: RunMeta, ref: IssueRef, kind: 'auth' | 'limit'): Promise<boolean> {
    const repo = this.repoFor(ref)
    const stage = repo && meta.stage ? stageByName(repo.pipeline, meta.stage) : undefined
    const fallback = this.outageFallback(meta)
    if (!this.deps.config.autoResume || meta.kind !== 'interactive' || !repo || !stage || !fallback) return false
    try {
      await this.deps.runner.stopDetachedSession(meta.sessionId)
    } catch {
      // the tmux server may already be gone
    }
    this.liveRuns.delete(liveKey(ref, meta.runId))
    await this.deps.journal.updateRun(ref, meta.runId, { endedAt: this.clock().toISOString(), fallbackFor: kind })
    this.quotaContinuations.set(keyOf(ref), { ref, runId: meta.runId, restoreLabel: false })
    await appendAudit(this.deps.journal.root, {
      actor: 'owner',
      type: 'session.fallback',
      issue: keyOf(ref),
      stage: stage.name,
      message: `${meta.name}: ${meta.profile} ${kind === 'auth' ? 'rejected the login' : 'is out until a reset far away'}; the stage continues on ${fallback.profile} · ${fallback.model}`,
    })
    await this.pollIssue(ref)
    return true
  }

  /** Moves one live session to a working account and resumes it. Returns what was done. */
  private async recoverLiveSession(meta: RunMeta, ref: IssueRef | undefined, kind: 'limit' | 'auth', force: boolean): Promise<string> {
    const profile = meta.profile ? this.deps.config.profiles[meta.profile] : undefined
    if (!meta.profile || !profile || Object.keys(profile.accounts ?? {}).length < 1) throw new Error('this session\'s profile has no accounts to switch to')
    const target = await failoverAccount({
      root: this.deps.journal.root,
      profileName: meta.profile,
      profile,
      used: meta.account,
      why: `${meta.name}: ${kind === 'auth' ? 'the key was rejected' : 'the account reached its limit'}`,
      now: this.clock().getTime(),
      session: meta.name,
      force,
    })
    if (target === undefined) throw new Error('no other account has room right now')
    try {
      if (ref) await this.restartInteractive(ref, meta, { automatic: !force })
      else await this.reconnectGeneric(meta.runId, { force: true })
    } catch (err) {
      await appendAudit(this.deps.journal.root, {
        actor: 'owner',
        type: 'account.failover-failed',
        message: `${meta.name}: could not restart on ${target}: ${(err as Error).message}`,
      })
      throw err
    }
    if (ref) {
      this.nudge(meta.sessionId)
    } else {
      const resumed = [...this.liveGeneric.values()].find((candidate) => candidate.resumeOf === meta.runId)
      if (resumed) await this.continueResumedSession(resumed)
    }
    return `${meta.name} resumed on account ${target}`
  }

  private async restartInteractive(ref: IssueRef, meta: RunMeta, options: { automatic: boolean }): Promise<void> {
    try {
      await this.deps.runner.stopDetachedSession(meta.sessionId)
    } catch {
      // the tmux server may already be gone
    }
    this.liveRuns.delete(liveKey(ref, meta.runId))
    await this.deps.journal.updateRun(ref, meta.runId, { endedAt: this.clock().toISOString() })
    await this.resumeRun(ref, options)
  }

  /** Tells a resumed session to carry on, once it shows its prompt. Fire and forget: the session is already resumed. */
  private async networkUp(): Promise<boolean> {
    if (this.deps.networkUp) return this.deps.networkUp().catch(() => false)
    return lookup('api.anthropic.com').then(() => true, () => false)
  }

  private nudge(sessionId: string): void {
    void this.deps.runner
      .nudgeDetached(sessionId, NUDGE_MESSAGE)
      .catch(() => undefined)
  }

  /**
   * One session recovery for a person: from a session's own screen. Works for a live
   * session stuck on an API error and for an issue whose last run ended on one.
   */
  async recoverSession(input: { runId?: string; ref?: IssueRef }): Promise<string> {
    if (input.runId) {
      const generic = [...this.liveGeneric.values()].find((meta) => meta.runId === input.runId)
      if (generic) return this.recoverLiveSession(generic, undefined, 'limit', true)
      const live = [...this.liveRuns.values()].find((entry) => entry.meta.runId === input.runId && entry.meta.kind === 'interactive')
      if (live) return this.recoverLiveSession(live.meta, live.ref, 'limit', true)
    }
    const ref = input.ref
    if (!ref) throw new Error('there is no live session to recover')
    const { runs } = await this.deps.journal.listRuns(ref)
    const last = runs[runs.length - 1]
    const profileName = last?.profile
    const profile = profileName ? this.deps.config.profiles[profileName] : undefined
    if (!last || !profileName || !profile || Object.keys(profile.accounts ?? {}).length < 1) throw new Error('this session\'s profile has no accounts to switch to')
    const target = await failoverAccount({
      root: this.deps.journal.root,
      profileName,
      profile,
      used: last.account,
      why: `${keyOf(ref)}: continued by a person after a failure`,
      now: this.clock().getTime(),
      issue: keyOf(ref),
      force: true,
    })
    if (target === undefined) throw new Error('no other account has room right now')
    await this.resumeOrContinue(ref)
    return `${keyOf(ref)} resumed on account ${target}`
  }

  /**
   * A provider usage/rate limit is not a task failure. Pause the issue so the
   * owner does not try it again; Continue clears the pause when the window resets.
   */
  private async pauseForUsageLimit(ref: IssueRef, run: RunMeta): Promise<void> {
    const entry = await this.deps.journal.readIssue(ref.owner, ref.repo, ref.number)
    if (!entry || entry.paused) return
    await this.deps.journal.writeIssue(ref.owner, ref.repo, ref.number, { ...entry, paused: true, pausedFor: 'usage-limit' })
    await appendAudit(this.deps.journal.root, {
      actor: 'owner',
      type: 'issue.usage-limit',
      issue: keyOf(ref),
      ...(run.stage ? { stage: run.stage } : {}),
      message: run.result?.text ?? 'the provider reported a usage limit',
    })
    const view = this.views.get(keyOf(ref))
    if (view) {
      this.setView({ ...view, status: { ...view.status, reason: run.result?.text ?? 'the provider reported a usage limit' } })
    }
  }

  /**
   * §7.4, plus the two outcomes that leave GitHub untouched so the session can be
   * resumed: `stopped` (the person stopped it) and `interrupted` (the process died
   * without a result line: a shutdown, a kill, a crash).
   */
  private outcomeOf(finished: RunMeta, stage: Stage | undefined, repo: ResolvedRepo, snapshot: Snapshot): Outcome {
    if (!stage) return 'no-handoff'
    const left = classifyOutcome(snapshot, stage, repo.pipeline, new Date(finished.startedAt))
    // A run its provider refused asked nothing: a waiting label still on is the earlier wait's, not a new question
    // (otherwise the item would wait for ever).
    if (left === 'needs-human' && providerErrorOf(finished) && !anyHandoffAfter(snapshot, repo.pipeline, new Date(finished.startedAt))) return 'failed'
    if (left !== 'no-handoff' && left !== 'declined') return left
    if (finished.stoppedByUser === true) return 'stopped'
    if (!finished.result) return 'interrupted'
    // An error the session reports itself (a usage limit, an API failure): nothing was
    // handed off and running it again at once would fail the same way. A network
    // failure is resumable, so it is classified as interrupted and retried with backoff.
    if (finished.result.isError) return isTransientFailure(finished) ? 'interrupted' : 'failed'
    return left
  }

  /** Posts the §7.4 repair: comment, stage label, needs-human label. */
  private async repair(ref: IssueRef, repo: ResolvedRepo, run: RunMeta, snapshot: Snapshot): Promise<boolean> {
    const stage = run.stage ? stageByName(repo.pipeline, run.stage) : undefined
    if (!stage) return false
    const key = keyOf(ref)
    const alreadyCommented = snapshot.comments.some(
      (comment) => comment.body.includes(run.sessionId) && comment.body.includes('softdev-manager: the '),
    )
    try {
      if (!alreadyCommented) {
        await this.deps.github.comment({ owner: ref.owner, name: ref.repo }, ref.number, repairComment(run, stage, repo.pipeline))
      }
      await this.putStageLabel(ref, repo, stage, { since: run.startedAt, type: 'label.added', message: 'put back after a run that did not hand off' })
      if (!snapshot.labels.includes(repo.pipeline.labels.repairWaiting)) {
        await this.addLabelLogged(ref, repo.pipeline.labels.repairWaiting, { type: 'label.added', stage: stage.name, message: 'the run did not hand off' })
      }
      this.pendingRepairs.delete(key)
      return true
    } catch (err) {
      const message = `repair failed: ${(err as Error).message}`
      this.emit({ type: 'error', ref, message })
      this.setWarning(ref, message)
      this.pendingRepairs.set(key, { run, ref })
      return false
    }
  }

  /** Serialises the work done for one issue (a poll, or a finish plus repair). */
  private async withIssueLock<T>(ref: IssueRef, task: () => Promise<T>): Promise<T> {
    const key = keyOf(ref)
    const previous = this.issueLocks.get(key) ?? Promise.resolve()
    let release: () => void = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const chained = previous.then(() => held)
    this.issueLocks.set(key, chained)
    await previous
    try {
      return await task()
    } finally {
      release()
      if (this.issueLocks.get(key) === chained) this.issueLocks.delete(key)
    }
  }

  /** Refresh an issue and act on its current stage. */
  async pollIssue(ref: IssueRef): Promise<void> {
    await this.withIssueLock(ref, async () => {
      await this.pollIssueLocked(ref)
      if (await this.maybeContinueOnFallback(ref)) await this.pollIssueLocked(ref)
    })
    await this.maybeRetryTransient(ref)
    await this.publishOwnerView()
  }

  /**
   * Publishes effective statuses (including transient WIP deferrals) for
   * read-only consumers. Best effort: the console falls back to cached labels.
   */
  private async publishOwnerView(): Promise<void> {
    const issues = this.viewState().map((view) => ({
      issue: keyOf(view.ref),
      title: view.title,
      tracked: view.tracked,
      ...(view.paused ? { paused: true } : {}),
      status: view.status.status,
      color: view.status.color,
      ...(view.handoff ? { handoff: view.handoff } : {}),
      ...(view.status.stage ? { stage: view.status.stage } : {}),
      ...(view.status.waitingLabel ? { waitingLabel: view.status.waitingLabel } : {}),
      ...(view.status.reason ? { reason: view.status.reason } : {}),
      ...(view.status.message ? { message: view.status.message } : {}),
      ...(view.status.attempt !== undefined ? { attempt: view.status.attempt } : {}),
      ...(view.status.quiet !== undefined ? { quiet: view.status.quiet } : {}),
      ...(view.status.runId ? { runId: view.status.runId } : {}),
      ...(view.status.blockers ? { blockers: view.status.blockers } : {}),
      ...(view.dependencies ? { dependencies: view.dependencies } : {}),
      ...(view.dependencyError ? { dependencyError: view.dependencyError } : {}),
      ...(view.warning ? { warning: view.warning } : {}),
      ...(view.lastPollAt ? { lastPollAt: view.lastPollAt } : {}),
      ...(view.timeline.length ? { timeline: view.timeline } : {}),
    }))
    try {
      await writeOwnerView(this.deps.journal.root, {
        version: 1,
        at: this.clock().toISOString(),
        pid: process.pid,
        issues,
      })
    } catch {
      // A failed audit snapshot must never affect the pipeline.
    }
  }

  private async pollIssueLocked(ref: IssueRef): Promise<void> {
    const repo = this.repoFor(ref)
    if (!repo) return
    let snapshot: Snapshot
    try {
      snapshot = await this.deps.github.snapshot({ owner: ref.owner, name: ref.repo }, ref.number)
    } catch (err) {
      const message = `gh failed: ${(err as Error).message}`
      this.emit({ type: 'warning', ref, message })
      this.setWarning(ref, message)
      return
    }

    const entry: IssueEntry = (await this.deps.journal.readIssue(ref.owner, ref.repo, ref.number)) ?? {
      tracked: false,
      paused: false,
      title: '',
      overrides: {},
    }
    if (entry.tracked) snapshot = await this.settleStageLabels(ref, repo, snapshot, entry)
    // Keep the last stage label even after the session removes it; the strip and
    // needs-human state use it when GitHub no longer names the stage.
    const previousLabels = entry.labels ? [...entry.labels] : []
    const stageLabels = snapshot.labels
      .map((label) => repo.pipeline.stages.find((stage) => stage.label === label))
      .filter((stage): stage is Stage => stage !== undefined)
    const lastStage = stageLabels.length === 1 ? stageLabels[0].name : undefined
    if (
      entry.state !== snapshot.state ||
      entry.title !== (snapshot.title ?? entry.title) ||
      JSON.stringify(entry.labels ?? []) !== JSON.stringify(snapshot.labels) ||
      (lastStage !== undefined && entry.lastStage !== lastStage)
    ) {
      Object.assign(entry, {
        state: snapshot.state,
        labels: [...snapshot.labels],
        title: snapshot.title ?? entry.title,
        ...(lastStage ? { lastStage } : {}),
      })
      await this.deps.journal.writeIssue(ref.owner, ref.repo, ref.number, entry)
    }
    // A person or PM changing a waiting label back to a stage is an explicit
    // "continue": clear a local pause and let the orchestration resume. Do not
    // clear on a normal stage-to-stage handoff from a paused in-flight run.
    const previousWaiting = previousLabels.some((label) => repo.pipeline.labels.waiting.includes(label))
    const waitingNow = snapshot.labels.some((label) => repo.pipeline.labels.waiting.includes(label))
    const doneNow = snapshot.labels.includes(repo.pipeline.labels.done)
    if (entry.paused && lastStage && !waitingNow && !doneNow && previousWaiting) {
      entry.paused = false
      delete entry.pausedFor
      await this.deps.journal.writeIssue(ref.owner, ref.repo, ref.number, entry)
      await appendAudit(this.deps.journal.root, {
        actor: 'user',
        type: 'issue.continued',
        issue: keyOf(ref),
        stage: lastStage,
        message: 'waiting label removed and a stage label set; cleared pause',
      })
    }
    const { runs, warnings } = await this.deps.journal.listRuns(ref)
    for (const warning of warnings) this.emit({ type: 'warning', ref, message: warning })

    const key = keyOf(ref)
    const pendingClassifications = this.unclassified.get(key)
    if (pendingClassifications) {
      this.unclassified.delete(key)
      for (const entry of pendingClassifications) {
        const outcome = await this.classifyEndedRun(ref, repo, entry.run, snapshot)
        const run = runs.find((candidate) => candidate.runId === entry.run.runId)
        if (run) run.outcome = outcome
      }
    }
    const pending = this.pendingRepairs.get(key)
    if (pending) {
      const stage = pending.run.stage ? stageByName(repo.pipeline, pending.run.stage) : undefined
      if (!stage || classifyOutcome(snapshot, stage, repo.pipeline, new Date(pending.run.startedAt)) !== 'no-handoff') {
        this.pendingRepairs.delete(key)
      } else if (await this.repair(ref, repo, pending.run, snapshot)) {
        try {
          snapshot = await this.deps.github.snapshot({ owner: ref.owner, name: ref.repo }, ref.number)
        } catch {
          // keep the older snapshot
        }
      }
    }

    if (this.finishing.has(key)) return
    const liveRunIds = new Set(this.liveRunIds(ref))
    const streamLastWriteAt = await this.streamWrites(ref, liveRunIds)
    const deriveOptions = {
      paused: entry.paused,
      streamLastWriteAt,
      ...(entry.lastStage ? { lastStage: entry.lastStage } : {}),
    }
    let status = deriveStatus(snapshot, repo.pipeline, runs, liveRunIds, this.clock(), this.deps.config.quietMinutes, deriveOptions)

    // Native GitHub dependencies only affect an issue that would otherwise be
    // startable. A manual pause, a waiting label, a live run or human review wins.
    let dependencyCheck: DependencyCheck | undefined
    if (snapshot.state !== 'CLOSED') {
      dependencyCheck = await this.dependencies.check({ owner: ref.owner, name: ref.repo }, ref.number)
      status = deriveStatus(snapshot, repo.pipeline, runs, liveRunIds, this.clock(), this.deps.config.quietMinutes, {
        ...deriveOptions,
        dependencies: dependencyCheck,
      })
      const held = status.status === 'dependency'
      const wasHeld = this.dependencyHeld.get(key) === true
      if (held && !wasHeld) {
        this.dependencyHeld.set(key, true)
        await appendAudit(this.deps.journal.root, {
          actor: 'owner',
          type: 'issue.dependency-held',
          issue: key,
          message: dependencyCheck.unknown
            ? `could not verify dependencies${dependencyCheck.error ? `: ${dependencyCheck.error}` : ''}`
            : `blocked by ${dependencyCheck.blockers.join(', ')}`,
          data: { blockers: dependencyCheck.blockers, unknown: dependencyCheck.unknown },
        })
      } else if (!held && wasHeld) {
        this.dependencyHeld.delete(key)
        await appendAudit(this.deps.journal.root, {
          actor: 'owner',
          type: 'issue.dependency-released',
          issue: key,
        })
      }
    } else {
      this.dependencyHeld.delete(key)
    }
    await this.restoreStageAfterBlocker(ref, repo, snapshot, entry, status).catch((err: Error) =>
      this.emit({ type: 'warning', ref, message: `could not give ${key} its stage back: ${err.message}` }),
    )

    const deferral = this.deferred.get(key)
    if (deferral && status.stage === deferral.stage && (status.status === 'ready' || status.status === 'deferred')) {
      status = { ...status, status: 'deferred', color: 'yellow', reason: deferral.reason }
    } else if (deferral) {
      this.deferred.delete(key)
    }
    // A reached budget only prevents a new stage. A session already running
    // finishes; the next poll sees the budget again.
    const budget = await this.currentBudget()
    if (budget?.exceeded && (status.status === 'ready' || status.status === 'deferred')) {
      this.noteBudgetReached(budget)
      status = {
        status: 'deferred',
        color: 'yellow',
        ...(status.stage ? { stage: status.stage } : {}),
        reason: budget.reason ?? 'usage budget reached',
      }
    }
    // maxWorking is a hard cap, not only a selection throttle: a label-driven or
    // resumed worker issue waits in `queued` instead of opening one more session.
    // The hold is derived, so it releases on the poll after a session ends.
    if (status.status === 'ready' || status.status === 'awaiting-you') {
      const capacity = await this.workerCapacity(ref)
      if (capacity) status = this.queuedStatus(status.stage, capacity)
    }
    const queued = status.status === 'queued'
    const wasQueued = this.queuedHeld.get(key) === true
    if (queued && !wasQueued) {
      this.queuedHeld.set(key, true)
      await appendAudit(this.deps.journal.root, {
        actor: 'owner',
        type: 'issue.queued',
        issue: key,
        ...(status.stage ? { stage: status.stage } : {}),
        message: status.reason ?? 'waiting for a free worker session',
      })
    } else if (!queued && wasQueued) {
      this.queuedHeld.delete(key)
      await appendAudit(this.deps.journal.root, {
        actor: 'owner',
        type: 'issue.queue-released',
        issue: key,
        ...(status.stage ? { stage: status.stage } : {}),
      })
    }
    const handoff = this.handoffOf(repo, snapshot, runs, liveRunIds)
    const liveKeys = new Set([...liveRunIds].map((runId) => liveKey(ref, runId)))
    let handoffView: IssueView['handoff']
    if (handoff) {
      const handoffKey = liveKey(ref, handoff.runId)
      const run = runs.find((candidate) => candidate.runId === handoff.runId)
      let at = this.handoffSince.get(handoffKey) ?? run?.handoffAt
      if (!at) {
        at = this.clock().toISOString()
        try {
          await this.deps.journal.updateRun(ref, handoff.runId, { handoffAt: at })
        } catch {
          // best effort: the view still shows the wait
        }
      }
      this.handoffSince.set(handoffKey, at)
      handoffView = { at, to: handoff.to }
      if (run) await this.closeIdleHandedOffSession(ref, run, handoff.to, at)
    }
    for (const stored of [...this.handoffSince.keys()]) {
      if (stored.startsWith(`${key}/`) && !liveKeys.has(stored)) this.handoffSince.delete(stored)
    }
    await this.noteTransientRetry(ref, repo, snapshot, status, runs, entry)
    const continuation = this.quotaContinuations.get(key)
    if (continuation && status.status === 'interrupted') {
      const run = runs.find((candidate) => candidate.runId === continuation.runId)
      const fallback = continuation.to ?? (run && this.outageFallback(run))
      if (fallback) status = { ...status, status: 'continuing', color: 'yellow', reason: `continuing on ${[fallback.profile, fallback.model].filter(Boolean).join(' · ')}` }
    }
    const view: IssueView = {
      ref,
      title: snapshot.title ?? entry.title,
      url: snapshot.url,
      tracked: entry.tracked,
      ...(entry.paused ? { paused: true } : {}),
      status,
      ...(handoffView ? { handoff: handoffView } : {}),
      ...(dependencyCheck && dependencyCheck.dependencies.length > 0
        ? { dependencies: dependencyCheck.dependencies }
        : {}),
      ...(dependencyCheck?.unknown && dependencyCheck.error ? { dependencyError: dependencyCheck.error } : {}),
      timeline: buildTimeline(snapshot, runs, repo.pipeline, this.clock()),
      lastPollAt: this.clock().toISOString(),
    }
    this.setView(view)

    if (!entry.tracked) return
    await this.act(ref, repo, snapshot, status, entry, runs)
  }

  /**
   * A session killed by a network/provider outage is resumable. Remember it and
   * retry with backoff while the stage label still points at that stage.
   */
  private async noteTransientRetry(
    ref: IssueRef,
    repo: ResolvedRepo,
    snapshot: Snapshot,
    status: IssueStatus,
    runs: RunMeta[],
    entry: IssueEntry,
  ): Promise<void> {
    const key = keyOf(ref)
    if (status.status === 'running') return
    if (!this.deps.config.autoResume || !entry.tracked || this.personHeld.has(key) || status.status !== 'interrupted' || !status.runId || !status.stage) {
      this.transientRetries.delete(key)
      this.quotaContinuations.delete(key)
      this.restartResumes.delete(key)
      return
    }
    if (this.restartResumes.get(key)?.runId !== status.runId) this.restartResumes.delete(key)
    const run = runs.find((candidate) => candidate.runId === status.runId)
    const stage = stageByName(repo.pipeline, status.stage)
    const kind = run ? await this.retryKindOf(ref, run) : undefined
    if (!run || !stage || !kind) {
      this.transientRetries.delete(key)
      this.quotaContinuations.delete(key)
      this.restartResumes.delete(key)
      return
    }
    let restoreLabel = false
    if (!snapshot.labels.includes(stage.label)) {
      restoreLabel =
        classifyOutcome(snapshot, stage, repo.pipeline, new Date(run.startedAt)) === 'no-handoff' &&
        (await this.stageLabelLostWithRun(ref, run, stage))
      if (!restoreLabel) {
        this.transientRetries.delete(key)
        this.quotaContinuations.delete(key)
        this.restartResumes.delete(key)
        return
      }
    }
    const choice = (isUsageLimit(run) || isAuthFailure(run) || run.fallbackFor) && this.outageOf(run)
      ? await this.retryChoice(ref, status.stage, run)
      : undefined
    if (choice?.to && !sameModel(choice.to, run)) {
      const previous = this.quotaContinuations.get(key)
      if (previous?.runId === run.runId) Object.assign(previous, { restoreLabel, to: choice.to })
      else this.quotaContinuations.set(key, { ref, runId: run.runId, restoreLabel, to: choice.to })
      this.transientRetries.delete(key)
      return
    }
    this.quotaContinuations.delete(key)
    const profile = run.profile ? this.deps.config.profiles[run.profile] : undefined
    // A fallback model is somewhere to move to, like another account: no waiting for the reset.
    const withAccounts = Object.keys(profile?.accounts ?? {}).length > 0 || Boolean(this.outageFallback(run))
    const previous = this.transientRetries.get(key)
    // Gaining or losing accounts (a Settings save) changes how soon a limit is worth trying.
    if (previous?.runId === run.runId && previous.withAccounts === withAccounts) return
    const attempts = previous && previous.stage === status.stage ? previous.attempts : 0
    const now = this.clock().getTime()
    // Every link of the stage's chain is out and no account to move to: wait for the earliest reset, launching
    // nothing that would fail at once.
    if (choice?.until !== undefined && !withAccounts) await this.allOutNotice(ref, run, status.stage, choice)
    const reset = choice?.until ?? this.outageOf(run)?.retryAt ?? now + LIMIT_WAIT_MS
    // A limit with an account to move to is tried at once; without one it waits for the reset.
    // A run the machine stopping cut off is resumed at once, when its slot is free.
    const delay =
      kind === 'limit' && !withAccounts
        ? Math.max(0, reset - now)
        : attempts === 0 && this.restartResumes.has(key)
          ? 0
          : TRANSIENT_RETRY_DELAYS_MS[Math.min(attempts, TRANSIENT_RETRY_DELAYS_MS.length - 1)]
    this.transientRetries.set(key, {
      runId: run.runId,
      stage: status.stage,
      attempts,
      nextAt: now + delay,
      kind,
      restoreLabel,
      withAccounts,
    })
  }

  /**
   * A stage starts by taking its own label off the issue and ends by handing off. A run that
   * died in between (a limit, a crash) leaves the issue with no stage label, which the owner
   * otherwise reads as a person's decision. It was the run's own doing when the label came
   * off inside the run's window and nobody changed any label after the run ended.
   */
  private async stageLabelLostWithRun(ref: IssueRef, run: RunMeta, stage: Stage): Promise<boolean> {
    if (run.endedAt === undefined) return false
    let events: Awaited<ReturnType<GitHub['labelEvents']>>
    try {
      events = await this.deps.github.labelEvents({ owner: ref.owner, name: ref.repo }, ref.number)
    } catch {
      return false // cannot prove it, so leave the decision to a person
    }
    const start = Date.parse(run.startedAt)
    const end = Date.parse(run.endedAt) + 60_000
    const last = events.filter((event) => event.label === stage.label).pop()
    if (!last || last.event !== 'unlabeled') return false
    const at = Date.parse(last.at)
    if (!(at >= start && at <= end)) return false
    return !events.some((event) => Date.parse(event.at) > end)
  }

  /** An expired access token, unless this run was already the retry of one: then the login counts as rejected. */
  private async firstExpiredToken(ref: IssueRef, run: RunMeta): Promise<boolean> {
    if (!isExpiredToken(run)) return false
    const previous = run.resumeOf ? await this.deps.journal.readRun(ref, run.resumeOf).catch(() => undefined) : undefined
    return !previous || !isExpiredToken(previous)
  }

  private async retryKindOf(ref: IssueRef, run: RunMeta): Promise<RetryKind | undefined> {
    if (run.kind === 'headless') {
      if (!run.result) return 'lost'
      // A finished turn that a restart cut off before its hand-off (`adoptRun` marks it interrupted).
      if (run.outcome === 'interrupted' && run.result.isError !== true) return 'lost'
      if (isTransientFailure(run) || await this.firstExpiredToken(ref, run)) return 'transient'
      if (isUsageLimit(run) || isAuthFailure(run)) return 'limit'
      return undefined
    }
    // Stopped by the owner to continue on the fallback: a quota continuation, like a headless stage's limit.
    if (run.kind === 'interactive' && run.fallbackFor) return 'limit'
    // A person may close an interactive session on purpose; only one cut off mid-turn is resumed.
    if (run.kind === 'interactive' && run.outcome === undefined && run.stoppedByUser !== true) {
      const state = await sessionTurnState(run)
      return state === 'unfinished' || state === 'error' ? 'lost' : undefined
    }
    return undefined
  }

  private async maybeRetryTransient(ref: IssueRef): Promise<void> {
    const key = keyOf(ref)
    const retry = this.transientRetries.get(key)
    if (!retry || this.clock().getTime() < retry.nextAt) return
    if (!this.deps.config.autoResume) {
      this.transientRetries.delete(key)
      return
    }
    if (this.liveRunIds(ref).length > 0) return
    const status = this.views.get(key)?.status
    if (status?.status !== 'interrupted' || status.runId !== retry.runId) {
      this.transientRetries.delete(key)
      return
    }
    if (retry.attempts >= MAX_RETRY_ATTEMPTS[retry.kind]) {
      this.transientRetries.delete(key)
      this.restartResumes.delete(key)
      this.emit({ type: 'warning', ref, message: `automatic retries exhausted for ${retry.stage}; resume it by hand` })
      return
    }
    const dependencies = await this.dependencies.check(
      { owner: ref.owner, name: ref.repo },
      ref.number,
      { maxAgeMs: 0 },
    )
    if (dependencies.blockers.length > 0 || dependencies.unknown) return
    const budget = await this.currentBudget()
    if (budget?.exceeded) return
    // An automatic retry is another session start; wait for a free worker slot.
    if (await this.workerCapacity(ref)) return
    const repo = this.repoFor(ref)
    const stage = repo ? stageByName(repo.pipeline, retry.stage) : undefined
    if (!repo || !stage) {
      this.transientRetries.delete(key)
      return
    }
    let missingLabel = false
    try {
      const snapshot = await this.deps.github.snapshot({ owner: ref.owner, name: ref.repo }, ref.number)
      if (!snapshot.labels.includes(stage.label)) {
        // Only the run's own lost label is put back; a label someone else took off stays off.
        if (!retry.restoreLabel || classifyOutcome(snapshot, stage, repo.pipeline, new Date(0)) !== 'no-handoff') {
          this.transientRetries.delete(key)
          return
        }
        missingLabel = true
      }
    } catch {
      // GitHub is still unreachable; try again next poll.
      return
    }
    retry.attempts += 1
    const now = this.clock().getTime()
    retry.nextAt = now + TRANSIENT_RETRY_DELAYS_MS[Math.min(retry.attempts, TRANSIENT_RETRY_DELAYS_MS.length - 1)]
    try {
      if (retry.kind === 'limit') {
        const run = (await this.deps.journal.listRuns(ref)).runs.find((candidate) => candidate.runId === retry.runId)
        const profile = run?.profile ? this.deps.config.profiles[run.profile] : undefined
        // Wait for the reset (Ollama says when) before the next try if this one finds no room.
        retry.nextAt = now + (await limitWaitMs(profile, now))
        const fallback = run ? this.outageFallback(run) : undefined
        let roomOnAccounts = false
        if (run?.profile && profile && Object.keys(profile.accounts ?? {}).length > 0) {
          // Refused on its account's limit: resume only on an account that can take it.
          const used = run.account
          const target = await failoverAccount({
            root: this.deps.journal.root,
            profileName: run.profile,
            profile,
            used,
            why: `${key}: account ${used ?? 'in use'} ${isAuthFailure(run) ? 'was rejected' : 'reached its limit'}`,
            now,
            issue: key,
          })
          if (target === undefined && !fallback) return
          roomOnAccounts = target !== undefined
        }
        // Its own model is out: choose again from the stage's configured settings, skipping every link that is out.
        if (run && !roomOnAccounts && this.outageActive(run)) {
          const choice = await this.retryChoice(ref, stage.name, run)
          if (choice.until !== undefined) {
            retry.nextAt = choice.until
            retry.attempts -= 1 // nothing was launched
            await this.allOutNotice(ref, run, stage.name, choice)
            return
          }
          if (choice.to && !sameModel(choice.to, run)) {
            const to = choice.to
            await this.withIssueLock(ref, () => this.withStartSlot(async () => {
              if (this.liveRunIds(ref).length > 0 || await this.workerCapacity(ref)) return
              await this.continueOnFallback(ref, repo, stage, run, to, missingLabel)
            }))
            this.transientRetries.delete(key)
            await this.pollIssue(ref)
            return
          }
        }
        // Out of quota with nowhere to switch: the stage continues on the fallback provider rather than waiting.
        if (run && fallback && !roomOnAccounts) {
          await this.rememberQuota(ref, run, isUsageLimit(run) ? 'limit' : 'auth')
          if (!isUsageLimit(run)) {
            await this.withIssueLock(ref, () => this.withStartSlot(async () => {
              if (this.liveRunIds(ref).length > 0 || await this.workerCapacity(ref)) return
              await this.continueOnFallback(ref, repo, stage, run, fallback, missingLabel)
            }))
          }
          this.transientRetries.delete(key)
          await this.pollIssue(ref)
          return
        }
        // A profile without accounts just tries again: the limit may have reset by now.
      }
      if (missingLabel) {
        const since = (await this.deps.journal.listRuns(ref)).runs.find((candidate) => candidate.runId === retry.runId)?.startedAt
        const put = await this.putStageLabel(ref, repo, stage, {
          since,
          type: 'run.label-restored',
          message: `${stage.label} was taken off by the interrupted run; put back so the stage can resume`,
        })
        if (!put) {
          this.transientRetries.delete(key)
          this.restartResumes.delete(key)
          return
        }
      }
      const cut = this.restartResumes.get(key)?.runId === retry.runId
      if (!cut) {
        await appendAudit(this.deps.journal.root, {
          actor: 'owner',
          type: 'run.transient-retry',
          issue: key,
          stage: retry.stage,
          message: `attempt ${retry.attempts} (${retry.kind})`,
        })
      }
      await this.resumeRun(ref, { automatic: true })
      if (cut) {
        this.restartResumes.delete(key)
        await appendAudit(this.deps.journal.root, {
          actor: 'owner',
          type: 'session.resumed-after-restart',
          issue: key,
          stage: retry.stage,
          message: `${ref.repo}#${ref.number} ${retry.stage}: the computer stopped while it ran; continued the same session when its worker had a free slot`,
        })
      }
    } catch (err) {
      this.transientRetries.delete(key)
      if (this.restartResumes.delete(key)) {
        await appendAudit(this.deps.journal.root, { actor: 'owner', type: 'session.resume-failed', issue: key, stage: retry.stage, message: `${ref.repo}#${ref.number} ${retry.stage}: could not continue after the restart (${(err as Error).message})` })
      }
      this.emit({ type: 'warning', ref, message: `network retry failed: ${(err as Error).message}` })
    }
  }

  private async act(
    ref: IssueRef,
    repo: ResolvedRepo,
    snapshot: Snapshot,
    status: IssueStatus,
    entry: IssueEntry,
    runs: RunMeta[],
  ): Promise<void> {
    if (this.halted) return
    const key = keyOf(ref)
    const autonomous = this.autonomous.has(key)
    if (this.finishing.has(key)) return
    // Human review stays tracked: the owner keeps watching the issue, so a
    // person changing the label back to a stage resumes work without a button.
    if (status.status === 'human-review') return

    if (status.status === 'closed') {
      this.autonomous.delete(key)
      if (entry.tracked) {
        await this.deps.journal.writeIssue(ref.owner, ref.repo, ref.number, {
          ...entry,
          tracked: false,
          title: snapshot.title ?? entry.title,
        })
        const view = this.views.get(keyOf(ref))
        if (view) {
          this.setView({ ...view, tracked: false })
        }
      }
      return
    }

    if (this.personHeld.has(key)) return
    if (autonomous && status.status === 'blocked') {
      await this.wakeOnComment(ref, repo, snapshot, entry, runs)
      return
    }
    if (autonomous && status.status === 'awaiting-you') status = { ...status, status: 'ready', color: 'green' }
    if (status.status !== 'ready' && status.status !== 'deferred') return
    if (!status.stage) return
    const baseStage = stageByName(repo.pipeline, status.stage)
    if (!baseStage) return
    // A review never runs as the author of what it reviews, and a stage sent back by a review goes back to its author.
    if (autonomous && (await this.routeToRunner(ref, key, repo, baseStage, runs))) return
    // A worker's stage starts with its role brief: who it is and where the rules are (src/core/roleBrief.ts).
    // Any stage a worker holds gets it, autonomous or not: without a name the session signs its work with the
    // tool's name, and the records stay tool-neutral.
    const byManager = this.managerReview(key, baseStage.name)
    const brief = byManager?.brief ?? (await this.briefForHolder(key)) ?? (autonomous ? roleBrief({ role: 'issues' }) : undefined)
    const stage = brief ? { ...baseStage, brief } : baseStage

    const budget = await this.currentBudget()
    const memoryLow = (await this.memoryGuard()) ?? this.diskFullReason
    if (budget?.exceeded || memoryLow) {
      const reason = memoryLow ?? budget?.reason ?? 'usage budget reached'
      this.deferred.set(key, { stage: stage.name, reason })
      const view = this.views.get(key)
      if (view) {
        this.setView({ ...view, status: { status: 'deferred', color: 'yellow', stage: stage.name, reason } })
      }
      return
    }

    if (status.status === 'deferred') {
      // A stage the WIP pre-check can decide is retried by it (§7.1); any other declined stage after a pause.
      const holderName = byManager?.name ?? (await this.holderName(key))
      const retry = this.deferred.has(key) || (repo.pipeline.wip && stage.entersColumn) ? undefined : declinedRetry(runs, stage.name, this.clock().getTime(), holderName)
      if (retry === 'now') {
        // A session that ended without handing off (it fixed what it reviewed and asked for a fresh review, or stopped
        // short) gets a fresh session after a pause; before this, the stage waited for ever.
        await appendAudit(this.deps.journal.root, { actor: 'owner', type: 'stage.retry-declined', issue: key, stage: stage.name, message: 'the last session ended without handing off; a fresh session runs the stage' })
      } else if (retry === 'given-up') {
        // Said and handed to the Team Manager once per declined run (kept on disk: a restart does not say it again).
        const last = runs.filter((run) => run.kind === 'headless' && run.stage === stage.name).sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))[0]
        const noted = `${key}|${stage.name}|${last?.runId ?? ''}${holderName ? `|${holderName}` : ''}`
        if (!(await this.declinedNotedOnDisk(noted))) {
          await appendAudit(this.deps.journal.root, { actor: 'owner', type: 'stage.declined-thrice', issue: key, stage: stage.name, message: `${DECLINED_TRIES} sessions in a row ended without handing off` })
          await this.postToApp(`${key}: ${DECLINED_TRIES} ${stage.name} sessions in a row ended without handing off; its Team Manager is asked to move it.`, 2).catch(() => undefined)
          await this.wakeManagerAbout(
            key,
            stuckMessage(key, stage.name, last?.result?.text ?? '', DECLINED_TRIES),
            'stuck',
          ).catch(() => undefined)
        }
        return
      } else if (retry === 'later') {
        return
      } else if (!repo.pipeline.wip || !stage.entersColumn) {
        // Retry a declined stage only when the WIP pre-check can decide (§7.1).
        return
      }
    }

    await this.serialisedStart(ref, repo, stage, entry, snapshot, runs)
  }

  private async serialisedStart(
    ref: IssueRef,
    repo: ResolvedRepo,
    stage: Stage,
    entry: IssueEntry,
    snapshot: Snapshot,
    runs: RunMeta[],
  ): Promise<void> {
    await this.withStartSlot(async () => {
      const dependencies = await this.dependencies.check(
        { owner: ref.owner, name: ref.repo },
        ref.number,
        { maxAgeMs: 0 },
      )
      if (dependencies.blockers.length > 0 || dependencies.unknown) {
        const view = this.views.get(keyOf(ref))
        if (view) {
          this.setView({
            ...view,
            status: {
              status: 'dependency',
              color: 'yellow',
              stage: stage.name,
              ...(dependencies.blockers.length > 0 ? { blockers: dependencies.blockers } : {}),
              ...(dependencies.unknown
                ? { message: `could not verify dependencies${dependencies.error ? `: ${dependencies.error}` : ''}` }
                : {}),
            },
            ...(dependencies.dependencies.length > 0 ? { dependencies: dependencies.dependencies } : {}),
            ...(dependencies.unknown && dependencies.error ? { dependencyError: dependencies.error } : {}),
          })
        }
        return
      }
      const budget = await this.currentBudget()
      if (budget?.exceeded) {
        const reason = budget.reason ?? 'usage budget reached'
        this.deferred.set(keyOf(ref), { stage: stage.name, reason })
        const view = this.views.get(keyOf(ref))
        if (view) {
          this.setView({ ...view, status: { status: 'deferred', color: 'yellow', stage: stage.name, reason } })
        }
        return
      }
      const check = await this.wipCheck(ref, repo, stage)
      if (!check.allowed) {
        const reason = check.reason ?? `${stage.entersColumn} has no free slot`
        this.deferred.set(keyOf(ref), { stage: stage.name, reason })
        const view = this.views.get(keyOf(ref))
        if (view) {
          this.setView({
            ...view,
            status: { status: 'deferred', color: 'yellow', stage: stage.name, reason },
          })
        }
        return
      }
      // Re-check just before the start: a completion, a resume or another label
      // change may have filled the worker's last session slot while this poll ran.
      const capacity = await this.workerCapacity(ref)
      if (capacity) {
        const view = this.views.get(keyOf(ref))
        if (view) this.setView({ ...view, status: this.queuedStatus(stage.name, capacity) })
        return
      }
      // A stage that handed off to a waiting label is waiting for an answer: only a message in Slack continues it
      // (a label coming off does not), so the people and agents answering are free to do it however they like.
      const waitingRun = runs
        .filter((run) => run.stage === stage.name && run.kind === 'headless' && run.endedAt !== undefined)
        .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))[0]
      // Only while that wait is the issue's latest word: once another stage ran after it (the review sent the work back
      // to Implement, which handed off again), the issue moved on and the stage starts afresh.
      const newestStageRun = runs
        .filter((run) => run.kind === 'headless' && run.stage)
        .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))[0]
      // A run its provider refused at once is no wait, even if an older version recorded it as one: the stage
      // starts fresh, on a model with room (`startStageRun`).
      if (waitingRun?.outcome === 'needs-human' && !providerErrorOf(waitingRun) && waitingRun.sessionId && newestStageRun?.runId === waitingRun.runId) {
        // Someone answered on the issue and took the label off: the answer still goes to the waiting session.
        if (this.autonomous.has(keyOf(ref)) && (await this.wakeOnComment(ref, repo, snapshot, entry, runs))) return
        const reason = 'waiting for a reply in Slack (write "@<collaborator> <issue> <your answer>", or reply in its thread)'
        const view = this.views.get(keyOf(ref))
        if (view) this.setView({ ...view, status: { status: 'blocked', color: 'yellow', stage: stage.name, reason } })
        return
      }
      await this.startHeadless(ref, repo, stage, entry, snapshot, runs)
    })
  }

  private async withStartSlot<T>(start: () => Promise<T>): Promise<T> {
    const previous = this.starting
    let release: () => void = () => {}
    this.starting = new Promise<void>((resolve) => { release = resolve })
    await previous
    try {
      return await start()
    } finally {
      release()
    }
  }

  /** Reads back what was posted in the project and team channels while the app was not connected (`slackCatchUp.ts`). */
  private async slackCatchUp(deliver: (message: SlackMessage) => void, lookbackSeconds = 0): Promise<void> {
    const bot = readSlackBotToken()
    if (!bot) return
    const factory = await readFactory(this.deps.journal.root)
    const escalations = (await readPeople(this.deps.journal.root)).escalationsChannel
    const channels = [...new Set([...factory.projects.flatMap((project) => [project.slackChannel, ...project.teams.map((team) => team.settings?.slackChannel)]), escalations].filter((id): id is string => Boolean(id)))]
    const count = await catchUp(this.deps.journal.root, channels, this.deps.slackApi ?? slackApi(bot), deliver, this.clock().getTime(), lookbackSeconds)
    if (count && !lookbackSeconds) await appendAudit(this.deps.journal.root, { actor: 'owner', type: 'slack.caught-up', message: `${count} message(s) posted while the app was not connected` })
    if (lookbackSeconds && count) await appendAudit(this.deps.journal.root, { actor: 'owner', type: 'slack.swept', message: `${count} message(s) of the last ${Math.round(lookbackSeconds / 3600)} h read again (those already handled are skipped)` })
  }

  private slackSweptAt = 0
  /**
   * Every few minutes the channels are read again over the last hours: the live connection can miss a message (Slack
   * does not always send it), and the connector handles only what it has not handled yet.
   */
  /**
   * The founders' "Waiting for you" message (`waitingList.ts`): every five minutes, read by code from
   * the waiting issues and the unanswered approvals, posted once and pinned in the escalations channel as the Project
   * Manager, then edited in place when the list changes.
   */
  private reconciledAt = 0

  /**
   * Every 5 minutes, a safety net under the Slack handler: an open question whose thread already holds a founder's reply
   * is answered with it (a reply can be missed when the owner is busy), and a question about an item that is closed is
   * answered by that. The Week page and the waiting list then show only what really waits.
   */
  private async reconcileEscalations(): Promise<void> {
    const now = this.clock().getTime()
    if (now - this.reconciledAt < 5 * 60 * 1000) return
    this.reconciledAt = now
    const root = this.deps.journal.root
    const bot = readSlackBotToken()
    const people = await readPeople(root)
    if (!bot || !people.escalationsChannel) return
    const api = slackApi(bot)
    const founders = new Set(people.people.map((person) => person.slackUserId))
    const founderIds = [...founders]
    const states = new Map<string, Promise<Record<number, { state: string }>>>()
    for (const entry of (await readEscalations(root)).filter((item) => !item.answeredAt && item.kind !== 'gate')) {
      const match = entry.issue ? /^([^/]+)\/([^#]+)#(\d+)$/.exec(entry.issue) : null
      if (match) {
        const repo = `${match[1]}/${match[2]}`
        if (!states.has(repo)) states.set(repo, this.deps.github.issueStates({ owner: match[1], name: match[2] }).catch(() => ({})))
        if ((await states.get(repo))?.[Number(match[3])]?.state === 'CLOSED') {
          await answerEscalation(root, entry.channel, entry.ts, 'the app', new Date(now).toISOString(), `${entry.issue} is closed`)
          continue
        }
      }
      const replies = await api('conversations.replies', { channel: entry.channel, ts: entry.ts, limit: '50' }).catch(() => ({ ok: false }) as Record<string, unknown>)
      if (replies.ok !== true) continue
      const answer = ((replies.messages ?? []) as { ts?: string; user?: string; bot_id?: string; text?: string }[]).find(
        (reply) => reply.ts !== entry.ts && isPerson({ user: reply.user, botId: reply.bot_id }, founderIds) && reply.user && founders.has(reply.user),
      )
      // A founder's yes or no reaction on the question is an answer too.
      const parent = ((replies.messages ?? []) as { ts?: string; reactions?: { name?: string; users?: string[] }[] }[]).find((reply) => reply.ts === entry.ts)
      const reacted = parent?.reactions?.find((reaction) => reaction.users?.some((user) => founders.has(user)) && /^(white_check_mark|heavy_check_mark|ballot_box_with_check|\+1|thumbsup|ok|ok_hand|x|no_entry|no_entry_sign|-1|thumbsdown)$/.test(reaction.name ?? ''))
      if (!answer && reacted?.name) {
        const yes = !/^(x|no_entry|no_entry_sign|-1|thumbsdown)$/.test(reacted.name)
        const user = reacted.users?.find((id) => founders.has(id)) as string
        await answerEscalation(root, entry.channel, entry.ts, `<@${user}>`, new Date(now).toISOString(), `${yes ? 'yes' : 'no'} (reacted :${reacted.name}:)`)
        await appendAudit(root, { actor: 'owner', type: 'escalation.answer-found', ...(entry.issue ? { issue: entry.issue } : {}), message: `a reaction on ${entry.ts} was not recorded; recorded now` })
        continue
      }
      if (answer?.ts && answer.user) {
        await answerEscalation(root, entry.channel, entry.ts, `<@${answer.user}>`, new Date(Number(answer.ts) * 1000).toISOString(), answer.text ?? '')
        await appendAudit(root, { actor: 'owner', type: 'escalation.answer-found', ...(entry.issue ? { issue: entry.issue } : {}), message: `an answer in the thread of ${entry.ts} was not recorded; recorded now` })
      }
    }
  }

  private healthDay: string | undefined
  /** Once a day: the health line in the app channel (`health.ts`), without mentions. The day posted is kept on disk. */
  private async dailyHealth(): Promise<void> {
    const hour = this.deps.healthHourUtc
    if (hour === undefined) return
    const now = this.clock()
    const file = join(this.deps.journal.root, 'connectors', 'health.json')
    if (this.healthDay === undefined) this.healthDay = ((await readFile(file, 'utf8').then((text) => JSON.parse(text) as { day?: string }).catch(() => ({}))) as { day?: string }).day ?? ''
    if (!healthDue(now, hour, this.healthDay)) return
    this.healthDay = now.toISOString().slice(0, 10)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, JSON.stringify({ day: this.healthDay }))
    const events = await readAudit(this.deps.journal.root, { tail: 30_000 })
    const waiting = (await readPending(this.deps.journal.root).catch(() => [])).length
    const line = healthLine(events, now.getTime(), waiting)
    await this.postToApp(line.text, line.problems ? 2 : 1, false)
  }

  private instancesArchivedAt = 0
  /** Hourly: ended pipeline instances leave the folder every check reads (`archiveEndedInstances`). */
  private async archiveInstances(): Promise<void> {
    const now = this.clock()
    if (now.getTime() - this.instancesArchivedAt < 60 * 60 * 1000) return
    this.instancesArchivedAt = now.getTime()
    const moved = await archiveEndedInstances(this.deps.journal.root, now)
    if (moved) await appendAudit(this.deps.journal.root, { actor: 'owner', type: 'instances.archived', message: `${moved} ended instance(s) moved to instances-archive.jsonl` })
  }

  private diskCheckedAt = 0
  private buildsCleanedAt = 0
  private diskSaid: 'ok' | 'low' | 'critical' = 'ok'
  /** Why no new stage starts (disk nearly full), or undefined. */
  private diskFullReason: string | undefined

  /**
   * Every 10 minutes: how much disk is free (the smaller of Windows' C: and WSL's disk). Each hour, and at once when
   * space is low, the build output of finished items is deleted; when low, Docker's build cache too; when nearly full,
   * no new stage starts. Said in the app channel when the level changes (src/core/diskGuard.ts).
   */
  private async diskGuard(): Promise<void> {
    if (!this.deps.diskFree) return
    const now = this.clock().getTime()
    if (now - this.diskCheckedAt < 10 * 60 * 1000) return
    this.diskCheckedAt = now
    const free = await this.deps.diskFree()
    const level = diskLevel(free)
    const root = this.deps.journal.root
    if (level !== 'ok' || now - this.buildsCleanedAt >= 60 * 60 * 1000) {
      this.buildsCleanedAt = now
      let bytes = 0
      for (const repo of this.deps.repos) {
        const states = await this.deps.github.issueStates({ owner: repo.owner, name: repo.name }).catch(() => undefined)
        if (!states) continue
        const cleaned = await cleanFinishedBuilds(repo.path, async (number) => (states[number] ? states[number].state === 'CLOSED' : undefined), now).catch(() => [])
        bytes += cleaned.reduce((sum, entry) => sum + entry.bytes, 0)
      }
      if (bytes > 0) await appendAudit(root, { actor: 'owner', type: 'disk.cleaned', message: `${(bytes / 1024 ** 3).toFixed(1)} GB of build output of finished items deleted` })
    }
    if (level !== 'ok') {
      const docker = await pruneDockerCaches()
      if (docker) await appendAudit(root, { actor: 'owner', type: 'disk.cleaned', message: `Docker build cache pruned (${docker})` })
    }
    this.diskFullReason = level === 'critical' ? `disk nearly full: ${free} GB free (new stages wait until ${DISK_CRITICAL_GB} GB is free)` : undefined
    if (level !== this.diskSaid) {
      const was = this.diskSaid
      this.diskSaid = level
      await appendAudit(root, { actor: 'owner', type: `disk.${level}`, message: `${free} GB free` })
      const text =
        level === 'critical'
          ? `The disk is nearly full: ${free} GB free on C: or in WSL. No new stage starts; running ones go on. Build output of finished items and Docker's build cache were deleted. Free space on C: (see Settings → System → Storage).`
          : level === 'low'
            ? `The disk is getting full: ${free} GB free on C: or in WSL. The app deleted build output of finished items and Docker's build cache; work goes on.`
            : was !== 'ok'
              ? `Disk space is fine again: ${free} GB free.`
              : ''
      if (text) await this.postToApp(text, level === 'critical' ? 3 : level === 'low' ? 2 : 1).catch(() => undefined)
    }
  }

  private lastCleanupAt = 0

  /** Every 6 hours: old threads of closed items leave the escalations channel, saved first (src/core/escalationCleanup.ts). */
  private async cleanOldEscalations(): Promise<void> {
    const every = this.deps.escalationCleanupMs ?? 6 * 60 * 60 * 1000
    const now = this.clock().getTime()
    if (!every || now - this.lastCleanupAt < every) return
    this.lastCleanupAt = now
    const root = this.deps.journal.root
    const people = await readPeople(root)
    const bot = readSlackBotToken()
    if (!people.escalationsChannel || !bot) return
    const userToken = readSlackUserToken()
    const states = new Map<string, Promise<Record<number, { state: string }>>>()
    const waiting = await readWaitingList(root).catch(() => ({}) as { ts?: string })
    const result = await cleanEscalations(people.escalationsChannel, {
      bot: slackApi(bot),
      ...(userToken ? { user: slackApi(userToken) } : {}),
      userIds: people.people.map((person) => person.slackUserId),
      defaultOwner: this.deps.repos[0]?.owner ?? '',
      keep: waiting.ts ? [waiting.ts] : [],
      root,
      now,
      isClosed: async (key) => {
        const match = /^([^/]+)\/([^#]+)#(\d+)$/.exec(key)
        if (!match) return undefined
        const repo = `${match[1]}/${match[2]}`
        if (!states.has(repo)) states.set(repo, this.deps.github.issueStates({ owner: match[1], name: match[2] }).catch(() => ({})))
        const state = (await states.get(repo))?.[Number(match[3])]?.state
        return state === undefined ? undefined : state === 'CLOSED'
      },
    })
    if (result.threads) {
      await appendAudit(root, { actor: 'owner', type: 'escalations.cleaned', message: `${result.threads} old thread(s) of closed items saved to connectors/escalations-archive.jsonl; ${result.deleted} message(s) deleted, ${result.left} left` })
    }
  }

  private async updateWaitingList(): Promise<void> {
    const now = this.clock()
    const interval = this.deps.waitingListIntervalMs ?? SLACK_SWEEP_MS
    if (interval <= 0 || now.getTime() - this.waitingListAt < interval) return
    this.waitingListAt = now.getTime()
    const root = this.deps.journal.root
    const bot = readSlackBotToken()
    const people = await readPeople(root)
    if (!bot || !people.escalationsChannel || !people.people.length) return
    const items: WaitingItem[] = []
    const roles: Record<string, string> = {}
    for (const repo of this.deps.repos.filter((entry) => entry.pipeline.stages.length)) {
      const ref = { owner: repo.owner, name: repo.name }
      const waitingLabels = new Set(repo.pipeline.labels.waiting)
      for (const issue of await this.deps.github.listOpenIssues(ref)) {
        if (!issue.labels.some((label) => waitingLabels.has(label))) continue
        const key = `${repo.owner}/${repo.name}#${issue.number}`
        let cached = this.waitsOnCache.get(key)
        if (!cached || cached.updatedAt !== issue.updatedAt) {
          const snapshot = await this.deps.github.snapshot(ref, issue.number)
          cached = { updatedAt: issue.updatedAt, role: waitsOn(snapshot.comments, people.people) }
          this.waitsOnCache.set(key, cached)
        }
        roles[key] = cached.role ? (namesFounder(cached.role, people.people) ? `you (${cached.role})` : cached.role) : ''
        if (cached.role && namesFounder(cached.role, people.people)) items.push({ key, title: issue.title, url: issue.url ?? `https://github.com/${repo.owner}/${repo.name}/issues/${issue.number}`, role: cached.role })
      }
    }
    for (const entry of (await readEscalations(root)).filter((escalation) => escalation.kind === 'gate' && !escalation.answeredAt && escalation.issue)) {
      if (items.some((item) => item.key === entry.issue)) continue
      const [owner, rest] = (entry.issue as string).split('/')
      const [name, number] = (rest ?? '').split('#')
      items.push({ key: entry.issue as string, title: 'approve or refuse its change to the company rules (question in this channel)', url: `https://github.com/${owner}/${name}/issues/${number}`, role: 'Founder' })
    }
    const state = await readWaitingList(root)
    // Who each waiting item waits on, for the console (and the founders' items for its Week page).
    if (JSON.stringify(state.roles ?? {}) !== JSON.stringify(roles) || JSON.stringify(state.items ?? []) !== JSON.stringify(items)) {
      Object.assign(state, { roles, items })
      await writeWaitingList(root, state)
    }
    // A Contributor whose every item waits on someone takes no more work past its limit: said once in the app's channel.
    const states = await workerStates(root)
    const configsForCap = await listWorkerConfigs().catch(() => [] as { name: string; config: WorkerConfig }[])
    const full = states
      .filter((worker) => (worker.role ?? 'issues') === 'issues' && effectiveState(worker).status === 'running' && worker.driver !== 'person')
      .map((worker) => {
        const max = configsForCap.find((entry) => entry.name === worker.name)?.config.maxActive ?? 1
        const waiting = worker.active.filter((ref) => (PASSIVE_ASSIGNMENT_STATUSES as readonly string[]).includes(worker.parkedReasons?.[keyOf(ref)] ?? ''))
        return { worker, max, waiting }
      })
      .filter((entry) => entry.waiting.length > 0 && entry.waiting.length === entry.worker.active.length && entry.worker.active.length >= 2 * entry.max)
    const fullNote = full.length
      ? `${full.map((entry) => `${entry.worker.displayName ?? entry.worker.name} holds ${entry.waiting.length} items that all wait (${entry.waiting.map((ref) => `${ref.repo}#${ref.number}`).join(', ')})`).join('; ')}: no new work goes to them until one moves. What waits on you is in the escalations channel ("Waiting for you").`
      : ''
    // A stopped line hands out nothing: a Contributor with no item that can move is idle until someone resumes it.
    const stoppedNotes: string[] = []
    const factoryForLine = await readFactory(root)
    for (const project of factoryForLine.projects) {
      for (const team of project.teams) {
        const line = await lineStopped(root, `${project.id}/${team.id}`)
        if (!line) continue
        const idle = states.filter((worker) => (worker.role ?? 'issues') === 'issues' && effectiveState(worker).status === 'running' && worker.driver !== 'person' && (worker.projectId ?? worker.project).toLowerCase() === project.id.toLowerCase() && (worker.teamId ?? defaultTeamId(worker.role)) === team.id && worker.active.every((ref) => (PASSIVE_ASSIGNMENT_STATUSES as readonly string[]).includes(worker.parkedReasons?.[keyOf(ref)] ?? '')))
        if (idle.length) stoppedNotes.push(`The ${team.name} line is stopped since ${line.stoppedAt?.slice(11, 16)} UTC (${line.reason ?? 'no reason given'}), so ${idle.map((worker) => worker.displayName ?? worker.name).join(' and ')} ${idle.length === 1 ? 'has' : 'have'} nothing to do. Look at the Week page and resume it there.`)
      }
    }
    const capNote = [...stoppedNotes, fullNote].filter(Boolean).join('\n')
    // One message in the app's channel, edited when the list changes (a new one only after a day): not a stream.
    if (capNote !== (state.capNote ?? '')) {
      const shown = capNote || 'No Contributor is full of waiting items now.'
      const capTs = await this.upsertAppMessage(state.capTs, state.capAt, shown, stoppedNotes.length ? 3 : capNote ? 2 : 1).catch(() => state.capTs)
      const fresh = capTs && capTs !== state.capTs
      await writeWaitingList(root, { ...state, capNote, ...(capTs ? { capTs } : {}), ...(fresh ? { capAt: now.toISOString() } : {}) })
      Object.assign(state, { capNote, ...(capTs ? { capTs } : {}), ...(fresh ? { capAt: now.toISOString() } : {}) })
    }
    const mentions = people.people.map((person) => `<@${person.slackUserId}>`).join(' ')
    const body = (at: Date) => waitingListText(items, mentions, at)
    // Only a change of the items edits the message: the time in it is when the list last changed.
    const timeless = (value: string) => value.replace(/\(updated [^)]*\)/, '')
    if (state.ts && state.channel === people.escalationsChannel && state.text && timeless(state.text) === timeless(body(now))) return
    const text = body(now)
    const api = this.deps.slackApi ?? slackApi(bot)
    const configs = await listWorkerConfigs().catch(() => [] as { name: string; config: WorkerConfig }[])
    const pm = configs.find((entry) => entry.config.role === 'pm')
    const persona = pm ? personaOf(pm.name, pm.config) : undefined
    const as = persona ? { username: persona.name, ...(persona.icon ? (persona.icon.startsWith('https://') ? { icon_url: persona.icon } : { icon_emoji: persona.icon }) : {}) } : {}
    // A changed list is posted again at the bottom of the channel and the old one removed, so it never gets lost in the
    // middle of the questions.
    // A list someone replied under stays (deleting it would cut the thread off its conversation); it is only unpinned.
    if (state.ts && state.channel) {
      const replies = await api('conversations.replies', { channel: state.channel, ts: state.ts, limit: '2' }).catch(() => undefined)
      const answered = Array.isArray(replies?.messages) && (replies.messages as unknown[]).length > 1
      if (answered) await api('pins.remove', { channel: state.channel, timestamp: state.ts }).catch(() => undefined)
      else await api('chat.delete', { channel: state.channel, ts: state.ts }).catch(() => undefined)
    }
    const posted = await api('chat.postMessage', { channel: people.escalationsChannel, text, ...as }).catch(() => undefined)
    if (posted?.ok !== true || typeof posted.ts !== 'string') {
      await this.slackProblem('slack.error', `the founders' "Waiting for you" message could not be posted in the escalations channel (${String(posted?.error ?? 'no answer')})`)
      return
    }
    const pinned = (await api('pins.add', { channel: people.escalationsChannel, timestamp: posted.ts }).catch(() => undefined))?.ok === true
    await writeWaitingList(root, { channel: people.escalationsChannel, ts: posted.ts, text, pinned })
  }

  private async sweepSlack(): Promise<void> {
    const now = this.clock().getTime()
    if (!this.slack || now - this.slackSweptAt < SLACK_SWEEP_MS) return
    this.slackSweptAt = now
    const slack = this.slack
    await this.slackCatchUp((message) => slack.deliver(message), SLACK_SWEEP_LOOKBACK_S)
  }

  /** Starts, restarts or stops the Slack connection when the token appears, changes or goes; shares its state with the console. */
  private ensureSlack(): void {
    const token = readSlackToken()
    if (token !== this.slackToken) {
      this.slack?.stop()
      this.slack = undefined
      this.slackToken = token
      if (token) {
        this.slack = new SlackConnector(
          { appToken: token, store: fileSlackStore(this.deps.journal.root), catchUp: (deliver) => this.slackCatchUp(deliver), onSlow: (message) => void this.slackProblem('slack.slow', `handling a message from ${message.author ?? message.user ?? 'someone'} in ${message.channel} (${message.ts}) took over 5 minutes (at: ${this.step || 'unknown'}); the next messages go on and the sweep brings it back if it never finishes`).catch(() => undefined), onError: (message, err) => void this.slackProblem('slack.error', `a message from ${message.author ?? message.user ?? 'someone'} in ${message.channel} (${message.ts}) could not be handled: ${err.message}`).catch(() => undefined), ...(this.deps.slack ?? {}) },
          (message) => {
            void noteSeen(this.deps.journal.root, message.channel, message.ts).catch(() => undefined)
            return this.handleSlack(message)
          },
        )
        this.slack.start()
      }
    }
    try {
      writeSlackStatus(this.deps.journal.root, this.slack ? this.slack.status() : { state: 'idle' })
    } catch {
      // The status file is only for the console.
    }
  }

  private async slackProblem(type: string, message: string, issue?: string): Promise<void> {
    await appendAudit(this.deps.journal.root, { actor: 'owner', type, ...(issue ? { issue } : {}), message })
    await this.recordNotification({ kind: 'blocked', title: 'Slack message not handled', message, ...(issue ? { issue } : {}) }).catch(() => undefined)
  }

  /**
   * A message from a channel a team or project listens to. A reply in an instance's thread goes to that
   * instance's session; a message addressed `@<name> <id> <content>` to a Team Manager starts (or joins) the
   * instance of its pipeline for that issue. Anything not meant for a worker is ignored; anything meant for
   * one that cannot be handled is audited and notified, never dropped quietly.
   */
  private handleSlack(message: SlackMessage): Promise<void> {
    return this.exclusive(() => this.handleSlackGuarded(message), `handling a Slack message (${message.channel} ${message.ts})`)
  }

  /**
   * Every message a person writes in the app's channels reaches a worker, or the person is told in its thread why not
   * Whatever path the message took, if no session got it, it goes to the channel's manager.
   */
  private async handleSlackGuarded(message: SlackMessage, late?: { seen: boolean; waitFor: string }): Promise<void> {
    const context: { delivered: boolean; prefer?: string } = { delivered: false }
    await slackDelivery.run(context, () => this.handleSlackNow(message, late))
    if (context.delivered) return
    const people = await this.personIds()
    if (!isPerson(message, people)) {
      await this.noteDropped(message, people).catch(() => undefined)
      return
    }
    if (message.reaction || !message.text.trim()) return
    await this.nobodyGotIt(message, context.prefer).catch((err: Error) => this.slackProblem('slack.error', `a message from <@${message.user}> could not be passed on: ${err.message}`))
  }

  /** The known people's Slack ids: a post through the app's user token with one of them is theirs (`isPerson`). */
  private async personIds(): Promise<string[]> {
    return (await readPeople(this.deps.journal.root)).people.map((person) => person.slackUserId)
  }

  /**
   * A message in a thread where a question waits, that no one took as a person's: written to the events, with why, so
   * it is not lost quietly.
   * A worker's own post (no `user`) is expected here and says nothing.
   */
  private async noteDropped(message: SlackMessage, people: readonly string[]): Promise<void> {
    if (!message.threadTs || !message.user || message.reaction || isPerson(message, people)) return
    const root = this.deps.journal.root
    const open = (await readEscalations(root)).find((entry) => entry.channel === message.channel && entry.ts === message.threadTs && !entry.answeredAt)
    // A thread a worker started or asked in is one where a question waits for an answer.
    const record = open ? undefined : await threadOf(root, message.channel, message.threadTs)
    const waiting = (await listInstances(root)).find((instance) => instance.state === 'waiting' && instance.slack?.channel === message.channel && instance.slack.threadTs === message.threadTs)
    if (!open && !record && !waiting) return
    const issue = open?.issue ?? record?.issue ?? waiting?.key
    await appendAudit(root, {
      actor: 'owner',
      type: 'slack.dropped',
      ...(issue ? { issue } : {}),
      message: `a message in a thread with a waiting question (${message.channel} ${message.ts}, thread ${message.threadTs}) was not taken as a person's: it is from ${message.user} with bot id ${message.botId ?? 'none'}, and ${message.user} is not one of the known people`,
    })
  }

  private async nobodyGotIt(message: SlackMessage, prefer?: string): Promise<void> {
    const root = this.deps.journal.root
    const factory = await readFactory(root)
    const people = await readPeople(root)
    const escalations = people.escalationsChannel === message.channel
    const scope = scopeOfChannel(factory, message.channel)
    if (!scope && !escalations) return
    const thread = message.threadTs ?? message.ts
    // A thread no worker is part of, where nobody is named, is people talking among themselves.
    if (message.threadTs && !prefer && !escalations && !(await threadOf(root, message.channel, message.threadTs)) && !parseRequest(bodyOf(message.text))) return
    const states = await workerStates(root)
    const inScope = (worker: (typeof states)[number]) => !scope || (worker.projectId ?? worker.project).toLowerCase() === scope.project.id.toLowerCase()
    const preferred = prefer ? states.find((worker) => worker.name === prefer && aiWorking(worker)) : undefined
    const manager =
      preferred ??
      (scope?.teamId ? states.find((worker) => worker.role === 'manager' && inScope(worker) && (worker.teamId ?? defaultTeamId(worker.role)) === scope.teamId && aiWorking(worker)) : undefined) ??
      states.find((worker) => worker.role === 'pm' && inScope(worker) && aiWorking(worker))
    const project = manager ? findProject(factory, manager.projectId ?? manager.project) : undefined
    if (!manager || !project) {
      await this.slackProblem('slack.ignored', `a message from <@${message.user}> in ${message.channel} reached nobody: no manager is on`)
      await this.tellPerson(message.channel, thread, 'Nobody received this: no Team Manager or Project Manager is on. Switch one on, then write it again.')
      return
    }
    const context: { delivered: boolean; prefer?: string } = { delivered: false }
    await slackDelivery.run(context, () => this.handleOpenRequest(message, bodyOf(message.text), manager, scope ?? { project }))
    await appendAudit(root, { actor: 'owner', worker: manager.name, type: 'slack.fallback', message: `a message from <@${message.user}> that reached nobody went to ${manager.displayName ?? manager.name}${context.delivered ? '' : ', who could not take it either'}` })
    if (!context.delivered) await this.tellPerson(message.channel, thread, `Not delivered: ${manager.displayName ?? manager.name} could not take it now. It is kept in the app's log; write it again later.`)
  }

  /** `late` is set for a request that waited for the issue's state: whether it got there, and how long it waited. */
  private async handleSlackNow(message: SlackMessage, late?: { seen: boolean; waitFor: string }): Promise<void> {
    try {
      const root = this.deps.journal.root
      const factory = await readFactory(root)
      // An answer to a meeting invitation (a reaction, or "ready" in its thread), wherever it was posted.
      if (await this.meetingInvitationReply(message)) {
        markDelivered()
        return
      }
      const people = await readPeople(root)
      // A reaction answers only a question in the escalations channel (a person's yes or no); elsewhere it is nothing.
      if (message.reaction && message.channel !== people.escalationsChannel) return
      if (people.escalationsChannel && message.channel === people.escalationsChannel) {
        await this.handleEscalation(message, factory)
        return
      }
      const scope = scopeOfChannel(factory, message.channel)
      if (!scope) return
      const states = await workerStates(root)
      const handles = new Map((await listWorkerConfigs()).map((worker) => [worker.name, worker.config]))
      const personaFor = (worker: (typeof states)[number]) => personaOf(worker.name, handles.get(worker.name), worker.displayName)
      const authorName = authorOf(message, await this.personIds())
      if (!message.threadTs) {
        // Remember who started a thread and about which issue, so a plain reply in it can be routed (docs/SLACK.md).
        const request = parseRequest(bodyOf(message.text))
        // "@TM o/r#42 question", or a plain note that starts with the issue ("o/r#42 Picked by ..."). A person's root
        // is remembered too (as `user:<id>`), so the item's thread and who asks in it are known whoever started it.
        const lead = /^\s*((?:[\w.-]+\/)?[\w.-]*#\d+)\b/.exec(bodyOf(message.text))?.[1]
        const id = request?.id ?? lead
        const issue = id ? resolveIssueKey(id, scope.project) : undefined
        const starter = authorName ?? (message.user && (request || issue) ? `user:${message.user}` : undefined)
        if (starter) await rememberThread(root, { channel: message.channel, ts: message.ts, author: starter, ...(issue ? { issue } : {}), at: this.clock().toISOString() }).catch(() => undefined)
      }
      let inThread: SlackRequest | undefined
      if (message.threadTs) {
        // One thread per work item: inside it, "@name ..." is a request to that worker about the item, and a plain
        // reply is for whoever asked last (docs/SLACK.md).
        const record = await threadOf(root, message.channel, message.threadTs)
        if (await this.routeToReview(message, scope, states, personaFor, record?.issue)) return
        const asked = parseRequest(bodyOf(message.text))
        const addressee = asked ? this.addressedWorker(asked.addressee, scope, states, personaFor) : undefined
        const selfAddressed = addressee && authorName && this.namesOfWorker(addressee, personaFor).includes(authorName.toLowerCase())
        if (asked && addressee && !selfAddressed) {
          await noteAsker(root, message.channel, message.threadTs, authorName ?? `user:${message.user ?? 'unknown'}`).catch(() => undefined)
          const issue = asked.id ?? record?.issue
          inThread = { ...asked, ...(issue ? { id: issue } : {}) }
        } else {
          if (asked && authorName && !addressee) await noteAsker(root, message.channel, message.threadTs, authorName).catch(() => undefined)
          await this.routePlainReply(message, scope, states, personaFor, Boolean(record?.asker))
          return
        }
      }
      const addressed = inThread ?? parseRequest(message.text)
      if (!addressed) return
      const conversation = message.threadTs ?? message.ts
      const projectKey = scope.project.id.toLowerCase()
      if (await this.tryCollaboratorMessage(message, scope, states, personaFor, addressed)) return
      if (!addressed.id) {
        // "@<collaborator> <anything>": the collaborator answers it too, not only the Team Manager.
        const collaborator = states.find(
          (candidate) =>
            (candidate.role ?? 'issues') === 'issues' &&
            (candidate.projectId ?? candidate.project).toLowerCase() === scope.project.id.toLowerCase() &&
            (!scope.teamId || (candidate.teamId ?? defaultTeamId(candidate.role)) === scope.teamId) &&
            addressesWorker(addressed.addressee, { name: candidate.name, displayName: candidate.displayName, handle: personaFor(candidate).handle, aliases: personaFor(candidate).aliases }, false),
        )
        if (collaborator) {
          await this.handleOpenRequest(message, addressed.content, collaborator, scope)
          return
        }
      }
      const managers = states.filter(
        (worker) =>
          (worker.role === 'manager' || worker.role === 'pm') &&
          (worker.projectId ?? worker.project).toLowerCase() === projectKey &&
          (!scope.teamId || (worker.teamId ?? defaultTeamId(worker.role)) === scope.teamId) &&
          addressesWorker(addressed.addressee, { name: worker.name, displayName: worker.displayName, handle: personaFor(worker).handle, aliases: personaFor(worker).aliases }, Boolean(scope.teamId)),
      )
      if (managers.length === 0) return
      const manager = managers[0]
      if (!addressed.id) {
        await this.handleOpenRequest(message, addressed.content, manager, scope)
        return
      }
      const key = resolveIssueKey(addressed.id, scope.project)
      if (!key) {
        await this.slackProblem('slack.unresolved', `"${addressed.id}" in a message to ${manager.name} is not an issue of ${scope.project.name} (write org/repo#42, repo#42 or #42)`)
        return
      }
      const managerConfig = await loadWorkerConfig(manager.name)
      const teamId = manager.teamId ?? defaultTeamId(manager.role)
      const managerSettings = scope.project.teams.find((team) => team.id === teamId)?.settings?.manager
      const own = await effectiveWorkerPipelines(manager.name, managerConfig, undefined, managerSettings?.prompts)
      // A pipeline that wants the issue in a state (blocked, waiting for the Team Manager) only takes a message about
      // an issue that shows it; any other message goes to the Default pipeline, which a worker always has.
      const observed = this.views.get(key)?.status
      const labels = this.repoFor(resolveRef(key))?.pipeline.labels
      const match =
        slackPipelineFor(own.pipelines, { teamChannel: Boolean(scope.teamId), channel: message.channel, text: addressed.content }, true, observed && labels ? { status: observed, pmWaiting: labels.pmWaiting } : undefined) ??
        fallbackRequestMatch()
      if (!late) this.shadowDecision('slack-pipeline', manager.name, addressed.content, own.pipelines, match.pipeline.id)
      // A request that talks about a state the issue does not show yet (a review request before its label) waits a
      // little for it, so the session starts knowing the truth; after the wait it starts anyway and says so.
      const waitFor = typeof match.event.filter?.waitForStatus === 'string' ? match.event.filter.waitForStatus : undefined
      if (waitFor && !late) {
        const shown = observed && labels && observationFits({ status: waitFor }, { status: observed, pmWaiting: labels.pmWaiting })
        if (!shown) {
          markDelivered()
          await addPending(root, { message, waitFor, waitSeconds: typeof match.event.filter?.waitSeconds === 'number' ? match.event.filter.waitSeconds : 180, since: this.clock().toISOString() })
          await appendAudit(root, { actor: 'owner', worker: manager.name, type: 'slack.waiting-for-state', issue: key, message: `${manager.name}: waiting for ${key} to show ${waitFor}` })
          return
        }
      }
      if (!aiWorking(manager)) {
        await this.slackProblem('slack.ignored', manager.driver === 'person' ? `the request about ${key} is for ${manager.displayName ?? manager.name}, held by a person: it waits for them in Slack` : `${manager.name} is not on, so the request about ${key} was not handled`, key)
        return
      }
      const mine = (await listInstances(root)).filter((instance) => instance.worker === manager.name && instance.runId)
      const open = mine.filter((instance) => instance.state !== 'done')
      const sameThread = (instance: (typeof mine)[number]) => Boolean(message.threadTs) && instance.slack?.channel === message.channel && instance.slack.threadTs === message.threadTs
      // One thread, one conversation: a message in a thread where this worker already talked continues that
      // conversation (resumed if it ended), even when the issue moved on and its record was closed.
      const existing =
        open.find(sameThread) ??
        open.find((instance) => instance.pipeline === match.pipeline.id && instance.key === key) ??
        deskSession(mine.filter((instance) => sameThread(instance) && Date.parse(instance.updatedAt) > this.clock().getTime() - 24 * 3_600_000))
      if (existing) {
        await this.deliverToInstance(existing, `Another message arrived in Slack about ${key}: ${addressed.content}`)
        return
      }
      const desk = deskSession(open)
      if (desk) {
        await this.deliverToInstance(desk, deskNote(message.channel, conversation, `about ${key}`, addressed.content))
        return
      }
      const [owner, rest] = key.split('/')
      const [repoName, number] = rest.split('#')
      const view = this.views.get(key)
      const status = view?.status
      const repo = this.repoFor({ owner, repo: repoName, number: Number(number) })
      // The same founder gate as the label's: a review request for founder-level changes waits for a founder.
      const gate = match.pipeline.id === 'human-review' ? await this.founderGate({ owner, repo: repoName, number: Number(number) }, key, manager.name) : { held: false as boolean, note: undefined as string | undefined }
      if (gate.held) {
        await appendAudit(root, { actor: 'owner', worker: manager.name, type: 'slack.held', issue: key, message: 'the pull request changes founder-level files: waiting for a founder in the escalations channel' })
        return
      }
      const launched = await this.launchManagerStep({
        manager: manager.name,
        managerConfig,
        managerSettings,
        project: scope.project,
        teamId,
        match,
        key,
        sessionName: `${manager.role === 'pm' ? 'PM' : 'TM'} · ${repoName}#${number} · request`,
        cwd: projectRootPath(scope.project, this.deps.repos, repo?.path),
        context: {
          issue: key,
          id: addressed.id,
          content: addressed.content,
          message: addressed.content,
          sender: message.author ?? (message.user ? `<@${message.user}>` : ''),
          channel: message.channel,
          thread: conversation,
          title: view?.title ?? (await this.titleOf(key)),
          status: status?.status ?? '',
          stage: status?.stage ?? '',
          waiting: status?.waitingLabel ?? '',
          url: view?.url ?? '',
        },
        tierText: addressed.content,
        pmTrigger: {
          issue: key,
          status: status?.status ?? 'blocked',
          ...(status?.waitingLabel ? { waiting: status.waitingLabel } : {}),
          ...(status?.stage ? { stage: status.stage } : {}),
          at: this.clock().toISOString(),
        },
        slack: { channel: message.channel, threadTs: conversation },
        fromPerson: isPerson(message, await this.personIds()),
        // The step's prompt carries the message when it uses {message} (the defaults do); otherwise it is added.
        extraPrompt:
          (/\{(message|content)\}/.test(match.step.prompt) ? '' : slackNote({ id: addressed.id, content: addressed.content, channel: message.channel, thread: conversation })) +
          (late && !late.seen ? `\n\nNote: when this message arrived, and for a while after, the issue did not show ${late.waitFor}. Check the issue's labels and pull request first, and say what is missing instead of assuming.` : '') +
          (gate.note ? `\n\n${gate.note}` : ''),
      })
      await appendAudit(root, {
        actor: 'owner',
        worker: manager.name,
        type: launched === 'started' ? 'slack.request-started' : 'slack.request-queued',
        issue: key,
        message: `${manager.name}: ${addressed.content.slice(0, 120)}`,
      })
      if (launched === 'no-profile') await this.slackProblem('slack.ignored', `${manager.name} has no usable provider, so the request about ${key} was not handled`, key)
    } catch (err) {
      await this.slackProblem('slack.error', `a message could not be handled: ${(err as Error).message}`)
    }
  }

  /** Starts the requests that waited for an issue to show a state: once it shows it, or when the wait is over. */
  private async processPendingSlack(): Promise<void> {
    const root = this.deps.journal.root
    for (const entry of await readPending(root)) {
      const request = parseRequest(bodyOf(entry.message.text))
      const scope = scopeOfChannel(await readFactory(root), entry.message.channel)
      const key = request?.id && scope ? resolveIssueKey(request.id, scope.project) : undefined
      const observed = key ? this.views.get(key)?.status : undefined
      const labels = key ? this.repoFor(resolveRef(key))?.pipeline.labels : undefined
      const seen = Boolean(observed && labels && observationFits({ status: entry.waitFor }, { status: observed, pmWaiting: labels.pmWaiting }))
      if (!seen && this.clock().getTime() - Date.parse(entry.since) < entry.waitSeconds * 1000) continue
      await removePending(root, entry.message.id)
      await this.handleSlackGuarded(entry.message, { seen, waitFor: entry.waitFor })
    }
  }

  /**
   * A message "@<collaborator> <issue> <text>" from anyone but that collaborator: delivered to its session for that
   * issue, typed into the live one or resumed with the text as the reason. Returns whether it addressed a collaborator.
   */
  private async tryCollaboratorMessage(
    message: SlackMessage,
    scope: NonNullable<ReturnType<typeof scopeOfChannel>>,
    states: Awaited<ReturnType<typeof workerStates>>,
    personaFor: (worker: Awaited<ReturnType<typeof workerStates>>[number]) => ReturnType<typeof personaOf>,
    request?: SlackRequest,
  ): Promise<boolean> {
    const addressed = request ?? parseRequest(message.text)
    if (!addressed?.id) return false
    const projectKey = scope.project.id.toLowerCase()
    const worker = states.find(
      (candidate) =>
        (candidate.role ?? 'issues') === 'issues' &&
        (candidate.projectId ?? candidate.project).toLowerCase() === projectKey &&
        (!scope.teamId || (candidate.teamId ?? defaultTeamId(candidate.role)) === scope.teamId) &&
        addressesWorker(addressed.addressee, { name: candidate.name, displayName: candidate.displayName, handle: personaFor(candidate).handle, aliases: personaFor(candidate).aliases }, false),
    )
    if (!worker) return false
    // Someone has to check the work who did not do it: a collaborator's own post never comes back to it.
    const own = [worker.name, worker.displayName, personaFor(worker).name].filter((entry): entry is string => Boolean(entry)).map((entry) => entry.toLowerCase())
    if (message.botId && message.author && !isPerson(message, await this.personIds()) && own.includes(message.author.toLowerCase())) return true
    const key = resolveIssueKey(addressed.id, scope.project)
    if (!key) {
      await this.slackProblem('slack.unresolved', `"${addressed.id}" in a message to ${worker.name} is not an issue of ${scope.project.name} (write org/repo#42, repo#42 or #42)`)
      return true
    }
    await this.deliverToCollaborator(worker, key, addressed.content, message.user ? `<@${message.user}>` : message.author ?? '', message.channel)
    return true
  }

  /** Types the text into the collaborator's live session for the issue, or resumes its last background session with it. */
  private async deliverToCollaborator(
    worker: Awaited<ReturnType<typeof workerStates>>[number],
    key: string,
    content: string,
    sender: string,
    channel: string,
  ): Promise<void> {
    const [owner, rest] = key.split('/')
    const [repoName, number] = rest.split('#')
    const ref = { owner, repo: repoName, number: Number(number) }
    if (worker.driver === 'person') {
      markDelivered() // a person holds it and reads Slack
      await this.slackProblem('slack.ignored', `a message about ${key} is for ${worker.displayName ?? worker.name}, held by a person: it waits for them in Slack`, key)
      return
    }
    if (!worker.active.some((entry) => keyOf(entry) === key)) {
      await this.handOver(worker, ref, key, content, sender)
      return
    }
    if (holderUsesIssueTypes(this.deps.journal.root, ref)) await loadIssueTypes(this.deps.github, ref).catch(() => undefined)
    const text = resumeMessageFor((await readWorkerPipelines(worker.name).catch(() => undefined))?.pipelines ?? [], cachedIssueType(ref), { message: content, sender, channel, issue: key })
    const live = [...this.liveRuns.values()].find((entry) => keyOf(entry.ref) === key && entry.meta.kind === 'interactive' && entry.meta.endedAt === undefined)
    if (live) {
      await this.deps.runner.nudgeDetached(live.meta.sessionId, text)
      markDelivered()
      await appendAudit(this.deps.journal.root, { actor: 'owner', worker: worker.name, type: 'slack.delivered', issue: key, message: `typed into the live session of ${worker.name}` })
      return
    }
    const repo = this.repoFor(ref)
    const { runs } = await this.deps.journal.listRuns(ref)
    // Only a session that waits for an answer is resumed with a message. While a stage runs, or after the last one
    // handed off, the message stays in the item's thread, where the next session reads it: resuming an older stage's
    // session would run a stage that is already done.
    if (runs.some((run) => run.kind === 'headless' && run.endedAt === undefined)) {
      await this.keepForNextSession(ref, sender, content)
      await appendAudit(this.deps.journal.root, { actor: 'owner', worker: worker.name, type: 'slack.noted', issue: key, message: `${worker.name} is working on it; the message goes to its next session or wake` })
      return
    }
    const newest = runs.filter((run) => run.kind === 'headless').sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))[0]
    if (newest && newest.outcome !== undefined && newest.outcome !== 'needs-human') {
      await this.keepForNextSession(ref, sender, content)
      await appendAudit(this.deps.journal.root, { actor: 'owner', worker: worker.name, type: 'slack.noted', issue: key, message: `${worker.name} is not waiting for an answer on it; the message goes to its next session` })
      return
    }
    const latest = runs.filter((run) => run.sessionId && run.endedAt !== undefined).sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))[0]
    const stage = repo && latest?.stage ? stageByName(repo.pipeline, latest.stage) : undefined
    if (!repo || !latest || !stage || latest.kind !== 'headless') {
      await this.slackProblem('slack.ignored', `${worker.name} has no session of ${key} that can take the message (its last one is not a finished background session), so it was not delivered`, key)
      return
    }
    const entry = await this.deps.journal.readIssue(ref.owner, ref.repo, ref.number)
    const settings = await this.settingsFor(ref, stage.name, entry?.overrides?.[stage.name])
    const how: LaunchHow = { profileName: settings.profile, model: settings.model, effort: settings.effort, resume: { runId: latest.runId, sessionId: latest.sessionId as string }, message: text }
    // Its provider is out: the stage starts fresh on the model its settings choose now (`launch`). Every model out: the
    // message waits with the stage, and the wake after the reset delivers it.
    const outage = await this.resumeOutage(ref, stage.name, how)
    if (outage && !outage.to) {
      await this.keepForNextSession(ref, sender, content)
      await this.allOutNotice(ref, latest, stage.name, outage)
      await appendAudit(this.deps.journal.root, { actor: 'owner', worker: worker.name, type: 'slack.noted', issue: key, message: `every model ${stage.name} may use is out; the message waits with the stage` })
      return
    }
    await this.launch(ref, repo, stage, how)
    await appendAudit(this.deps.journal.root, { actor: 'owner', worker: worker.name, type: 'slack.delivered', issue: key, message: outage ? `started the ${stage.name} stage of ${worker.name} afresh with the message (its session's provider is out)` : `resumed the ${stage.name} session of ${worker.name} with the message` })
  }

  /**
   * A message to a collaborator about an issue it does not hold ("@X <issue> please address it", "please continue it"):
   * the issue is handed to it. If another collaborator holds it and is running, it is refused and said so; if that one
   * is off or paused (crashed, sick) the issue is taken from it. The text is written on the issue so the session that
   * starts reads it with the rest of the issue's context; the worker takes the issue on its next cycle, outside its scope.
   */
  private async handOver(
    worker: Awaited<ReturnType<typeof workerStates>>[number],
    ref: IssueRef,
    key: string,
    content: string,
    sender: string,
  ): Promise<void> {
    const root = this.deps.journal.root
    if (!this.repoFor(ref)) {
      await this.slackProblem('slack.ignored', `${key} is not in a repository ${worker.displayName ?? worker.name} works in, so it was not handed to them`, key)
      return
    }
    // Only an item with a stage to run is handed over. A message about one waiting on a review, a blocker or nothing
    // (a reply, a "noted") stays in its thread: handing it over made the Contributor take it and drop it again, and
    // wrote the message on the issue each time.
    const now = this.views.get(key)?.status.status
    if (!mayHandOver(now)) {
      await appendAudit(root, { actor: 'owner', worker: worker.name, type: 'slack.noted', issue: key, message: `${key} has nothing for ${worker.name} to run (${now}); the message stays in its thread` })
      return
    }
    const claim = await readClaim(root, ref)
    const holder = claim && claim.worker !== worker.name && Date.parse(claim.expiresAt) > Date.now() ? claim.worker : undefined
    if (holder) {
      const holderState = (await workerStates(root)).find((state) => state.name === holder)
      // An item its holder's sessions keep declining (a review its author may not do) can be taken from a running holder.
      const declinedByHolder = this.views.get(key)?.status.status === 'deferred'
      if (holderState && effectiveState(holderState).status === 'running' && !declinedByHolder) {
        await this.slackProblem('slack.ignored', `${key} is held by ${holder}, which is running, so it was not handed to ${worker.name} (pause or switch off ${holder} first)`, key)
        return
      }
      await releaseClaim(root, ref, holder)
      await mutateWorkerState(root, holder, (state) => ({ ...state, active: state.active.filter((entry) => keyOf(entry) !== key) })).catch(() => undefined)
    }
    try {
      await this.deps.github.comment({ owner: ref.owner, name: ref.repo }, ref.number, `Message from Slack${sender ? ` (${sender})` : ''} to ${worker.displayName ?? worker.name}: ${content}`)
    } catch (err) {
      await this.slackProblem('slack.error', `the message to ${worker.name} could not be written on ${key}: ${(err as Error).message}`, key)
    }
    const added = await requestAssignment(root, worker.name, ref)
    markDelivered()
    await appendAudit(root, { actor: 'owner', worker: worker.name, type: 'slack.assigned', issue: key, message: `${worker.name}${holder ? ` (taken from ${holder})` : ''}${added ? '' : ': already requested'}` })
  }

  /**
   * A worker's issue waiting for an answer: a comment on the issue or on its open pull request is the answer (the
   * repositories say the outcome goes on the issue), so it resumes that session with the new comments, as a Slack
   * reply would. Anything written after the session stopped counts. A person's comment (no `## …` heading) written
   * while the session still ran counts too: the session may never have read it. The app cannot tell who wrote a
   * comment (one shared account), so a person's comment is told by its form. Each comment wakes it once.
   */
  private async wakeOnComment(ref: IssueRef, repo: ResolvedRepo, snapshot: Snapshot, entry: IssueEntry, runs: RunMeta[]): Promise<boolean> {
    const key = keyOf(ref)
    if ([...this.liveRuns.values()].some((live) => keyOf(live.ref) === key)) return false
    const latest = runs.filter((run) => run.kind === 'headless' && run.sessionId).sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))[0]
    if (!latest || latest.endedAt === undefined || latest.outcome !== 'needs-human') return false
    const stage = latest.stage ? stageByName(repo.pipeline, latest.stage) : undefined
    if (!stage) return false
    const woken = this.woken.get(key) ?? entry.wokenAt
    const wokenMs = woken ? Date.parse(woken) : 0
    const since = Math.max(Date.parse(latest.endedAt), wokenMs)
    const duringRun = Math.max(Date.parse(latest.startedAt), wokenMs)
    const comments = [...snapshot.comments, ...(await this.pullComments(ref))]
    const fresh = comments.filter((comment) => {
      const at = Date.parse(comment.createdAt)
      // The stage's own hand-off ("## Implement: waiting") is not an answer; "## Implement: waiting answered" is.
      if (at > since) return (comment.body.trimStart().split('\n')[0] ?? '').trim() !== `## ${stage.name}: waiting`
      return at > duringRun && personComment(comment.body)
    })
    if (!fresh.length && !entry.slackNotes?.length) return false
    const settings = await this.settingsFor(ref, stage.name, entry.overrides?.[stage.name])
    const how: LaunchHow = { profileName: settings.profile, model: settings.model, effort: settings.effort, resume: { runId: latest.runId, sessionId: latest.sessionId as string } }
    // Every model the stage may use is out: the answer waits with the stage, untaken, until the earliest reset.
    const outage = await this.resumeOutage(ref, stage.name, how)
    if (outage && !outage.to) {
      await this.allOutNotice(ref, latest, stage.name, outage)
      return false
    }
    // Slack messages kept for this item's session are answers too (a person wrote them).
    const notes = entry.slackNotes?.length ? await this.takeSlackNotes(ref) : []
    fresh.push(...notes)
    if (!fresh.length) return false
    // A wait answered by the team over and over (answer, wait again, answer...) is a loop, not progress: after three
    // wakes in an hour the stage waits for a real answer, and the app says so once in its own channel.
    // Counted per stage: moving to the next stage is progress, so its wakes start again from none.
    // A person's comment always wakes the stage, even when the item was held as a loop; the cap only stops the team's
    // own comments going round.
    const personAnswered = notes.length > 0 || fresh.some((comment) => personComment(comment.body))
    if (!personAnswered && this.tooManyWakes(`${key} ${stage.name}`, key)) return false
    const newest = fresh.filter((comment) => !notes.includes(comment)).map((comment) => comment.createdAt).sort().at(-1)
    if (newest) {
      this.woken.set(key, newest)
      const current = (await this.deps.journal.readIssue(ref.owner, ref.repo, ref.number)) ?? entry
      await this.deps.journal.writeIssue(ref.owner, ref.repo, ref.number, { ...current, wokenAt: newest })
    }
    const message = [
      `New message${fresh.length > 1 ? 's' : ''} about ${key} since you stopped to wait (on GitHub or in Slack):`,
      ...fresh.sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map(commentText),
      "Read it with the issue and the item's thread, and go on as the repository's Waiting rules say.",
    ].join('\n\n')
    await this.launch(ref, repo, stage, { ...how, message })
    await appendAudit(this.deps.journal.root, { actor: 'owner', type: 'issue.woken', issue: key, message: `${outage ? `started the ${stage.name} stage afresh (its session's provider is out)` : `resumed the ${stage.name} session`} with ${fresh.length} new comment(s)` })
    return true
  }

  /** Every label the app adds goes through here, so none is added without an event. */
  private async addLabelLogged(ref: IssueRef, label: string, event: { type: string; stage: string; message: string }): Promise<void> {
    await this.deps.github.addLabel({ owner: ref.owner, name: ref.repo }, ref.number, label)
    await appendAudit(this.deps.journal.root, { actor: 'owner', issue: keyOf(ref), ...event })
  }

  /**
   * Puts a stage's label back, only if the issue, read again now, is still at that stage (`restoreRefusal`): an app's
   * late retry must not give a second stage label to an issue that moved on. False when refused, with an event why.
   */
  private async putStageLabel(ref: IssueRef, repo: ResolvedRepo, stage: Stage, how: { since?: string; type: string; message: string }): Promise<boolean> {
    const snapshot = await this.deps.github.snapshot({ owner: ref.owner, name: ref.repo }, ref.number)
    const refusal = restoreRefusal(snapshot, repo.pipeline, stage, how.since)
    if (refusal) {
      await appendAudit(this.deps.journal.root, { actor: 'owner', type: 'label.restore-skipped', issue: keyOf(ref), stage: stage.name, message: `${stage.label} not put back: ${refusal}` })
      return false
    }
    if (!snapshot.labels.includes(stage.label)) await this.addLabelLogged(ref, stage.label, { type: how.type, stage: stage.name, message: how.message })
    return true
  }

  /**
   * Two stage labels stop an item for everyone. A label left behind by a stage that handed off (a session that did not
   * claim the item, or labelled it while another held it) is taken off and the item goes on. Otherwise the Team
   * Manager is told, once per pair of labels.
   */
  private async settleStageLabels(ref: IssueRef, repo: ResolvedRepo, snapshot: Snapshot, entry: IssueEntry): Promise<Snapshot> {
    const labels = repo.pipeline.stages.map((stage) => stage.label).filter((label) => snapshot.labels.includes(label))
    if (snapshot.state === 'CLOSED' || labels.length < 2) {
      if (entry.invalidNoted) {
        delete entry.invalidNoted
        await this.deps.journal.writeIssue(ref.owner, ref.repo, ref.number, entry)
      }
      return snapshot
    }
    const key = keyOf(ref)
    const { runs } = await this.deps.journal.listRuns(ref)
    const stale = staleStageLabel(snapshot, repo.pipeline, runs)
    try {
      if (stale) {
        await this.deps.github.removeLabel({ owner: ref.owner, name: ref.repo }, ref.number, stale)
        await appendAudit(this.deps.journal.root, { actor: 'owner', type: 'label.stale-removed', issue: key, message: `${stale} taken off: its stage had handed off (the issue had ${labels.join(', ')})` })
        return { ...snapshot, labels: snapshot.labels.filter((label) => label !== stale) }
      }
      if (entry.invalidNoted !== labels.join(' ')) {
        await this.tellManagerTwoStages(ref, labels)
        entry.invalidNoted = labels.join(' ')
        await this.deps.journal.writeIssue(ref.owner, ref.repo, ref.number, entry)
      }
    } catch (err) {
      this.emit({ type: 'warning', ref, message: `could not sort out the two stage labels of ${key}: ${(err as Error).message}` })
    }
    return snapshot
  }

  /** Says in the item's thread that it has two stage labels, and wakes the Team Manager to take one off. */
  private async tellManagerTwoStages(ref: IssueRef, labels: string[]): Promise<void> {
    const root = this.deps.journal.root
    const key = keyOf(ref)
    const factory = await readFactory(root)
    const states = await workerStates(root)
    const holder = states.find((worker) => (worker.role ?? 'issues') === 'issues' && [...worker.active, ...(worker.requested ?? [])].some((held) => keyOf(held) === key))
    const manager = states.find((worker) => {
      if (worker.role !== 'manager' || !aiWorking(worker)) return false
      const project = findProject(factory, worker.projectId ?? worker.project)
      if (holder) return project === findProject(factory, holder.projectId ?? holder.project) && (worker.teamId ?? defaultTeamId(worker.role)) === (holder.teamId ?? defaultTeamId(holder.role))
      return Boolean(project?.repos.includes(ref.repo))
    })
    const project = manager ? findProject(factory, manager.projectId ?? manager.project) : undefined
    const teamId = manager ? (manager.teamId ?? defaultTeamId(manager.role)) : undefined
    const team = project?.teams.find((candidate) => candidate.id === teamId)
    if (!manager || !project || !team) {
      await appendAudit(root, { actor: 'owner', type: 'label.ambiguous', issue: key, message: `two stage labels (${labels.join(', ')}) and no Team Manager is on` })
      return
    }
    const message = twoStagesMessage(key, labels)
    const channel = team.settings?.slackChannel ?? project.slackChannel
    const bot = readSlackBotToken()
    if (channel && bot) {
      const thread = await itemThread(root, channel, key)
      const posted = await (this.deps.slackApi ?? slackApi(bot))('chat.postMessage', { channel, ...(thread ? { thread_ts: thread.ts } : {}), text: message }).catch(() => undefined)
      if (!thread && posted?.ok === true && typeof posted.ts === 'string') {
        await rememberThread(root, { channel, ts: posted.ts, author: manager.name, issue: key, at: this.clock().toISOString() })
      }
    }
    await appendAudit(root, { actor: 'owner', worker: manager.name, type: 'label.ambiguous', issue: key, message: `two stage labels: ${labels.join(', ')}` })
    await this.startTeamPipeline({ manager, project, team, source: 'team.attention', sessionName: `TM · ${key.split('/')[1]} · two stages`, key: `two-stages:${key}:${this.clock().toISOString()}`, message, light: true, tierText: message })
  }

  /**
   * A stage that stops on an open blocker takes its stage label off and links the blocker (the repositories' rule).
   * The app remembers the stage while the blocker is open, and puts its label back once every blocker is closed, so
   * the item moves again without anyone having to remember it.
   */
  private async restoreStageAfterBlocker(ref: IssueRef, repo: ResolvedRepo, snapshot: Snapshot, entry: IssueEntry, status: IssueStatus): Promise<void> {
    if (snapshot.state === 'CLOSED') return
    const stageLabels = new Set(repo.pipeline.stages.map((stage) => stage.label))
    const unlabelled = !snapshot.labels.some((label) => stageLabels.has(label) || repo.pipeline.labels.waiting.includes(label) || label === repo.pipeline.labels.done)
    if (status.status === 'dependency' && unlabelled && status.stage) {
      if (entry.heldWithoutStage !== status.stage) {
        entry.heldWithoutStage = status.stage
        await this.deps.journal.writeIssue(ref.owner, ref.repo, ref.number, entry)
      }
      return
    }
    if (!entry.heldWithoutStage || status.status === 'dependency') return
    const stage = stageByName(repo.pipeline, entry.heldWithoutStage)
    delete entry.heldWithoutStage
    await this.deps.journal.writeIssue(ref.owner, ref.repo, ref.number, entry)
    // Someone already moved it on (a label, review, or closed): nothing to give back.
    if (!stage || !unlabelled || status.status !== 'elsewhere') return
    await this.putStageLabel(ref, repo, stage, { type: 'issue.stage-restored', message: `its blockers are closed: \`${stage.label}\` is back` })
  }

  /** Comments on an item's open pull requests, read at most every two minutes per item. */
  private readonly pullCommentCache = new Map<string, { at: number; comments: PlacedComment[] }>()
  private async pullComments(ref: IssueRef): Promise<PlacedComment[]> {
    const read = this.deps.github.pullRequestComments
    if (!read) return []
    const key = keyOf(ref)
    const now = this.clock().getTime()
    const cached = this.pullCommentCache.get(key)
    if (cached && now - cached.at < (this.deps.pullCommentsEveryMs ?? 120_000)) return cached.comments
    const comments = await read.call(this.deps.github, { owner: ref.owner, name: ref.repo }, ref.number).catch(() => cached?.comments ?? [])
    this.pullCommentCache.set(key, { at: now, comments })
    return comments
  }

  /** A Slack message for an item's session that cannot take it now: given at its next start or wake. */
  private async keepForNextSession(ref: IssueRef, from: string, text: string): Promise<void> {
    const entry = await this.deps.journal.readIssue(ref.owner, ref.repo, ref.number)
    if (!entry) return
    const notes = [...(entry.slackNotes ?? []), { at: this.clock().toISOString(), from, text }].slice(-20)
    await this.deps.journal.writeIssue(ref.owner, ref.repo, ref.number, { ...entry, slackNotes: notes })
    markDelivered()
  }

  /** The Slack messages kept for an item's session, as comments, and forgets them (they are given now). */
  private async takeSlackNotes(ref: IssueRef): Promise<PlacedComment[]> {
    const entry = await this.deps.journal.readIssue(ref.owner, ref.repo, ref.number)
    if (!entry?.slackNotes?.length) return []
    const { slackNotes, ...rest } = entry
    await this.deps.journal.writeIssue(ref.owner, ref.repo, ref.number, rest)
    return slackNotes.map((note) => ({ body: note.text, createdAt: note.at, where: `Slack, from ${note.from || 'someone'}` }))
  }

  /**
   * A fresh stage start: people's comments (on the issue or its pull request) written since the item's previous
   * session started and not yet given to a session. The previous session may have handed off without reading them.
   */
  private async unreadPersonComments(ref: IssueRef): Promise<string | undefined> {
    const key = keyOf(ref)
    const { runs } = await this.deps.journal.listRuns(ref).catch(() => ({ runs: [] as RunMeta[] }))
    const previous = runs.filter((run) => run.kind === 'headless').sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))[0]
    if (!previous) return undefined
    const entry = await this.deps.journal.readIssue(ref.owner, ref.repo, ref.number)
    const woken = this.woken.get(key) ?? entry?.wokenAt
    const from = Math.max(Date.parse(previous.startedAt), woken ? Date.parse(woken) : 0)
    const snapshot = await this.deps.github.snapshot({ owner: ref.owner, name: ref.repo }, ref.number).catch(() => undefined)
    const notes = await this.takeSlackNotes(ref)
    const commented = [...(snapshot?.comments ?? []), ...(await this.pullComments(ref))]
      .filter((comment) => Date.parse(comment.createdAt) > from && personComment(comment.body))
    const unread = [...commented, ...notes].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    if (!unread.length) return undefined
    const newest = commented.map((comment) => comment.createdAt).sort().at(-1)
    if (newest) {
      this.woken.set(key, newest)
      const current = await this.deps.journal.readIssue(ref.owner, ref.repo, ref.number)
      if (current) await this.deps.journal.writeIssue(ref.owner, ref.repo, ref.number, { ...current, wokenAt: newest })
    }
    return [`People wrote about ${key} while the last session ran (on GitHub or in Slack); read and act on it:`, ...unread.map(commentText)].join('\n\n')
  }

  private readonly wakes = new Map<string, number[]>()
  private readonly loopNoted = new Set<string>()
  /** Whether `key` was woken or handed to its manager three times in the last hour (and records this one if not). */
  private tooManyWakes(key: string, issue = key.split(' ')[0]): boolean {
    const next = nextWake(this.wakes.get(key) ?? [], this.clock().getTime())
    this.wakes.set(key, next.times)
    if (!next.allowed) {
      if (!this.loopNoted.has(key)) {
        this.loopNoted.add(key)
        void appendAudit(this.deps.journal.root, { actor: 'owner', type: 'issue.loop-held', issue, message: 'woken three times in an hour without progress: it waits for a real answer now' }).catch(() => undefined)
        void this.postToApp(`${issue} went round in circles (its wait was answered and it waited again three times in an hour), so the app stopped waking it. It goes on with an answer in Slack or a change of its labels.`, 2).catch(() => undefined)
      }
      return true
    }
    this.loopNoted.delete(key)
    return false
  }

  /**
   * Wakes a team's Team Manager to choose more work when fewer items are marked as next work and not yet picked than
   * the team has Contributors on (`nextWork.ts`). Checked every two minutes from the issues, never from sessions.
   */
  private async checkNextWork(factory: Awaited<ReturnType<typeof readFactory>>, states: Awaited<ReturnType<typeof workerStates>>): Promise<void> {
    const interval = this.deps.nextWorkIntervalMs ?? 120_000
    if (interval <= 0) return
    const now = this.clock()
    if (now.getTime() - this.nextWorkCheckedAt < interval) return
    this.nextWorkCheckedAt = now.getTime()
    const root = this.deps.journal.root
    const memory = await readNextWork(root)
    let changed = false
    const held = new Set(states.flatMap((worker) => [...worker.active, ...(worker.requested ?? [])].map((ref) => keyOf(ref))))
    for (const project of factory.projects) {
      const repos = this.deps.repos.filter((repo) => project.repos.some((entry) => entry === `${repo.owner}/${repo.name}` || entry === repo.name))
      if (!repos.length) continue
      for (const team of project.teams) {
        const inTeam = (worker: (typeof states)[number]) =>
          (worker.projectId ?? worker.project).toLowerCase() === project.id.toLowerCase() && (worker.teamId ?? defaultTeamId(worker.role)) === team.id
        if (team.settings?.nextWork === false) continue
        // A stopped line takes no new work until a founder resumes it (`quality.ts`).
        if (await lineStopped(root, `${project.id}/${team.id}`)) continue
        const manager = states.find((worker) => worker.role === 'manager' && inTeam(worker) && aiWorking(worker))
        if (!manager) continue
        const contributors = states.filter((worker) => (worker.role ?? 'issues') === 'issues' && inTeam(worker) && aiWorking(worker))
        const contributorsOn = contributors.length
        if (!contributorsOn) continue
        // Who has nothing to work on: every item it holds waits (on a person, another issue, or has no stage).
        const idle = contributors.filter((worker) => [...worker.active, ...(worker.requested ?? [])].every((ref) => isPassiveAssignment(this.views.get(keyOf(ref))?.status.status)))
        // Who is on the last stage before ready for review with its last item: asked ahead, so it does not run out.
        const finishing = contributors.filter((worker) => {
          const moving = [...worker.active, ...(worker.requested ?? [])].filter((ref) => !isPassiveAssignment(this.views.get(keyOf(ref))?.status.status))
          return moving.length > 0 && moving.every((ref) => {
            const stage = this.views.get(keyOf(ref))?.status.stage
            const repo = this.repoFor(ref)
            return stage !== undefined && repo !== undefined && stage === finalStageName(repo.pipeline.stages)
          })
        })
        const open: { repo: string; number: number; labels: string[] }[] = []
        let unpicked = 0
        for (const repo of repos) {
          const next = repo.pipeline.stages[0]?.label
          const waiting = new Set(repo.pipeline.labels.waiting)
          for (const issue of await this.deps.github.listOpenIssues({ owner: repo.owner, name: repo.name })) {
            const key = `${repo.owner}/${repo.name}#${issue.number}`
            open.push({ repo: `${repo.owner}/${repo.name}`, number: issue.number, labels: issue.labels })
            // An item blocked by an open issue cannot be picked: it is not work for an idle Contributor.
            if (next && issue.labels.includes(next) && !issue.labels.some((label) => waiting.has(label)) && !held.has(key)) {
              const blocked = (await this.dependencies.check({ owner: repo.owner, name: repo.name }, issue.number).catch(() => undefined))?.blockers.length
              if (!blocked) unpicked += 1
            }
          }
        }
        const inPipeline = (label: string) =>
          repos.some((repo) => repo.pipeline.labels.done === label || repo.pipeline.labels.waiting.includes(label) || repo.pipeline.stages.some((stage) => stage.label === label))
        // A Contributor becoming idle is a change too.
        const fingerprint = `${poolFingerprint(open, inPipeline)}|idle:${idle.map((worker) => worker.name).sort().join(',')}|finishing:${finishing.map((worker) => worker.name).sort().join(',')}`
        const teamKey = `${project.id}/${team.id}`
        const last = memory[teamKey]
        const perContributor = team.settings?.nextWorkPerContributor ?? NEXT_WORK_PER_CONTRIBUTOR
        const base = { unpicked, contributorsOn, fingerprint, now, last, finishing: finishing.length, perContributor }
        // Whether the last ask gave work is looked up only when it decides (it may read GitHub's label history).
        const matters = last?.firedAt !== undefined && nextWorkDecision({ ...base, gaveWork: false }) === 'rest' && nextWorkDecision({ ...base, gaveWork: true }) === 'fire'
        const gaveWork = matters ? await this.workGivenSince(manager.name, new Set(contributors.map((worker) => worker.name)), last.firedAt as string) : false
        const input = { ...base, gaveWork }
        const decision = nextWorkDecision(input)
        if (decision === 'rest' && idle.length) {
          // Someone is idle and the Team Manager is not asked: said once a day per reason, never silent.
          const reason = restReason(input)
          const said = `${teamKey}|${now.toISOString().slice(0, 10)}|${reason}`
          if (reason && !this.idleSaid.has(said)) {
            this.idleSaid.add(said)
            await this.postToApp(`${idle.map((worker) => worker.displayName ?? worker.name).join(' and ')} ${idle.length === 1 ? 'has' : 'have'} nothing to work on in ${team.name}: ${reason}.`, 2, false)
          }
        }
        if (decision !== 'fire') continue
        const names = idle.map((worker) => worker.displayName ?? worker.name)
        const ending = finishing.map((worker) => worker.displayName ?? worker.name)
        const why =
          `${unpicked} item(s) are marked as next work and not picked, and ${contributorsOn} Contributor(s) are on` +
          (names.length ? `; ${names.join(' and ')} ${names.length === 1 ? 'has' : 'have'} nothing to work on` : '') +
          (ending.length ? `; ${ending.join(' and ')} ${ending.length === 1 ? 'is' : 'are'} on the last stage of their last item` : '') +
          `: keep about ${perContributor} item(s) per Contributor marked (${perContributor * contributorsOn} in all), in the repository's Next work order`
        const launched = await this.startTeamPipeline({ manager, project, team, source: 'team.next-work-low', sessionName: `TM · ${team.name} · next work`, key: `next-work:${teamKey}:${now.toISOString()}`, message: why })
        if (!launched) continue
        memory[teamKey] = firedState(memory[teamKey], fingerprint, now, gaveWork)
        changed = true
        await appendAudit(root, { actor: 'owner', worker: manager.name, type: 'team.next-work', message: `${manager.name}: ${why} (${launched})` })
      }
    }
    if (changed) await writeNextWork(root, memory)
  }

  private readonly idleSaid = new Set<string>()
  private readonly markedAfter = new Set<string>()
  /**
   * Whether the ask at `since` gave work: the Team Manager handed an item out after it, or one of the team's
   * Contributors took (Slack) or started an item that was marked as next work after it.
   */
  private async workGivenSince(manager: string, contributors: Set<string>, since: string): Promise<boolean> {
    const events = (await readAudit(this.deps.journal.root, { tail: 3000 }).catch(() => [])).filter((event) => event.at > since)
    if (events.some((event) => event.type === 'assignment.handed' && event.worker === manager)) return true
    const taken = new Set(events
      .filter((event) => (event.type === 'slack.assigned' || event.type === 'assignment.started') && event.worker && contributors.has(event.worker) && event.issue)
      .map((event) => event.issue as string))
    for (const key of taken) {
      if (this.markedAfter.has(`${key}|${since}`)) return true
      const match = /^([^/]+)\/([^#]+)#(\d+)$/.exec(key)
      const ref = match ? { owner: match[1], repo: match[2], number: Number(match[3]) } : undefined
      const label = ref ? this.repoFor(ref)?.pipeline.stages[0]?.label : undefined
      if (!ref || !label) continue
      const labels = await this.deps.github.labelEvents({ owner: ref.owner, name: ref.repo }, ref.number).catch(() => [])
      if (labels.some((entry) => entry.event === 'labeled' && entry.label === label && entry.at > since)) {
        this.markedAfter.add(`${key}|${since}`)
        return true
      }
    }
    return false
  }

  /**
   * Starts the Team Manager's pipeline whose start event is `source` (an event the app raises for a team, not GitHub
   * or Slack). Returns what was launched, or undefined when the TM has no such pipeline on or one is still open.
   */
  private async startTeamPipeline(input: {
    manager: Awaited<ReturnType<typeof workerStates>>[number]
    project: Awaited<ReturnType<typeof readFactory>>['projects'][number]
    team: Awaited<ReturnType<typeof readFactory>>['projects'][number]['teams'][number]
    source: string
    sessionName: string
    key: string
    message: string
    light?: boolean
    tierText?: string
  }): Promise<string | undefined> {
    const { manager, project, team } = input
    const managerConfig = await loadWorkerConfig(manager.name).catch(() => undefined)
    if (!managerConfig) return undefined
    const own = await effectiveWorkerPipelines(manager.name, managerConfig, undefined, team.settings?.manager?.prompts)
    let match: NonNullable<ReturnType<typeof pipelineFor>> | undefined
    for (const pipeline of own.pipelines.filter((entry) => entry.enabled)) {
      const event = pipeline.nodes.find((node) => node.type === 'event' && node.kind === 'start' && node.source === input.source)
      const target = event && pipeline.edges.find((edge) => edge.from === event.id)?.to
      const step = target ? pipeline.nodes.find((node) => node.type === 'step' && node.id === target) : undefined
      if (event?.type === 'event' && step?.type === 'step') {
        match = { pipeline, event, step }
        break
      }
    }
    if (!match) return undefined
    const pipelineId = match.pipeline.id
    const busy =
      [...this.liveGeneric.values()].some((meta) => meta.name === input.sessionName && meta.endedAt === undefined) ||
      (await listInstances(this.deps.journal.root)).some((instance) => instance.worker === manager.name && instance.pipeline === pipelineId && instance.state !== 'done')
    if (busy) return undefined
    return this.launchManagerStep({
      manager: manager.name,
      managerConfig,
      managerSettings: team.settings?.manager,
      project,
      teamId: team.id,
      match,
      key: input.key,
      sessionName: input.sessionName,
      cwd: projectRootPath(project, this.deps.repos),
      context: { issue: '', message: input.message, content: input.message, sender: 'the app', channel: team.settings?.slackChannel ?? 'the team channel', thread: 'none' },
      ...(input.light ? { light: true } : {}),
      ...(input.tierText ? { tierText: input.tierText } : {}),
    })
  }

  /**
   * What each team's Team Manager should look at, found by code (`teamSignals.ts`): a new issue, a stuck item, a long
   * wait. A session starts only when there is one, each is shown once, and the daily note comes at the team's hour.
   */
  private async checkTeamSignals(factory: Awaited<ReturnType<typeof readFactory>>, states: Awaited<ReturnType<typeof workerStates>>): Promise<void> {
    const interval = this.deps.signalsIntervalMs ?? 300_000
    if (interval <= 0) return
    const now = this.clock()
    if (now.getTime() - this.signalsCheckedAt < interval) return
    this.signalsCheckedAt = now.getTime()
    const root = this.deps.journal.root
    const memory = await readTeamSignals(root)
    let changed = false
    for (const project of factory.projects) {
      const repos = this.deps.repos.filter((repo) => project.repos.some((entry) => entry === `${repo.owner}/${repo.name}` || entry === repo.name))
      if (!repos.length) continue
      // The Project Manager's daily look at the sprints: nothing else wakes it for them.
      const pmKey = `${project.id}/project-manager`
      const pmWorker = states.find((worker) => worker.role === 'pm' && (worker.projectId ?? worker.project).toLowerCase() === project.id.toLowerCase() && aiWorking(worker))
      if (pmWorker && dailyNoteDue(project.dailyLookAt ?? DEFAULT_DAILY_LOOK_AT, memory[pmKey], now)) {
        memory[pmKey] = { ...memory[pmKey], dailyNote: localDay(now) }
        // Saved now: a later step of this check can fail (GitHub unreachable), and the look must not start again.
        await writeTeamSignals(root, memory)
        const sessionName = `PM · ${project.name} · daily look`
        const open = [...this.liveGeneric.values()].some((meta) => meta.name === sessionName && meta.endedAt === undefined)
        const config = open ? undefined : await loadWorkerConfig(pmWorker.name).catch(() => undefined)
        if (config) {
          const prompt = defaultDailyLookPrompt().replace('{project}', project.name)
          const match = { pipeline: { id: 'daily-look', name: 'Daily look', enabled: true, maxInstances: 1, nodes: [], edges: [] }, event: { id: 'e-daily-look', type: 'event' as const, kind: 'start' as const, source: 'project.daily-look', filter: {} }, step: { id: 's-daily-look', type: 'step' as const, kind: 'daily-look', name: 'Daily look', prompt, resume: false, permissionMode: 'bypassPermissions' } }
          const launched = await this.launchManagerStep({
            manager: pmWorker.name,
            managerConfig: config,
            managerSettings: undefined,
            project,
            teamId: pmWorker.teamId ?? defaultTeamId(pmWorker.role),
            match: match as never,
            key: `daily-look:${project.id}:${localDay(now)}`,
            sessionName,
            cwd: projectRootPath(project, this.deps.repos),
            context: { issue: '', message: prompt, content: prompt, sender: 'the app', channel: project.slackChannel ?? 'the project channel', thread: 'none' },
            light: true,
          })
          await appendAudit(root, { actor: 'owner', worker: pmWorker.name, type: 'project.daily-look', message: `${project.name}: ${launched}` })
        }
      }
      for (const team of project.teams) {
        const inTeam = (worker: (typeof states)[number]) =>
          (worker.projectId ?? worker.project).toLowerCase() === project.id.toLowerCase() && (worker.teamId ?? defaultTeamId(worker.role)) === team.id
        const manager = states.find((worker) => worker.role === 'manager' && inTeam(worker) && aiWorking(worker))
        if (!manager) continue
        const teamKey = `${project.id}/${team.id}`
        const last = memory[teamKey]
        if (dailyNoteDue(team.settings?.dailyNoteAt ?? DEFAULT_DAILY_NOTE_AT, last, now)) {
          memory[teamKey] = { ...memory[teamKey], dailyNote: localDay(now) }
          await writeTeamSignals(root, memory) // saved before the start, like the daily look
          const launched = await this.startTeamPipeline({ manager, project, team, source: 'team.daily-note', sessionName: `TM · ${team.name} · daily note`, key: `daily-note:${teamKey}:${localDay(now)}`, message: `the daily note for ${localDay(now)}`, light: true })
          if (launched) await appendAudit(root, { actor: 'owner', worker: manager.name, type: 'team.daily-note', message: `${manager.name}: the daily note for ${localDay(now)} (${launched})` })
        }
        if (team.settings?.signals === false) continue
        const userRepos = repos.filter((repo) => repo.pipeline.stages.length)
        const issues: SignalIssue[] = []
        for (const repo of userRepos) {
          for (const issue of await this.deps.github.listOpenIssues({ owner: repo.owner, name: repo.name })) {
            issues.push({ repo: `${repo.owner}/${repo.name}`, number: issue.number, title: issue.title, labels: issue.labels, updatedAt: issue.updatedAt })
          }
        }
        const stageLabels = new Set(userRepos.flatMap((repo) => repo.pipeline.stages.map((stage) => stage.label)))
        const waitingLabels = new Set(userRepos.flatMap((repo) => repo.pipeline.labels.waiting))
        const current = memory[teamKey]
        const held = new Set(states.flatMap((worker) => [...worker.active, ...(worker.requested ?? [])].map((ref) => keyOf(ref))))
        const found = findSignals({ issues, repos: userRepos.map((repo) => `${repo.owner}/${repo.name}`), stageLabels, waitingLabels, last: current, now, held })
        const decision = signalsDecision(found.signals, current, now)
        const batch = takeBatch(found.signals, found.seenMax, current, decision)
        if (decision !== 'fire') {
          if (JSON.stringify(batch.seenMax) !== JSON.stringify(current?.seenMax ?? {}) || JSON.stringify(found.waitSeen) !== JSON.stringify(current?.waitSeen ?? {})) {
            memory[teamKey] = { ...current, seenMax: batch.seenMax, waitSeen: found.waitSeen }
            changed = true
          }
          continue
        }
        const launched = await this.startTeamPipeline({ manager, project, team, source: 'team.attention', sessionName: `TM · ${team.name} · attention`, key: `attention:${teamKey}:${now.toISOString()}`, message: signalLines(batch.shown), light: true, tierText: signalLines(batch.shown) })
        if (!launched) continue
        memory[teamKey] = afterFiring(current, batch.shown, batch.seenMax, now, found.waitSeen)
        changed = true
        await appendAudit(root, { actor: 'owner', worker: manager.name, type: 'team.attention', message: `${manager.name}: ${batch.shown.map((signal) => `${signal.key} ${signal.kind}`).join(', ')} (${launched})` })
      }
    }
    if (changed) await writeTeamSignals(root, memory)
  }

  /**
   * Logs a decision the app made by a rule, with what the decision model would have chosen when one is configured
   * (`decisions.ts`). In the background and never acted on: a failure only loses a log line.
   */
  private shadowDecision(kind: string, worker: string, text: string, pipelines: WorkerPipeline[], rule: string): void {
    const choices = pipelines
      .filter((pipeline) => pipeline.enabled && pipeline.nodes.some((node) => node.type === 'event' && node.kind === 'start' && node.source === 'slack.message'))
      .map((pipeline) => ({ id: pipeline.id, label: pipeline.name }))
    if (!choices.some((choice) => choice.id === rule)) choices.push({ id: rule, label: rule })
    const root = this.deps.journal.root
    const url = this.deps.config.deciderUrl
    const at = this.clock().toISOString()
    void (async () => {
      const model = url ? await askDecider(url, { task: 'Which of these does the message ask for?', text, choices }, this.deps.decisionFetch) : undefined
      await appendDecision(root, { at, kind, worker, text: text.slice(0, 2000), choices, rule, ...(model ? { model } : {}) })
    })().catch(() => undefined)
  }

  private stallSaidAt = 0

  /** Declined stages already said and handed to the Team Manager, kept on disk across restarts. */
  private async declinedNotedOnDisk(noted: string): Promise<boolean> {
    const file = join(this.deps.journal.root, 'connectors', 'declined-noted.json')
    const list = await readFile(file, 'utf8').then((text) => JSON.parse(text) as string[]).catch(() => [] as string[])
    if (list.includes(noted)) return true
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, JSON.stringify([...list, noted].slice(-500)))
    return false
  }

  /** Wakes the Team Manager of the team whose Contributor holds `key`, with `message`. */
  private async wakeManagerAbout(key: string, message: string, what: string): Promise<void> {
    const root = this.deps.journal.root
    const factory = await readFactory(root)
    const states = await workerStates(root)
    const holder = states.find((worker) => (worker.role ?? 'issues') === 'issues' && [...worker.active, ...(worker.requested ?? [])].some((ref) => keyOf(ref) === key))
    if (!holder) return
    const project = findProject(factory, holder.projectId ?? holder.project)
    const teamId = holder.teamId ?? defaultTeamId(holder.role)
    const team = project?.teams.find((entry) => entry.id === teamId)
    const manager = states.find((worker) => worker.role === 'manager' && (worker.projectId ?? worker.project).toLowerCase() === (holder.projectId ?? holder.project).toLowerCase() && (worker.teamId ?? defaultTeamId(worker.role)) === teamId && aiWorking(worker))
    if (!project || !team || !manager) return
    await this.startTeamPipeline({ manager, project, team, source: 'team.attention', sessionName: `TM · ${key.split('/')[1]} · ${what}`, key: `${what}:${key}:${this.clock().toISOString()}`, message, light: true, tierText: message })
  }

  /**
   * Every check: when no stage session ran for two hours while items are open, say once what each item waits on (app
   * channel) and wake the Team Manager to move what can move. Said again only after a session ran in between, or a day.
   */
  private async checkStall(factory: Awaited<ReturnType<typeof readFactory>>, states: Awaited<ReturnType<typeof workerStates>>): Promise<void> {
    const quiet = this.deps.stallQuietMs ?? STALL_QUIET_MS
    if (quiet <= 0) return
    const now = this.clock().getTime()
    const views = [...this.views.values()].map((view) => ({ key: keyOf(view.ref), status: view.status, timeline: view.timeline, tracked: view.tracked }))
    const lines = stallReport(views, now, quiet)
    if (!lines) {
      this.stallSaidAt = 0
      return
    }
    if (this.stallSaidAt && now - this.stallSaidAt < 24 * 60 * 60 * 1000) return
    this.stallSaidAt = now
    const shown = lines.slice(0, 12)
    const text = `No stage session ran for ${Math.round(quiet / 3_600_000)} h while ${lines.length} item(s) are open. What each waits on:\n${shown.join('\n')}${lines.length > shown.length ? `\n… and ${lines.length - shown.length} more` : ''}`
    await appendAudit(this.deps.journal.root, { actor: 'owner', type: 'work.stalled', message: text })
    await this.postToApp(text, 3).catch(() => undefined)
    for (const project of factory.projects) {
      for (const team of project.teams) {
        const manager = states.find((worker) => worker.role === 'manager' && (worker.projectId ?? worker.project).toLowerCase() === project.id.toLowerCase() && (worker.teamId ?? defaultTeamId(worker.role)) === team.id && aiWorking(worker))
        if (!manager) continue
        const message = `${text}\n\nNothing in the team moves. Move what the team can move now (hand out ready work, answer or route what waits on the team), and ask whoever must act on the rest, one level up. When the work waits on a role, waiting is correct: make sure that role was asked, then end. Don't create work or decide for them to fill the time.`
        await this.startTeamPipeline({ manager, project, team, source: 'team.attention', sessionName: `TM · ${team.name} · stalled`, key: `stalled:${project.id}/${team.id}:${new Date(now).toISOString()}`, message, light: true, tierText: message }).catch(() => undefined)
      }
    }
  }

  /**
   * Measures each team's work over the last week (or since a founder last resumed it): items sent back from review,
   * reverts, broken stage sessions, large changes (`quality.ts`). The report feeds the founder's weekly page; when a
   * limit is crossed the line stops (no new work handed out) and the founders are told, once.
   */
  private async checkQuality(factory: Awaited<ReturnType<typeof readFactory>>, states: Awaited<ReturnType<typeof workerStates>>): Promise<void> {
    const interval = this.deps.qualityIntervalMs ?? 15 * 60_000
    if (interval <= 0) return
    const now = this.clock()
    if (now.getTime() - this.qualityCheckedAt < interval) return
    this.qualityCheckedAt = now.getTime()
    const root = this.deps.journal.root
    const file = await readQuality(root)
    const instances = await listInstances(root)
    const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString()
    for (const project of factory.projects) {
      const repos = this.deps.repos.filter((repo) => project.repos.some((entry) => entry === `${repo.owner}/${repo.name}` || entry === repo.name))
      if (!repos.length) continue
      const merged: MergedPull[] = []
      for (const repo of repos) {
        for (const pull of await this.deps.github.mergedSince({ owner: repo.owner, name: repo.name }, weekAgo.slice(0, 10)).catch(() => [])) merged.push({ repo: `${repo.owner}/${repo.name}`, ...pull })
      }
      for (const team of project.teams) {
        const inTeam = (worker: (typeof states)[number]) =>
          (worker.projectId ?? worker.project).toLowerCase() === project.id.toLowerCase() && (worker.teamId ?? defaultTeamId(worker.role)) === team.id
        const members = states.filter(inTeam)
        if (!members.some((worker) => worker.status === 'running')) continue
        const teamKey = `${project.id}/${team.id}`
        const entry = file.teams[teamKey] ?? { line: {} }
        const since = entry.line.resumedAt && entry.line.resumedAt > weekAgo ? entry.line.resumedAt : weekAgo
        const names = new Set(members.map((worker) => worker.name))
        // A review counts once per time the item came to review: several sessions of one review (a Slack thread that
        // goes on) are one, and a review counts again only after a stage worked on the item in between.
        const reviewSessions = instances.filter((instance) => names.has(instance.worker) && instance.pipeline === 'human-review').sort((a, b) => a.openedAt.localeCompare(b.openedAt))
        const reviews: { issue: string; at: string }[] = []
        for (const instance of reviewSessions) {
          const previous = reviews.filter((review) => review.issue === instance.key).pop()
          if (previous) {
            const ref = resolveRef(instance.key)
            const runs = ref ? (await this.deps.journal.listRuns(ref).catch(() => ({ runs: [] as RunMeta[] }))).runs : []
            const workedBetween = runs.some((run) => run.kind === 'headless' && run.startedAt > previous.at && run.startedAt < instance.openedAt)
            if (!workedBetween) continue
          }
          reviews.push({ issue: instance.key, at: instance.openedAt })
        }
        const issues = new Set([
          ...members.flatMap((worker) => worker.active.map((ref) => keyOf(ref))),
          ...instances.filter((instance) => names.has(instance.worker) && /#\d+$/.test(instance.key)).map((instance) => instance.key),
        ])
        const broken: QualityInput['broken'] = []
        const dismissed = new Set(entry.dismissed ?? [])
        for (const key of issues) {
          const ref = resolveRef(key)
          broken.push(...brokenRuns(key, (await this.deps.journal.listRuns(ref).catch(() => ({ runs: [] as RunMeta[] }))).runs, dismissed))
        }
        const report = assessQuality({ reviews, broken, merged, since })
        // A quality problem no longer stops the team. The Team Manager is called to look at it, the rest of the work goes on, and the founders are told in
        // the app's channel. The same finding is raised again only after a day.
        const flagged = entry.flagged
        const fresh = report.stop && !(flagged?.reason === report.stop && now.getTime() - Date.parse(flagged.at) < 24 * 60 * 60 * 1000)
        if (report.stop && fresh) {
          const manager = members.find((worker) => worker.role === 'manager' && aiWorking(worker))
          const message = qualityMessage(report.stop as string)
          const launched = manager
            ? await this.startTeamPipeline({ manager, project, team, source: 'team.attention', sessionName: `TM · ${team.name} · quality`, key: `quality:${teamKey}:${now.toISOString()}`, message, light: true, tierText: message })
            : undefined
          entry.flagged = { reason: report.stop, at: now.toISOString() }
          await appendAudit(root, { actor: 'owner', ...(manager ? { worker: manager.name } : {}), type: 'quality.flagged', message: `${project.name} · ${team.name}: ${report.stop}${launched ? ` (${launched})` : ''}` })
          await this.postToApp(
            `${team.name} team of ${project.name}: ${report.stop}. ${launched && manager ? `${manager.displayName ?? manager.name} (Team Manager) looks at it` : 'No Team Manager is working to look at it'}; the other work goes on.`,
            2,
          )
        }
        file.teams[teamKey] = { ...entry, report, checkedAt: now.toISOString() }
      }
    }
    await writeQuality(root, file)
  }

  /** Opens a meeting (also possible from the console, which writes the same files) and wakes an AI chair. */
  async openMeeting(id: string): Promise<string> {
    const meeting = await openRoom(this.deps.journal.root, id, this.clock())
    await this.routeMeetings()
    return `opened "${meeting.title}"`
  }

  async closeMeeting(id: string, by = 'you'): Promise<string> {
    const meeting = await closeRoom(this.deps.journal.root, id, by, this.clock())
    await this.routeMeetings()
    return `closed "${meeting.title}"`
  }

  /**
   * The room keeper: for every running meeting, wakes the AI participants each new entry asks (an entry that asks
   * nobody is for the chair), tells the people asked through Notifications, says when the time box is over, and ends
   * the sessions of a closed meeting. Turn-taking is the chair's; the app only carries it.
   */
  private async routeMeetings(): Promise<void> {
    if (this.meetingRouting || this.halted) return
    this.meetingRouting = true
    try {
      const root = this.deps.journal.root
      if (this.clock().getTime() - this.meetingsPurgedAt > 60 * 60_000) {
        this.meetingsPurgedAt = this.clock().getTime()
        for (const id of await purgeMeetings(root, this.clock())) await appendAudit(root, { actor: 'owner', type: 'meeting.purged', message: id })
      }
      for (const listed of await listMeetings(root)) {
        if (listed.state === 'open') {
          await this.prepareMeeting(listed)
          continue
        }
        if (listed.state === 'closed') {
          await this.endMeetingSessions(listed)
          continue
        }
        let meeting = listed
        if (meeting.timeboxMinutes && meeting.openedAt && !meeting.timeUp && this.clock().getTime() - Date.parse(meeting.openedAt) > meeting.timeboxMinutes * 60_000) {
          await appendEntry(root, meeting.id, { from: 'app', to: [meeting.chair], text: 'The time box is over: wrap up and close the meeting.' }).catch(() => undefined)
          meeting = await updateMeeting(root, meeting.id, (current) => ({ ...current, timeUp: true }))
        }
        const entries = await readEntries(root, meeting.id, meeting.routed)
        if (!entries.length) continue
        const toWake = new Map<string, string[]>()
        for (const entry of entries) {
          for (const id of wakes(meeting, entry)) toWake.set(id, [...(toWake.get(id) ?? []), this.meetingName(meeting, entry.from)])
          if (asksPeople(meeting, entry).length) {
            await this.recordNotification({ kind: 'meeting', title: `Asked in "${meeting.title}"`, message: `${this.meetingName(meeting, entry.from)}: ${entry.text.slice(0, 200)}` }).catch(() => undefined)
          }
        }
        meeting = await updateMeeting(root, meeting.id, (current) => ({ ...current, routed: Math.max(current.routed, entries.at(-1)!.n) }))
        for (const [participant, askers] of toWake) await this.wakeParticipant(meeting, participant, [...new Set(askers)])
      }
    } catch (err) {
      this.emit({ type: 'warning', message: `meetings: ${(err as Error).message}` })
    } finally {
      this.meetingRouting = false
    }
  }

  /**
   * A scheduled meeting before it opens. An AI-driven participant is ready at once (no session is started just to say
   * so); a person, or a role a person holds, says it in the console and is told so once. The room opens it when it is
   * due and everyone is ready; when it is due and someone is not, it says so once and waits (the chair can open it).
   * The invitation itself is the organizer's (in Slack, as the company's rules say).
   */
  private async prepareMeeting(meeting: Meeting): Promise<void> {
    const root = this.deps.journal.root
    if (!meeting.invited) {
      const states = await workerStates(root)
      const personHeld = (participant: MeetingParticipant) => participant.kind === 'person' || states.find((state) => state.name === participant.worker)?.driver === 'person'
      const auto = meeting.participants.filter((participant) => !personHeld(participant)).map((participant) => participant.id)
      await updateMeeting(root, meeting.id, (current) => ({ ...current, invited: true, ready: [...new Set([...(current.ready ?? []), ...auto])] }))
      const people = meeting.participants.filter(personHeld).filter((participant) => !(meeting.ready ?? []).includes(participant.id))
      if (people.length) {
        const when = meeting.scheduledAt ? new Date(meeting.scheduledAt).toLocaleString() : 'as soon as everyone is ready'
        await this.recordNotification({ kind: 'meeting', title: `Invited to "${meeting.title}"`, message: `${when}${meeting.organizer ? `, by ${meeting.organizer}` : ''}: ${people.map((entry) => entry.name).join(', ')}. It waits until each says they are ready (Meetings, or "ready" in the Slack invitation).` }).catch(() => undefined)
        await this.inviteInSlack(meeting, people)
      }
      return
    }
    if (meeting.scheduledAt && this.clock().getTime() < Date.parse(meeting.scheduledAt)) return
    if (allReady(meeting)) {
      await openRoom(root, meeting.id, this.clock())
      await appendAudit(root, { actor: 'owner', type: 'meeting.opened', message: meeting.id })
      return
    }
    if (meeting.dueNoted || !meeting.scheduledAt) return
    await updateMeeting(root, meeting.id, (current) => ({ ...current, dueNoted: true }))
    const missing = meeting.participants.filter((participant) => !(meeting.ready ?? []).includes(participant.id))
    await this.recordNotification({ kind: 'meeting', title: `"${meeting.title}" is due`, message: `Not ready yet: ${missing.map((entry) => entry.name).join(', ')}. Mark them ready, or open it now, in Meetings.` }).catch(() => undefined)
  }

  /**
   * Invites the people taking part who can be reached in Slack (the people directory: Founders, an Engineering lead), in the
   * escalations channel with a mention, so their phone rings; "ready" in that thread marks them ready. A meeting
   * scheduled at 3 a.m. by a role working around the clock waits until they say so.
   */
  private async inviteInSlack(meeting: Meeting, people: MeetingParticipant[]): Promise<void> {
    const directory = await readPeople(this.deps.journal.root)
    const bot = readSlackBotToken()
    // The channel of the work: the meeting's project channel; company-level, the escalations one.
    const project = meeting.project ? findProject(await readFactory(this.deps.journal.root), meeting.project) : undefined
    const channel = project?.slackChannel ?? directory.escalationsChannel
    if (!channel || !bot) return
    const api = this.deps.slackApi ?? slackApi(bot)
    const invitations: { participant: string; channel: string; ts: string; slackUserId: string }[] = []
    for (const participant of people) {
      const [person] = peopleNamed(directory.people, participant.name)
      if (!person) continue
      const when = meeting.scheduledAt ? `for ${new Date(meeting.scheduledAt).toLocaleString()}` : 'to start as soon as everyone is ready'
      const text = `<@${person.slackUserId}> ${meeting.organizer ?? 'Someone'} invites you to the meeting "${meeting.title}", ${when}${meeting.timeboxMinutes ? `, ${meeting.timeboxMinutes} minutes` : ''}. It waits for you: react to this message (or reply "ready") when you can meet.`
      const posted = await api('chat.postMessage', { channel, text }).catch(() => undefined)
      if (posted?.ok === true && typeof posted.ts === 'string') invitations.push({ participant: participant.id, channel, ts: posted.ts, slackUserId: person.slackUserId })
    }
    if (invitations.length) await updateMeeting(this.deps.journal.root, meeting.id, (current) => ({ ...current, invitations: [...(current.invitations ?? []), ...invitations] }))
  }

  /** "ready" in a meeting invitation's thread marks that person ready. Returns whether the message was one. */
  private async meetingInvitationReply(message: SlackMessage): Promise<boolean> {
    if (!message.threadTs || !isPerson(message, await this.personIds())) return false
    for (const meeting of await listMeetings(this.deps.journal.root)) {
      const invitation = (meeting.invitations ?? []).find((entry) => entry.channel === message.channel && entry.ts === message.threadTs)
      if (!invitation) continue
      // Only the person invited answers for themselves.
      if (invitation.slackUserId && invitation.slackUserId !== message.user) return true
      const yes = message.reaction ? !/^(x|no_entry|no_entry_sign|-1|thumbsdown)$/.test(message.reaction) : /\bready\b/i.test(message.text) && !/\bnot ready\b/i.test(message.text)
      if (yes) {
        await markReady(this.deps.journal.root, meeting.id, invitation.participant)
        await appendAudit(this.deps.journal.root, { actor: 'owner', type: 'meeting.ready', message: `${meeting.id}: ${invitation.participant} (Slack)` })
        await this.routeMeetings()
      }
      return true
    }
    return false
  }

  private meetingName(meeting: Meeting, id: string): string {
    return id === 'app' ? 'the room' : meeting.participants.find((participant) => participant.id === id)?.name ?? id
  }

  /** Gives an AI participant the turn: types into its live meeting session, resumes it, or starts it the first time. */
  private async wakeParticipant(meeting: Meeting, participantId: string, askers: string[], reason: 'turn' | 'invite' | 'due' | 'due-chair' = 'turn', missing: string[] = []): Promise<void> {
    const root = this.deps.journal.root
    const participant = meeting.participants.find((entry) => entry.id === participantId)
    if (!participant?.worker) return
    const state = (await workerStates(root)).find((worker) => worker.name === participant.worker)
    if (state?.driver === 'person') {
      await this.recordNotification({ kind: 'meeting', title: `Asked in "${meeting.title}"`, message: `${participant.name} is held by a person: ${askers.join(', ')} asked them in the meeting.` }).catch(() => undefined)
      return
    }
    const nudge =
      reason === 'due'
        ? `The meeting "${meeting.title}" is due and you have not said you are ready: prepare your part and use meeting_ready.`
        : reason === 'due-chair'
          ? `The meeting "${meeting.title}" is due; not ready yet: ${missing.join(', ')}. It opens by itself once they are: wait, and end your turn.`
          : reason === 'invite'
            ? `You are invited to the meeting "${meeting.title}": prepare your part and use meeting_ready.`
            : `Your turn in the meeting "${meeting.title}": ${askers.length ? askers.join(', ') : 'the room'} spoke to you. Read with meeting_read and answer with meeting_say, then end your turn.`
    const runId = meeting.sessions[participantId]
    try {
      if (runId) {
        const run = await this.deps.journal.readGenericRun(runId)
        if (run.harness === 'agy') {
          const next = await this.continueAgy(run, nudge)
          if (next) await updateMeeting(root, meeting.id, (current) => ({ ...current, sessions: { ...current.sessions, [participantId]: next.runId } }))
          return
        }
        if (run.endedAt === undefined && this.liveGeneric.has(run.runId)) {
          await this.deps.runner.nudgeDetached(run.sessionId, nudge)
          return
        }
        const { meta } = await this.resumeGenericRun(run.runId)
        await updateMeeting(root, meeting.id, (current) => ({ ...current, sessions: { ...current.sessions, [participantId]: meta.runId } }))
        await this.deps.runner.nudgeDetached(meta.sessionId, nudge)
        return
      }
      const meta = await this.startMeetingSession(meeting, participant, reason)
      await updateMeeting(root, meeting.id, (current) => ({ ...current, sessions: { ...current.sessions, [participantId]: meta.runId } }))
    } catch (err) {
      await appendEntry(root, meeting.id, { from: 'app', to: [meeting.chair], text: `${participant.name} could not be given the turn: ${(err as Error).message}` }).catch(() => undefined)
    }
  }

  private async startMeetingSession(meeting: Meeting, participant: MeetingParticipant, reason: 'turn' | 'invite' | 'due' | 'due-chair' = 'turn'): Promise<RunMeta> {
    const root = this.deps.journal.root
    const worker = participant.worker as string
    const config = await loadWorkerConfig(worker)
    const state = (await workerStates(root)).find((entry) => entry.name === worker)
    const factory = await readFactory(root)
    const project = findProject(factory, config.projectId ?? config.project)
    const team = project?.teams.find((entry) => entry.id === (config.teamId ?? defaultTeamId(config.role)))
    // Advisors live in a folder of their own, away from the project's code: shared AGENTS.md and docs, then one
    // folder per advisor. A model with file tools (agy) reads them; Claude Code advisors get their text in the brief.
    const projectId = config.projectId ?? config.project
    const advisorRoot = projectAdvisorDir(root, projectId)
    let reference = { shared: '', personal: '', files: [] as { name: string; text: string }[] }
    const agyAdvisor = config.role === 'advisor' && this.deps.config.profiles[config.profile ?? '']?.harness === 'agy'
    if (config.role === 'advisor') {
      await writeAdvisorInstructions(root, projectId, worker, config.brief || '').catch(() => undefined)
      mkdirSync(advisorRoot, { recursive: true })
      if (agyAdvisor) trustAgyFolder(advisorRoot)
      reference = await readAdvisorContext(root, projectId, worker).catch(() => reference)
    }
    const strong = config.role === 'pm' && config.strong && wantsStrong(meeting.title, meeting.agenda) ? config.strong : undefined
    const brief = roleBrief({ name: personaOf(worker, config, state?.displayName).name, role: config.role, team: team?.name, project: project?.name, template: config.brief })
      + (config.role === 'advisor'
        ? '\n\nYour folder is the advisors folder of this project; yours is `' + worker + '/`. ' +
          'Read the shared `AGENTS.md` and the files in `docs/` and `' + worker + '/docs/` before you answer.' +
          (reference.shared ? '\n\n' + reference.shared : '') +
          // agy reads the docs in its folder; a Claude Code advisor has no file tools, so its files go in the brief.
          (reference.files.length && !agyAdvisor ? '\n\n' + reference.files.map((file) => `### ${file.name}\n${file.text}`).join('\n\n') : '')
        : '')
    const others = meeting.participants.filter((entry) => entry.id !== participant.id).map((entry) => entry.name).join(', ')
    const chairs = meeting.chair === participant.id
    const task = chairs
      ? [
          `You chair the meeting "${meeting.title}" with ${others}.${meeting.record ? ` Its record: ${meeting.record}.` : ''}${meeting.timeboxMinutes ? ` Time box: ${meeting.timeboxMinutes} minutes.` : ''}`,
          "Run it as the company's rules for meetings say: go through the agenda, give the turn to whoever should speak (meeting_say with `to`), decide only what your role decides, and see that the record is written where the rules say. When the agenda is done, close it with meeting_close.",
        ]
      : [`You take part in the meeting "${meeting.title}", chaired by ${this.meetingName(meeting, meeting.chair)}.`, config.role === 'advisor' ? 'You were invited for your advice: give it briefly when you are asked.' : 'Speak for your role, briefly.']
    const now =
      reason === 'turn'
        ? 'You were asked to speak.'
        : `It is scheduled for ${meeting.scheduledAt ?? 'soon'}${meeting.organizer ? `, by ${meeting.organizer}` : ''}. Before it opens, prepare your part${config.role === 'advisor' ? ' (read the agenda and any attached file)' : " as your role requires (read the agenda with meeting_read, and what you need from the company's records)"}, then say you are ready with meeting_ready and end your turn. Do not speak in the meeting before it opens; you are woken when it opens${chairs ? ' (you get the turn first)' : ''} and whenever you are asked.`
    const prompt = [
      brief,
      '',
      ...task,
      now,
      'Use the meeting tool: meeting_read for what was said and the agenda, meeting_file to read an attached file, meeting_say to speak (give `to` to ask someone). After speaking, end your turn: you are woken whenever someone asks you.',
    ].join('\n')
    // An Advisor is outside the company: it sees the meeting and nothing else (no files, tools, Slack or code). Its
    // folder is one empty folder of the app's, trusted once (a new folder per meeting would ask each time).
    const advisor = config.role === 'advisor'
    const { meta } = await this.launchGeneric({
      name: `Meeting · ${meeting.title.slice(0, 40)} · ${participant.name}`,
      cwd: advisor ? projectAdvisorDir(root, config.projectId ?? config.project) : project ? projectRootPath(project, this.deps.repos) : process.cwd(),
      profile: strong?.profile ?? config.profile,
      model: strong?.model ?? config.model,
      ...((strong?.effort ?? config.effort) ? { effort: strong?.effort ?? config.effort } : {}),
      permissionMode: 'bypassPermissions',
      ...(project ? { project: project.id } : {}),
      ...(team ? { team: team.id } : {}),
      launch: { worker, meeting: { id: meeting.id, participant: participant.id }, ...(advisor ? { isolated: true, ...(config.web !== false ? { web: true } : {}), ...(config.notion !== false ? { notion: true } : {}) } : {}) },
      prompt,
    })
    return meta
  }

  /** After a meeting closes, ends each participant's session once it has been quiet for two minutes (the chair may still be writing the record). */
  private async endMeetingSessions(meeting: Meeting): Promise<void> {
    for (const runId of Object.values(meeting.sessions)) {
      const live = this.liveGeneric.get(runId)
      if (!live || live.endedAt !== undefined) continue
      const last = (await sessionLastActivity(live).catch(() => undefined)) ?? Date.parse(meeting.closedAt ?? live.startedAt)
      if (this.clock().getTime() - last < 2 * 60_000) continue
      try {
        await this.deps.runner.stopDetachedSession(live.sessionId)
      } catch {
        // already gone
      }
      this.liveGeneric.delete(runId)
      await this.deps.journal.updateGenericRun(runId, { endedAt: this.clock().toISOString(), outcome: 'completed' }).catch(() => undefined)
    }
  }

  /** An issue's title for a prompt, from the owner's view or GitHub; empty when it cannot be read. */
  private async titleOf(key: string): Promise<string> {
    try {
      const ref = resolveRef(key)
      return (await this.deps.github.snapshot({ owner: ref.owner, name: ref.repo }, ref.number)).title ?? ''
    } catch {
      return ''
    }
  }

  /**
   * Who a role asks one level up (the repositories' Waiting rule), from who holds the roles: a Team Manager asks the
   * project's Project Manager in the project channel; a Project Manager asks the Engineering lead or the Founders in the
   * escalations channel. A team's `escalateTo`, when set, still wins (older configurations).
   */
  private async escalationFor(project: FactoryProject, role: string | undefined, override?: string): Promise<string> {
    if (override?.trim()) return override.trim()
    if (role === 'pm') return 'the Engineering lead or the Founders, in the escalations channel'
    const pm = (await workerStates(this.deps.journal.root).catch(() => [])).find(
      (worker) => worker.role === 'pm' && (worker.projectId ?? worker.project).toLowerCase() === project.id.toLowerCase(),
    )
    if (!pm) return 'the Project Manager, in the project channel'
    const persona = personaOf(pm.name, await loadWorkerConfig(pm.name).catch(() => undefined), pm.displayName)
    return `${persona.name}, the Project Manager (@${persona.handle}), in the project channel`
  }

  /** The role brief of the collaborator that holds the issue; undefined when no worker holds it. */
  /** The worker holding `key`: its claim on the issue (written before the stage starts), or its active or asked list. */
  private async holderState(key: string, states?: Awaited<ReturnType<typeof workerStates>>): Promise<Awaited<ReturnType<typeof workerStates>>[number] | undefined> {
    const root = this.deps.journal.root
    const all = states ?? (await workerStates(root).catch(() => []))
    const claim = await readClaim(root, resolveRef(key)).catch(() => undefined)
    return (
      all.find((state) => claim && Date.parse(claim.expiresAt) > Date.now() && state.name === claim.worker) ??
      all.find((state) => [...state.active, ...(state.requested ?? [])].some((entry) => keyOf(entry) === key))
    )
  }

  /** Reviews no Contributor may do, run as the team's Team Manager: by item key, the stage and the brief it runs with. */
  private readonly managerReviews = new Map<string, { stage: string; name: string; brief: string; settings?: { profile?: string; model?: string; effort?: string } }>()

  /** The Team Manager's review of `key` at `stageName`, when it runs as them (`routeToRunner`). */
  private managerReview(key: string, stageName: string): { name: string; brief: string; settings?: { profile?: string; model?: string; effort?: string } } | undefined {
    const review = this.managerReviews.get(key)
    return review?.stage === stageName ? review : undefined
  }

  /** The name a worker's sessions work under (its role brief's `Name:`). */
  private async sessionName(state: Awaited<ReturnType<typeof workerStates>>[number]): Promise<string> {
    const config = await loadWorkerConfig(state.name).catch(() => undefined)
    return personaOf(state.name, config, state.displayName).name
  }

  private async holderName(key: string): Promise<string | undefined> {
    const holder = await this.holderState(key)
    return holder ? this.sessionName(holder) : undefined
  }

  /**
   * Hands an item to the Contributor who must run its stage, when that is not its holder (`reviewers.ts`): a review
   * goes to someone who did not do the work it reviews, a stage a review sent back goes back to whoever did it. With
   * nobody to review, the stage waits and its Team Manager is told once. True when the holder must not start it now.
   */
  private async routeToRunner(ref: IssueRef, key: string, repo: ResolvedRepo, stage: Stage, runs: RunMeta[]): Promise<boolean> {
    if (!stage.reviews?.length && !repo.pipeline.stages.some((entry) => entry.reviews?.some((name) => name.toLowerCase() === stage.name.toLowerCase()))) return false
    if ([...this.liveRuns.values()].some((live) => keyOf(live.ref) === key)) return false
    const root = this.deps.journal.root
    const states = await workerStates(root).catch(() => [])
    const holder = await this.holderState(key, states)
    if (!holder) return false
    const holderName = await this.sessionName(holder)
    const candidates: RunnerCandidate[] = []
    for (const state of states) {
      if (state.name === holder.name || (state.role ?? 'issues') !== 'issues' || state.status !== 'running') continue
      if ((state.projectId ?? state.project) !== (holder.projectId ?? holder.project) || (state.teamId ?? '') !== (holder.teamId ?? '')) continue
      candidates.push({ worker: state.name, name: await this.sessionName(state), load: state.active.length + (state.requested?.length ?? 0) })
    }
    const choice = stageRunner(stage, repo.pipeline.stages, runs, holderName, candidates)
    if (!choice || !('nobody' in choice)) this.managerReviews.delete(key)
    if (!choice) return false
    if ('nobody' in choice) {
      // No Contributor may review it: the team's Team Manager does ("any holder other than the author may review, as
      // the Team Manager arranges"). The stage runs as them; before, the app only told them, and the review waited
      // until someone asked.
      const manager = states.find(
        (state) =>
          state.role === 'manager' &&
          state.status === 'running' &&
          state.driver !== 'person' &&
          (state.projectId ?? state.project) === (holder.projectId ?? holder.project) &&
          (state.teamId ?? '') === (holder.teamId ?? ''),
      )
      if (manager) {
        const name = await this.sessionName(manager)
        const config = await loadWorkerConfig(manager.name).catch(() => undefined)
        const factory = await readFactory(root).catch(() => undefined)
        const project = factory ? findProject(factory, manager.projectId ?? manager.project) : undefined
        const team = project?.teams.find((entry) => entry.id === manager.teamId)
        const brief = roleBrief({ name, role: 'manager', team: team?.name, project: project?.name, template: config?.brief })
        if (this.managerReviews.get(key)?.stage !== stage.name) {
          await appendAudit(root, { actor: 'owner', worker: manager.name, type: 'stage.manager-reviews', issue: key, stage: stage.name, message: `${stage.name} runs as ${name}, the Team Manager: ${choice.nobody}` })
        }
        this.managerReviews.set(key, { stage: stage.name, name, brief, ...(config ? { settings: { profile: config.profile, model: config.model, effort: config.effort } } : {}) })
        return false
      }
      if (!(await this.declinedNotedOnDisk(`${key}|${stage.name}|no-reviewer|${holderName}`))) {
        await appendAudit(root, { actor: 'owner', type: 'stage.no-reviewer', issue: key, stage: stage.name, message: choice.nobody })
        await this.wakeManagerAbout(
          key,
          `${key} is at ${stage.name}, which must be done by someone other than its author: ${choice.nobody}. Arrange the review (for example, hand it with "@<name> ${key} <what to do>" in the item's thread), or ask whoever must decide.`,
          'stuck',
        ).catch(() => undefined)
      }
      return true
    }
    await releaseClaim(root, ref, holder.name).catch(() => undefined)
    await mutateWorkerState(root, holder.name, (state) => ({
      ...state,
      active: state.active.filter((entry) => keyOf(entry) !== key),
      requested: (state.requested ?? []).filter((entry) => keyOf(entry) !== key),
    })).catch(() => undefined)
    await requestAssignment(root, choice.to.worker, ref)
    await appendAudit(root, { actor: 'owner', worker: choice.to.worker, type: 'stage.runner-chosen', issue: key, stage: stage.name, message: `${stage.name} goes to ${choice.to.name} (taken from ${holderName}): ${choice.reason}` })
    return true
  }

  private async briefForHolder(key: string): Promise<string | undefined> {
    const root = this.deps.journal.root
    // The worker that holds it: its claim on the issue (written before the stage starts), or its active list.
    const states = await workerStates(root).catch(() => [])
    const claim = await readClaim(root, resolveRef(key)).catch(() => undefined)
    const holder =
      states.find((state) => claim && state.name === claim.worker) ??
      states.find((state) => [...state.active, ...(state.requested ?? [])].some((entry) => keyOf(entry) === key))
    if (!holder) return undefined
    const config = await loadWorkerConfig(holder.name).catch(() => undefined)
    const factory = await readFactory(root).catch(() => undefined)
    const project = factory ? findProject(factory, holder.projectId ?? holder.project) : undefined
    const team = project?.teams.find((entry) => entry.id === (holder.teamId ?? defaultTeamId(holder.role)))
    return roleBrief({ name: personaOf(holder.name, config, holder.displayName).name, role: holder.role ?? 'issues', team: team?.name, project: project?.name, template: config?.brief })
  }

  /** The worker of this channel's scope that a `@name` addresses: a collaborator of the team, or its Team Manager. */
  private addressedWorker(
    addressee: string,
    scope: NonNullable<ReturnType<typeof scopeOfChannel>>,
    states: Awaited<ReturnType<typeof workerStates>>,
    personaFor: (worker: Awaited<ReturnType<typeof workerStates>>[number]) => ReturnType<typeof personaOf>,
  ): Awaited<ReturnType<typeof workerStates>>[number] | undefined {
    const projectKey = scope.project.id.toLowerCase()
    return states.find(
      (candidate) =>
        (candidate.projectId ?? candidate.project).toLowerCase() === projectKey &&
        (!scope.teamId || (candidate.teamId ?? defaultTeamId(candidate.role)) === scope.teamId) &&
        addressesWorker(
          addressee,
          { name: candidate.name, displayName: candidate.displayName, handle: personaFor(candidate).handle, aliases: personaFor(candidate).aliases },
          candidate.role === 'manager' && Boolean(scope.teamId),
        ),
    )
  }

  private namesOfWorker(
    worker: Awaited<ReturnType<typeof workerStates>>[number],
    personaFor: (worker: Awaited<ReturnType<typeof workerStates>>[number]) => ReturnType<typeof personaOf>,
  ): string[] {
    const persona = personaFor(worker)
    return [worker.name, worker.displayName, persona.name, persona.handle, ...(persona.aliases ?? [])].filter((entry): entry is string => Boolean(entry)).map((entry) => entry.toLowerCase())
  }

  /**
   * A reply in a thread that addresses no worker. In a thread where someone asked (`asker`), it goes to the asker only.
   * Otherwise, as before: a session talking in the thread, then the session that started it, then a collaborator the
   * text names.
   */
  private async routePlainReply(
    message: SlackMessage,
    scope: NonNullable<ReturnType<typeof scopeOfChannel>>,
    states: Awaited<ReturnType<typeof workerStates>>,
    personaFor: (worker: Awaited<ReturnType<typeof workerStates>>[number]) => ReturnType<typeof personaOf>,
    hasAsker: boolean,
  ): Promise<void> {
    if (!hasAsker) {
      const open = (await listInstances(this.deps.journal.root)).filter((instance) => instance.state !== 'done' && instance.slack)
      for (const instance of open) {
        const names = states.filter((worker) => worker.name === instance.worker).flatMap((worker) => [worker.name, ...handlesOf(personaFor(worker)), ...(worker.displayName ? [worker.displayName] : [])])
        if (deliverable(message, instance, names, await this.personIds())) {
          await this.deliverToInstance(instance, `Reply in the Slack thread${message.user ? ` from <@${message.user}>` : ''}: ${message.text}`)
          break
        }
      }
    }
    if (await this.routeThreadReply(message, scope, states, personaFor)) return
    await this.tryCollaboratorMessage(message, scope, states, personaFor)
  }

  /**
   * A person's reply in an item's thread that names the human-review stage, or that arrives while the item's review
   * session waits, goes to that review session, whoever opened the thread and whoever the reply is addressed to (an
   * explicit "@<other worker>" without the stage's name keeps its addressee). Returns whether it was delivered.
   */
  private async routeToReview(
    message: SlackMessage,
    scope: NonNullable<ReturnType<typeof scopeOfChannel>>,
    states: Awaited<ReturnType<typeof workerStates>>,
    personaFor: (worker: Awaited<ReturnType<typeof workerStates>>[number]) => ReturnType<typeof personaOf>,
    issue: string | undefined,
  ): Promise<boolean> {
    if (!isPerson(message, await this.personIds()) || !message.threadTs) return false
    const request = parseRequest(bodyOf(message.text))
    const key = issue ?? (request?.id ? resolveIssueKey(request.id, scope.project) : undefined)
    if (!key) return false
    const instance = (await listInstancesFor(this.deps.journal.root, key)).find((entry) => entry.pipeline === 'human-review' && entry.state !== 'done' && entry.runId)
    if (!instance) return false
    const names = threadNamesReview(message.text)
    if (!names && instance.state !== 'waiting') return false
    const addressee = request ? this.addressedWorker(request.addressee, scope, states, personaFor) : undefined
    if (!names && addressee && addressee.name !== instance.worker) return false
    await this.deliverToInstance(instance, `Reply in the Slack thread from <@${message.user}>: ${message.text}`, {
      type: 'review.reply-delivered',
      message: `${key}: a reply in the item's thread went to its review session`,
    })
    return true
  }

  /**
   * A plain reply in a thread a worker started about an issue: delivered to that worker's session (a collaborator's
   * session for the issue, or the Team Manager's instance), whoever writes it. The worker's own posts are skipped.
   * Returns whether the thread was one a worker started.
   */
  private async routeThreadReply(
    message: SlackMessage,
    scope: NonNullable<ReturnType<typeof scopeOfChannel>>,
    states: Awaited<ReturnType<typeof workerStates>>,
    personaFor: (worker: Awaited<ReturnType<typeof workerStates>>[number]) => ReturnType<typeof personaOf>,
  ): Promise<boolean> {
    if (!message.threadTs) return false
    const root = this.deps.journal.root
    const record = await threadOf(root, message.channel, message.threadTs)
    if (!record) return false
    const projectKey = scope.project.id.toLowerCase()
    const namesOf = (worker: (typeof states)[number]) => [worker.name, worker.displayName, personaFor(worker).name, personaFor(worker).handle, ...(personaFor(worker).aliases ?? [])].filter((entry): entry is string => Boolean(entry)).map((entry) => entry.toLowerCase())
    const waiting = record.asker ?? record.author
    const worker = states.find((candidate) => (candidate.projectId ?? candidate.project).toLowerCase() === projectKey && namesOf(candidate).includes(waiting.toLowerCase()))
    if (!worker) return false
    const replier = authorOf(message, await this.personIds())
    if (replier && namesOf(worker).includes(replier.toLowerCase())) return true
    const sender = message.user ? `<@${message.user}>` : replier ?? ''
    if (!record.issue && (worker.role ?? 'issues') === 'issues') {
      await this.slackProblem('slack.ignored', `${worker.name} started a thread without naming an issue, so a reply in it could not be routed to its session (start threads as "@<name> <issue> text")`)
      return true
    }
    // Only a Contributor holds issues: a reply to anyone else (Team Manager, Project Manager) goes to its open session
    // about the thread, or stays in the thread. It never hands the issue to them.
    if ((worker.role ?? 'issues') !== 'issues') {
      const conversation = `slack:${message.channel}:${message.threadTs}`
      const mine = (await listInstances(root)).filter((entry) => entry.worker === worker.name && entry.runId)
      const live = mine.filter((entry) => entry.state !== 'done')
      // The session that asked may be filed under another thread (it was started by another message), or ended after
      // its quiet minutes: the reply goes to its open Slack session, else resumes its latest one, never dropped.
      const recent = (entry: (typeof mine)[number]) => entry.slack && Date.parse(entry.updatedAt) > this.clock().getTime() - 24 * 3_600_000
      const instance =
        live.find((entry) => (record.issue && entry.key === record.issue) || entry.key === conversation || (entry.slack?.channel === message.channel && entry.slack.threadTs === message.threadTs)) ??
        (worker.driver === 'person' ? undefined : deskSession(live) ?? deskSession(mine.filter(recent)))
      if (!instance) {
        preferFallback(worker.name)
        await appendAudit(root, { actor: 'owner', worker: worker.name, type: 'slack.noted', ...(record.issue ? { issue: record.issue } : {}), message: `${worker.displayName ?? worker.name} has no open session about ${record.issue ?? 'this thread'}; the reply stays in the thread` })
        return true
      }
      await this.deliverToInstance(instance, `Reply in the Slack thread from ${sender}: ${message.text}`)
      return true
    }
    if (record.issue) await this.deliverToCollaborator(worker, record.issue, message.text, sender, message.channel)
    return true
  }

  /**
   * A request to the Team Manager that names no issue ("@TM select the next batch"): a pipeline with a Slack start
   * trigger for such requests runs it, one instance per request (keyed by the message), the text as `{message}`.
   */
  private async handleOpenRequest(
    message: SlackMessage,
    content: string,
    manager: Awaited<ReturnType<typeof workerStates>>[number],
    scope: NonNullable<ReturnType<typeof scopeOfChannel>>,
  ): Promise<void> {
    const root = this.deps.journal.root
    const conversation = message.threadTs ?? message.ts
    const key = `slack:${message.channel}:${conversation}`
    const managerConfig = await loadWorkerConfig(manager.name)
    const teamId = manager.teamId ?? defaultTeamId(manager.role)
    const managerSettings = manager.role === 'manager' ? scope.project.teams.find((team) => team.id === teamId)?.settings?.manager : undefined
    const own = await effectiveWorkerPipelines(manager.name, managerConfig, undefined, managerSettings?.prompts)
    // Whatever its pipelines say, a worker answers a request addressed to it.
    const match = slackPipelineFor(own.pipelines, { teamChannel: Boolean(scope.teamId), channel: message.channel, text: content }, false) ?? fallbackRequestMatch()
    this.shadowDecision('slack-pipeline', manager.name, content, own.pipelines, match.pipeline.id)
    if (!aiWorking(manager)) {
      await this.slackProblem('slack.ignored', manager.driver === 'person' ? `the request "${content.slice(0, 80)}" is for ${manager.displayName ?? manager.name}, held by a person: it waits for them in Slack` : `${manager.name} is not on, so the request "${content.slice(0, 80)}" was not handled`)
      return
    }
    const desk = deskSession((await listInstances(root)).filter((instance) => instance.worker === manager.name && instance.state !== 'done' && instance.runId))
    if (desk) {
      await this.deliverToInstance(desk, deskNote(message.channel, conversation, '', content))
      return
    }
    const launched = await this.launchManagerStep({
      manager: manager.name,
      managerConfig,
      managerSettings,
      project: scope.project,
      teamId,
      match,
      key,
      sessionName: `${manager.role === 'manager' ? 'TM' : manager.displayName ?? manager.name} · request · ${content.slice(0, 40).replace(/\s+/g, ' ')}`,
      cwd: projectRootPath(scope.project, this.deps.repos),
      context: { issue: '', content, message: content, sender: message.author ?? (message.user ? `<@${message.user}>` : ''), channel: message.channel, thread: conversation },
      slack: { channel: message.channel, threadTs: conversation },
      tierText: content,
      fromPerson: isPerson(message, await this.personIds()),
    })
    await appendAudit(root, {
      actor: 'owner',
      worker: manager.name,
      type: launched === 'started' ? 'slack.request-started' : 'slack.request-queued',
      message: `${manager.name}: ${content.slice(0, 120)}`,
    })
    if (launched === 'no-profile') await this.slackProblem('slack.ignored', `${manager.name} has no usable provider, so the request "${content.slice(0, 80)}" was not handled`)
  }

  /**
   * The escalations channel (the company's: a Project Manager asks the Founders or the Engineering lead there). A worker's
   * question is recorded, so the console lists what waits for a person above the roles; a person's answer in its
   * thread goes back to the worker that asked: typed into its session about that thread, or a new session that reads
   * the thread (docs/SLACK.md, Escalations).
   */
  /** Says in the person's thread that a message was not delivered, and why: a person is never left without an answer. */
  private async tellPerson(channel: string, threadTs: string, text: string): Promise<void> {
    const bot = readSlackBotToken()
    if (!bot) return
    await (this.deps.slackApi ?? slackApi(bot))('chat.postMessage', { channel, thread_ts: threadTs, text }).catch(() => undefined)
  }

  /** The Project Manager who is on, the escalations channel's owner. */
  private projectManager(states: Awaited<ReturnType<typeof workerStates>>): Awaited<ReturnType<typeof workerStates>>[number] | undefined {
    return states.find((worker) => worker.role === 'pm' && aiWorking(worker))
  }

  /** A person's new message in the escalations channel: a request to the worker it names, else to the Project Manager. */
  private async personAsksInEscalations(
    message: SlackMessage,
    factory: Awaited<ReturnType<typeof readFactory>>,
    states: Awaited<ReturnType<typeof workerStates>>,
    personaFor: (worker: Awaited<ReturnType<typeof workerStates>>[number]) => ReturnType<typeof personaOf>,
  ): Promise<void> {
    const root = this.deps.journal.root
    const text = bodyOf(message.text)
    const asked = parseRequest(text.replace(/<@[A-Z0-9]+>\s*/g, '').trim()) ?? parseRequest(text)
    let worker: Awaited<ReturnType<typeof workerStates>>[number] | undefined
    if (asked) for (const project of factory.projects) worker ??= this.addressedWorker(asked.addressee, { project }, states, personaFor)
    const named = Boolean(worker)
    worker ??= this.projectManager(states)
    const project = worker ? findProject(factory, worker.projectId ?? worker.project) : undefined
    if (!worker || !project) {
      await this.slackProblem('slack.ignored', `a message in the escalations channel (${message.ts}) could not be given to anyone`)
      await this.tellPerson(message.channel, message.ts, 'Nobody received this: no Project Manager or other worker is on. It is kept here; switch one on and it will be read.')
      markDelivered()
      return
    }
    const content = (named && asked ? asked.content : text).trim()
    const lead = asked?.id ?? /((?:[\w.-]+\/)?[\w.-]*#\d+)\b/.exec(content)?.[1]
    const issue = lead ? resolveIssueKey(lead, project) : undefined
    // The thread is recorded as theirs, so the person's next replies in it reach the same worker.
    await recordEscalation(root, { channel: message.channel, ts: message.ts, worker: worker.name, text: content.slice(0, 800), ...(issue ? { issue } : {}), at: this.clock().toISOString() })
    await appendAudit(root, { actor: 'owner', worker: worker.name, type: 'escalation.request', ...(issue ? { issue } : {}), message: content.slice(0, 200) })
    await this.handleOpenRequest(message, content, worker, { project })
  }

  /** An escalations thread the app has no record of: whoever wrote in it last (a worker), else the Project Manager. */
  private async adoptEscalationThread(
    message: SlackMessage,
    states: Awaited<ReturnType<typeof workerStates>>,
    personaFor: (worker: Awaited<ReturnType<typeof workerStates>>[number]) => ReturnType<typeof personaOf>,
  ): Promise<Escalation | undefined> {
    const bot = readSlackBotToken()
    if (!bot || !message.threadTs) return undefined
    const replies = await (this.deps.slackApi ?? slackApi(bot))('conversations.replies', { channel: message.channel, ts: message.threadTs, limit: '100' }).catch(() => undefined)
    const people = await this.personIds()
    const thread = ((replies?.messages as { username?: string; user?: string; bot_id?: string; text?: string; ts?: string }[] | undefined) ?? []).filter((entry) => entry.ts !== message.ts)
    let worker: Awaited<ReturnType<typeof workerStates>>[number] | undefined
    let asked = ''
    for (const entry of [...thread].reverse()) {
      if (!entry.bot_id || isPerson({ user: entry.user, botId: entry.bot_id }, people)) continue
      const name = authorOf({ author: entry.username, text: entry.text ?? '', botId: entry.bot_id }, people)?.toLowerCase()
      const found = name ? states.find((candidate) => this.namesOfWorker(candidate, personaFor).includes(name)) : undefined
      if (found) {
        worker = found
        asked = bodyOf(entry.text ?? '')
        break
      }
    }
    worker ??= this.projectManager(states)
    if (!worker) return undefined
    const owner = this.deps.repos[0]?.owner ?? ''
    const named = issuesNamed([asked, ...thread.map((entry) => entry.text ?? '')].join('\n'), owner).filter((key) => this.views.has(key))
    const entry: Escalation = { channel: message.channel, ts: message.threadTs, worker: worker.name, text: (asked || 'a thread in the escalations channel').replace(/<@[A-Z0-9]+>\s*/g, '').slice(0, 800), ...(named[0] ? { issue: named[0] } : {}), at: this.clock().toISOString() }
    await recordEscalation(this.deps.journal.root, entry)
    await appendAudit(this.deps.journal.root, { actor: 'owner', worker: worker.name, type: 'escalation.adopted', ...(entry.issue ? { issue: entry.issue } : {}), message: `a reply in an unrecorded thread (${message.threadTs}) goes to ${worker.name}` })
    return entry
  }

  private async handleEscalation(message: SlackMessage, factory: Awaited<ReturnType<typeof readFactory>>): Promise<void> {
    const root = this.deps.journal.root
    const states = await workerStates(root)
    const configs = new Map((await listWorkerConfigs()).map((worker) => [worker.name, worker.config]))
    const personaFor = (worker: (typeof states)[number]) => personaOf(worker.name, configs.get(worker.name), worker.displayName)
    const people = await this.personIds()
    const author = authorOf(message, people)
    const asker = author ? states.find((worker) => this.namesOfWorker(worker, personaFor).includes(author.toLowerCase())) : undefined
    if (!message.threadTs) {
      // A person's own post is a request: to whoever it names, else to the Project Manager (the escalations channel is
      // theirs). Nothing a person writes here is dropped.
      if (!asker) {
        if (isPerson(message, people) && !message.reaction) await this.personAsksInEscalations(message, factory, states, personaFor)
        return
      }
      // The founders' waiting list (kept by code) is not a question.
      if (/\*Waiting for you\*/.test(message.text)) return
      const project = findProject(factory, asker.projectId ?? asker.project)
      const lead = /((?:[\w.-]+\/)?[\w.-]*#\d+)\b/.exec(bodyOf(message.text))?.[1]
      const issue = lead && project ? resolveIssueKey(lead, project) : undefined
      const text = bodyOf(message.text).replace(/<@[A-Z0-9]+>/g, '').trim()
      await recordEscalation(root, { channel: message.channel, ts: message.ts, worker: asker.name, text: text.slice(0, 800), ...(issue ? { issue } : {}), at: this.clock().toISOString() })
      await this.recordNotification({ kind: 'escalation', title: `${personaFor(asker).name} asks you`, message: text.slice(0, 300), ...(issue ? { issue } : {}) })
      return
    }
    // In a question's thread: the workers' own posts stay there; a person's answer goes back to who asked.
    if (asker || !isPerson(message, people)) return
    let escalation = (await readEscalations(root)).find((entry) => entry.channel === message.channel && entry.ts === message.threadTs)
    // A thread the app did not record (a question asked under another message, a deleted first message): it goes to the
    // worker who wrote in it last, else the Project Manager.
    if (!escalation) escalation = await this.adoptEscalationThread(message, states, personaFor)
    if (!escalation) {
      if (!message.reaction) {
        await this.slackProblem('slack.ignored', `a reply in the escalations channel (${message.ts}) could not be given to anyone`)
        await this.tellPerson(message.channel, message.threadTs, 'Nobody received this: no Project Manager or other worker is on. It is kept here; switch one on and it will be read.')
      }
      markDelivered()
      return
    }
    // A reaction is an answer too: yes or no, said in words for the asker.
    if (message.reaction) {
      const yes = /^(white_check_mark|heavy_check_mark|ballot_box_with_check|\+1|thumbsup|ok|ok_hand)$/.test(message.reaction)
      const no = /^(x|no_entry|no_entry_sign|-1|thumbsdown)$/.test(message.reaction)
      if (!yes && !no) return
      if (escalation.answeredAt) return
      message = { ...message, text: yes ? `yes (reacted :${message.reaction}:)` : `no (reacted :${message.reaction}:)` }
    }
    await answerEscalation(root, message.channel, escalation.ts, `<@${message.user}>`, this.clock().toISOString(), message.text)
    // The app asked (a held pull request): the review starts on its next look, with the answer.
    if (escalation.kind === 'gate') {
      markDelivered()
      await appendAudit(root, { actor: 'owner', worker: escalation.worker, type: 'gate.answered', ...(escalation.issue ? { issue: escalation.issue } : {}), message: message.text.slice(0, 200) })
      return
    }
    const worker = states.find((entry) => entry.name === escalation.worker)
    if (!worker || !aiWorking(worker)) {
      await this.slackProblem('slack.ignored', `an answer to ${escalation.worker}'s question in the escalations channel waits for them (${worker?.driver === 'person' ? 'held by a person' : 'not on'})`, escalation.issue)
      markDelivered()
      if (!message.reaction) await this.tellPerson(message.channel, escalation.ts, `Not delivered yet: ${worker?.displayName ?? escalation.worker} is ${worker?.driver === 'person' ? 'held by a person' : 'not on'}. It is read when they are back.`)
      return
    }
    // A reaction about an item nobody waits on (a review asked, news given) needs no session: it is recorded, and the
    // asker reads it in the thread when it next works on the item. A session starts when the item waits for it.
    if (message.reaction && escalation.issue) {
      const status = this.views.get(escalation.issue)?.status
      const waits = Boolean(status?.waitingLabel) || status?.status === 'blocked'
      if (!waits) {
        markDelivered()
        await appendAudit(root, { actor: 'owner', worker: escalation.worker, type: 'escalation.acknowledged', issue: escalation.issue, message: `${message.text}: nothing waits on it, so no session` })
        return
      }
    }
    const answer = `Answer from <@${message.user}> in the escalations channel to your question "${escalation.text.slice(0, 300)}"${escalation.issue ? ` (about ${escalation.issue})` : ''}: ${message.text}`
    const key = `slack:${message.channel}:${escalation.ts}`
    const open = (await listInstances(root)).find((instance) => instance.worker === worker.name && instance.key === key && instance.state !== 'done' && instance.runId)
    if (open) {
      await this.deliverToInstance(open, answer)
      return
    }
    const config = configs.get(worker.name) ?? (await loadWorkerConfig(worker.name))
    const project = findProject(factory, config.projectId ?? config.project)
    if (!project) return
    const launched = await this.launchManagerStep({
      manager: worker.name,
      managerConfig: config,
      managerSettings: undefined,
      project,
      teamId: worker.teamId ?? defaultTeamId(worker.role),
      match: fallbackRequestMatch(),
      key,
      sessionName: `${personaFor(worker).name} · answer · ${escalation.text.slice(0, 30).replace(/\s+/g, ' ')}`,
      cwd: projectRootPath(project, this.deps.repos),
      context: { issue: escalation.issue ?? '', content: answer, message: answer, sender: `<@${message.user}>`, channel: message.channel, thread: escalation.ts },
      slack: { channel: message.channel, threadTs: escalation.ts },
      fromPerson: true,
    })
    await appendAudit(root, { actor: 'owner', worker: worker.name, type: 'escalation.answered', ...(escalation.issue ? { issue: escalation.issue } : {}), message: `${worker.name}: ${launched}` })
  }

  /**
   * The decision gate. The agents all act through one GitHub account, so GitHub cannot tell a person's approval from
   * theirs: the app holds instead, as a required reviewer would. When an item's pull request changes what the company
   * gives to roles above the team (the way of working, settings: `people.ts` DEFAULT_GATE), no review session starts
   * until one of those people answered in the escalations channel. The project's Project Manager asks there (the role
   * one level up from the team), never the app in its own name. The answer goes to the review.
   */
  /** While the founders' approval of an item's rule change is asked and not answered: do not merge it. */
  private async gateHoldNote(key: string): Promise<string> {
    const open = (await readEscalations(this.deps.journal.root).catch(() => [])).find((entry) => entry.kind === 'gate' && entry.issue === key && !entry.answeredAt)
    if (!open) return ''
    return `\n\nDo not merge ${key}'s pull request yet: it changes what the founders decide (${(open.gateKey ?? '').split(': ')[1] ?? 'the company rules'}), and their approval is asked in the escalations channel and not answered. Review it if asked, then wait for the answer before merging.`
  }

  private async founderGate(ref: IssueRef, key: string, manager: string): Promise<{ held: boolean; note?: string }> {
    const root = this.deps.journal.root
    const people = await readPeople(root)
    if (!people.escalationsChannel || !people.people.length) return { held: false }
    const repo = { owner: ref.owner, name: ref.repo }
    // Asked and not answered: held, whatever GitHub answers now (a failed or changed read must never open the gate).
    const escalations = await readEscalations(root)
    if (escalations.some((entry) => entry.kind === 'gate' && entry.issue === key && !entry.answeredAt)) return { held: true }
    // GitHub not answering holds too: the gate fails closed.
    let prs: number[]
    const files: string[] = []
    try {
      prs = await this.deps.github.linkedPullRequestNumbers(repo, ref.number)
      for (const pr of prs) files.push(...(await this.deps.github.pullRequestFiles(repo, pr)))
    } catch {
      return { held: true }
    }
    const gated = [...new Set(gatedFiles(files, people.gate ?? DEFAULT_GATE))].sort()
    const gateKey = `${key} ${prs.join(',')}: ${gated.join(',')}`
    // The founders' latest answer about this item goes to its review, even when its files no longer match.
    const asked = escalations.find((entry) => entry.kind === 'gate' && entry.gateKey === gateKey) ?? (gated.length ? undefined : escalations.filter((entry) => entry.kind === 'gate' && entry.issue === key && entry.answeredAt).pop())
    if (!gated.length && !asked) return { held: false }
    if (asked?.answeredAt) return { held: false, note: `The pull request changes files only the founders decide on (${gated.join(', ') || (asked.gateKey ?? '').split(': ')[1] || 'the company rules'}). They were asked in the escalations channel and ${asked.answeredBy ?? 'a founder'} answered: "${asked.answer ?? ''}". Follow their answer.` }
    if (asked) return { held: true }
    const bot = readSlackBotToken()
    if (!bot) return { held: true }
    const shown = gated.length > 6 ? `${gated.slice(0, 6).join(', ')} and ${gated.length - 6} more` : gated.join(', ')
    // Asked by the project's Project Manager (the role one level up from the team), in the company's format for a
    // message that asks a person to act: never in the app's own name.
    const prList = prs.map((pr) => `#${pr}`).join(', ')
    const text = [
      `${people.people.map((person) => `<@${person.slackUserId}>`).join(' ')} Approve or refuse a change to the company's rules before its review (about 5 minutes).`,
      `1. Open pull request ${prList} of ${key}.`,
      `2. Read the changes to ${shown}.`,
      `3. Decide if the team may review and merge them.`,
      `Answer in this thread: "yes", or "no" and why.`,
    ].join('\n')
    const configs = await listWorkerConfigs().catch(() => [] as { name: string; config: WorkerConfig }[])
    const managerConfig = configs.find((entry) => entry.name === manager)?.config
    const pm = configs.find((entry) => entry.config.role === 'pm' && (entry.config.projectId ?? entry.config.project) === (managerConfig?.projectId ?? managerConfig?.project))
    const persona = pm ? personaOf(pm.name, pm.config) : undefined
    const api = this.deps.slackApi ?? slackApi(bot)
    const posted = await api('chat.postMessage', {
      channel: people.escalationsChannel,
      text,
      ...(persona ? { username: persona.name, ...(persona.icon ? (persona.icon.startsWith('https://') ? { icon_url: persona.icon } : { icon_emoji: persona.icon }) : {}) } : {}),
    }).catch(() => undefined)
    if (!posted || posted.ok !== true || typeof posted.ts !== 'string') {
      await this.slackProblem('slack.error', `${key} changes founder-level files and is held, but asking the founders in the escalations channel failed (${String(posted?.error ?? 'no answer')}): invite the app there`, key)
      return { held: true }
    }
    await recordEscalation(root, { channel: people.escalationsChannel, ts: posted.ts, worker: manager, text: text.replace(/<@[A-Z0-9]+>\s*/g, ''), issue: key, at: this.clock().toISOString(), kind: 'gate', gateKey })
    // A session already open about the item (a Slack conversation) is told too: it must not merge before the answer.
    for (const open of (await listInstances(root)).filter((instance) => instance.key === key && instance.state !== 'done' && instance.runId)) {
      await this.deliverToInstance(open, (await this.gateHoldNote(key)).trim()).catch(() => undefined)
    }
    await this.recordNotification({ kind: 'escalation', title: 'A review waits for you: decided above the team', message: `${key}: ${shown}`, issue: key })
    await appendAudit(root, { actor: 'owner', worker: manager, type: 'gate.held', issue: key, message: shown })
    return { held: true }
  }

  /** Types into the instance's live session, or resumes it when it has ended, then types the text. */
  private async deliverToInstance(instance: PipelineInstance, text: string, event?: { type: string; message: string }): Promise<void> {
    markDelivered()
    const root = this.deps.journal.root
    const record = (message: string) => appendAudit(root, { actor: 'owner', worker: instance.worker, type: event?.type ?? 'slack.delivered', issue: instance.key, message: event?.message ?? message })
    if (!instance.runId) {
      await this.slackProblem('slack.ignored', `the message about ${instance.key} found no session to receive it`, instance.key)
      return
    }
    let run = await this.deps.journal.readGenericRun(instance.runId)
    // The same conversation may be running under a newer run (resumed from the console): type into that one.
    const newer = [...this.liveGeneric.values()].find((meta) => meta.sessionId === run.sessionId && meta.runId !== run.runId && meta.endedAt === undefined)
    if (newer && run.harness !== 'agy') {
      await openInstance(root, { worker: instance.worker, pipeline: instance.pipeline, key: instance.key, state: 'running', ...(instance.node ? { node: instance.node } : {}), sessionName: newer.name, runId: newer.runId, ...(instance.slack ? { slack: instance.slack } : {}) })
      run = newer
    }
    if (run.harness === 'agy') {
      // agy runs one turn per process: nothing can be typed into it. A reply during a turn waits for the turn's end.
      if (run.endedAt === undefined && this.liveGeneric.has(run.runId)) {
        this.agyPending.set(run.runId, [...(this.agyPending.get(run.runId) ?? []), text])
        await record(`${run.name} is mid-turn: the reply goes in when it ends`)
        return
      }
      const { meta } = await this.resumeGenericRun(run.runId, text)
      await openInstance(root, { worker: instance.worker, pipeline: instance.pipeline, key: instance.key, state: 'running', ...(instance.node ? { node: instance.node } : {}), sessionName: meta.name, runId: meta.runId, ...(instance.slack ? { slack: instance.slack } : {}) })
      await record(`continued ${run.name} with the reply`)
      return
    }
    if (run.endedAt === undefined && this.liveGeneric.has(run.runId)) {
      await this.deps.runner.nudgeDetached(run.sessionId, text)
      await record(`typed into ${run.name}`)
      return
    }
    const { meta } = await this.resumeGenericRun(run.runId)
    await openInstance(root, { worker: instance.worker, pipeline: instance.pipeline, key: instance.key, state: 'running', ...(instance.node ? { node: instance.node } : {}), sessionName: meta.name, runId: meta.runId, ...(instance.slack ? { slack: instance.slack } : {}) })
    await this.deps.runner.nudgeDetached(meta.sessionId, text)
    await record(`resumed ${run.name} with the reply`)
  }

  private reviewWakeCheckedAt = 0

  /**
   * A review session that stopped because the pull request was not ready (checks queued, branch behind) is not woken
   * by anything else. While its instance waits and its session has ended, the pull request is read (one list per
   * repository, at most every three minutes) and the same session is resumed with a short line when it became
   * mergeable, is behind, or a check failed: once per change (`reviewWake.ts`).
   */
  private async checkWaitingReviews(): Promise<void> {
    const interval = this.deps.reviewWakeIntervalMs ?? 180_000
    if (interval <= 0) return
    const now = this.clock().getTime()
    if (now - this.reviewWakeCheckedAt < interval) return
    this.reviewWakeCheckedAt = now
    const root = this.deps.journal.root
    const waiting: PipelineInstance[] = []
    for (const instance of await listInstances(root, (file) => file.startsWith('human-review--'))) {
      if (instance.pipeline !== 'human-review' || instance.state !== 'waiting' || !instance.runId || !ISSUE_KEY.test(instance.key)) continue
      const run = await this.deps.journal.readGenericRun(instance.runId).catch(() => undefined)
      if (!run || run.endedAt === undefined || this.liveGeneric.has(run.runId)) continue
      waiting.push(instance)
    }
    const woken = await readWoken(root)
    const open = new Set(waiting.map((instance) => instance.id))
    let changed = false
    for (const id of Object.keys(woken)) {
      if (!open.has(id)) {
        delete woken[id]
        changed = true
      }
    }
    const lists = new Map<string, Awaited<ReturnType<GitHub['listPullRequests']>> | undefined>()
    for (const instance of waiting) {
      const ref = resolveRef(instance.key)
      const repoRef = { owner: ref.owner, name: ref.repo }
      const repoKey = `${ref.owner}/${ref.repo}`
      if (!lists.has(repoKey)) lists.set(repoKey, await this.deps.github.listPullRequests(repoRef, 30).catch(() => undefined))
      const pr = lists.get(repoKey)?.find((candidate) => candidate.state === 'OPEN' && linkedIssueKeys(candidate, repoRef).includes(instance.key))
      const wake = pr ? reviewWakeFor(pr) : undefined
        if (!pr || !wake || woken[instance.id] === wake.signal) continue
      try {
        await this.deliverToInstance(instance, wake.text, { type: 'review.woken', message: `${instance.key}: ${wake.text} (pull request #${pr.number})` })
      } catch (err) {
        // The session could not be resumed now: it is tried again at the next check.
        this.emit({ type: 'warning', message: `the review of ${instance.key} could not be woken: ${(err as Error).message}` })
        continue
      }
      woken[instance.id] = wake.signal
      changed = true
    }
    if (changed) await writeWoken(root, woken)
  }

  /**
   * Starts the session of a Team Manager pipeline step: the step's prompt, provider, model, effort, permission mode
   * and tool limits, with the manager's settings as the fallback. Over the pipeline's limit of running sessions the
   * issue is queued (visible as an instance), not dropped. Returns whether a session started.
   */
  /** Queued jobs about no issue, by `worker|pipeline|key`, with what started them (kept in memory). */
  private readonly queuedSteps = new Map<string, { input: Parameters<Orchestrator['launchManagerStep']>[0]; at: number }>()

  /**
   * Starts queued jobs whose pipeline has a free slot again, oldest first, one per pipeline per round. A queued
   * instance with nothing kept for it (the app restarted) is closed: what queued it fires again if still true.
   */
  private async drainQueued(): Promise<void> {
    const root = this.deps.journal.root
    const instances = await listInstances(root)
    const started = new Set<string>()
    for (const [id, entry] of [...this.queuedSteps.entries()].sort((a, b) => a[1].at - b[1].at)) {
      const [worker, pipeline] = id.split('|')
      if (started.has(`${worker}|${pipeline}`)) continue
      if (runningCount(instances, worker, pipeline, entry.input.key) >= entry.input.match.pipeline.maxInstances) continue
      this.queuedSteps.delete(id)
      started.add(`${worker}|${pipeline}`)
      const queued = instances.find((instance) => instance.worker === worker && instance.pipeline === pipeline && instance.key === entry.input.key && instance.state === 'waiting' && instance.waitingFor?.startsWith('queued:'))
      if (queued) await closeInstance(root, queued.id, this.clock()).catch(() => undefined)
      await appendAudit(root, { actor: 'owner', worker, type: 'instance.dequeued', message: `${entry.input.sessionName}: a slot is free, so it starts` })
      await this.launchManagerStep(entry.input).catch((err) => this.emit({ type: 'error', message: (err as Error).message }))
    }
    const now = this.clock().getTime()
    for (const instance of instances) {
      if (instance.state !== 'waiting' || !instance.waitingFor?.startsWith('queued:') || ISSUE_KEY.test(instance.key)) continue
      if (this.queuedSteps.has(`${instance.worker}|${instance.pipeline}|${instance.key}`)) continue
      if (now - Date.parse(instance.updatedAt) < 10 * 60_000) continue
      await closeInstance(root, instance.id, this.clock()).catch(() => undefined)
      await appendAudit(root, { actor: 'owner', worker: instance.worker, type: 'instance.queue-dropped', message: `${instance.key}: queued before the app restarted; dropped (it fires again if still true)` })
    }
  }

  private async launchManagerStep(input: {
    manager: string
    managerConfig: WorkerConfig
    managerSettings: { mcp?: string[]; disablePlugins?: string[] } | undefined
    project: FactoryProject
    teamId: string
    match: NonNullable<ReturnType<typeof pipelineFor>>
    key: string
    sessionName: string
    cwd: string
    context: Record<string, string>
    pmTrigger?: PmTriggerInfo
    slack?: { channel: string; threadTs: string }
    /** Appended to the step's prompt: what this particular trigger adds (a Slack message). */
    extraPrompt?: string
    /** A small job: the worker's cheaper provider and model when it has one (`light`). */
    light?: boolean
    /**
     * What the job is about, when it varies (a Slack request, attention signals): the decision model is asked whether
     * it is small (`tier` in `decisions.ts`), in shadow, or used when `tierDecider` is `use`.
     */
    tierText?: string
    /** A person asked or answered (not another worker): only then may planning work go to a PM's strong model. */
    fromPerson?: boolean
  }): Promise<'started' | 'queued' | 'no-profile'> {
    markDelivered()
    const { match, managerConfig, managerSettings, key } = input
    const step = match.step
    const url = this.deps.config.deciderUrl
    const tierText = input.tierText && (managerConfig.light || managerConfig.strong) ? input.tierText.slice(0, 2000) : undefined
    const tierRule = input.light ? 'cheap' : 'normal'
    let tierAnswer: ModelAnswer | undefined
    let small = Boolean(input.light)
    if (tierText && url && this.deps.config.tierDecider === 'use') {
      tierAnswer = await askDecider(url, { task: TIER_TASK, text: tierText, choices: TIER_CHOICES }, this.deps.decisionFetch)
      if (tierAnswer.route === 'auto' && tierAnswer.choice) small = tierAnswer.choice === 'cheap'
    }
    const light = small ? managerConfig.light : undefined
    // A Project Manager's planning work uses its strong model, chosen by the task, not by the person; an explicit model
    // on the pipeline step still wins.
    const strong = !light && input.fromPerson && managerConfig.role === 'pm' && managerConfig.strong && !step.provider && !step.model && wantsStrong(tierText, input.context.message, input.context.content)
      ? managerConfig.strong
      : undefined
    const profileName = light?.profile ?? strong?.profile ?? step.provider ?? managerConfig.profile
    if (!this.deps.config.profiles[profileName]) return 'no-profile'
    const root = this.deps.journal.root
    const running = runningCount(await listInstances(root), input.manager, match.pipeline.id, key)
    if (running >= match.pipeline.maxInstances) {
      // A job about no issue (a signal, a look) has no caller that tries again: it is kept and started when a session
      // of its pipeline ends (`drainQueued`). Before this, it waited for ever.
      if (!ISSUE_KEY.test(key)) this.queuedSteps.set(`${input.manager}|${match.pipeline.id}|${key}`, { input, at: this.clock().getTime() })
      await openInstance(root, {
        worker: input.manager,
        pipeline: match.pipeline.id,
        key,
        state: 'waiting',
        node: step.id,
        waitingFor: `queued: ${running} of ${match.pipeline.maxInstances} sessions of ${match.pipeline.name} already running`,
      }).catch(() => undefined)
      return 'queued'
    }
    const team = input.project.teams.find((entry) => entry.id === input.teamId)
    const escalate = await this.escalationFor(input.project, managerConfig.role, team?.settings?.escalateTo)
    const values: Record<string, string> = { escalate, ...input.context }
    const brief = roleBrief({ name: personaOf(input.manager, managerConfig).name, role: managerConfig.role, team: team?.name, project: input.project.name, template: managerConfig.brief })
    const prompt =
      `${brief}\n\n` +
      step.prompt
        .replace(/\{(\w+)\}/g, (all, field: string) => values[field] ?? all)
        // A header line whose value is empty ("Issue: " for a request about no issue) is left out.
        .split('\n')
        .filter((line) => !/^[A-Z][\w ]*:\s*$/.test(line))
        .join('\n') + (input.extraPrompt ? `\n\n${input.extraPrompt}` : '') + (await this.gateHoldNote(input.key))
    const mcp = step.mcp ?? managerSettings?.mcp
    const disablePlugins = step.disablePlugins ?? managerSettings?.disablePlugins
    const effort = light ? light.effort : strong?.effort ?? step.effort ?? managerConfig.effort
    // On the small model the session is a look: it decides, and hands real work over (`looks.ts`).
    const look = light ? newLookToken(this.clock()) : undefined
    if (look) {
      await recordLook(root, {
        token: look,
        worker: input.manager,
        projectId: input.project.id,
        teamId: input.teamId,
        match: input.match,
        key,
        sessionName: input.sessionName,
        cwd: input.cwd,
        context: input.context,
        at: this.clock().toISOString(),
      })
    }
    const { meta } = await this.launchGeneric({
      name: input.sessionName,
      cwd: input.cwd,
      profile: profileName,
      model: light?.model ?? strong?.model ?? step.model ?? managerConfig.model,
      ...(effort ? { effort } : {}),
      permissionMode: step.permissionMode ?? 'bypassPermissions',
      project: input.project.id,
      team: input.teamId,
      launch: { ...(mcp !== undefined ? { mcp } : {}), ...(disablePlugins !== undefined ? { disablePlugins } : {}), worker: input.manager, ...(look ? { look } : {}) },
      prompt: look ? `${prompt}\n\n${LOOK_RULES}` : prompt,
      ...(input.pmTrigger ? { pmTrigger: input.pmTrigger } : {}),
    })
    await openInstance(root, {
      worker: input.manager,
      pipeline: match.pipeline.id,
      key,
      state: 'running',
      node: step.id,
      sessionName: input.sessionName,
      runId: meta.runId,
      ...(input.slack ? { slack: input.slack } : {}),
    }).catch(() => undefined)
    if (tierText) {
      this.tierRuns.add(meta.runId)
      const at = this.clock().toISOString()
      const used = Boolean(tierAnswer && tierAnswer.route === 'auto' && tierAnswer.choice)
      void (async () => {
        const model = tierAnswer ?? (url ? await askDecider(url, { task: TIER_TASK, text: tierText, choices: TIER_CHOICES }, this.deps.decisionFetch) : undefined)
        await appendDecision(root, { at, kind: 'tier', worker: input.manager, text: tierText, choices: TIER_CHOICES, rule: tierRule, id: meta.runId, ...(model ? { model } : {}), ...(used ? { used: true } : {}) })
      })().catch(() => undefined)
    }
    return 'started'
  }

  /** What a session whose tier was logged turned out to be (`decisions.ts`, `tier`). */
  private async tierOutcome(run: RunMeta, handedOver: boolean): Promise<void> {
    if (!this.tierRuns.delete(run.runId)) return
    const root = this.deps.journal.root
    if (run.launch?.look) {
      await appendOutcome(root, run.runId, handedOver ? 'normal' : 'cheap', handedOver ? 'the look handed real work over' : 'the look found nothing to hand over')
      return
    }
    const cost = (await sessionCost(run).catch(() => undefined))?.reportedCostUsd
    if (cost === undefined) return
    await appendOutcome(root, run.runId, cost <= CHEAP_COST_USD ? 'cheap' : 'normal', `cost ${cost.toFixed(2)} USD on the normal model`)
  }

  /** Provider, model and effort for a stage session: this issue's override, the collaborator's pipeline step, the stage defaults. */
  private async settingsFor(ref: IssueRef, stageName: string, issueOverrides: StageDefaults | undefined): Promise<ReturnType<typeof resolveRunSettings>> {
    if (holderUsesIssueTypes(this.deps.journal.root, ref)) await loadIssueTypes(this.deps.github, ref).catch(() => undefined)
    // A review run as the Team Manager uses the Team Manager's own model, not the Contributors'.
    const byManager = this.managerReview(keyOf(ref), stageName)?.settings
    const step = collaboratorStepFor(this.deps.journal.root, ref, stageName)
    // The issue's overrides are the holding Contributor's models (set when it took the issue), so the Team Manager's win.
    return resolveRunSettings(
      stageName,
      byManager ?? issueOverrides,
      this.deps.config,
      step ? { profile: step.provider, model: step.model, effort: step.effort } : undefined,
    )
  }

  private async startHeadless(
    ref: IssueRef,
    repo: ResolvedRepo,
    stage: Stage,
    entry: IssueEntry,
    snapshot: Snapshot,
    runs: RunMeta[],
  ): Promise<void> {
    const settings = await this.settingsFor(ref, stage.name, entry.overrides[stage.name])
    const profile: Profile | undefined = settings.profile ? this.deps.config.profiles[settings.profile] : undefined
    // A headless stage that handed off to a waiting label is paused, not finished:
    // when the same stage label returns, continue the same Claude session.
    const latest = runs
      .filter((run) => run.stage === stage.name && run.kind === 'headless' && run.endedAt !== undefined)
      .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))[0]
    const resume =
      latest?.outcome === 'needs-human' && latest.sessionId && !providerErrorOf(latest)
        ? { runId: latest.runId, sessionId: latest.sessionId }
        : undefined
    // People's comments the last session may not have read go with the start (`unreadPersonComments`).
    const unread = await this.unreadPersonComments(ref).catch(() => undefined)
    if (unread) {
      entry.wokenAt = this.woken.get(keyOf(ref)) ?? entry.wokenAt
      if (!resume) stage = { ...stage, brief: [stage.brief, unread].filter(Boolean).join('\n\n') }
    }
    try {
      const meta = await this.startStageRun({
        ref,
        repoPath: repo.path,
        pipeline: repo.pipeline,
        stage,
        profileName: settings.profile,
        profile,
        model: settings.model,
        effort: settings.effort,
        ...(resume ? { resume } : {}),
        ...(resume && unread ? { message: unread } : {}),
      })
      this.liveRuns.set(liveKey(ref, meta.runId), { meta, ref })
      this.deferred.delete(keyOf(ref))
      if (entry.lastStage !== stage.name) {
        entry.lastStage = stage.name
        await this.deps.journal.writeIssue(ref.owner, ref.repo, ref.number, entry)
      }
      this.emit({ type: 'run-started', ref, runId: meta.runId })
      const view = this.views.get(keyOf(ref))
      if (view) {
        const attempt = computeAttempt(snapshot, repo.pipeline, runs, stage.name)
        this.setView({
          ...view,
          status: {
            status: 'running',
            color: attempt > 1 ? 'yellow' : 'green',
            stage: stage.name,
            attempt,
            quiet: false,
            runId: meta.runId,
          },
        })
      }
    } catch (err) {
      const message = `cannot start ${stage.name}: ${(err as Error).message}`
      this.emit({ type: 'error', ref, message })
      this.setWarning(ref, message)
    }
  }

  private async streamWrites(ref: IssueRef, liveRunIds: Set<string>): Promise<Record<string, string>> {
    const out: Record<string, string> = {}
    for (const runId of liveRunIds) {
      try {
        const info = await stat(this.deps.journal.streamPath(ref.owner, ref.repo, ref.number, runId))
        out[runId] = new Date(info.mtimeMs).toISOString()
      } catch {
        // no stream yet
      }
    }
    return out
  }

  /** The WIP pre-check for any start; an unreadable board/limits warns and passes. */
  private async wipCheck(ref: IssueRef, repo: ResolvedRepo, stage: Stage): Promise<WipCheckResult> {
    if (!this.deps.preCheck || !repo.pipeline.wip || !stage.entersColumn) return { allowed: true }
    const liveRuns: WipLiveRun[] = [...this.liveRuns.values()].map((live) => {
      const liveRepo = this.repoFor(live.ref)
      const liveStage = liveRepo && live.meta.stage ? stageByName(liveRepo.pipeline, live.meta.stage) : undefined
      return { issue: live.ref, entersColumn: liveStage?.entersColumn }
    })
    const check = await this.deps.preCheck({ wip: repo.pipeline.wip, stage, issue: ref, liveRuns })
    if (check.warning) this.emit({ type: 'warning', ref, message: check.warning })
    return check
  }

  /** An explicit resume/restart/open must not add an issue to a full WIP column. */
  private async assertWipAllows(ref: IssueRef, repo: ResolvedRepo, stage: Stage): Promise<void> {
    const check = await this.wipCheck(ref, repo, stage)
    if (!check.allowed) {
      throw new Error(
        `${check.reason ?? `${stage.entersColumn} has no free slot`}; wait for a free ${stage.entersColumn} column`,
      )
    }
  }

  /** Refuse an explicit start while GitHub reports an unresolved native blocker. */
  private async assertDependenciesAllow(ref: IssueRef): Promise<void> {
    const check = await this.dependencies.check(
      { owner: ref.owner, name: ref.repo },
      ref.number,
      { maxAgeMs: 0 },
    )
    if (check.blockers.length > 0) {
      throw new Error(`blocked by ${check.blockers.join(', ')}; resolve the dependency first`)
    }
    if (check.unknown) {
      throw new Error(
        `could not verify GitHub dependencies${check.error ? `: ${check.error}` : ''}; retry when GitHub is reachable`,
      )
    }
  }

  private async setPaused(ref: IssueRef, paused: boolean): Promise<void> {
    const entry = (await this.deps.journal.readIssue(ref.owner, ref.repo, ref.number)) ?? {
      tracked: true,
      paused: false,
      title: '',
      overrides: {},
    }
    await this.deps.journal.writeIssue(ref.owner, ref.repo, ref.number, { ...entry, paused, pausedFor: undefined })
    const view = this.views.get(keyOf(ref))
    if (view) {
      this.setView({
        ...view,
        ...(paused ? { paused: true } : { paused: false }),
        status: deriveStatusPaused(view.status, paused),
      })
    }
  }

  async track(ref: IssueRef, overrides: Record<string, StageDefaults> = {}): Promise<void> {
    const entry = await this.deps.journal.readIssue(ref.owner, ref.repo, ref.number)
    await this.deps.journal.writeIssue(ref.owner, ref.repo, ref.number, {
      ...(entry ?? { title: '', overrides: {} }),
      tracked: true,
      paused: false,
      title: entry?.title ?? '',
      overrides: Object.keys(overrides).length > 0 ? overrides : (entry?.overrides ?? {}),
    })
  }

  /** Opens an interactive stage in detached tmux when the standalone server owns the issue. */
  async openDetachedInteractive(ref: IssueRef, stageName: string): Promise<string> {
    await this.assertDependenciesAllow(ref)
    const repo = this.repoFor(ref)
    const stage = repo ? stageByName(repo.pipeline, stageName) : undefined
    if (!repo || !stage) throw new Error(`no stage ${stageName} for ${keyOf(ref)}`)
    await this.assertWipAllows(ref, repo, stage)
    const entry = await this.deps.journal.readIssue(ref.owner, ref.repo, ref.number)
    const configured = await this.settingsFor(ref, stage.name, entry?.overrides?.[stage.name])
    const settings = this.outageOf(configured) ? this.outageFallback(configured) ?? configured : configured
    const { meta, command } = await this.deps.runner.startDetachedInteractive({
      ref,
      repoPath: repo.path,
      pipeline: repo.pipeline,
      stage,
      profileName: settings.profile,
      profile: settings.profile ? this.deps.config.profiles[settings.profile] : undefined,
      model: settings.model,
      effort: settings.effort,
    })
    this.liveRuns.set(liveKey(ref, meta.runId), { meta, ref })
    if (entry && entry.lastStage !== stage.name) {
      await this.deps.journal.writeIssue(ref.owner, ref.repo, ref.number, { ...entry, lastStage: stage.name })
    }
    this.emit({ type: 'run-started', ref, runId: meta.runId })
    await this.pollIssue(ref)
    return command.argv.includes('--remote-control')
      ? `opened "${meta.name}" in detached tmux with Remote Control`
      : `opened "${meta.name}" in detached tmux (no Remote Control)`
  }

  /** Starts a generic session under the standalone owner and watches its pid. */
  private pmChecking = false
  private nextWorkCheckedAt = 0
  private signalsCheckedAt = 0
  private limitsCheckedAt = 0
  /** Sessions whose tier was logged as a decision: their outcome (small job or real work) is logged when they end. */
  private tierRuns = new Set<string>()
  /** Replies for agy sessions that came during a turn (`endAgyTurn` gives them). */
  private agyPending = new Map<string, string[]>()
  private qualityCheckedAt = 0
  /** Issues held by a worker a person drives: the app starts no session for them (refreshed every trigger check). */
  private personHeld = new Set<string>()

  /**
   * The items a person-driven worker holds: the app starts nothing for them. Read before every poll, not only in the
   * PM check: right after a restart the set was empty, so the first poll resumed a waiting session of a worker set to
   * person.
   */
  private async refreshPersonHeld(): Promise<void> {
    const states = await workerStates(this.deps.journal.root).catch(() => undefined)
    if (states) this.personHeld = new Set(states.filter((worker) => worker.driver === 'person').flatMap((worker) => [...worker.active, ...(worker.requested ?? [])].map((ref) => keyOf(ref))))
  }
  private slack: SlackConnector | undefined
  private slackToken: string | undefined

  /**
   * A triggered PM is finished work once its issue has moved past the state that
   * started it (or a newer PM for the same issue exists). Mark the ended session
   * completed; never kill or complete a live PM here.
   */
  private async completeResolvedPmSessions(): Promise<void> {
    let runs: RunMeta[]
    try {
      runs = (await this.deps.journal.listGenericRuns()).runs
    } catch {
      return
    }
    const latest = new Map<string, RunMeta>()
    for (const run of runs) {
      if (!run.pmTrigger) continue
      const previous = latest.get(run.pmTrigger.issue)
      if (!previous || Date.parse(run.startedAt) >= Date.parse(previous.startedAt)) {
        latest.set(run.pmTrigger.issue, run)
      }
    }
    for (const run of runs) {
      const trigger = run.pmTrigger
      if (!trigger || run.outcome !== undefined) continue
      const view = this.views.get(trigger.issue)
      const superseded = latest.get(trigger.issue)?.runId !== run.runId
      // A failed poll at startup leaves no view; do not guess that the issue moved.
      if (!view && !superseded) continue
      const current = view?.status
      const stillApplies = Boolean(
        current &&
          current.status === trigger.status &&
          (current.waitingLabel ?? '') === (trigger.waiting ?? '') &&
          (current.stage ?? '') === (trigger.stage ?? ''),
      )
      if (stillApplies && !superseded) continue
      // A PM is an interactive session and normally stays at the prompt after its
      // final report. Close it only after its transcript has been quiet, so a merge
      // or tool still in flight is not interrupted. A closed issue is already
      // finished, so it gets a one-minute grace; other moved-on states keep five.
      if (run.endedAt === undefined) {
        const lastActivity = await sessionLastActivity(run)
        const idleLimit = current?.status === 'closed' ? PM_CLOSED_IDLE_COMPLETE_MS : PM_IDLE_COMPLETE_MS
        // A closed issue with a missing transcript (unexpected config dir) can
        // still finish after its one-minute grace, measured from the run start.
        const last = lastActivity ?? (current?.status === 'closed' ? Date.parse(run.startedAt) : undefined)
        if (last === undefined || !Number.isFinite(last) || this.clock().getTime() - last < idleLimit) continue
        try {
          await this.deps.runner.stopDetachedSession(run.sessionId)
        } catch {
          // The tmux server may already be gone; completing the journal is still valid.
        }
        this.liveGeneric.delete(run.runId)
      }
      try {
        await this.deps.journal.updateGenericRun(run.runId, {
          endedAt: run.endedAt ?? this.clock().toISOString(),
          outcome: 'completed',
        })
        await appendAudit(this.deps.journal.root, {
          actor: 'owner',
          type: 'pm.auto-completed',
          issue: trigger.issue,
          message: superseded
            ? 'superseded by a newer PM session'
            : 'the issue moved on',
        })
      } catch {
        // A session removed while this check ran is already gone.
      }
    }
  }

  /**
   * Starts a Team Manager session when an issue held by one of its team's collaborators
   * reaches a human-action state and the manager is on. The manager always runs in full
   * auto, with the team's prompt for the situation. One session per issue and transition.
   * The project manager never starts by itself.
   */
  /**
   * Records what the pipelines are doing as instances (docs/PIPELINES.md, phase 1): each collaborator's issues, and each
   * Team Manager intervention for as long as the issue stays in the state that triggered it. Read-only bookkeeping.
   */
  private async syncPipelineInstances(
    states: Awaited<ReturnType<typeof workerStates>>,
    triggers: Awaited<ReturnType<typeof readPmTriggers>>,
  ): Promise<void> {
    const root = this.deps.journal.root
    // A collaborator's issue is an instance of the pipeline that fits its type (its own saved ones, else the generated defaults).
    const idOf = new Map<string, string>()
    for (const worker of states) {
      if ((worker.role ?? 'issues') !== 'issues' || worker.active.length === 0) continue
      const saved = await readWorkerPipelines(worker.name).catch(() => undefined)
      for (const ref of worker.active) {
        const repo = this.repoFor(ref)
        const pipelines = saved?.pipelines ?? (repo ? collaboratorDefaultPipelines(repo.pipeline) : [])
        if (usesIssueTypes(pipelines)) await loadIssueTypes(this.deps.github, ref).catch(() => undefined)
        idOf.set(`${worker.name}\u0000${keyOf(ref)}`, pipelineForIssue(pipelines, cachedIssueType(ref))?.id ?? 'issue-lifecycle')
      }
    }
    const desired = collaboratorDesired(
      states.map((worker) => ({ name: worker.name, role: worker.role ?? 'issues', active: worker.active })),
      (key) => this.views.get(key)?.status,
      (worker, ref) => idOf.get(`${worker}\u0000${keyOf(ref)}`) ?? 'issue-lifecycle',
    )
    const collaborators = new Set(states.filter((worker) => (worker.role ?? 'issues') === 'issues').map((worker) => worker.name))
    const collabIds = new Set<string>(['issue-lifecycle', ...desired.map((entry) => entry.pipeline)])
    for (const instance of await listInstances(root)) if (instance.state !== 'done' && collaborators.has(instance.worker)) collabIds.add(instance.pipeline)
    for (const id of collabIds) {
      await syncInstances(root, id, desired.filter((entry) => entry.pipeline === id))
    }
    const open = (await listInstances(root)).filter((instance) => instance.state !== 'done')
    for (const pipeline of new Set(open.filter((instance) => !collaborators.has(instance.worker)).map((instance) => instance.pipeline))) {
      await syncInstances(
        root,
        pipeline,
        open
          .filter((instance) => instance.pipeline === pipeline && (triggers.issues[instance.key] || instance.sessionName === undefined))
          .map((instance) => {
            const alive = [...this.liveGeneric.values()].some((meta) => meta.name === instance.sessionName)
            const status = this.views.get(instance.key)?.status
            // A queued instance has no session yet: keep it as it is until a slot frees or the issue moves on.
            if (instance.sessionName === undefined) {
              return {
                worker: instance.worker,
                pipeline,
                key: instance.key,
                state: 'waiting' as const,
                ...(instance.slack ? { slack: instance.slack } : {}),
                ...(instance.node ? { node: instance.node } : {}),
                ...(instance.waitingFor ? { waitingFor: instance.waitingFor } : {}),
              }
            }
            return {
              worker: instance.worker,
              pipeline,
              key: instance.key,
              state: alive ? ('running' as const) : ('waiting' as const),
              ...(instance.node ? { node: instance.node } : {}),
              ...(instance.sessionName ? { sessionName: instance.sessionName } : {}),
              ...(instance.runId ? { runId: instance.runId } : {}),
              ...(instance.slack ? { slack: instance.slack } : {}),
              ...(alive ? {} : { waitingFor: `the issue is still ${status ? status.status + (status.waitingLabel ? ': ' + status.waitingLabel : '') : 'waiting'}` }),
            }
          }),
      )
    }
  }

  /**
   * A label trigger and a Slack message about the same issue must not both start a session: they take turns, so
   * the second sees the instance the first opened.
   */
  private launchLock: Promise<unknown> = Promise.resolve()
  /** What the lock's holder is doing now, for the overdue record. */
  private step = ''
  private exclusive<T>(work: () => Promise<T>, what = 'a task'): Promise<T> {
    const run = this.launchLock.then(work, work)
    // One task that never ends must not stop everything behind it (Slack answers, reviews): after the limit the next
    // ones go on, and the app says so in its own channel.
    const limit = this.deps.lockLimitMs ?? 10 * 60_000
    let timer: NodeJS.Timeout | undefined
    const overdue = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        const at = this.step ? ` (at: ${this.step})` : ''
        void appendAudit(this.deps.journal.root, { actor: 'owner', type: 'owner.lock-overdue', message: `${what} ran past ${Math.round(limit / 60_000)} min${at}; the next tasks go on without waiting for it` }).catch(() => undefined)
        resolve()
      }, limit)
      timer.unref?.()
    })
    this.launchLock = Promise.race([run.then(() => undefined, () => undefined), overdue]).finally(() => clearTimeout(timer))
    return run
  }

  private checkPmTriggers(): Promise<void> {
    return this.exclusive(() => this.runPmTriggerCheck(), 'the review and waiting check')
  }

  private remindWaitingMs(): number {
    return this.deps.remindWaitingMs ?? 12 * 60 * 60 * 1000
  }

  private async runPmTriggerCheck(): Promise<void> {
    if (this.pmChecking || this.halted) return
    this.pmChecking = true
    try {
      this.ensureSlack()
      this.step = 'pending Slack requests'
      await this.processPendingSlack()
      this.step = 'closing finished manager sessions'
      await this.completeResolvedPmSessions()
      this.step = 'reading workers'
      const factory = await readFactory(this.deps.journal.root)
      const states = await workerStates(this.deps.journal.root)
      this.personHeld = new Set(states.filter((worker) => worker.driver === 'person').flatMap((worker) => [...worker.active, ...(worker.requested ?? [])].map((ref) => keyOf(ref))))
      const holderOf = (key: string) =>
        states.find(
          (worker) =>
            worker.role !== 'manager' &&
            worker.role !== 'advisor' &&
            [...worker.active, ...(worker.requested ?? [])].some((ref) => keyOf(ref) === key),
        )
      // The Contributor whose stage ran the item last: its team reviews it.
      const lastWorkerOf = async (ref: IssueRef) => {
        const runs = (await this.deps.journal.listRuns(ref).catch(() => ({ runs: [] as RunMeta[] }))).runs
        const last = runs.filter((run) => run.kind === 'headless' && run.worker).sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))[0]
        return last ? states.find((worker) => worker.name === last.worker && (worker.role ?? 'issues') === 'issues') : undefined
      }
      const reviewTeamMember = (projectId: string) => {
        const contributors = states.filter((worker) => (worker.role ?? 'issues') === 'issues' && effectiveState(worker).status === 'running' && (worker.projectId ?? worker.project).toLowerCase() === projectId.toLowerCase())
        const teams = [...new Set(contributors.map((worker) => worker.teamId ?? defaultTeamId(worker.role)))]
        return teams.length === 1 ? contributors[0] : undefined
      }
      const triggers = await readPmTriggers(this.deps.journal.root)
      // Who each waiting item waits on (the waiting list): a founder's item is never re-sent to the team.
      const waitRoles = (await readWaitingList(this.deps.journal.root).catch(() => ({}) as { roles?: Record<string, string> })).roles ?? {}
      let changed = false
      for (const view of this.views.values()) {
        const status = view.status
        const key = keyOf(view.ref)
        // An untracked or auto-off issue is not delegated to a PM.
        if (!view.tracked || view.paused) {
          await closeQueuedInstances(this.deps.journal.root, key).catch(() => undefined)
          if (triggers.issues[key]) {
            delete triggers.issues[key]
            changed = true
          }
          continue
        }
        // A stage that asked again from the same waiting state (it went on after an answer without leaving it) is a new question.
        const lastWaitAt =
          status.status === 'blocked'
            ? (await this.deps.journal.listRuns(view.ref).catch(() => ({ runs: [] as RunMeta[] }))).runs
                .filter((run) => run.kind === 'headless' && run.outcome === 'needs-human' && run.endedAt)
                .map((run) => run.endedAt as string)
                .sort()
                .pop()
            : undefined
        this.step = `${key}: deciding`
        const onFounder = (waitRoles[key] ?? '').startsWith('you')
        const decision = pmTriggerDecision(triggers.issues[key], status, lastWaitAt, onFounder || !this.remindWaitingMs() ? undefined : { afterMs: this.remindWaitingMs(), now: this.clock().getTime() })
        if (decision === 'clear') {
          // The issue left the human-action state; a later transition to the same
          // state is a new intervention and must be allowed to trigger again.
          await closeQueuedInstances(this.deps.journal.root, key).catch(() => undefined)
          if (triggers.issues[key]) {
            delete triggers.issues[key]
            changed = true
          }
          continue
        }
        if (decision === 'skip') continue
        const waiting = status.waitingLabel ?? ''
        const repo = this.repoFor(view.ref)
        const project =
          findProject(factory, view.ref.owner) ??
          factory.projects.find((candidate) =>
            candidate.repos.some((entry) => entry === `${view.ref.owner}/${view.ref.repo}` || entry === view.ref.repo),
          )
        if (!repo || !project) continue
        // A Contributor lets go of an item when it reaches review, so the review often has no holder any more: the item
        // then belongs to the project's one team with Contributors (with several such teams, nobody is guessed).
        // Only a review is taken without a holder: a waiting item nobody holds is the team signal "waiting changed".
        const holder = holderOf(key) ?? (status.status === 'human-review' ? ((await lastWorkerOf(view.ref)) ?? reviewTeamMember(project.id)) : undefined)
        if (!holder) continue
        const teamId = holder.teamId ?? defaultTeamId(holder.role)
        const sameTeam = (worker: (typeof states)[number]): boolean =>
          (worker.projectId ?? worker.project).toLowerCase() === (holder.projectId ?? holder.project).toLowerCase() &&
          (worker.teamId ?? defaultTeamId(worker.role)) === teamId
        const manager = states.find((worker) => worker.role === 'manager' && sameTeam(worker))
        if (!manager) continue
        this.step = `${key}: reading the manager's pipelines`
        const managerConfig = await loadWorkerConfig(manager.name).catch(() => undefined)
        if (!managerConfig) continue
        const managerSettings = project.teams.find((team) => team.id === teamId)?.settings?.manager
        // The Team Manager's pipelines decide whether, and how, it handles this state (docs/PIPELINES.md).
        let match: ReturnType<typeof pipelineFor>
        try {
          const own = await effectiveWorkerPipelines(manager.name, managerConfig, undefined, managerSettings?.prompts)
          match = pipelineFor(own.pipelines, { status, pmWaiting: repo.pipeline.labels.pmWaiting })
        } catch (err) {
          this.emit({ type: 'warning', ref: view.ref, message: `pipelines of ${manager.name} are invalid: ${(err as Error).message}` })
          continue
        }
        if (!match) {
          // No pipeline takes this state (for example `waiting:human`, which only a person answers): notification only.
          await closeQueuedInstances(this.deps.journal.root, key).catch(() => undefined)
          if (triggers.issues[key]) {
            delete triggers.issues[key]
            changed = true
          }
          continue
        }
        if (!aiWorking(manager)) continue
        const triggerName = pmTriggerName(view.ref, status, manager.role ?? 'manager')
        if ([...this.liveGeneric.values()].some((meta) => meta.name === triggerName)) continue
        // A request that came in through Slack already has this pipeline's instance for the issue: one instance per
        // issue, so the label joins it instead of starting a second session.
        this.step = `${key}: looking for its open session`
        const open = (await listInstancesFor(this.deps.journal.root, key)).find(
          (instance) => instance.pipeline === match.pipeline.id && instance.key === key && instance.state !== 'done' && instance.runId,
        )
        if (open) {
          const previousAt = triggers.issues[key]?.at
          this.step = `${key}: telling the open session`
          if (lastWaitAt && previousAt && Date.parse(lastWaitAt) > Date.parse(previousAt) && !this.tooManyWakes(`${key} manager`)) {
            await this.deliverToInstance(open, `${key} asks again at ${status.stage ?? 'its stage'}: read its latest comment and answer it there and in its thread.`).catch(() => undefined)
          } else if (!onFounder && this.remindWaitingMs() && previousAt && this.clock().getTime() - Date.parse(previousAt) >= this.remindWaitingMs()) {
            // Still waiting on the team since the last look: the answer may be on another issue or in a thread.
            await this.deliverToInstance(open, `${key} still waits at ${status.stage ?? 'its stage'} since ${previousAt.slice(0, 16).replace('T', ' ')} UTC. Check whether it can move now (an answer may be on another issue or in a thread): if it can, move it on; if it waits on someone, make sure they were asked, with a \`Waiting on:\` line.`).catch(() => undefined)
          }
          triggers.issues[key] = { status: status.status, waiting, stage: status.stage ?? '', at: this.clock().toISOString() }
          changed = true
          continue
        }
        // A pull request that changes what only the founders decide waits for their answer before any review.
        this.step = `${key}: founders' gate`
        const gate = match.pipeline.id === 'human-review' ? await this.founderGate(view.ref, key, manager.name) : { held: false }
        if (gate.held) continue
        this.step = `${key}: starting the ${match.pipeline.id} session`
        if (status.status === 'blocked' && this.tooManyWakes(`${key} manager`)) continue
        const triggerAt = this.clock().toISOString()
        try {
          const launched = await this.launchManagerStep({
            manager: manager.name,
            managerConfig,
            managerSettings,
            project,
            teamId,
            match,
            key,
            ...(gate.note ? { extraPrompt: gate.note } : {}),
            sessionName: triggerName,
            cwd: projectRootPath(project, this.deps.repos, repo.path),
            context: {
              issue: key,
              title: view.title ?? '',
              status: status.status,
              stage: status.stage ?? '',
              reason: status.status === 'continuing' ? '' : forWorker(status.reason),
              waiting: status.waitingLabel ?? '',
              url: view.url ?? '',
            },
            pmTrigger: {
              issue: key,
              status: status.status,
              ...(waiting ? { waiting } : {}),
              ...(status.stage ? { stage: status.stage } : {}),
              at: triggerAt,
            },
          })
          if (launched !== 'started') continue
          triggers.issues[key] = {
            status: status.status,
            waiting,
            stage: status.stage ?? '',
            at: triggerAt,
          }
          changed = true
          await appendAudit(this.deps.journal.root, {
            actor: 'owner',
            worker: manager.name,
            type: 'pm.auto-started',
            issue: key,
            message: `${status.status}${waiting ? `: ${waiting}` : ''}${status.stage ? ` at ${status.stage}` : ''}`,
          })
        } catch (err) {
          this.emit({ type: 'warning', ref: view.ref, message: `PM auto-start failed: ${(err as Error).message}` })
        }
      }
      // Drop records for issues that are no longer tracked/open in this owner.
      const liveKeys = new Set([...this.views.keys()])
      for (const key of Object.keys(triggers.issues)) {
        if (!liveKeys.has(key)) {
          delete triggers.issues[key]
          changed = true
        }
      }
      await this.syncPipelineInstances(states, triggers).catch((err) =>
        this.emit({ type: 'warning', message: `pipeline instances not updated: ${(err as Error).message}` }),
      )
      await this.checkWaitingReviews().catch((err) => this.emit({ type: 'warning', message: `waiting reviews check failed: ${(err as Error).message}` }))
      await this.checkNextWork(factory, states).catch((err) => this.emit({ type: 'warning', message: `next-work check failed: ${(err as Error).message}` }))
      await this.checkTeamSignals(factory, states).catch((err) => this.emit({ type: 'warning', message: `team signals check failed: ${(err as Error).message}` }))
      await this.checkQuality(factory, states).catch((err) => this.emit({ type: 'warning', message: `quality check failed: ${(err as Error).message}` }))
      await this.checkStall(factory, states).catch((err) => this.emit({ type: 'warning', message: `stall check failed: ${(err as Error).message}` }))
      await this.checkLimits().catch((err) => this.emit({ type: 'warning', message: `limits check failed: ${(err as Error).message}` }))
      if (changed) await writePmTriggers(this.deps.journal.root, triggers)
    } catch (err) {
      this.emit({ type: 'error', message: `PM auto-start check failed: ${(err as Error).message}` })
    } finally {
      this.pmChecking = false
    }
  }

  private async launchGeneric(request: {
    name: string
    cwd: string
    profile: string
    model?: string
    effort?: string
    permissionMode?: string
    project?: string
    team?: string
    launch?: { mcp?: string[]; disablePlugins?: string[]; worker?: string; meeting?: { id: string; participant: string }; isolated?: boolean; web?: boolean; notion?: boolean; look?: string; trial?: boolean }
    prompt?: string
    pmTrigger?: PmTriggerInfo
  }): Promise<{ meta: RunMeta; message: string }> {
    if (!this.deps.config.profiles[request.profile]) throw new Error(`unknown profile ${request.profile}`)
    if (!request.name.trim() || !request.cwd.trim()) throw new Error('generic sessions need a name and working directory')
    // A remembered outage is routed around as for stages. A try-out runs where the person asked.
    if (!request.launch?.trial) request = { ...request, ...this.genericTarget(request) }
    const profile = this.deps.config.profiles[request.profile]!
    const { meta, command } = await this.deps.runner.startDetachedGeneric({
      cwd: request.cwd,
      name: request.name,
      profileName: request.profile,
      profile,
      ...(request.model ? { model: request.model } : {}),
      ...(request.effort ? { effort: request.effort } : {}),
      ...(request.permissionMode ? { permissionMode: request.permissionMode } : {}),
      ...(request.project ? { project: request.project } : {}),
      ...(request.team ? { team: request.team } : {}),
      ...(request.launch ? { launch: request.launch } : {}),
      ...(request.prompt ? { prompt: request.prompt } : {}),
      ...(request.pmTrigger ? { pmTrigger: request.pmTrigger } : {}),
    })
    this.liveGeneric.set(meta.runId, meta)
    return {
      meta,
      message: command.argv.includes('--remote-control')
        ? `opened "${meta.name}" in detached tmux with Remote Control`
        : `opened "${meta.name}" in detached tmux (no Remote Control)`,
    }
  }

  /** Where a generic session starts: its own settings, or the first link of their fallback chain with room. */
  private genericTarget(settings: { name: string; profile: string; model?: string; effort?: string }): { profile: string; model?: string; effort?: string } {
    if (!this.outageActive(settings)) return settings
    const choice = this.firstWithRoom({ profile: settings.profile, model: settings.model, effort: settings.effort })
    if (!choice.to) throw new Error(`${settings.name}: every model it may use is out (${(choice.out ?? []).join(', ')}) until ${new Date(choice.until ?? 0).toISOString().slice(0, 16).replace('T', ' ')} UTC`)
    const { profile, model, effort } = choice.to
    return { profile, ...(model ? { model } : {}), ...(effort ? { effort } : {}) }
  }

  async startDetachedGeneric(request: Parameters<Orchestrator['launchGeneric']>[0]): Promise<string> {
    return (await this.launchGeneric(request)).message
  }


  /** Resumes an ended generic session (PM/advisor) in a new detached tmux. */
  private async resumeGenericRun(runId: string, message?: string): Promise<{ meta: RunMeta; message: string }> {
    const run = await this.deps.journal.readGenericRun(runId)
    if (run.endedAt === undefined) throw new Error('this session is still live')
    const profileName = run.profile ?? this.deps.config.defaultProfile ?? Object.keys(this.deps.config.profiles)[0]
    const profile = profileName ? this.deps.config.profiles[profileName] : undefined
    if (!profileName || !profile) throw new Error('the session profile is no longer configured')
    const name = run.name.replace(/ \(resumed\)$/, '')
    // Its provider is out: the job starts fresh on a link with room, with its first prompt and the message, as a stage
    // does (`resumeTarget`). A profile with accounts is left to the account failover.
    const settings = { profile: profileName, model: run.model, effort: run.effort }
    if (this.outageActive(settings) && Object.keys(profile.accounts ?? {}).length === 0) {
      const to = this.genericTarget({ name, ...settings })
      const started = await this.launchGeneric({
        name,
        cwd: run.cwd,
        ...to,
        ...(run.permissionMode ? { permissionMode: run.permissionMode } : {}),
        ...(run.project ? { project: run.project } : {}),
        ...(run.team ? { team: run.team } : {}),
        ...(run.pmTrigger ? { pmTrigger: run.pmTrigger } : {}),
        ...(run.launch ? { launch: run.launch } : {}),
        prompt: [run.prompt, GENERIC_RESUME_FALLBACK_NOTE, message ? `${GENERIC_RESUME_FALLBACK_MESSAGE}\n\n${message}` : undefined].filter(Boolean).join('\n\n'),
      })
      await appendAudit(this.deps.journal.root, {
        actor: 'owner',
        type: 'session.fallback',
        ...(run.launch?.worker ? { worker: run.launch.worker } : {}),
        message: `${name}: ${[run.profile, run.model].filter(Boolean).join(' · ')} is out; started again on ${[to.profile, to.model].filter(Boolean).join(' · ')}`,
      })
      return started
    }
    const { meta, command } = await this.deps.runner.startDetachedGeneric({
      cwd: run.cwd,
      name,
      profileName,
      profile,
      ...(run.model ? { model: run.model } : {}),
      ...(run.effort ? { effort: run.effort } : {}),
      ...(run.permissionMode ? { permissionMode: run.permissionMode } : {}),
      ...(run.project ? { project: run.project } : {}),
      ...(run.team ? { team: run.team } : {}),
      ...(run.pmTrigger ? { pmTrigger: run.pmTrigger } : {}),
      ...(run.launch ? { launch: run.launch } : {}),
      resume: { runId: run.runId, sessionId: run.sessionId, ...(message ? { message } : {}) },
    })
    this.liveGeneric.set(meta.runId, meta)
    return {
      meta,
      message: command.argv.includes('--remote-control')
        ? `resumed "${run.name}" in detached tmux with Remote Control`
        : `resumed "${run.name}" in detached tmux`,
    }
  }

  async resumeGeneric(runId: string): Promise<string> {
    return (await this.resumeGenericRun(runId)).message
  }

  /**
   * Reconnect a PM/generic session's MCP servers by restarting its Claude process with
   * `--resume`, so the conversation is kept and every MCP server connects afresh.
   * A live session is only restarted when its transcript has been quiet, unless the
   * person explicitly forces it.
   */
  async reconnectGeneric(runId: string, options: { force?: boolean } = {}): Promise<string> {
    const run = await this.deps.journal.readGenericRun(runId)
    const now = this.clock()
    const live = run.endedAt === undefined
    if (live) {
      if (!options.force) {
        const last = (await sessionLastActivity(run)) ?? Date.parse(run.startedAt)
        if (Number.isFinite(last) && now.getTime() - last < MCP_RECONNECT_IDLE_MS) {
          const idleFor = Math.max(0, Math.round((now.getTime() - last) / 1000))
          throw new Error(
            `session ${run.name} was active ${idleFor} s ago; wait until it is idle or stop it first`,
          )
        }
      }
      try {
        await this.deps.runner.stopDetachedSession(run.sessionId)
      } catch {
        // The tmux server may already be gone; resuming is still the right step.
      }
      this.liveGeneric.delete(runId)
      await this.deps.journal.updateGenericRun(runId, {
        endedAt: now.toISOString(),
        outcome: 'stopped',
      })
    }
    const profileName = run.profile ?? this.deps.config.defaultProfile ?? Object.keys(this.deps.config.profiles)[0]
    const profile = profileName ? this.deps.config.profiles[profileName] : undefined
    if (!profileName || !profile) throw new Error('the session profile is no longer configured')
    const { meta } = await this.deps.runner.startDetachedGeneric({
      cwd: run.cwd,
      name: run.name.replace(/ \(resumed\)$/, ''),
      profileName,
      profile,
      ...(run.model ? { model: run.model } : {}),
      ...(run.effort ? { effort: run.effort } : {}),
      ...(run.permissionMode ? { permissionMode: run.permissionMode } : {}),
      ...(run.project ? { project: run.project } : {}),
      ...(run.pmTrigger ? { pmTrigger: run.pmTrigger } : {}),
      resume: { runId, sessionId: run.sessionId },
    })
    this.liveGeneric.set(meta.runId, meta)
    await appendAudit(this.deps.journal.root, {
      actor: 'user',
      type: 'mcp.session-reconnected',
      message: `${run.name} · session ${run.sessionId}${live ? ' (restarted)' : ' (resumed)'}`,
    })
    return live
      ? `reconnected "${run.name}" and resumed its conversation`
      : `resumed "${run.name}" in a fresh Claude process`
  }

  /** Tracks an issue whose worker may run interactive-labelled stages headlessly and make routine decisions. */
  async trackAutonomous(ref: IssueRef): Promise<void> {
    this.autonomous.add(keyOf(ref))
    await this.track(ref)
  }

  async untrack(ref: IssueRef): Promise<void> {
    this.autonomous.delete(keyOf(ref))
    const entry = await this.deps.journal.readIssue(ref.owner, ref.repo, ref.number)
    if (!entry) return
    await this.deps.journal.writeIssue(ref.owner, ref.repo, ref.number, { ...entry, tracked: false })
    const view = this.views.get(keyOf(ref))
    if (view) this.setView({ ...view, tracked: false })
  }

  /** Resume an interrupted run only when the current board state still points at that stage. */
  async resumeOrContinue(ref: IssueRef, options: { automatic?: boolean } = {}): Promise<void> {
    // The board is authoritative. Poll first so a handoff done by a person (a new stage
    // label, the done label, or no label at all) is seen before deciding to resume.
    await this.pollIssue(ref)
    const status = this.views.get(keyOf(ref))?.status
    const repo = this.repoFor(ref)
    const entry = await this.deps.journal.readIssue(ref.owner, ref.repo, ref.number)
    const stageLabelPresent = Boolean(
      repo && entry && repo.pipeline.stages.some((stage) => (entry.labels ?? []).includes(stage.label)),
    )
    const { runs } = await this.deps.journal.listRuns(ref)
    const run = this.interruptedRun(runs)
    // An interrupted run that took its own stage label off and never handed off: put it back.
    if (run && repo && !stageLabelPresent && status?.status === 'interrupted' && run.stage) {
      const stage = stageByName(repo.pipeline, run.stage)
      const snapshot = stage ? await this.deps.github.snapshot({ owner: ref.owner, name: ref.repo }, ref.number).catch(() => undefined) : undefined
      if (
        stage &&
        snapshot &&
        classifyOutcome(snapshot, stage, repo.pipeline, new Date(run.startedAt)) === 'no-handoff' &&
        (await this.stageLabelLostWithRun(ref, run, stage)) &&
        (await this.putStageLabel(ref, repo, stage, {
          since: run.startedAt,
          type: 'run.label-restored',
          message: `${stage.label} was taken off by the interrupted run; put back so the stage can resume`,
        }))
      ) {
        await this.resumeRun(ref, options)
        return
      }
    }
    if (
      run &&
      stageLabelPresent &&
      status?.status === 'interrupted' &&
      (!status.stage || !run.stage || status.stage.toLowerCase() === run.stage.toLowerCase())
    ) {
      await this.resumeRun(ref, options)
      return
    }
    if (options.automatic) {
      await this.withIssueLock(ref, () => this.clearPause(ref, true))
      await this.pollIssue(ref)
      return
    }
    await this.continue(ref)
  }

  /** Pause an issue after its current run: no next stage starts until continue. */
  async pauseIssue(ref: IssueRef): Promise<void> {
    await this.withIssueLock(ref, () => this.setPaused(ref, true))
    await appendAudit(this.deps.journal.root, {
      actor: 'user',
      type: 'issue.paused',
      issue: keyOf(ref),
    })
    await this.pollIssue(ref)
  }

  /** Clear a pause while holding the issue lock, and return the previous entry. */
  private async clearPause(ref: IssueRef, usageLimitOnly = false): Promise<IssueEntry | undefined> {
    const entry = await this.deps.journal.readIssue(ref.owner, ref.repo, ref.number)
    if (entry?.paused && (!usageLimitOnly || entry.pausedFor === 'usage-limit')) {
      await this.deps.journal.writeIssue(ref.owner, ref.repo, ref.number, { ...entry, paused: false })
    }
    return entry
  }

  /** Continue (§9.2): clear a user/usage pause and poll again. */
  async continue(ref: IssueRef): Promise<void> {
    const entry = await this.withIssueLock(ref, () => this.clearPause(ref))
    await appendAudit(this.deps.journal.root, {
      actor: 'user',
      type: 'issue.continued',
      issue: keyOf(ref),
    })
    await this.pollIssue(ref)

    // The periodic loop only polls tracked issues. An explicit Continue after a
    // label change is the person saying "work on this again", so re-track an
    // explicitly untracked issue when its label points at a runnable stage.
    if (entry && !entry.tracked) {
      const status = this.views.get(keyOf(ref))?.status
      if (
        status &&
        (status.status === 'ready' || status.status === 'deferred' || status.status === 'awaiting-you')
      ) {
        await this.track(ref)
        await this.pollIssue(ref)
      }
    }
  }

  /** Stop run (§9.2): SIGTERM, mark `stoppedByUser`, let the liveness check finish it. */
  async stopRun(ref: IssueRef): Promise<void> {
    const live = [...this.liveRuns.values()].find((candidate) => keyOf(candidate.ref) === keyOf(ref))
    if (!live) return
    const stopped = await this.deps.runner.stop(live.meta, live.ref)
    this.liveRuns.set(liveKey(ref, live.meta.runId), { meta: stopped, ref })
    await this.checkLiveness()
  }

  private interruptedRun(runs: RunMeta[]): RunMeta | undefined {
    const newest = runs
      .filter((run) => run.kind !== 'generic')
      .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))[0]
    const resumable =
      newest?.kind === 'headless'
        ? newest.outcome === 'stopped' || newest.outcome === 'interrupted' || newest.outcome === 'failed'
        : newest?.kind === 'interactive'
          ? newest.endedAt !== undefined && newest.outcome === undefined && newest.stoppedByUser !== true
          : false
    return newest && resumable ? newest : undefined
  }

  /** Resume run: continue the stopped or interrupted session, with the provider it had. */
  async resumeRun(ref: IssueRef, options: { automatic?: boolean } = {}): Promise<void> {
    await this.assertDependenciesAllow(ref)
    await this.withIssueLock(ref, async () => {
      if (!options.automatic) await this.clearPause(ref)
      const repo = this.repoFor(ref)
      const { runs } = await this.deps.journal.listRuns(ref)
      const run = this.interruptedRun(runs)
      const stage = repo && run?.stage ? stageByName(repo.pipeline, run.stage) : undefined
      if (!repo || !run || !stage) throw new Error('there is no stopped or interrupted run to resume')
      if (this.liveRunIds(ref).length > 0) throw new Error('a session is already running for this issue')
      await this.assertWipAllows(ref, repo, stage)
      if (run.kind === 'interactive') {
        // Its provider is out: a fresh session on the model the stage's settings choose now, told to read the state.
        const how = await this.resumeTarget(ref, stage.name, { profileName: run.profile, model: run.model, effort: run.effort, resume: { runId: run.runId, sessionId: run.sessionId }, asked: !options.automatic })
        const { meta } = await this.deps.runner.startDetachedInteractive({
          ref,
          repoPath: repo.path,
          pipeline: repo.pipeline,
          stage: how.note ? { ...stage, brief: [stage.brief, how.note].filter(Boolean).join('\n\n') } : stage,
          profileName: how.profileName,
          profile: how.profileName ? this.deps.config.profiles[how.profileName] : undefined,
          model: how.model,
          effort: how.effort,
          ...(how.resume ? { resume: how.resume } : {}),
        })
        this.liveRuns.set(liveKey(ref, meta.runId), { meta, ref })
        this.emit({ type: 'run-started', ref, runId: meta.runId })
      } else {
        await this.launch(ref, repo, stage, {
          profileName: run.profile,
          model: run.model,
          effort: run.effort,
          resume: { runId: run.runId, sessionId: run.sessionId },
          asked: !options.automatic,
        })
      }
      if (options.automatic) await this.clearPause(ref, true)
    })
    await this.pollIssue(ref)
  }

  /** These settings' outage still holds: before its reset, or while a probe of it runs. */
  private outageActive(settings: { profile?: string; model?: string }): boolean {
    const outage = this.outageOf(settings)
    return outage !== undefined && (outage.retryAt > this.clock().getTime() || Boolean(outage.probe))
  }

  /**
   * A resume whose provider is out, before its reset: where the stage goes instead (`retryChoice`), or, every link out,
   * until when it waits. Undefined: the resume runs where it was asked to.
   */
  private async resumeOutage(ref: IssueRef, stageName: string, how: LaunchHow): Promise<{ to?: RunTarget; until?: number; out?: string[] } | undefined> {
    const settings = { profile: how.profileName ?? this.deps.config.defaultProfile, model: how.model, effort: how.effort }
    if (!how.resume || !this.outageActive(settings)) return undefined
    // A profile with accounts moves the session to one with room (`failoverAccount`).
    if (Object.keys(this.deps.config.profiles[settings.profile ?? '']?.accounts ?? {}).length > 0) return undefined
    return this.retryChoice(ref, stageName, settings)
  }

  /**
   * The resume itself, or a fresh start on the model the stage's settings choose now, told to read the state first and
   * given the message the resume would have carried. Every link out: the notice, then an error (nothing is started),
   * unless a person asked for the resume.
   */
  private async resumeTarget(ref: IssueRef, stageName: string, how: LaunchHow): Promise<LaunchHow> {
    const choice = await this.resumeOutage(ref, stageName, how)
    if (!choice || (!choice.to && how.asked)) return how
    if (!choice.to) {
      await this.allOutNotice(ref, { stage: stageName }, stageName, choice)
      throw new Error(`every model ${stageName} may use is out until ${new Date(choice.until ?? 0).toISOString().slice(0, 16).replace('T', ' ')} UTC`)
    }
    const { resume: _resume, message, ...rest } = how
    const note = [how.note, RESUME_FALLBACK_NOTE, message ? `${RESUME_FALLBACK_MESSAGE}\n\n${message}` : undefined].filter(Boolean).join('\n\n')
    return { ...rest, profileName: choice.to.profile, model: choice.to.model, effort: choice.to.effort, note }
  }

  /**
   * Where a stage refused on a limit or a rejected login goes next, chosen again from its configured settings
   * the configured model when it has room or its outage is over (that start is the probe),
   * else the first link of its fallback chain that is not out. Every link out: `until`, the earliest reset.
   */
  private async retryChoice(ref: IssueRef, stageName: string, run: Pick<RunMeta, 'profile' | 'model' | 'effort'>): Promise<{ to?: RunTarget; until?: number; out?: string[] }> {
    const entry = await this.deps.journal.readIssue(ref.owner, ref.repo, ref.number)
    const configured = await this.settingsFor(ref, stageName, entry?.overrides[stageName])
    // No model configured means the profile's own; a run on that profile used it.
    const first: RunTarget = configured.profile
      ? { profile: configured.profile, model: configured.model ?? (configured.profile === run.profile ? run.model : undefined), effort: configured.effort }
      : { profile: run.profile ?? '', model: run.model, effort: run.effort }
    return this.firstWithRoom(first)
  }

  /**
   * These settings when they have room or their outage is over, else the first link of their fallback chain that is
   * not out. Every link out: `until`, the earliest reset, and the links that are out.
   */
  private firstWithRoom(first: RunTarget): { to?: RunTarget; until?: number; out?: string[] } {
    const chain: RunTarget[] = [first]
    const seen = new Set([quotaKey(first)])
    for (let current: RunTarget = first; ;) {
      const next = this.deps.config.fallbacks?.find(({ from, to }) =>
        from.profile === current.profile && (!from.model || from.model === current.model) && !seen.has(quotaKey(to)),
      )?.to
      if (!next || !this.deps.config.profiles[next.profile]) break
      current = { ...next, effort: next.effort ?? current.effort }
      seen.add(quotaKey(current))
      chain.push(current)
    }
    const now = this.clock().getTime()
    let until = Infinity
    for (const link of chain) {
      const outage = this.outageOf(link)
      if (!outage || (!outage.probe && outage.retryAt <= now)) return { to: link }
      // A probe of it is running: look again shortly.
      until = Math.min(until, outage.probe ? now + TRANSIENT_RETRY_DELAYS_MS[0] : outage.retryAt)
    }
    const out = chain.map((link) => [link.profile, link.model].filter(Boolean).join(' · '))
    return { until: Number.isFinite(until) ? until : now + LIMIT_WAIT_MS, out }
  }

  /** The app is told once per item while every model it may use is out. */
  private async allOutNotice(ref: IssueRef, run: Pick<RunMeta, 'stage'>, stageName: string, choice: { until?: number; out?: string[] }): Promise<void> {
    const key = keyOf(ref)
    if (choice.until === undefined || (this.allOutNoticed.get(key) ?? 0) > this.clock().getTime()) return
    this.allOutNoticed.set(key, choice.until)
    const when = new Date(choice.until).toISOString().slice(0, 16).replace('T', ' ')
    await this.quotaNotice('provider.all-out', ref, run, `${stageName}: every model is out`,
      `${(choice.out ?? []).join(', ')} are all out. ${stageName} waits until ${when} UTC; nothing is started before.`)
  }

  /** Follow the configured fallbacks, stopping if the chain leads back to an exhausted model already visited. */
  private outageFallback(run: Pick<RunMeta, 'profile' | 'model' | 'effort'>, allowProbe = false): ModelFallback['to'] | undefined {
    const seen = new Set([quotaKey(run)])
    let current = run
    while (true) {
      const fallback = this.deps.config.fallbacks?.find(({ from, to }) =>
        from.profile === current.profile && (!from.model || from.model === current.model) && !seen.has(quotaKey(to)),
      )?.to
      if (!fallback || !this.deps.config.profiles[fallback.profile]) return undefined
      const key = quotaKey(fallback)
      const target = { ...fallback, effort: fallback.effort ?? current.effort }
      const outage = this.outageOf(fallback)
      if (!outage || (allowProbe && !outage.probe && outage.retryAt <= this.clock().getTime())) return target
      seen.add(key)
      current = target
    }
  }

  /** The outage that stops these settings: their model's, or their whole provider's when it rejected its login. */
  private outageKey(settings: { profile?: string; model?: string }): string | undefined {
    const own = quotaKey(settings)
    if (this.providerQuota.has(own)) return own
    const provider = quotaKey({ profile: settings.profile })
    return this.providerQuota.get(provider)?.kind === 'auth' ? provider : undefined
  }

  private outageOf(settings: { profile?: string; model?: string }): QuotaOutage | undefined {
    const key = this.outageKey(settings)
    return key === undefined ? undefined : this.providerQuota.get(key)
  }

  /**
   * Remembers a provider as out until a probe succeeds. A limit is one model's, until its reported reset. A rejected
   * login (subscription ended) is the whole provider's, probed every AUTH_RETRY_MS. The app is told once per outage.
   */
  private async rememberQuota(ref: IssueRef | undefined, run: RunMeta, kind: 'limit' | 'auth' = 'limit'): Promise<void> {
    if (!run.profile) return
    const key = kind === 'auth' ? quotaKey({ profile: run.profile }) : quotaKey(run)
    const previous = this.providerQuota.get(key)
    const now = this.clock().getTime()
    if (previous && (!ref || previous.probe !== liveKey(ref, run.runId)) && previous.retryAt > now) return
    const outage: QuotaOutage = { retryAt: Infinity, ...(kind === 'auth' ? { kind } : {}) }
    this.providerQuota.set(key, outage)
    if (kind === 'auth') {
      outage.retryAt = now + AUTH_RETRY_MS
    } else {
      const at = Date.parse(run.endedAt ?? run.startedAt)
      const reset = parseResetTime(run.result?.text ?? '', Number.isFinite(at) ? at : now)
      outage.retryAt = reset !== undefined && reset > now
        ? reset + 30_000
        : now + await limitWaitMs(this.deps.config.profiles[run.profile], now, { throughReset: true })
    }
    this.saveProviderQuota()
    if (previous) return
    const fallback = this.outageFallback(run)
    const name = kind === 'auth' ? run.profile : `${run.profile} · ${run.model ?? 'default model'}`
    const title = kind === 'auth' ? `${name} rejected the login` : `${name} is out of quota`
    const what = kind === 'auth'
      ? `${name} rejected the login (subscription ended or signed out); no other account of it works.`
      : `${name} is out of quota.`
    const message = fallback ? `${what} Stages continue on ${fallback.profile} · ${fallback.model} until it works again.` : what
    await this.quotaNotice(fallback ? 'provider.fallback' : 'provider.out-of-quota', ref, run, title, message)
  }

  private saveProviderQuota(): void {
    try {
      this.providerQuota.save()
    } catch (err) {
      this.emit({ type: 'warning', message: `could not save provider quota: ${(err as Error).message}` })
    }
  }

  private async quotaNotice(type: string, ref: IssueRef | undefined, run: Pick<RunMeta, 'stage'>, title: string, message: string): Promise<void> {
    const issue = ref ? { issue: keyOf(ref) } : {}
    try {
      await appendAudit(this.deps.journal.root, { actor: 'owner', type, ...issue, ...(run.stage ? { stage: run.stage } : {}), message })
      await appendNotification(this.deps.journal.root, { kind: 'escalation', ...issue, title, message })
    } catch (err) {
      this.emit({ type: 'warning', ...(ref ? { ref } : {}), message: `could not record provider quota notice: ${(err as Error).message}` })
    }
  }

  private async finishQuotaProbe(ref: IssueRef, run: RunMeta): Promise<void> {
    const key = this.outageKey(run)
    const outage = key === undefined ? undefined : this.providerQuota.get(key)
    if (key === undefined || !outage || outage.probe !== liveKey(ref, run.runId)) return
    if (!run.result || run.result.isError) {
      delete outage.probe
      outage.retryAt = this.clock().getTime() + LIMIT_WAIT_MS
      this.saveProviderQuota()
      return
    }
    this.providerQuota.delete(key)
    this.saveProviderQuota()
    const name = outage.kind === 'auth' ? run.profile : `${run.profile} · ${run.model ?? 'default model'}`
    await this.quotaNotice('provider.recovered', ref, run, `${name} is back`, outage.kind === 'auth' ? `${name} accepts the login again. New stages can use it.` : `${name} has quota again. New stages can use it.`)
  }

  /** Route fresh starts at launch time, so only a real stage can reserve the probe. */
  private async startStageRun(request: HeadlessRunRequest): Promise<RunMeta> {
    const settings = { profile: request.profileName, model: request.model, effort: request.effort }
    let outage = this.outageOf(settings)
    if (!request.resume && outage && (outage.retryAt > this.clock().getTime() || outage.probe)) {
      const fallback = this.outageFallback(settings, true)
      if (!fallback) return this.deps.runner.startHeadless(request)
      request = {
        ...request,
        profileName: fallback.profile,
        profile: this.deps.config.profiles[fallback.profile],
        model: fallback.model,
        effort: fallback.effort,
      }
      outage = this.outageOf(fallback)
    }
    if (!outage || outage.retryAt > this.clock().getTime() || outage.probe) return this.deps.runner.startHeadless(request)
    outage.probe = true
    try {
      const meta = await this.deps.runner.startHeadless(request)
      outage.probe = liveKey(request.ref, meta.runId)
      this.saveProviderQuota()
      return meta
    } catch (err) {
      delete outage.probe
      throw err
    }
  }

  private async maybeContinueOnFallback(ref: IssueRef): Promise<boolean> {
    const key = keyOf(ref)
    const pending = this.quotaContinuations.get(key)
    if (this.halted || !pending || this.views.get(key)?.status.status !== 'continuing' ||
        this.clock().getTime() < (pending.nextAt ?? 0)) return false
    const repo = this.repoFor(ref)
    const run = await this.deps.journal.readRun(ref, pending.runId)
    const stage = repo && run?.stage ? stageByName(repo.pipeline, run.stage) : undefined
    const choice = run && stage ? await this.retryChoice(ref, stage.name, run) : undefined
    const fallback = choice?.to && run && !sameModel(choice.to, run) ? choice.to : undefined
    if (!repo || !stage || !run || !fallback) return false
    const dependencies = await this.dependencies.check({ owner: ref.owner, name: ref.repo }, ref.number, { maxAgeMs: 0 })
    if (dependencies.blockers.length > 0 || dependencies.unknown || (await this.currentBudget())?.exceeded) return false
    return this.withStartSlot(async () => {
      if (this.liveRunIds(ref).length > 0 || await this.workerCapacity(ref, true)) return false
      try {
        await this.continueOnFallback(ref, repo, stage, run, fallback, pending.restoreLabel)
        this.quotaContinuations.delete(key)
        return true
      } catch (err) {
        pending.nextAt = this.clock().getTime() + TRANSIENT_RETRY_DELAYS_MS[0]
        this.emit({ type: 'warning', ref, message: `fallback start failed: ${(err as Error).message}` })
        return false
      }
    })
  }

  private async continueOnFallback(ref: IssueRef, repo: ResolvedRepo, stage: Stage, run: RunMeta, fallback: RunTarget, restoreLabel: boolean): Promise<void> {
    if (restoreLabel && !(await this.putStageLabel(ref, repo, stage, { since: run.startedAt, type: 'run.label-restored', message: `${stage.label} was taken off by the interrupted run; put back so the stage can continue` }))) return
    const resume = this.deps.config.profiles[fallback.profile]?.harness === 'agy'
    await this.launch(ref, repo, stage, {
      profileName: fallback.profile,
      model: fallback.model,
      effort: fallback.effort,
      ...(resume ? { resume: { runId: run.runId, sessionId: run.sessionId } } : {}),
      // A fresh start after a stopped interactive session reads the state first, as a resumed one is told to.
      ...(!resume && run.kind === 'interactive' ? { note: INTERACTIVE_FALLBACK_NOTE } : {}),
    })
    await this.clearPause(ref, true)
  }

  /** Restart stage: give up the interrupted session, put the label back, run the stage afresh. */
  async restartStage(ref: IssueRef): Promise<void> {
    await this.assertDependenciesAllow(ref)
    await this.withIssueLock(ref, async () => {
      await this.clearPause(ref)
      const repo = this.repoFor(ref)
      const { runs } = await this.deps.journal.listRuns(ref)
      const run = this.interruptedRun(runs)
      const stage = repo && run?.stage ? stageByName(repo.pipeline, run.stage) : undefined
      if (!repo || !run || !stage) throw new Error('there is no stopped or interrupted run to restart')
      if (this.liveRunIds(ref).length > 0) throw new Error('a session is already running for this issue')
      // Check before re-adding the label: a refused restart must not leave a
      // stage label that the owner then has to defer.
      await this.assertWipAllows(ref, repo, stage)
      const snapshot = await this.deps.github.snapshot({ owner: ref.owner, name: ref.repo }, ref.number)
      if (classifyOutcome(snapshot, stage, repo.pipeline, new Date(run.startedAt)) === 'no-handoff') {
        const put = await this.putStageLabel(ref, repo, stage, { since: run.startedAt, type: 'run.label-restored', message: `${stage.label} put back to restart the stage` })
        if (!put) throw new Error(`${stage.name} was not restarted: it already handed off or the issue moved on`)
      }
      const entry = await this.deps.journal.readIssue(ref.owner, ref.repo, ref.number)
      const settings = await this.settingsFor(ref, stage.name, entry?.overrides[stage.name])
      if (run.kind === 'interactive') {
        const { meta } = await this.deps.runner.startDetachedInteractive({
          ref,
          repoPath: repo.path,
          pipeline: repo.pipeline,
          stage,
          profileName: settings.profile,
          profile: settings.profile ? this.deps.config.profiles[settings.profile] : undefined,
          model: settings.model,
          effort: settings.effort,
        })
        this.liveRuns.set(liveKey(ref, meta.runId), { meta, ref })
        this.emit({ type: 'run-started', ref, runId: meta.runId })
        return
      }
      await this.launch(ref, repo, stage, { profileName: settings.profile, model: settings.model, effort: settings.effort })
    })
    await this.pollIssue(ref)
  }

  /** Stage settings of one issue, with safe profile metadata only (never environment values). */
  async settingsInfo(ref: IssueRef): Promise<{
    issue: string
    stages: ReturnType<typeof stageSettingsRows>
    profiles: Record<string, { model?: string; effort?: string; models: string[] }>
    efforts: readonly string[]
  }> {
    const repo = this.repoFor(ref)
    if (!repo) throw new Error(`repository ${ref.owner}/${ref.repo} is not configured`)
    const entry = await this.deps.journal.readIssue(ref.owner, ref.repo, ref.number)
    return {
      issue: keyOf(ref),
      stages: stageSettingsRows(repo.pipeline, entry?.overrides ?? {}, this.deps.config),
      profiles: Object.fromEntries(
        Object.entries(this.deps.config.profiles).map(([name, profile]) => [
          name,
          { model: profile.model, effort: profile.effort, models: profile.models ?? [] },
        ]),
      ),
      efforts: EFFORTS,
    }
  }

  /** Stage settings: the provider, model and effort of each stage of this issue (§4.2). */
  async setOverrides(ref: IssueRef, overrides: Record<string, StageDefaults>): Promise<void> {
    const repo = this.repoFor(ref)
    if (!repo) throw new Error(`repository ${ref.owner}/${ref.repo} is not configured`)
    for (const [name, settings] of Object.entries(overrides)) {
      if (!stageByName(repo.pipeline, name)) throw new Error(`unknown stage ${name}`)
      if (settings.profile !== undefined && !this.deps.config.profiles[settings.profile]) {
        throw new Error(`unknown profile ${settings.profile} for stage ${name}`)
      }
      if (settings.model !== undefined && settings.model.trim() === '') throw new Error(`stage ${name} needs a model`)
      if (settings.effort !== undefined && !(EFFORTS as readonly string[]).includes(settings.effort)) {
        throw new Error(`stage ${name} has an unknown effort ${settings.effort}`)
      }
    }
    const entry = await this.deps.journal.readIssue(ref.owner, ref.repo, ref.number)
    await this.deps.journal.writeIssue(ref.owner, ref.repo, ref.number, {
      ...(entry ?? { title: '' }),
      tracked: entry?.tracked ?? false,
      paused: entry?.paused ?? false,
      title: entry?.title ?? '',
      overrides,
    })
  }

  private async launch(
    ref: IssueRef,
    repo: ResolvedRepo,
    stage: Stage,
    how: LaunchHow,
  ): Promise<void> {
    markDelivered()
    await this.assertDependenciesAllow(ref)
    if (how.resume) how = await this.resumeTarget(ref, stage.name, how)
    if (holderUsesIssueTypes(this.deps.journal.root, ref)) await loadIssueTypes(this.deps.github, ref).catch(() => undefined)
    // Every fresh run a worker holds starts with who runs it (retries and restarts too, not only the first start).
    if (!stage.brief && !how.resume) {
      // A review run as the Team Manager stays theirs on a retry or a fallback.
      const brief = this.managerReview(keyOf(ref), stage.name)?.brief ?? (await this.briefForHolder(keyOf(ref)).catch(() => undefined))
      if (brief) stage = { ...stage, brief }
    }
    if (!how.resume) {
      const unread = await this.unreadPersonComments(ref).catch(() => undefined)
      if (unread) stage = { ...stage, brief: [stage.brief, unread].filter(Boolean).join('\n\n') }
      if (how.note) stage = { ...stage, brief: [stage.brief, how.note].filter(Boolean).join('\n\n') }
    }
    const meta = await this.startStageRun({
      ref,
      repoPath: repo.path,
      pipeline: repo.pipeline,
      stage,
      profileName: how.profileName,
      profile: how.profileName ? this.deps.config.profiles[how.profileName] : undefined,
      model: how.model,
      effort: how.effort,
      resume: how.resume,
      ...(how.message ? { message: how.message } : {}),
    })
    this.liveRuns.set(liveKey(ref, meta.runId), { meta, ref })
    this.emit({ type: 'run-started', ref, runId: meta.runId })
  }

  async removeFromList(ref: IssueRef): Promise<void> {
    await this.deps.journal.removeIssue(ref)
    this.views.delete(keyOf(ref))
    this.quotaContinuations.delete(keyOf(ref))
  }

  async refresh(): Promise<void> {
    await this.pollAllSafely()
  }

  /** The last notice given per issue (`setView`). */
  private readonly lastNotice = new Map<string, string>()
  /** When the founders' waiting list was last read, and who each waiting issue waits on per its update time. */
  private waitingListAt = 0
  private readonly waitsOnCache = new Map<string, { updatedAt?: string; role?: string }>()

  private setView(view: IssueView): void {
    const key = keyOf(view.ref)
    const previous = this.views.get(key)
    this.views.set(key, view)
    if (view.status.status === 'running') this.lastNotice.delete(key)
    if (previous) {
      const trigger = notificationFor(previous.status, view.status, key)
      // The same notice for the same stage is given once until the issue runs again: a status flapping between two
      // views (blocked, queued, blocked…) must not repeat it every poll.
      const notice = trigger ? `${trigger.status}|${view.status.stage ?? ''}|${trigger.message}` : undefined
      if (trigger && notice !== this.lastNotice.get(key)) {
        this.lastNotice.set(key, notice as string)
        void this.recordNotification({
          kind: trigger.status,
          issue: key,
          ...(view.title ? { title: view.title } : {}),
          ...(view.status.stage ? { stage: view.status.stage } : {}),
          ...(view.status.waitingLabel ? { waitingLabel: view.status.waitingLabel } : {}),
          message: trigger.message,
          ...(view.url ? { url: view.url } : {}),
        })
      }
    }
    if (!previous || JSON.stringify(previous.status) !== JSON.stringify(view.status)) {
      this.emit({ type: 'status', ref: view.ref, status: view.status })
    }
    this.emit({ type: 'view', ref: view.ref, view })
  }

  private setWarning(ref: IssueRef, warning: string): void {
    const view = this.views.get(keyOf(ref))
    if (!view) return
    this.setView({ ...view, warning })
  }

  private emit(event: OrchestratorEvent): void {
    try {
      this.deps.onEvent?.(event)
    } catch {
      // a broken listener must not break the loop
    }
  }
}

function deriveStatusPaused(status: IssueStatus, paused: boolean): IssueStatus {
  if (paused) return { status: 'paused', color: 'red', ...(status.stage ? { stage: status.stage } : {}) }
  if (status.status === 'paused') return { status: 'ready', color: 'green', ...(status.stage ? { stage: status.stage } : {}) }
  return status
}

/** How many sessions in a row may end without handing off before a stage waits for someone. */
export const DECLINED_TRIES = 3
export const DECLINED_PAUSE_MS = 30 * 60 * 1000

/**
 * Whether a stage whose newest sessions ended without handing off runs again: `now` after a pause, `later` during it,
 * `given-up` after DECLINED_TRIES in a row; undefined when the newest session of the stage was not declined.
 */
export function declinedRetry(runs: RunMeta[], stageName: string, now: number, holder?: string): 'now' | 'later' | 'given-up' | undefined {
  const ofStage = runs.filter((run) => run.kind === 'headless' && run.stage === stageName).sort((a, b) => b.startedAt.localeCompare(a.startedAt))
  let inRow = 0
  for (const run of ofStage) {
    if (run.outcome !== 'declined') break
    // Counted for the holder: an item handed to someone else after its holder declined it runs for them at once
    // A session whose name is unknown (none in its prompt) counts as the holder's.
    const actor = runActor(run, runs)
    if (holder && actor && !sameName(actor, holder)) break
    inRow += 1
  }
  if (!inRow) return ofStage[0]?.outcome === 'declined' ? 'now' : undefined
  if (inRow >= DECLINED_TRIES) return 'given-up'
  const ended = Date.parse(ofStage[0].endedAt ?? ofStage[0].startedAt)
  return now - ended >= DECLINED_PAUSE_MS ? 'now' : 'later'
}

