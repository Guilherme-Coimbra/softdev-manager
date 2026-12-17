import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { StageDefaults } from './config'
import type { RunMeta } from './status'

export interface IssueEntry {
  tracked: boolean
  paused: boolean
  pausedFor?: 'usage-limit'
  title: string
  overrides: Record<string, StageDefaults>
  /** GitHub state and labels observed at the last poll, for local audit and UI. */
  state?: 'OPEN' | 'CLOSED'
  labels?: string[]
  /** GitHub issue type (Feature, Task, Bug, …). */
  type?: string
  /** The last pipeline stage label seen on the issue, before a session removed it. */
  lastStage?: string
  /** The newest issue comment already handed to a waiting holder's session (its createdAt). */
  wokenAt?: string
  /** The two stage labels the Team Manager was already told about. */
  invalidNoted?: string
  /** Held by an open blocker with no stage label (its stage handed off as blocked): the stage label comes back when it frees. */
  heldWithoutStage?: string
  /** Slack messages for the item's next session (sent while a stage ran, or after it handed off), oldest first. */
  slackNotes?: { at: string; from: string; text: string }[]
}

export interface TrackedIssue {
  owner: string
  repo: string
  number: number
  entry: IssueEntry
}

export interface IssueRef {
  owner: string
  repo: string
  number: number
}

export interface RunList {
  runs: RunMeta[]
  warnings: string[]
}

export interface TrackedIssueList {
  issues: TrackedIssue[]
  warnings: string[]
}

/** `$XDG_DATA_HOME/softdev-manager/` (`~/.local/share/softdev-manager/` when unset). */
export function resolveJournalRoot(
  env: Record<string, string | undefined> = process.env,
  home: string = homedir(),
): string {
  const base = env.XDG_DATA_HOME ?? join(home, '.local', 'share')
  return join(base, 'softdev-manager')
}

export function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

/** `<UTC start as YYYYMMDDTHHMMSSZ>-<stage name lowercased, non-alphanumerics → "-">`. */
export function runIdFor(startedAt: Date, stageName: string | undefined): string {
  const iso = startedAt.toISOString()
  const stamp = `${iso.slice(0, 19).replace(/[-:]/g, '')}Z`
  return `${stamp}-${stageName === undefined ? 'generic' : slugify(stageName)}`
}

async function writeAtomic(file: string, contents: string): Promise<void> {
  const tmp = `${file}.tmp`
  await writeFile(tmp, contents)
  await rename(tmp, file)
}

async function readJson(file: string): Promise<unknown> {
  return JSON.parse(await readFile(file, 'utf8'))
}

/** Read/write of the journal (§5). Every write is whole-file: `<file>.tmp` then rename. */
export class Journal {
  constructor(readonly root: string) {}

  issueDir(owner: string, repo: string, number: number): string {
    return join(this.root, 'issues', owner, repo, String(number))
  }

  issuePath(owner: string, repo: string, number: number): string {
    return join(this.issueDir(owner, repo, number), 'issue.json')
  }

  runDir(owner: string, repo: string, number: number, runId: string): string {
    return join(this.issueDir(owner, repo, number), 'runs', runId)
  }

  metaPath(owner: string, repo: string, number: number, runId: string): string {
    return join(this.runDir(owner, repo, number, runId), 'meta.json')
  }

  streamPath(owner: string, repo: string, number: number, runId: string): string {
    return join(this.runDir(owner, repo, number, runId), 'stream.jsonl')
  }

  stderrPath(owner: string, repo: string, number: number, runId: string): string {
    return join(this.runDir(owner, repo, number, runId), 'stderr.log')
  }

  genericDir(runId: string): string {
    return join(this.root, 'generic', runId)
  }

  genericMetaPath(runId: string): string {
    return join(this.genericDir(runId), 'meta.json')
  }

  async readIssue(owner: string, repo: string, number: number): Promise<IssueEntry | undefined> {
    try {
      const parsed = (await readJson(this.issuePath(owner, repo, number))) as Partial<IssueEntry>
      return {
        tracked: parsed.tracked === true,
        paused: parsed.paused === true,
        ...(parsed.paused === true && parsed.pausedFor === 'usage-limit' ? { pausedFor: parsed.pausedFor } : {}),
        title: parsed.title ?? '',
        overrides: parsed.overrides ?? {},
        ...(parsed.state === 'OPEN' || parsed.state === 'CLOSED' ? { state: parsed.state } : {}),
        ...(Array.isArray(parsed.labels) ? { labels: parsed.labels.filter((label): label is string => typeof label === 'string') } : {}),
        ...(typeof parsed.type === 'string' && parsed.type ? { type: parsed.type } : {}),
        ...(typeof parsed.lastStage === 'string' && parsed.lastStage ? { lastStage: parsed.lastStage } : {}),
        ...(typeof parsed.wokenAt === 'string' && parsed.wokenAt ? { wokenAt: parsed.wokenAt } : {}),
        ...(typeof parsed.invalidNoted === 'string' && parsed.invalidNoted ? { invalidNoted: parsed.invalidNoted } : {}),
        ...(typeof parsed.heldWithoutStage === 'string' && parsed.heldWithoutStage ? { heldWithoutStage: parsed.heldWithoutStage } : {}),
        ...(Array.isArray(parsed.slackNotes) && parsed.slackNotes.length ? { slackNotes: parsed.slackNotes as { at: string; from: string; text: string }[] } : {}),
      }
    } catch {
      return undefined
    }
  }

  async writeIssue(owner: string, repo: string, number: number, entry: IssueEntry): Promise<void> {
    await mkdir(this.issueDir(owner, repo, number), { recursive: true })
    await writeAtomic(
      this.issuePath(owner, repo, number),
      JSON.stringify(
        {
          tracked: entry.tracked,
          paused: entry.paused,
          ...(entry.paused && entry.pausedFor ? { pausedFor: entry.pausedFor } : {}),
          title: entry.title,
          overrides: entry.overrides,
          ...(entry.state !== undefined ? { state: entry.state } : {}),
          ...(entry.labels !== undefined ? { labels: entry.labels } : {}),
          ...(entry.type ? { type: entry.type } : {}),
          ...(entry.lastStage ? { lastStage: entry.lastStage } : {}),
          ...(entry.wokenAt ? { wokenAt: entry.wokenAt } : {}),
          ...(entry.invalidNoted ? { invalidNoted: entry.invalidNoted } : {}),
          ...(entry.heldWithoutStage ? { heldWithoutStage: entry.heldWithoutStage } : {}),
          ...(entry.slackNotes?.length ? { slackNotes: entry.slackNotes } : {}),
        },
        null,
        2,
      ),
    )
  }

  /** Finds every `issue.json` with `tracked: true` across repos. */
  async listTrackedIssues(): Promise<TrackedIssueList> {
    const issues: TrackedIssue[] = []
    const warnings: string[] = []
    for (const ref of await this.listIssueRefs(warnings)) {
      const entry = await this.readIssue(ref.owner, ref.repo, ref.number)
      if (!entry) {
        warnings.push(`skipped issue ${ref.owner}/${ref.repo}#${ref.number}: unreadable issue.json`)
        continue
      }
      if (entry.tracked) issues.push({ ...ref, entry })
    }
    return { issues, warnings }
  }

  async listIssueRefs(warnings: string[] = []): Promise<IssueRef[]> {
    const refs: IssueRef[] = []
    const issuesRoot = join(this.root, 'issues')
    for (const owner of await listDir(issuesRoot, warnings)) {
      for (const repo of await listDir(join(issuesRoot, owner), warnings)) {
        for (const number of await listDir(join(issuesRoot, owner, repo), warnings)) {
          const parsed = Number(number)
          if (!Number.isInteger(parsed)) continue
          refs.push({ owner, repo, number: parsed })
        }
      }
    }
    return refs
  }

  /** A run id that is free (two runs of one stage can start inside the same second). */
  private freeRunId(base: string, taken: (runId: string) => boolean): string {
    if (!taken(base)) return base
    for (let suffix = 2; ; suffix++) {
      const candidate = `${base}-${suffix}`
      if (!taken(candidate)) return candidate
    }
  }

  /** Creates the run directory and `meta.json` (with the derived `runId`). */
  async createRun(ref: IssueRef, meta: Omit<RunMeta, 'runId'>): Promise<RunMeta> {
    const runId = this.freeRunId(runIdFor(new Date(meta.startedAt), meta.stage), (candidate) =>
      existsSync(this.runDir(ref.owner, ref.repo, ref.number, candidate)),
    )
    const withId: RunMeta = { ...meta, runId }
    const dir = this.runDir(ref.owner, ref.repo, ref.number, runId)
    // Build the run folder under a temporary name, then rename it into place, so
    // a concurrent reader never sees a run folder without its meta.json.
    const staging = `${dir}.building`
    await mkdir(staging, { recursive: true })
    try {
      await writeAtomic(join(staging, 'meta.json'), JSON.stringify(withId, null, 2))
      if (withId.kind === 'headless') {
        await writeFile(join(staging, 'stream.jsonl'), '')
        await writeFile(join(staging, 'stderr.log'), '')
      }
      await rename(staging, dir)
    } catch (err) {
      await rm(staging, { recursive: true, force: true })
      throw err
    }
    return withId
  }

  async createGenericRun(meta: Omit<RunMeta, 'runId' | 'stage'>): Promise<RunMeta> {
    const runId = this.freeRunId(runIdFor(new Date(meta.startedAt), undefined), (candidate) =>
      existsSync(this.genericDir(candidate)),
    )
    const withId: RunMeta = { ...meta, runId }
    const dir = this.genericDir(runId)
    const staging = `${dir}.building`
    await mkdir(staging, { recursive: true })
    try {
      await writeAtomic(join(staging, 'meta.json'), JSON.stringify(withId, null, 2))
      await rename(staging, dir)
    } catch (err) {
      await rm(staging, { recursive: true, force: true })
      throw err
    }
    return withId
  }

  async updateRun(ref: IssueRef, runId: string, patch: Partial<RunMeta>): Promise<RunMeta> {
    const path = this.metaPath(ref.owner, ref.repo, ref.number, runId)
    const current = (await readJson(path)) as RunMeta
    const merged: RunMeta = { ...current, ...patch }
    await writeAtomic(path, JSON.stringify(merged, null, 2))
    return merged
  }

  async updateGenericRun(runId: string, patch: Partial<RunMeta>): Promise<RunMeta> {
    const path = this.genericMetaPath(runId)
    const current = (await readJson(path)) as RunMeta
    const merged: RunMeta = { ...current, ...patch }
    await writeAtomic(path, JSON.stringify(merged, null, 2))
    return merged
  }

  /** All runs of one issue, oldest first; a corrupt `meta.json` is skipped with a warning. */
  async listRuns(ref: IssueRef): Promise<RunList> {
    const runs: RunMeta[] = []
    const warnings: string[] = []
    const runsRoot = join(this.issueDir(ref.owner, ref.repo, ref.number), 'runs')
    for (const runId of await listDir(runsRoot, warnings)) {
      const path = this.metaPath(ref.owner, ref.repo, ref.number, runId)
      try {
        runs.push((await readJson(path)) as RunMeta)
      } catch (err) {
        warnings.push(`skipped run ${runId}: ${(err as Error).message}`)
      }
    }
    runs.sort(
      (a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt) || a.runId.localeCompare(b.runId),
    )
    return { runs, warnings }
  }

  /** Every generic session, oldest first. */
  async listGenericRuns(): Promise<RunList> {
    const runs: RunMeta[] = []
    const warnings: string[] = []
    for (const runId of await listDir(join(this.root, 'generic'), warnings)) {
      try {
        runs.push((await readJson(this.genericMetaPath(runId))) as RunMeta)
      } catch (err) {
        warnings.push(`skipped generic session ${runId}: ${(err as Error).message}`)
      }
    }
    runs.sort(
      (a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt) || a.runId.localeCompare(b.runId),
    )
    return { runs, warnings }
  }

  async readRun(ref: IssueRef, runId: string): Promise<RunMeta> {
    return (await readJson(this.metaPath(ref.owner, ref.repo, ref.number, runId))) as RunMeta
  }

  async readGenericRun(runId: string): Promise<RunMeta> {
    return (await readJson(this.genericMetaPath(runId))) as RunMeta
  }

  async readStream(ref: IssueRef, runId: string): Promise<string> {
    try {
      return await readFile(this.streamPath(ref.owner, ref.repo, ref.number, runId), 'utf8')
    } catch {
      return ''
    }
  }

  /** Deletes an issue's journal folder ("Remove from list"). */
  async removeIssue(ref: IssueRef): Promise<void> {
    await rm(this.issueDir(ref.owner, ref.repo, ref.number), { recursive: true, force: true })
  }

  async removeGenericRun(runId: string): Promise<void> {
    await rm(this.genericDir(runId), { recursive: true, force: true })
  }
}

async function listDir(dir: string, warnings: string[] = []): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true })
    return entries
      .filter((entry) => entry.isDirectory() && !entry.name.endsWith('.building'))
      .map((entry) => entry.name)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
    warnings.push(`cannot read ${dir}: ${(err as Error).message}`)
    return []
  }
}
