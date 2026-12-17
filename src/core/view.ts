import { resolveRunSettings, type Pipeline, type StageDefaults, type UserConfig } from './config'
import type { IssueRef } from './journal'
import type { IssueView } from './orchestrator'
import type { IssueStatus, RunKind, RunMeta, StatusColor, StatusKind } from './status'

export interface ViewNode {
  id: string
  type: 'group' | 'issue' | 'entry' | 'generic'
  label: string
  description?: string
  tooltip?: string
  color?: StatusColor
  contextValue: string
  ref?: IssueRef
  runId?: string
  runKind?: RunKind
  url?: string
  status?: IssueStatus
  children?: ViewNode[]
}

const ORDINALS = ['1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th', '9th', '10th']

function ordinal(value: number): string {
  return ORDINALS[value - 1] ?? `${value}th`
}

function attemptSuffix(attempt: number | undefined): string {
  return attempt !== undefined && attempt > 1 ? ` (${ordinal(attempt)} run)` : ''
}

/** `<status>: <stage>`, with the reason where a status has one (§9.1). */
export function statusDescription(status: IssueStatus): string {
  const detail =
    status.status === 'blocked'
      ? (status.waitingLabel ?? 'waiting')
      : status.status === 'dependency'
        ? (status.blockers?.join(', ') ?? status.message ?? 'waiting for dependencies')
        : status.status === 'invalid'
          ? (status.message ?? 'more than one stage label')
          : status.status === 'deferred' || status.status === 'queued'
            ? (status.reason ?? status.stage)
            : status.status === 'interrupted' && status.reason
              ? `${status.stage} — ${status.reason}`
              : status.stage
  const base = detail ? `${status.status}: ${detail}` : status.status
  return `${base}${status.status === 'running' ? attemptSuffix(status.attempt) : ''}`
}

function entryDescription(entry: IssueView['timeline'][number]): string {
  const what = entry.running === true ? 'running' : (entry.verdict ?? entry.outcome ?? 'unknown')
  if (entry.byHand) return `${what} · by hand`
  const parts = [what]
  if (entry.profile) parts.push(entry.profile)
  parts.push(`${entry.durationMinutes ?? 0} min`)
  return parts.join(' · ')
}

function entryNode(ref: IssueRef, entry: IssueView['timeline'][number], index: number): ViewNode {
  const contextValue = entry.byHand
    ? 'run.byhand'
    : `run.${entry.kind === 'interactive' ? 'interactive' : 'headless'}.${entry.running === true ? 'running' : 'ended'}`
  const node: ViewNode = {
    id: `${ref.owner}/${ref.repo}#${ref.number}/entry/${index}`,
    type: 'entry',
    label: entry.stage,
    description: entryDescription(entry),
    contextValue,
    ref,
  }
  if (entry.runId) node.runId = entry.runId
  if (entry.kind) node.runKind = entry.kind
  return node
}

function issueNode(issue: IssueView): ViewNode {
  const ref = issue.ref
  const status = issue.status
  const tooltip = [
    `${ref.repo}#${ref.number} ${issue.title}`,
    statusDescription(status),
    status.reason ? `reason: ${status.reason}` : undefined,
    issue.warning ? `warning: ${issue.warning}` : undefined,
    issue.lastPollAt ? `last poll: ${issue.lastPollAt}` : undefined,
  ]
    .filter((line) => line !== undefined)
    .join('\n')
  return {
    id: `${ref.owner}/${ref.repo}#${ref.number}`,
    type: 'issue',
    label: `${ref.repo}#${ref.number}${issue.title ? ` ${issue.title}` : ''}`,
    description: issue.warning ? `${statusDescription(status)} · ⚠ ${issue.warning.slice(0, 60)}` : statusDescription(status),
    tooltip,
    color: status.color,
    contextValue: `${issue.tracked ? 'issue.tracked' : 'issue.untracked'}.${status.status}`,
    ref,
    url: issue.url,
    status,
    children: issue.timeline.map((entry, index) => entryNode(ref, entry, index)),
  }
}

function genericNode(run: RunMeta): ViewNode {
  const ended = run.endedAt !== undefined
  return {
    id: `generic/${run.runId}`,
    type: 'generic',
    label: run.name,
    description: `${run.profile ?? 'no profile'} · ${ended ? 'ended' : 'running'}`,
    contextValue: `generic.${ended ? 'ended' : 'running'}`,
    runId: run.runId,
    runKind: 'generic',
  }
}

/** The Sessions tree of §9.1, oldest first inside each issue. */
export function buildViewModel(issues: IssueView[], genericRuns: RunMeta[]): ViewNode[] {
  const issueNodes = issues.map(issueNode)
  const genericNodes = [...genericRuns]
    .sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt))
    .map(genericNode)
  return [
    {
      id: 'group.issues',
      type: 'group',
      label: 'ISSUES',
      contextValue: 'group',
      children: issueNodes,
    },
    {
      id: 'group.generic',
      type: 'group',
      label: 'GENERIC',
      contextValue: 'group',
      children: genericNodes,
    },
  ]
}

export interface NotificationTrigger {
  status: StatusKind
  message: string
}

const NOTIFYING: StatusKind[] = ['blocked', 'interrupted', 'paused', 'invalid', 'human-review']

/** A notification for a change into blocked, paused, invalid or human-review (§9.3). */
export function notificationFor(
  previous: IssueStatus | undefined,
  next: IssueStatus,
  label?: string,
): NotificationTrigger | undefined {
  if (!NOTIFYING.includes(next.status)) return undefined
  if (previous?.status === next.status) return undefined
  const where = label ? `${label}: ` : ''
  return { status: next.status, message: `${where}${statusDescription(next)}` }
}

export interface StageSettingsRow {
  stage: string
  /** The GitHub label that selects this stage. */
  label: string
  /** Issue types this stage applies to; absent means every type. */
  types?: string[]
  interactive: boolean
  profile?: string
  model?: string
  effort?: string
  /** True when this issue overrides the configuration for the stage. */
  overridden: boolean
  description: string
}

/** One row per stage: what provider, model and effort it will run with for this issue. */
export function stageSettingsRows(
  pipeline: Pipeline,
  overrides: Record<string, StageDefaults>,
  config: UserConfig,
): StageSettingsRow[] {
  return pipeline.stages.map((stage) => {
    const settings = resolveRunSettings(stage.name, overrides[stage.name], config)
    const parts = [settings.profile ?? 'no profile', settings.model ?? 'default model', settings.effort ?? 'default effort']
    const overridden = overrides[stage.name] !== undefined
    return {
      stage: stage.name,
      label: stage.label,
      ...(stage.types && stage.types.length ? { types: stage.types } : {}),
      interactive: stage.interactive,
      profile: settings.profile,
      model: settings.model,
      effort: settings.effort,
      overridden,
      description: `${parts.join(' · ')}${overridden ? ' (this issue)' : ''}`,
    }
  })
}
