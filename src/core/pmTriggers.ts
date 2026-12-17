import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { IssueRef } from './journal'
import type { IssueStatus } from './status'

/** The last status for which a PM session was auto-started, per issue. */
export interface PmTriggerState {
  version: 1
  issues: Record<string, { status: string; waiting?: string; stage?: string; at: string }>
}

export type PmTriggerDecision = 'trigger' | 'skip' | 'clear'

/**
 * Whether a view should start a PM session, skip it as already handled, or clear
 * the record because the issue left the human-action state. The waiting label is
 * part of the key: a new `waiting:decision` after an older `waiting:human` is a
 * new intervention even when the derived status is still `blocked`.
 */
export function pmTriggerDecision(
  previous: { status: string; waiting?: string; stage?: string; at?: string } | undefined,
  status: IssueStatus,
  /** When the stage last ended asking for an answer: a newer question than the one handled is a new intervention. */
  lastWaitAt?: string,
  /**
   * Look again at a wait handled this long ago (ms) and still open, when it waits on the team, not on a founder: an
   * answer given elsewhere (another issue, a thread) wakes nothing, and the item would wait for ever.
   */
  remind?: { afterMs: number; now: number },
): PmTriggerDecision {
  if (status.status !== 'human-review' && status.status !== 'blocked') return 'clear'
  if (
    previous?.status === status.status &&
    (previous.waiting ?? '') === (status.waitingLabel ?? '') &&
    (previous.stage ?? '') === (status.stage ?? '') &&
    !(lastWaitAt && previous.at && Date.parse(lastWaitAt) > Date.parse(previous.at))
  ) {
    if (remind && status.status === 'blocked' && previous.at && remind.now - Date.parse(previous.at) >= remind.afterMs) return 'trigger'
    return 'skip'
  }
  return 'trigger'
}

/** Only waiting labels listed by the project pipeline may be delegated to a PM. */
export function pmWaitingAllowed(pmWaiting: string[], status: IssueStatus): boolean {
  if (status.status !== 'blocked') return true
  return Boolean(status.waitingLabel && pmWaiting.includes(status.waitingLabel))
}

/** A stable, human-readable identity for one PM intervention. */
export function pmTriggerName(ref: IssueRef, status: IssueStatus, role: 'pm' | 'manager' | string = 'pm'): string {
  // Plain words, as the console says them (review, waiting), and the role that holds the session.
  const word = status.status === 'human-review' ? 'review' : status.status === 'blocked' ? 'waiting' : status.status
  const waiting = status.waitingLabel ?? ''
  return `${role === 'manager' ? 'TM' : 'PM'} · ${ref.repo}#${ref.number} · ${status.stage ?? word}${
    waiting ? ` · ${waiting}` : status.stage ? ` · ${word}` : ''
  }`
}

export function pmTriggersPath(root: string): string {
  return join(root, 'pm-triggers.json')
}

export async function readPmTriggers(root: string): Promise<PmTriggerState> {
  try {
    const raw = JSON.parse(await readFile(pmTriggersPath(root), 'utf8')) as Partial<PmTriggerState>
    return { version: 1, issues: raw.issues && typeof raw.issues === 'object' ? raw.issues : {} }
  } catch {
    return { version: 1, issues: {} }
  }
}

export async function writePmTriggers(root: string, state: PmTriggerState): Promise<void> {
  const file = pmTriggersPath(root)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(`${file}.tmp`, JSON.stringify(state, null, 2))
  await rename(`${file}.tmp`, file)
}

/**
 * A loop breaker: whether one more wake fits in the window (at most `max` per `windowMs`), and the times to keep.
 * A wait answered by the team again and again without progress is stopped instead of costing a session each time.
 */
export function nextWake(times: number[], now: number, max = 3, windowMs = 60 * 60_000): { allowed: boolean; times: number[] } {
  const recent = times.filter((at) => now - at < windowMs)
  if (recent.length >= max) return { allowed: false, times: recent }
  return { allowed: true, times: [...recent, now] }
}
