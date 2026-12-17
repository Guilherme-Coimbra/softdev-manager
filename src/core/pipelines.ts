import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { Pipeline } from './config'
import { defaultPipeline } from './connectors'
import { defaultAttentionPrompt, defaultBatchPrompt, defaultDailyNotePrompt, defaultPmTriggerPrompt, type TeamManagerPrompts } from './factory'
import { workerPipelinesPath, type WorkerConfig } from './worker'

export { workerPipelinesPath }

/**
 * A worker's own pipelines (docs/PIPELINES.md): a graph of events (circles) and steps
 * (sessions). Phase 1 stores, validates, generates defaults and shows them; the
 * existing runtime still does the work, so nothing here changes what runs.
 */
/** A trigger is one of four elements; where it comes from (GitHub, Slack, schedule...) is chosen inside it. */
export const EVENT_KINDS = ['start', 'resume', 'pause', 'end'] as const
export type EventKind = (typeof EVENT_KINDS)[number]

export interface Condition {
  source: string
  filter?: Record<string, unknown>
}

export interface EventNode {
  id: string
  type: 'event'
  kind: EventKind
  /** Connector event, for example `github.label`, `github.status`, `schedule`, `slack.thread-reply`. */
  source?: string
  filter?: Record<string, unknown>
  /** Payload fields exposed to prompts, name to path in the event. */
  extract?: Record<string, string>
  /** For a resume: the message the continued session receives; `{message}` is what the event carried. */
  message?: string
}

export interface StepNode {
  id: string
  type: 'step'
  /** A catalogue entry (prepare, implement, decide, ...) or `custom`. */
  kind: string
  name: string
  prompt: string
  /** Continue the previous session of the instance instead of starting a new one. */
  resume: boolean
  interactive?: boolean
  provider?: string
  model?: string
  effort?: string
  permissionMode?: string
  mcp?: string[]
  disablePlugins?: string[]
  types?: string[]
  /** Where the session starts: the issue's repository (default), the project root, or a repository by name. */
  workIn?: string
}

export type PipelineNode = EventNode | StepNode

export interface WorkerPipeline {
  id: string
  name: string
  enabled: boolean
  /** Concurrent instances of this pipeline. */
  maxInstances: number
  /** The instance stays open while this holds. */
  keepOpenWhile?: Condition
  nodes: PipelineNode[]
  edges: { from: string; to: string }[]
}

export interface WorkerPipelines {
  version: 1
  pipelines: WorkerPipeline[]
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

function text(value: unknown, where: string, required = true): string | undefined {
  if (value === undefined && !required) return undefined
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${where} must be a non-empty string`)
  return value
}

function strings(value: unknown, where: string): string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) throw new Error(`${where} must be an array of strings`)
  return value as string[]
}

function condition(value: unknown, where: string): Condition | undefined {
  if (value === undefined) return undefined
  if (!isObject(value)) throw new Error(`${where} must be an object`)
  const filter = value.filter
  if (filter !== undefined && !isObject(filter)) throw new Error(`${where}.filter must be an object`)
  return { source: text(value.source, `${where}.source`)!, ...(filter ? { filter } : {}) }
}

function parseNode(raw: unknown, where: string): PipelineNode {
  if (!isObject(raw)) throw new Error(`${where} must be an object`)
  const id = text(raw.id, `${where}.id`)!
  if (raw.type === 'event') {
    // Files written before resume and pause existed called the "continue on this event" element `wait`.
    const kind = raw.kind === 'wait' ? 'resume' : raw.kind
    if (!(EVENT_KINDS as readonly string[]).includes(kind as string)) {
      throw new Error(`${where}.kind must be one of ${EVENT_KINDS.join(', ')}`)
    }
    if (raw.filter !== undefined && !isObject(raw.filter)) throw new Error(`${where}.filter must be an object`)
    if (raw.extract !== undefined && !isObject(raw.extract)) throw new Error(`${where}.extract must be an object`)
    const source = text(raw.source, `${where}.source`, false)
    const message = text(raw.message, `${where}.message`, false)
    return {
      id,
      type: 'event',
      kind: kind as EventKind,
      ...(message ? { message } : {}),
      ...(source ? { source } : {}),
      ...(raw.filter ? { filter: raw.filter as Record<string, unknown> } : {}),
      ...(raw.extract ? { extract: raw.extract as Record<string, string> } : {}),
    }
  }
  if (raw.type !== 'step') throw new Error(`${where}.type must be "event" or "step"`)
  const optional = (key: 'provider' | 'model' | 'effort' | 'permissionMode') => {
    const value = text(raw[key], `${where}.${key}`, false)
    return value ? { [key]: value } : {}
  }
  const mcp = strings(raw.mcp, `${where}.mcp`)
  const disablePlugins = strings(raw.disablePlugins, `${where}.disablePlugins`)
  const types = strings(raw.types, `${where}.types`)
  const workIn = text(raw.workIn, `${where}.workIn`, false)
  return {
    id,
    type: 'step',
    kind: text(raw.kind, `${where}.kind`)!,
    name: text(raw.name, `${where}.name`)!,
    prompt: text(raw.prompt, `${where}.prompt`)!,
    resume: raw.resume === true,
    ...(typeof raw.interactive === 'boolean' ? { interactive: raw.interactive } : {}),
    ...optional('provider'),
    ...optional('model'),
    ...optional('effort'),
    ...optional('permissionMode'),
    ...(mcp ? { mcp } : {}),
    ...(disablePlugins ? { disablePlugins } : {}),
    ...(types ? { types } : {}),
    ...(workIn ? { workIn } : {}),
  }
}

export function parseWorkerPipelines(raw: unknown, file = 'worker pipelines'): WorkerPipelines {
  if (!isObject(raw) || raw.version !== 1) throw new Error(`${file}: version must be 1`)
  if (!Array.isArray(raw.pipelines)) throw new Error(`${file}: pipelines must be an array`)
  const ids = new Set<string>()
  const pipelines = raw.pipelines.map((entry, index): WorkerPipeline => {
    const where = `${file}: pipelines[${index}]`
    if (!isObject(entry)) throw new Error(`${where} must be an object`)
    const id = text(entry.id, `${where}.id`)!
    if (ids.has(id)) throw new Error(`${where}: duplicate pipeline id ${id}`)
    ids.add(id)
    const maxInstances = entry.maxInstances === undefined ? 1 : entry.maxInstances
    if (typeof maxInstances !== 'number' || !Number.isInteger(maxInstances) || maxInstances < 1) {
      throw new Error(`${where}.maxInstances must be a whole number of at least 1`)
    }
    if (!Array.isArray(entry.nodes)) throw new Error(`${where}.nodes must be an array`)
    const nodes = entry.nodes.map((node, at) => parseNode(node, `${where}.nodes[${at}]`))
    const nodeIds = new Set<string>()
    for (const node of nodes) {
      if (nodeIds.has(node.id)) throw new Error(`${where}: duplicate node id ${node.id}`)
      nodeIds.add(node.id)
    }
    const rawEdges = entry.edges ?? []
    if (!Array.isArray(rawEdges)) throw new Error(`${where}.edges must be an array`)
    const edges = rawEdges.map((edge, at) => {
      if (!isObject(edge)) throw new Error(`${where}.edges[${at}] must be an object`)
      const from = text(edge.from, `${where}.edges[${at}].from`)!
      const to = text(edge.to, `${where}.edges[${at}].to`)!
      for (const end of [from, to]) if (!nodeIds.has(end)) throw new Error(`${where}.edges[${at}] points at unknown node ${end}`)
      return { from, to }
    })
    const keepOpenWhile = condition(entry.keepOpenWhile, `${where}.keepOpenWhile`)
    return {
      id,
      name: text(entry.name, `${where}.name`)!,
      enabled: entry.enabled !== false,
      maxInstances,
      ...(keepOpenWhile ? { keepOpenWhile } : {}),
      nodes,
      edges,
    }
  })
  return { version: 1, pipelines }
}

function slug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'step'
}

/** The id the default collaborator pipeline gives the step of a repo stage. */
export function stageStepId(stageName: string): string {
  return `s-${slug(stageName)}`
}

/**
 * One chain of stages as a pipeline: each stage label starts (or, after the previous step, continues) the instance
 * and runs that stage's step; the done label ends it. `types` (when given) is put on every trigger, so the pipeline
 * only takes issues of those types.
 */
function stageChain(
  id: string,
  name: string,
  stages: Pipeline['stages'],
  repoPipeline: Pipeline,
  stageDefaults: WorkerConfig['stages'],
  types: string[] | undefined,
): WorkerPipeline {
  const nodes: PipelineNode[] = []
  const edges: { from: string; to: string }[] = []
  let previous: string | undefined
  for (const stage of stages) {
    const key = slug(stage.name)
    const event: EventNode = {
      id: `e-${key}`,
      type: 'event',
      kind: previous ? 'resume' : 'start',
      source: 'github.label',
      filter: { label: stage.label, ...(types ? { type: types } : {}) },
    }
    const step: StepNode = {
      id: `s-${key}`,
      type: 'step',
      kind: key,
      name: stage.name,
      prompt: stage.prompt,
      resume: false,
      interactive: stage.interactive,
      // Provider, model and effort a worker used to keep per stage now live on the step; old settings show up here.
      ...(stageDefaults?.[stage.name]?.profile ? { provider: stageDefaults[stage.name].profile } : {}),
      ...(stageDefaults?.[stage.name]?.model ? { model: stageDefaults[stage.name].model } : {}),
      ...(stageDefaults?.[stage.name]?.effort ? { effort: stageDefaults[stage.name].effort } : {}),
      ...(stage.mcp ? { mcp: stage.mcp } : {}),
      ...(stage.disablePlugins ? { disablePlugins: stage.disablePlugins } : {}),
    }
    nodes.push(event, step)
    edges.push({ from: event.id, to: step.id })
    if (previous) edges.push({ from: previous, to: event.id })
    previous = step.id
  }
  nodes.push({ id: 'e-done', type: 'event', kind: 'end', source: 'github.label', filter: { label: repoPipeline.labels.done } })
  if (previous) edges.push({ from: previous, to: 'e-done' })
  return {
    id,
    name,
    enabled: true,
    maxInstances: 1,
    keepOpenWhile: { source: 'github.issue', filter: { state: 'open' } },
    nodes,
    edges,
  }
}

/**
 * The collaborator's default pipelines, from the repo's stages. A stage with `types` only applies to those issue
 * types, so the stages split into one pipeline per group of types with the same stages (for example Feature and
 * Bug, Task, Spike); the stages are in the order of the repo file. With no `types` anywhere it is one pipeline.
 */
export function collaboratorDefaultPipelines(repoPipeline: Pipeline, stageDefaults?: WorkerConfig['stages']): WorkerPipeline[] {
  const typed = [...new Set(repoPipeline.stages.flatMap((stage) => stage.types ?? []))]
  if (typed.length === 0) return [stageChain('issue-lifecycle', 'Issue lifecycle', repoPipeline.stages, repoPipeline, stageDefaults, undefined), defaultPipeline()]
  const groups = new Map<string, { types: string[]; stages: Pipeline['stages'] }>()
  for (const type of typed) {
    const stages = repoPipeline.stages.filter((stage) => !stage.types?.length || stage.types.includes(type))
    const key = stages.map((stage) => stage.name).join('|')
    const group = groups.get(key)
    if (group) group.types.push(type)
    else groups.set(key, { types: [type], stages })
  }
  return [
    ...[...groups.values()].map((group) =>
      stageChain(slug(group.types.join('-')), group.types.join(' / '), group.stages, repoPipeline, stageDefaults, group.types),
    ),
    defaultPipeline(),
  ]
}

function withSlackStart(pipeline: WorkerPipeline, filter: Record<string, unknown> = { channel: 'team', status: 'blocked', waiting: 'pm-waiting' }): WorkerPipeline {
  const step = pipeline.nodes.find((node) => node.type === 'step')!
  return {
    ...pipeline,
    nodes: [
      ...pipeline.nodes,
      { id: 'e-slack', type: 'event', kind: 'start', source: 'slack.message', filter, extract: { id: 'id', content: 'content' } },
    ],
    edges: [...pipeline.edges, { from: 'e-slack', to: step.id }],
  }
}

/** The Team Manager's default pipelines: choosing work, reviews and answering waiting items, with the team's prompts. */
export function managerDefaultPipelines(_config: WorkerConfig, prompts: TeamManagerPrompts | undefined): WorkerPipeline[] {
  const reaction = (id: string, name: string, kind: string, prompt: string, filter: Record<string, unknown>): WorkerPipeline => ({
    id,
    name,
    enabled: true,
    maxInstances: 3,
    keepOpenWhile: { source: 'github.status', filter },
    nodes: [
      { id: `e-${id}`, type: 'event', kind: 'start', source: 'github.status', filter },
      { id: `s-${id}`, type: 'step', kind, name, prompt, resume: false, permissionMode: 'bypassPermissions' },
    ],
    edges: [{ from: `e-${id}`, to: `s-${id}` }],
  })
  return [
    // The label and a review request in the item's thread are two triggers of one pipeline: one review per issue. A
    // request that comes before the label waits a little for it.
    withSlackStart(reaction('human-review', 'Review', 'review', prompts?.humanReview || defaultPmTriggerPrompt('humanReview', true), { status: 'human-review' }), {
      channel: 'team',
      contains: ['please review', 'ready for review', 'completed'],
      waitForStatus: 'human-review',
      waitSeconds: 180,
    }),
    // The label and a request in the team's Slack channel are two triggers of one pipeline: one instance per issue.
    withSlackStart(reaction('decide', 'Answer a waiting item', 'decide', prompts?.needsHuman || defaultPmTriggerPrompt('needsHuman', true), { status: 'blocked', waiting: 'pm-waiting' })),
    // Choosing the next work: when someone asks in the team channel ("@TM choose the next work"), or when the team is
    // running out of it (fewer items marked and not picked than Contributors on: `nextWork.ts`).
    {
      id: 'select-batch',
      name: 'Choose the next work',
      enabled: true,
      maxInstances: 1,
      nodes: [
        { id: 'e-slack', type: 'event', kind: 'start', source: 'slack.message', filter: { channel: 'team', issue: 'none', contains: ['select', 'batch', 'next work', 'next issues', 'more issues', 'next sprint'] }, extract: { message: 'content' } },
        { id: 'e-low', type: 'event', kind: 'start', source: 'team.next-work-low', filter: {} },
        { id: 's-select-batch', type: 'step', kind: 'select-issues', name: 'Choose the next work', prompt: defaultBatchPrompt(), resume: false, permissionMode: 'bypassPermissions' },
      ],
      edges: [
        { from: 'e-slack', to: 's-select-batch' },
        { from: 'e-low', to: 's-select-batch' },
      ],
    },
    // Code found something to look at (a new issue, a stuck item, a long wait): `teamSignals.ts`.
    teamEventPipeline('attention', 'Look at what needs attention', 'team.attention', defaultAttentionPrompt()),
    // Once a day at the team's hour.
    teamEventPipeline('daily-note', 'Write the daily note', 'team.daily-note', defaultDailyNotePrompt()),
    // Whatever no other pipeline takes: the message goes to a session as it is.
    defaultPipeline(),
  ]
}

/** A pipeline the app starts for a team, not GitHub or Slack: one event, one step. */
function teamEventPipeline(id: string, name: string, source: string, prompt: string): WorkerPipeline {
  return {
    id,
    name,
    enabled: true,
    maxInstances: 1,
    nodes: [
      { id: `e-${id}`, type: 'event', kind: 'start', source, filter: {} },
      { id: `s-${id}`, type: 'step', kind: id, name, prompt, resume: false, permissionMode: 'bypassPermissions' },
    ],
    edges: [{ from: `e-${id}`, to: `s-${id}` }],
  }
}

export async function readWorkerPipelines(name: string): Promise<WorkerPipelines | undefined> {
  const file = workerPipelinesPath(name)
  let raw: string
  try {
    raw = await readFile(file, 'utf8')
  } catch {
    return undefined
  }
  return parseWorkerPipelines(JSON.parse(raw), file)
}

/** Saves after the same validation a hand-written file gets. */
export async function saveWorkerPipelines(name: string, raw: unknown): Promise<WorkerPipelines> {
  const parsed = parseWorkerPipelines(raw)
  const file = workerPipelinesPath(name)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(`${file}.tmp`, JSON.stringify(parsed, null, 2))
  await rename(`${file}.tmp`, file)
  return parsed
}

/** What the worker has: its own saved pipelines, else the defaults its role and settings imply. */
export async function effectiveWorkerPipelines(
  name: string,
  config: WorkerConfig,
  repoPipeline: Pipeline | undefined,
  managerPrompts?: TeamManagerPrompts,
): Promise<{ source: 'custom' | 'default'; pipelines: WorkerPipeline[] }> {
  const own = await readWorkerPipelines(name)
  if (own) return { source: 'custom', pipelines: own.pipelines }
  if (config.role === 'manager') return { source: 'default', pipelines: managerDefaultPipelines(config, managerPrompts) }
  if (config.role === 'issues' && repoPipeline) return { source: 'default', pipelines: collaboratorDefaultPipelines(repoPipeline, config.stages) }
  return { source: 'default', pipelines: [] }
}

const typesOf = (node: PipelineNode): string[] =>
  node.type === 'event' && Array.isArray(node.filter?.type) ? (node.filter!.type as unknown[]).map(String) : []

/**
 * The text a collaborator receives for a Slack message: the message template of a Resume trigger on Slack in its
 * pipeline for the issue's type, with `{message}`, `{sender}`, `{channel}` and `{issue}` filled in; without one, a plain sentence.
 */
export function resumeMessageFor(
  pipelines: WorkerPipeline[],
  issueType: string | undefined,
  values: { message: string; sender: string; channel: string; issue: string },
): string {
  const resume = pipelineForIssue(pipelines, issueType)?.nodes.find(
    (node): node is EventNode => node.type === 'event' && node.kind === 'resume' && Boolean(node.source?.startsWith('slack.')) && Boolean(node.message),
  )
  const template = resume?.message ?? 'A teammate{sender} wrote in Slack: {message}'
  return template.replace(/\{(\w+)\}/g, (all, field: string) => (field === 'sender' && !resume ? (values.sender ? ` (${values.sender})` : '') : (values as Record<string, string>)[field] ?? all))
}

/** Whether any trigger limits by issue type, so the type of an issue is worth looking up. */
export const usesIssueTypes = (pipelines: WorkerPipeline[]): boolean => pipelines.some((pipeline) => pipeline.nodes.some((node) => typesOf(node).length > 0))

/**
 * The pipeline an issue belongs to: among the enabled ones (that have a step called `stageName`, when given) the
 * first whose start or resume triggers limit to the issue's type, else one whose triggers do not limit by type,
 * else the first. Without a known type that is simply the first.
 */
export function pipelineForIssue(pipelines: WorkerPipeline[], issueType?: string, stageName?: string): WorkerPipeline | undefined {
  const candidates = pipelines.filter(
    (pipeline) =>
      pipeline.enabled &&
      (stageName === undefined || pipeline.nodes.some((node) => node.type === 'step' && node.name.toLowerCase() === stageName.toLowerCase())),
  )
  if (issueType) {
    const wanted = issueType.toLowerCase()
    const exact = candidates.find((pipeline) => pipeline.nodes.some((node) => typesOf(node).some((type) => type.toLowerCase() === wanted)))
    if (exact) return exact
    const open = candidates.find((pipeline) => !pipeline.nodes.some((node) => typesOf(node).length > 0))
    if (open) return open
  }
  return candidates[0]
}

/**
 * What a collaborator starts a stage with: the worker's provider, model and effort, then the step of its own pipelines
 * that carries the stage's name, else the old per-stage settings (they are what the default pipeline shows).
 */
export async function stageOverrideFor(
  name: string,
  config: WorkerConfig,
  stageName: string,
  issueType?: string,
): Promise<{ profile: string; model: string; effort?: string }> {
  const saved = await readWorkerPipelines(name).catch(() => undefined)
  const found = pipelineForIssue(saved?.pipelines ?? [], issueType, stageName)?.nodes.find(
    (node): node is StepNode => node.type === 'step' && node.name.toLowerCase() === stageName.toLowerCase(),
  )
  const step: StepNode | undefined = found
  const legacy = saved ? undefined : config.stages?.[stageName]
  const effort = step?.effort ?? legacy?.effort ?? config.effort
  return {
    profile: step?.provider ?? legacy?.profile ?? config.profile,
    model: step?.model ?? legacy?.model ?? config.model,
    ...(effort ? { effort } : {}),
  }
}
