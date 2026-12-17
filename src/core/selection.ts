import type { Pipeline } from './config'
import { effectiveScope, evaluateScope, type ScopeRule } from './scope'

/**
 * A pure explanation of the worker's issue filter. The runtime gathers the facts and
 * this module decides, so the console, tests and the worker cannot drift apart.
 *
 * Precedence matches the historical filter exactly, with the worker's required
 * labels (a sprint scope) and native GitHub blockers checked immediately after a park:
 * parked -> label -> github-blocked -> dependency-blocked -> tracked -> claimed ->
 * waiting label -> done label -> exactly one stage label.
 */
export type SelectionExclusion =
  | 'parked'
  | 'label'
  | 'github-blocked'
  | 'dependency-blocked'
  | 'tracked'
  | 'claimed'
  | 'waiting-label'
  | 'done-label'
  | 'stage-missing'
  | 'stage-ambiguous'

export interface SelectionCandidate {
  issue: string
  title: string
  stage: string
}

export interface SelectionExcluded {
  issue: string
  title: string
  reason: SelectionExclusion
  detail?: string
  /** Native GitHub blockers, when reason is `github-blocked`. */
  blockers?: string[]
}

export interface SelectionSnapshot {
  version: 1
  at: string
  open: number
  candidates: SelectionCandidate[]
  excluded: SelectionExcluded[]
}

export interface SelectionFacts {
  issue: string
  title: string
  labels: string[]
  pipeline: Pipeline
  parked: boolean
  /** Older form of the scope: every issue must carry these labels. */
  requiredLabels?: string[]
  /** The worker's scope rules (labels, issue types, …); all must match. */
  scope?: ScopeRule[]
  /** The issue's GitHub issue type, when the scope needs it. */
  type?: string
  milestone?: string
  /** Scope parent issues this issue sits under. */
  ancestors?: string[]
  /** Unresolved native GitHub "blocked by" refs, when the issue was checked. */
  githubBlocked?: string[]
  /** The native dependency query failed or was truncated. */
  githubBlockedUnknown?: boolean
  /** Dependency refs recorded when the planner selected this issue too early. */
  blockedDependencies?: string[]
  tracked: boolean
  /** The other worker holding an unexpired claim, when known. */
  claimedBy?: string
}

export type SelectionVerdict =
  | { eligible: true; stage: string }
  | { eligible: false; reason: SelectionExclusion; detail?: string; blockers?: string[] }

export function evaluateSelection(facts: SelectionFacts): SelectionVerdict {
  const { labels, pipeline } = facts
  if (facts.parked) return { eligible: false, reason: 'parked' }
  const inScope = evaluateScope(effectiveScope(facts), {
    labels,
    ...(facts.type !== undefined ? { type: facts.type } : {}),
    ...(facts.milestone !== undefined ? { milestone: facts.milestone } : {}),
    ...(facts.ancestors !== undefined ? { ancestors: facts.ancestors } : {}),
  })
  // the reason keeps its historical id `label` (it is in saved audit data) but means "outside the scope"
  if (!inScope.ok) return { eligible: false, reason: 'label', detail: inScope.detail }
  if (facts.githubBlocked && facts.githubBlocked.length > 0) {
    return {
      eligible: false,
      reason: 'github-blocked',
      detail: facts.githubBlocked.join(', '),
      blockers: facts.githubBlocked,
    }
  }
  if (facts.githubBlockedUnknown) {
    return { eligible: false, reason: 'github-blocked', detail: 'dependency check failed' }
  }
  if (facts.blockedDependencies && facts.blockedDependencies.length > 0) {
    return { eligible: false, reason: 'dependency-blocked', detail: facts.blockedDependencies.join(', ') }
  }
  if (facts.tracked) return { eligible: false, reason: 'tracked' }
  if (facts.claimedBy) return { eligible: false, reason: 'claimed', detail: facts.claimedBy }

  const waiting = pipeline.labels.waiting.filter((label) => labels.includes(label))
  if (waiting.length > 0) return { eligible: false, reason: 'waiting-label', detail: waiting.join(', ') }
  if (labels.includes(pipeline.labels.done)) {
    return { eligible: false, reason: 'done-label', detail: pipeline.labels.done }
  }

  const stages = pipeline.stages.filter((stage) => labels.includes(stage.label))
  if (stages.length === 0) return { eligible: false, reason: 'stage-missing' }
  if (stages.length > 1) {
    return {
      eligible: false,
      reason: 'stage-ambiguous',
      detail: stages.map((stage) => stage.name).join(', '),
    }
  }
  return { eligible: true, stage: stages[0].name }
}

/** Counts used by the worker audit line and the console summary. */
export function selectionCounts(snapshot: SelectionSnapshot): {
  open: number
  eligible: number
  byReason: Record<SelectionExclusion, number>
} {
  const byReason: Record<SelectionExclusion, number> = {
    parked: 0,
    label: 0,
    'github-blocked': 0,
    'dependency-blocked': 0,
    tracked: 0,
    claimed: 0,
    'waiting-label': 0,
    'done-label': 0,
    'stage-missing': 0,
    'stage-ambiguous': 0,
  }
  for (const entry of snapshot.excluded) byReason[entry.reason] += 1
  return { open: snapshot.open, eligible: snapshot.candidates.length, byReason }
}

export type PlannerDecisionStatus = 'running' | 'selected' | 'declined' | 'blocked' | 'rejected' | 'failed'

export interface PlannerUsage {
  costUsd?: number
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
  cacheCreationTokens?: number
}

/** The last planner round, including the prompt, so a choice can be inspected later. */
export interface PlannerDecision {
  version: 1
  worker: string
  status: PlannerDecisionStatus
  startedAt: string
  finishedAt?: string
  timeoutMs: number
  profile: string
  model: string
  effort?: string
  promptSource: 'custom' | 'default'
  /** Capped at 20 000 characters. */
  prompt: string
  promptTruncated?: boolean
  issue: string | null
  reason: string
  dependencies: string[]
  /** Native GitHub blockers found immediately before the planned start. */
  githubBlockers?: string[]
  /** Set after a decline: the next planner round may not start before this time. */
  cooldownUntil?: string
  /** Final result text, capped at 4 000 characters; the full stream is planner-last.jsonl. */
  raw?: string
  rawTruncated?: boolean
  error?: string
  durationMs?: number
  usage?: PlannerUsage
}

export interface BlockedCheck {
  at: string
  dependencies: { issue: string; merged: boolean; error?: string }[]
}

