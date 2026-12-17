import { defaultRequestPrompt } from './factory'
import type { EventNode, StepNode, WorkerPipeline } from './pipelines'
import type { IssueStatus } from './status'

/**
 * The GitHub connector, as far as a Team Manager needs it (docs/PIPELINES.md, phase 1): it answers whether an
 * issue's observed state matches a `github.status` start event. The owner already derives the status from labels,
 * so this reads that status instead of asking GitHub again.
 */
export interface IssueObservation {
  status: IssueStatus
  /** The waiting labels the repo pipeline lets a manager handle. */
  pmWaiting: string[]
}

export function startMatches(event: EventNode, observation: IssueObservation): boolean {
  if (event.kind !== 'start' || event.source !== 'github.status') return false
  return observationFits(event.filter ?? {}, observation)
}

/** Whether the issue's observed state is what a trigger's `status` and `waiting` filters ask for (none asked: yes). */
export function observationFits(filter: Record<string, unknown>, observation: IssueObservation): boolean {
  if (typeof filter.status === 'string' && filter.status !== observation.status.status) return false
  if (typeof filter.waiting === 'string') {
    const label = observation.status.waitingLabel
    if (!label) return false
    if (filter.waiting === 'pm-waiting' ? !observation.pmWaiting.includes(label) : filter.waiting !== label) return false
  }
  return true
}

export interface PipelineMatch {
  pipeline: WorkerPipeline
  event: EventNode
  step: StepNode
}

/** The first enabled pipeline whose start event matches the observation, with the step that event leads to. */
export function pipelineFor(pipelines: WorkerPipeline[], observation: IssueObservation): PipelineMatch | undefined {
  for (const pipeline of pipelines) {
    if (!pipeline.enabled) continue
    for (const event of pipeline.nodes) {
      if (event.type !== 'event' || !startMatches(event, observation)) continue
      const target = pipeline.edges.find((edge) => edge.from === event.id)?.to
      const step = pipeline.nodes.find((node): node is StepNode => node.type === 'step' && node.id === target)
      if (step) return { pipeline, event, step }
    }
  }
  return undefined
}

/** Where a Slack message came in, as far as a `slack.message` start event cares. */
export interface SlackContext {
  /** True for the team's own channel, false for the project's. */
  teamChannel: boolean
  channel?: string
  /** The message text, for triggers that only take messages saying something (`contains`). */
  text?: string
}

/**
 * The first enabled pipeline with a `slack.message` start event for this channel. The filter's `channel` is
 * `team` (default), `project` or a channel id.
 */
export function slackPipelineFor(pipelines: WorkerPipeline[], context: SlackContext, hasIssue = true, observation?: IssueObservation): PipelineMatch | undefined {
  // The more specific a trigger, the earlier it is tried: wanted words, then a state the issue must be in, then the
  // ones that take any message about an issue, and the Default (`issue: any`) last.
  const words = (event: EventNode): string[] => asList(event.filter?.contains).map((word) => word.toLowerCase())
  const rank = (pipeline: WorkerPipeline): number =>
    Math.max(
      0,
      ...pipeline.nodes.map((node) => {
        if (node.type !== 'event' || node.source !== 'slack.message') return 0
        if (words(node).length > 0) return 3
        if (typeof node.filter?.status === 'string' || typeof node.filter?.waiting === 'string') return 2
        return node.filter?.issue === 'any' ? 0 : 1
      }),
    )
  const ordered = [...pipelines].sort((a, b) => rank(b) - rank(a))
  for (const pipeline of ordered) {
    if (!pipeline.enabled) continue
    for (const event of pipeline.nodes) {
      if (event.type !== 'event' || event.kind !== 'start' || event.source !== 'slack.message') continue
      const needed = words(event)
      if (needed.length > 0 && !needed.some((word) => (context.text ?? '').toLowerCase().includes(word))) continue
      // `issue: none` takes requests about no issue in particular, `any` takes both, and the rest ones naming an issue.
      const about = event.filter?.issue
      if (about !== 'any' && (about === 'none') === hasIssue) continue
      // A trigger that asks for a state (the issue is blocked) only takes a message about an issue in that state.
      if ((typeof event.filter?.status === 'string' || typeof event.filter?.waiting === 'string') && (!observation || !observationFits(event.filter ?? {}, observation))) continue
      const wanted = typeof event.filter?.channel === 'string' ? event.filter.channel : 'team'
      const fits = wanted === 'team' ? context.teamChannel : wanted === 'project' ? !context.teamChannel : wanted === context.channel
      if (!fits) continue
      const target = pipeline.edges.find((edge) => edge.from === event.id)?.to
      const step = pipeline.nodes.find((node): node is StepNode => node.type === 'step' && node.id === target)
      if (step) return { pipeline, event, step }
    }
  }
  return undefined
}

/** What the pipelines' GitHub triggers can look at on an open issue when a collaborator picks work. */
export interface IssueFacts {
  labels: string[]
  type?: string
  assignees: string[]
  /** From the project board; absent when the board was not read or the issue is not on it. */
  column?: string
  scope?: string
  priority?: string
}

const asList = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : typeof value === 'string' && value ? [value] : [])

function issueFits(filter: Record<string, unknown>, facts: IssueFacts): boolean {
  if (typeof filter.label === 'string' && filter.label && !facts.labels.includes(filter.label)) return false
  const types = asList(filter.type)
  if (types.length && !(facts.type && types.some((type) => type.toLowerCase() === facts.type!.toLowerCase()))) return false
  const same = (wanted: unknown, actual: string | undefined) => asList(wanted).some((value) => actual !== undefined && value.toLowerCase() === actual.toLowerCase())
  if (asList(filter.column).length && !same(filter.column, facts.column)) return false
  if (asList(filter.scope).length && !same(filter.scope, facts.scope)) return false
  if (asList(filter.priority).length && !same(filter.priority, facts.priority)) return false
  if (typeof filter.assignee === 'string' && filter.assignee) {
    if (filter.assignee === 'none') {
      if (facts.assignees.length) return false
    } else if (!facts.assignees.includes(filter.assignee)) return false
  }
  return true
}

/** The filters of every start or resume trigger that looks at GitHub issues, in enabled pipelines. */
export function githubPickupTriggers(pipelines: WorkerPipeline[]): EventNode[] {
  const out: EventNode[] = []
  for (const pipeline of pipelines) {
    if (!pipeline.enabled) continue
    for (const node of pipeline.nodes) {
      if (node.type === 'event' && (node.kind === 'start' || node.kind === 'resume') && (node.source === 'github.issue' || node.source === 'github.label')) out.push(node)
    }
  }
  return out
}

/** Whether the triggers look at the project board (column, scope, priority), so the caller knows to read it. */
export function pickupNeedsBoard(triggers: EventNode[]): boolean {
  return triggers.some((trigger) => ['column', 'scope', 'priority'].some((key) => asList(trigger.filter?.[key]).length > 0))
}

/** Whether the pipeline filters ask for issue types, so the caller knows to look them up. */
export function pickupNeedsTypes(triggers: EventNode[]): boolean {
  return triggers.some((trigger) => asList(trigger.filter?.type).length > 0)
}

/**
 * Whether a collaborator may pick this issue up: some start or resume trigger of its pipelines fits it. With no
 * GitHub trigger at all the pipelines say nothing about pickup, so every issue fits (the scope still applies).
 */
export function pickupAllowed(triggers: EventNode[], facts: IssueFacts): { ok: true } | { ok: false; detail: string } {
  if (triggers.length === 0) return { ok: true }
  if (triggers.some((trigger) => issueFits(trigger.filter ?? {}, facts))) return { ok: true }
  return { ok: false, detail: 'no pipeline start trigger matches this issue' }
}

/**
 * The Default pipeline for a worker whose own pipelines do not take a message: a worker is never confined to the
 * pipelines somebody thought of (docs/PIPELINES.md, independence).
 */
export function defaultPipeline(): WorkerPipeline {
  return {
    id: 'default',
    name: 'Default',
    enabled: true,
    maxInstances: 3,
    nodes: [
      { id: 'e-slack', type: 'event', kind: 'start', source: 'slack.message', filter: { channel: 'team', issue: 'any' }, extract: { message: 'content' } },
      { id: 's-default', type: 'step', kind: 'custom', name: 'Default', prompt: defaultRequestPrompt(), resume: false, permissionMode: 'bypassPermissions' },
    ],
    edges: [{ from: 'e-slack', to: 's-default' }],
  }
}

export function fallbackRequestMatch(): PipelineMatch {
  const pipeline = defaultPipeline()
  return { pipeline, event: pipeline.nodes[0] as EventNode, step: pipeline.nodes[1] as StepNode }
}
