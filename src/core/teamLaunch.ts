import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { resolveConfigPath } from './config'
import type { IssueRef } from './journal'
import { cachedIssueType } from './issueTypes'
import { parseWorkerPipelines, pipelineForIssue, usesIssueTypes, type StepNode, type WorkerPipeline } from './pipelines'

/** What a team adds to a collaborator's stage session. */
export interface TeamLaunch {
  prompt?: string
  mcp?: string[]
  disablePlugins?: string[]
}

function readJson(file: string): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

const keyOf = (ref: IssueRef): string => `${ref.owner}/${ref.repo}#${ref.number}`

/**
 * The prompt and tool limits of the team whose collaborator holds this issue. Reads the
 * factory and the worker states directly (small files) so every launch sees the current
 * settings. An issue no collaborator holds gets nothing.
 */
function holderOf(root: string, ref: IssueRef): Record<string, unknown> | undefined {
  const dir = join(root, 'workers')
  if (!existsSync(dir)) return undefined
  const key = keyOf(ref)
  for (const name of readdirSync(dir)) {
    const state = readJson(join(dir, name, 'state.json'))
    if (!state || state.role === 'manager' || state.role === 'advisor') continue
    const refs = [...(Array.isArray(state.active) ? state.active : []), ...(Array.isArray(state.requested) ? state.requested : [])] as IssueRef[]
    if (refs.some((entry) => entry && keyOf(entry) === key)) return state
  }
  return undefined
}

/** What a collaborator's own pipeline step changes for one stage session; absent fields keep the stage's value. */
export interface StepOverride {
  prompt?: string
  provider?: string
  model?: string
  effort?: string
  permissionMode?: string
  mcp?: string[]
  disablePlugins?: string[]
}

/**
 * The step of the holding collaborator's own saved pipelines (docs/PIPELINES.md) that has the stage's name. A
 * collaborator with no saved pipelines, or none naming this stage, changes nothing: the repo stage applies.
 */
/** Whether the collaborator holding the issue has pipelines that depend on the issue's type. */
export function holderUsesIssueTypes(root: string, ref: IssueRef): boolean {
  const holder = holderOf(root, ref)
  if (!holder || typeof holder.name !== 'string') return false
  const saved = readJson(join(dirname(resolveConfigPath()), 'workers', holder.name, 'pipelines.json'))
  try {
    return saved ? usesIssueTypes(parseWorkerPipelines(saved).pipelines) : false
  } catch {
    return false
  }
}

export function collaboratorStepFor(root: string, ref: IssueRef, stageName: string): StepOverride | undefined {
  const holder = holderOf(root, ref)
  if (!holder || typeof holder.name !== 'string') return undefined
  const saved = readJson(join(dirname(resolveConfigPath()), 'workers', holder.name, 'pipelines.json'))
  let pipelines: WorkerPipeline[] = []
  try {
    if (saved) pipelines = parseWorkerPipelines(saved).pipelines
  } catch {
    return undefined
  }
  // Several pipelines can have a step of this name (Prepare, Final review): the one for the issue's type applies.
  const node = pipelineForIssue(pipelines, cachedIssueType(ref), stageName)?.nodes.find(
    (candidate): candidate is StepNode => candidate.type === 'step' && candidate.name.toLowerCase() === stageName.toLowerCase(),
  )
  if (!node) return undefined
  const out: StepOverride = { prompt: node.prompt }
  if (node.provider) out.provider = node.provider
  if (node.model) out.model = node.model
  if (node.effort) out.effort = node.effort
  if (node.permissionMode) out.permissionMode = node.permissionMode
  if (node.mcp) out.mcp = node.mcp
  if (node.disablePlugins) out.disablePlugins = node.disablePlugins
  return out
}

/** The collaborator that holds the issue, if any. */
export function holderNameFor(root: string, ref: IssueRef): string | undefined {
  const name = holderOf(root, ref)?.name
  return typeof name === 'string' ? name : undefined
}

export function teamLaunchFor(root: string, ref: IssueRef): TeamLaunch | undefined {
  const holder = holderOf(root, ref)
  if (!holder || typeof holder.name !== 'string') return undefined
  const factory = readJson(join(root, 'factory.json'))
  const projects = Array.isArray(factory?.projects) ? (factory?.projects as Record<string, unknown>[]) : []
  const projectRef = String(holder.projectId ?? holder.project ?? '').toLowerCase()
  const project = projects.find((entry) => String(entry.id).toLowerCase() === projectRef || String(entry.name).toLowerCase() === projectRef)
  const teams = Array.isArray(project?.teams) ? (project?.teams as Record<string, unknown>[]) : []
  const teamId = typeof holder.teamId === 'string' ? holder.teamId : 'development'
  const settings = teams.find((entry) => entry.id === teamId)?.settings as Record<string, unknown> | undefined
  if (!settings) return undefined
  const list = (value: unknown): string[] | undefined =>
    Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : undefined
  const includes = (to: string[] | undefined): boolean => !to?.length || to.includes(holder.name as string)
  const out: TeamLaunch = {}
  if (typeof settings.memberPrompt === 'string' && settings.memberPrompt.trim() && includes(list(settings.memberPromptTo))) {
    out.prompt = settings.memberPrompt
  }
  if (includes(list(settings.launchTo))) {
    const mcp = list(settings.mcp)
    const disablePlugins = list(settings.disablePlugins)
    if (mcp) out.mcp = mcp
    if (disablePlugins?.length) out.disablePlugins = disablePlugins
  }
  return Object.keys(out).length ? out : undefined
}
