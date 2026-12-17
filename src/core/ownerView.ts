import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { IssueDependency, StatusColor, StatusKind, TimelineEntry } from './status'

/**
 * The owner's effective view of each journal issue, published for read-only
 * consumers such as the local console. GitHub labels alone cannot say why an
 * issue is deferred (a full WIP column), paused by the user, or waiting on a
 * stale run; the owner knows, so it writes this snapshot after every poll.
 */
export interface OwnerIssueView {
  issue: string
  title?: string
  tracked: boolean
  /** The auto-follow toggle is off; the current run may still be finishing. */
  paused?: boolean
  status: StatusKind
  color: StatusColor
  /** A live stage run already wrote its handoff label; the process is still finishing. */
  handoff?: { at: string; to: string }
  stage?: string
  waitingLabel?: string
  reason?: string
  message?: string
  attempt?: number
  quiet?: boolean
  runId?: string
  /** Native GitHub issues that still block this one. */
  blockers?: string[]
  dependencies?: IssueDependency[]
  dependencyError?: string
  warning?: string
  lastPollAt?: string
  /** Stage history from handoff comments and local runs, for the console pipeline. */
  timeline?: TimelineEntry[]
}

export interface OwnerView {
  version: 1
  at: string
  pid: number
  issues: OwnerIssueView[]
}

const pathFor = (root: string): string => join(root, 'owner-view.json')

export async function writeOwnerView(root: string, view: OwnerView): Promise<void> {
  await mkdir(root, { recursive: true })
  const path = pathFor(root)
  await writeFile(`${path}.tmp`, JSON.stringify(view, null, 2))
  await rename(`${path}.tmp`, path)
}

export async function readOwnerView(root: string): Promise<OwnerView | undefined> {
  try {
    const view = JSON.parse(await readFile(pathFor(root), 'utf8')) as OwnerView
    return view?.version === 1 && Array.isArray(view.issues) ? view : undefined
  } catch {
    return undefined
  }
}
