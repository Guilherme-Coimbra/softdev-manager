import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { StageDefaults } from './config'
import type { IssueRef } from './journal'
import type { Orchestrator } from './orchestrator'

/**
 * How another process (the `softdev` command an agent runs) asks the one process
 * that runs the stages (`softdev serve`) to do something: a request file in the
 * journal, answered by a result file.
 */
export type RequestAction =
  | 'start'
  | 'settings'
  | 'open'
  | 'open-detached'
  | 'generic'
  | 'resume-generic'
  | 'reconnect-generic'
  | 'recover-session'
  | 'stop'
  | 'resume'
  | 'restart'
  | 'pause'
  | 'continue'
  | 'advance'
  | 'untrack'
  | 'settings-info'
  | 'refresh'

export interface GenericSessionRequest {
  name: string
  cwd: string
  profile: string
  model?: string
  effort?: string
  permissionMode?: string
  /** Factory project this session belongs to, when it is a PM or project session. */
  project?: string
  /** Team whose Team Manager runs this session. */
  team?: string
  /** What the session loads, instead of the project manager's. */
  launch?: { mcp?: string[]; disablePlugins?: string[]; worker?: string; notion?: boolean; trial?: boolean }
  /** Initial instruction typed into the interactive session. */
  prompt?: string
}

export interface Request {
  id: string
  action: RequestAction
  ref?: IssueRef
  overrides?: Record<string, StageDefaults>
  autonomous?: boolean
  generic?: GenericSessionRequest
  /** Generic run to resume (PM/advisor session). */
  genericResume?: { runId: string }
  /** Restart a live session even when its transcript was recently active. */
  force?: boolean
}

export interface RequestResult {
  id: string
  ok: boolean
  message: string
}

export interface Owner {
  pid: number
  kind: 'extension' | 'serve'
  startedAt: string
}

const ownerPath = (root: string): string => join(root, 'owner.json')
const requestsDir = (root: string): string => join(root, 'requests')

function alive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** The process that currently runs the stages, if it is alive. */
export async function readOwner(root: string): Promise<Owner | undefined> {
  try {
    const owner = JSON.parse(await readFile(ownerPath(root), 'utf8')) as Owner
    return typeof owner.pid === 'number' && alive(owner.pid) ? owner : undefined
  } catch {
    return undefined
  }
}

export async function writeOwner(root: string, kind: Owner['kind']): Promise<void> {
  await mkdir(root, { recursive: true })
  const owner: Owner = { pid: process.pid, kind, startedAt: new Date().toISOString() }
  await writeFile(`${ownerPath(root)}.tmp`, JSON.stringify(owner, null, 2))
  await rename(`${ownerPath(root)}.tmp`, ownerPath(root))
}

/** Removes the owner file if it is this process's. */
export async function clearOwner(root: string): Promise<void> {
  try {
    const owner = JSON.parse(await readFile(ownerPath(root), 'utf8')) as Owner
    if (owner.pid === process.pid) await rm(ownerPath(root), { force: true })
  } catch {
    // nothing to clear
  }
}

export const NOT_RUNNING =
  'softdev-manager is not running, so nothing would act on this. Start the owner with `softdev serve`.'

/** What a person is told when the owner has not answered yet and the request stays queued. */
export const QUEUED_BUSY =
  'softdev-manager is busy (it may still be starting after a boot); the request is queued and runs when it is free. `softdev list` shows the result.'
export const QUEUED_WORKING = 'softdev-manager took the request and is still working on it; `softdev list` shows the result.'

/**
 * Writes a request and waits for its result. Throws when nobody is there to act on it. On a timeout the request is
 * withdrawn (a worker tries again by itself), unless `queueOnTimeout` (a person asked): then it stays queued and the
 * result says so. `onSlow` is called once when the answer takes longer than `slowMs`.
 */
export async function submitRequest(
  root: string,
  request: Omit<Request, 'id'>,
  options: { timeoutMs?: number; intervalMs?: number; slowMs?: number; onSlow?: () => void; queueOnTimeout?: boolean } = {},
): Promise<RequestResult> {
  if (!(await readOwner(root))) throw new Error(NOT_RUNNING)
  const id = `${Date.now()}-${randomUUID().slice(0, 8)}`
  const dir = requestsDir(root)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, `${id}.tmp`), JSON.stringify({ ...request, id }, null, 2))
  await rename(join(dir, `${id}.tmp`), join(dir, `${id}.json`))
  const resultPath = join(dir, `${id}.result.json`)
  const deadline = Date.now() + (options.timeoutMs ?? 30_000)
  const slowAt = Date.now() + (options.slowMs ?? 10_000)
  let slowSaid = false
  for (;;) {
    try {
      const result = JSON.parse(await readFile(resultPath, 'utf8')) as RequestResult
      await rm(resultPath, { force: true })
      return result
    } catch {
      // not answered yet
    }
    if (!slowSaid && options.onSlow && Date.now() > slowAt) {
      slowSaid = true
      options.onSlow()
    }
    if (Date.now() > deadline) {
      if (options.queueOnTimeout) {
        const waiting = await readFile(join(dir, `${id}.json`), 'utf8').then(() => true, () => false)
        return { id, ok: true, message: waiting ? QUEUED_BUSY : QUEUED_WORKING }
      }
      await rm(join(dir, `${id}.json`), { force: true })
      throw new Error('softdev-manager did not answer in time')
    }
    await new Promise((resolve) => setTimeout(resolve, options.intervalMs ?? 100))
  }
}

/** Answers every waiting request, oldest first. Returns how many it handled. */
export async function processRequests(root: string, handle: (request: Request) => Promise<string>): Promise<number> {
  const dir = requestsDir(root)
  let names: string[]
  try {
    names = (await readdir(dir)).filter((name) => name.endsWith('.json') && !name.endsWith('.result.json')).sort()
  } catch {
    return 0
  }
  for (const name of names) {
    const path = join(dir, name)
    let request: Request
    try {
      request = JSON.parse(await readFile(path, 'utf8')) as Request
    } catch {
      await rm(path, { force: true })
      continue
    }
    await rm(path, { force: true })
    let result: RequestResult
    try {
      result = { id: request.id, ok: true, message: await handle(request) }
    } catch (err) {
      result = { id: request.id, ok: false, message: (err as Error).message }
    }
    const resultPath = join(dir, `${request.id}.result.json`)
    await writeFile(`${resultPath}.tmp`, JSON.stringify(result, null, 2))
    await rename(`${resultPath}.tmp`, resultPath)
  }
  return names.length
}

/** What each request does, in terms of the orchestrator. */
export async function handleRequest(orchestrator: Orchestrator, request: Request): Promise<string> {
  if (request.action === 'refresh') {
    await orchestrator.refresh()
    return 'refreshed'
  }
  if (request.action === 'generic') {
    if (!request.generic) throw new Error('generic needs a session name, cwd and profile')
    return orchestrator.startDetachedGeneric(request.generic)
  }
  if (request.action === 'resume-generic') {
    if (!request.genericResume) throw new Error('resume-generic needs a runId')
    return orchestrator.resumeGeneric(request.genericResume.runId)
  }
  if (request.action === 'reconnect-generic') {
    if (!request.genericResume) throw new Error('reconnect-generic needs a runId')
    return orchestrator.reconnectGeneric(request.genericResume.runId, { force: request.force === true })
  }
  if (request.action === 'recover-session') {
    return orchestrator.recoverSession({ runId: request.genericResume?.runId, ref: request.ref })
  }
  const ref = request.ref
  if (!ref) throw new Error(`${request.action} needs an issue`)
  if (!orchestrator.repoFor(ref)) throw new Error(`repository ${ref.owner}/${ref.repo} is not configured`)
  const describe = (): string => {
    const status = orchestrator.getStatus(ref)
    return status ? `${status.status}${status.stage ? `: ${status.stage}` : ''}` : 'unknown'
  }
  switch (request.action) {
    case 'start':
      if (request.overrides) await orchestrator.setOverrides(ref, request.overrides)
      if (request.autonomous) await orchestrator.trackAutonomous(ref)
      else await orchestrator.track(ref)
      await orchestrator.pollIssue(ref)
      return `tracking; ${describe()}`
    case 'settings':
      await orchestrator.setOverrides(ref, request.overrides ?? {})
      return 'stage settings saved'
    case 'settings-info':
      return JSON.stringify(await orchestrator.settingsInfo(ref))
    case 'open': {
      await orchestrator.pollIssue(ref)
      const status = orchestrator.getStatus(ref)
      if (status?.status !== 'awaiting-you' || !status.stage) {
        throw new Error(`no interactive stage is waiting (${describe()})`)
      }
      return orchestrator.openDetachedInteractive(ref, status.stage)
    }
    case 'open-detached': {
      await orchestrator.pollIssue(ref)
      const status = orchestrator.getStatus(ref)
      if (status?.status !== 'awaiting-you' || !status.stage) {
        throw new Error(`no interactive stage is waiting (${describe()})`)
      }
      return orchestrator.openDetachedInteractive(ref, status.stage)
    }
    case 'stop':
      if (orchestrator.liveRunIds(ref).length === 0) throw new Error(`no run is alive (${describe()})`)
      await orchestrator.stopRun(ref)
      return 'stop signal sent'
    case 'resume':
      await orchestrator.resumeRun(ref)
      return `resumed; ${describe()}`
    case 'restart':
      await orchestrator.restartStage(ref)
      return `restarted; ${describe()}`
    case 'pause':
      await orchestrator.pauseIssue(ref)
      return describe()
    case 'continue':
      await orchestrator.continue(ref)
      return describe()
    case 'advance': {
      await orchestrator.resumeOrContinue(ref)
      const after = orchestrator.getStatus(ref)
      // A waiting label means a person has to act first. Say so; a silent success looks like a dead button.
      if (after?.status === 'blocked' && after.waitingLabel) {
        throw new Error(`waiting for a person (${after.waitingLabel}): answer it and remove that label on GitHub, then turn auto on`)
      }
      return describe()
    }
    case 'untrack':
      await orchestrator.untrack(ref)
      return 'no longer tracked'
    default:
      throw new Error(`unknown action ${String(request.action)}`)
  }
}
