import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { withFileLock } from './fileLock'
import type { IssueRef } from './journal'

/**
 * A local lease on one issue so several workers in the same project never pick
 * the same work. Claims are advisory to the owner (which remains the only
 * process that starts a session) and expire if their worker disappears.
 */
export interface IssueClaim {
  version: 1
  issue: string
  worker: string
  role: string
  project: string
  claimedAt: string
  expiresAt: string
}

export const DEFAULT_CLAIM_LEASE_MS = 10 * 60_000

const SAFE = /^[A-Za-z0-9_.-]+$/

export function issueKey(ref: IssueRef): string {
  return `${ref.owner}/${ref.repo}#${ref.number}`
}

export function claimPath(root: string, ref: IssueRef): string {
  if (
    !SAFE.test(ref.owner) ||
    !SAFE.test(ref.repo) ||
    ref.owner === '.' ||
    ref.owner === '..' ||
    ref.repo === '.' ||
    ref.repo === '..'
  ) {
    throw new Error('invalid issue reference for a claim')
  }
  return join(root, 'claims', ref.owner, ref.repo, `${ref.number}.json`)
}

async function readClaimFile(path: string): Promise<IssueClaim | undefined> {
  try {
    const claim = JSON.parse(await readFile(path, 'utf8')) as IssueClaim
    return claim?.version === 1 && typeof claim.worker === 'string' && typeof claim.expiresAt === 'string'
      ? claim
      : undefined
  } catch {
    return undefined
  }
}

async function writeClaim(path: string, claim: IssueClaim): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(`${path}.tmp`, JSON.stringify(claim, null, 2))
  await rename(`${path}.tmp`, path)
}

/** Serializes claim changes for one issue across worker processes. */
async function withLock<T>(path: string, fn: () => Promise<T>): Promise<T> {
  return withFileLock(path, fn, 'claim')
}

export async function readClaim(root: string, ref: IssueRef): Promise<IssueClaim | undefined> {
  return readClaimFile(claimPath(root, ref))
}

/** True when another worker holds an unexpired claim. */
export async function claimedByOther(
  root: string,
  ref: IssueRef,
  worker: string,
  now: Date = new Date(),
): Promise<boolean> {
  const claim = await readClaim(root, ref)
  return Boolean(claim && claim.worker !== worker && Date.parse(claim.expiresAt) > now.getTime())
}

export interface ClaimOwner {
  worker: string
  role: string
  project: string
}

/** Creates or renews this worker's claim. False when another worker holds it. */
export async function acquireClaim(
  root: string,
  ref: IssueRef,
  owner: ClaimOwner,
  leaseMs: number = DEFAULT_CLAIM_LEASE_MS,
): Promise<boolean> {
  const path = claimPath(root, ref)
  return withLock(path, async () => {
    const existing = await readClaimFile(path)
    const now = Date.now()
    if (existing && existing.worker !== owner.worker && Date.parse(existing.expiresAt) > now) return false
    await writeClaim(path, {
      version: 1,
      issue: issueKey(ref),
      worker: owner.worker,
      role: owner.role,
      project: owner.project,
      claimedAt: existing?.worker === owner.worker ? existing.claimedAt : new Date(now).toISOString(),
      expiresAt: new Date(now + leaseMs).toISOString(),
    })
    return true
  })
}

/** Extends a claim only while this worker still owns it. */
export async function renewClaim(
  root: string,
  ref: IssueRef,
  worker: string,
  leaseMs: number = DEFAULT_CLAIM_LEASE_MS,
): Promise<boolean> {
  const path = claimPath(root, ref)
  return withLock(path, async () => {
    const existing = await readClaimFile(path)
    if (!existing || existing.worker !== worker) return false
    const now = Date.now()
    await writeClaim(path, {
      ...existing,
      expiresAt: new Date(now + leaseMs).toISOString(),
    })
    return true
  })
}

/** Drops a claim only if this worker still owns it. */
export async function releaseClaim(root: string, ref: IssueRef, worker: string): Promise<void> {
  const path = claimPath(root, ref)
  await withLock(path, async () => {
    const existing = await readClaimFile(path)
    if (existing?.worker === worker) await rm(path, { force: true })
  })
}
