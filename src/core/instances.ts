import { appendFile, mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { IssueRef } from './journal'
import { stageStepId } from './pipelines'

/**
 * One execution of a worker's pipeline for one correlation key (docs/PIPELINES.md). Phase 1 records
 * them from what the existing runtime does; the owner is the only writer.
 */
export type InstanceState = 'running' | 'waiting' | 'done'

export interface PipelineInstance {
  id: string
  worker: string
  pipeline: string
  /** The correlation key: the issue, for the pipelines so far. */
  key: string
  state: InstanceState
  /** The step the instance is at, when known. */
  node?: string
  /** Why it is not running, in words for the console. */
  waitingFor?: string
  /** The session name the instance started, to tell whether it is still alive. */
  sessionName?: string
  /** The run of that session, to type into it or resume it. */
  runId?: string
  /** The Slack thread the instance is a conversation in. */
  slack?: { channel: string; threadTs: string }
  openedAt: string
  updatedAt: string
  endedAt?: string
}

export interface DesiredInstance {
  worker: string
  pipeline: string
  key: string
  state: 'running' | 'waiting'
  node?: string
  waitingFor?: string
  sessionName?: string
  runId?: string
  slack?: { channel: string; threadTs: string }
}

const keyOf = (ref: IssueRef): string => `${ref.owner}/${ref.repo}#${ref.number}`

export function instancesDir(root: string): string {
  return join(root, 'instances')
}

const safe = (value: string): string => value.replace(/[^A-Za-z0-9._-]+/g, '_')

async function writeInstance(root: string, instance: PipelineInstance): Promise<void> {
  const dir = instancesDir(root)
  await mkdir(dir, { recursive: true })
  const file = join(dir, `${instance.id}.json`)
  await writeFile(`${file}.tmp`, JSON.stringify(instance, null, 2))
  await rename(`${file}.tmp`, file)
}

export async function listInstances(root: string, only?: (file: string) => boolean): Promise<PipelineInstance[]> {
  let files: string[]
  try {
    files = await readdir(instancesDir(root))
  } catch {
    return []
  }
  const out: PipelineInstance[] = []
  // Thousands of ended instances are read on every check: a file is parsed again only when it changed.
  const seen = new Set<string>()
  for (const file of files.sort()) {
    if (!file.endsWith('.json') || (only && !only(file))) continue
    const path = join(instancesDir(root), file)
    seen.add(path)
    try {
      const info = await stat(path)
      const cached = parsed.get(path)
      if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) {
        out.push(structuredClone(cached.value))
        continue
      }
      const value = JSON.parse(await readFile(path, 'utf8')) as PipelineInstance
      parsed.set(path, { mtimeMs: info.mtimeMs, size: info.size, value })
      out.push(structuredClone(value))
    } catch {
      // A half-written or hand-edited file is skipped, not fatal.
    }
  }
  if (!only) for (const path of [...parsed.keys()]) if (path.startsWith(instancesDir(root)) && !seen.has(path)) parsed.delete(path)
  return out
}

const parsed = new Map<string, { mtimeMs: number; size: number; value: PipelineInstance }>()

/**
 * Opens the instance for (pipeline, key), or attaches to the one already open: there is never more than one
 * open instance per pipeline and key, so nothing is processed twice. A finished key starts a new instance.
 */
export async function openInstance(root: string, wanted: DesiredInstance, now = new Date()): Promise<PipelineInstance> {
  const base = `${safe(wanted.pipeline)}--${safe(wanted.key)}`
  // Only this pipeline and key's files: the folder holds thousands of ended instances.
  const same = (await listInstances(root, (file) => file === `${base}.json` || file.startsWith(`${base}--`))).filter(
    (instance) => instance.pipeline === wanted.pipeline && instance.key === wanted.key,
  )
  let open = same.find((instance) => instance.state !== 'done')
  // A collaborator's item closed a moment ago and wanted again is the same work coming back (its status was not read
  // for one check): it reopens instead of starting a new instance each time.
  if (!open && wanted.sessionName === undefined) {
    const last = same.filter((instance) => instance.endedAt).sort((a, b) => (b.endedAt as string).localeCompare(a.endedAt as string))[0]
    if (last && now.getTime() - Date.parse(last.endedAt as string) < REOPEN_WITHIN_MS) {
      const { endedAt: _ended, ...rest } = last
      open = { ...rest, state: wanted.state }
    }
  }
  const stamp = now.toISOString()
  const suffix = (id: string): number => Number(/--(\d+)$/.exec(id.slice(base.length))?.[1] ?? 1)
  const nextNumber = same.length ? Math.max(...same.map((instance) => suffix(instance.id))) + 1 : 1
  const next: PipelineInstance = open
    ? { ...open, worker: wanted.worker }
    : { id: nextNumber > 1 ? `${base}--${nextNumber}` : base, worker: wanted.worker, pipeline: wanted.pipeline, key: wanted.key, state: wanted.state, openedAt: stamp, updatedAt: stamp }
  next.state = wanted.state
  for (const field of ['node', 'waitingFor', 'sessionName', 'runId', 'slack'] as const) {
    if (wanted[field] !== undefined) (next as unknown as Record<string, unknown>)[field] = wanted[field]
    else if (!open || (field !== 'runId' && field !== 'slack')) delete next[field]
  }
  const before = open ? same.find((instance) => instance.id === open?.id) : undefined
  if (!before || JSON.stringify({ ...before, updatedAt: '' }) !== JSON.stringify({ ...next, updatedAt: '' })) {
    next.updatedAt = stamp
    await writeInstance(root, next)
  }
  return next
}

/** How soon a closed collaborator instance is reopened rather than replaced. */
export const REOPEN_WITHIN_MS = 30 * 60 * 1000
/** Ended instances are moved out of the folder after this long (and older repeats of one key after an hour). */
export const ARCHIVE_ENDED_AFTER_MS = 7 * 24 * 60 * 60 * 1000

/**
 * Keeps the instances folder small, as every check reads it: an ended instance older than a week, and every ended
 * instance of a pipeline and key but the newest once it is an hour old, are appended to `instances-archive.jsonl` in
 * the journal and removed. Open instances are never touched. Returns how many were archived.
 */
export async function archiveEndedInstances(root: string, now = new Date()): Promise<number> {
  const all = await listInstances(root)
  const newest = new Map<string, string>()
  for (const instance of all) {
    if (instance.state !== 'done') continue
    const group = `${instance.pipeline}\u0000${instance.key}`
    const at = instance.endedAt ?? instance.updatedAt
    if ((newest.get(group) ?? '') < at) newest.set(group, at)
  }
  const out: PipelineInstance[] = []
  for (const instance of all) {
    if (instance.state !== 'done') continue
    const at = Date.parse(instance.endedAt ?? instance.updatedAt)
    const age = now.getTime() - at
    const repeat = newest.get(`${instance.pipeline}\u0000${instance.key}`) !== (instance.endedAt ?? instance.updatedAt)
    if (age > ARCHIVE_ENDED_AFTER_MS || (repeat && age > 60 * 60 * 1000)) out.push(instance)
  }
  if (!out.length) return 0
  await appendFile(join(root, 'instances-archive.jsonl'), out.map((instance) => JSON.stringify(instance)).join('\n') + '\n')
  for (const instance of out) await unlink(join(instancesDir(root), `${instance.id}.json`)).catch(() => undefined)
  return out.length
}

/** Makes the open instances of one pipeline equal `desired`: opens new ones, updates changed ones, closes the rest. */
export async function syncInstances(root: string, pipeline: string, desired: DesiredInstance[], now = new Date()): Promise<void> {
  const wantedKeys = new Set(desired.map((entry) => entry.key))
  for (const entry of desired) await openInstance(root, entry, now)
  for (const instance of await listInstances(root)) {
    if (instance.pipeline !== pipeline || instance.state === 'done' || wantedKeys.has(instance.key)) continue
    const stamp = now.toISOString()
    const { waitingFor: _waiting, ...rest } = instance
    await writeInstance(root, { ...rest, state: 'done', updatedAt: stamp, endedAt: stamp })
  }
}

/** What each collaborator holds as `issue-lifecycle` instances: running when a session is alive, else waiting and why. */
export function collaboratorDesired(
  workers: { name: string; role: string; active: IssueRef[] }[],
  statusOf: (key: string) => { status: string; stage?: string; waitingLabel?: string } | undefined,
  /** The pipeline an issue of this collaborator belongs to; `issue-lifecycle` when not told. */
  pipelineOf: (worker: string, ref: IssueRef) => string = () => 'issue-lifecycle',
): DesiredInstance[] {
  const out: DesiredInstance[] = []
  for (const worker of workers) {
    if (worker.role !== 'issues') continue
    for (const ref of worker.active) {
      const key = keyOf(ref)
      const status = statusOf(key)
      if (!status) continue
      const running = status.status === 'running'
      out.push({
        worker: worker.name,
        pipeline: pipelineOf(worker.name, ref),
        key,
        state: running ? 'running' : 'waiting',
        ...(status.stage ? { node: stageStepId(status.stage) } : {}),
        ...(running ? {} : { waitingFor: status.waitingLabel ? `${status.status}: ${status.waitingLabel}` : status.status }),
      })
    }
  }
  return out
}

/** How many sessions the worker's pipeline has running right now, not counting the instance for `exceptKey`. */
export function runningCount(instances: PipelineInstance[], worker: string, pipeline: string, exceptKey?: string): number {
  return instances.filter(
    (instance) =>
      instance.worker === worker &&
      instance.pipeline === pipeline &&
      instance.state === 'running' &&
      instance.sessionName !== undefined &&
      instance.key !== exceptKey,
  ).length
}

/**
 * Closes the queued instance of a key: one that waited for a free slot and never started a session. Called when
 * the issue leaves the state that queued it. The collaborators' `issue-lifecycle` instances are never queued.
 */
/** The instances of one key, reading only the files named after it (`<pipeline>--<key>[--n].json`). */
export async function listInstancesFor(root: string, key: string): Promise<PipelineInstance[]> {
  const name = safe(key)
  return (await listInstances(root, (file) => file.endsWith(`--${name}.json`) || file.includes(`--${name}--`))).filter((instance) => instance.key === key)
}

export async function closeQueuedInstances(root: string, key: string, now = new Date()): Promise<void> {
  for (const instance of await listInstancesFor(root, key)) {
    if (instance.key !== key || instance.state !== 'waiting' || instance.sessionName !== undefined || instance.pipeline === 'issue-lifecycle') continue
    const stamp = now.toISOString()
    const { waitingFor: _waiting, ...rest } = instance
    await writeInstance(root, { ...rest, state: 'done', updatedAt: stamp, endedAt: stamp })
  }
}

/** Closes one instance (its session ended and there is nothing to come back to). */
export async function closeInstance(root: string, id: string, now = new Date()): Promise<void> {
  const instance = (await listInstances(root)).find((entry) => entry.id === id)
  if (!instance || instance.state === 'done') return
  const stamp = now.toISOString()
  const { waitingFor: _waiting, ...rest } = instance
  await writeInstance(root, { ...rest, state: 'done', updatedAt: stamp, endedAt: stamp })
}
