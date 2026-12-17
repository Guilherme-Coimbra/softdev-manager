import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

/**
 * What a Team Manager should look at, found by code and not by a model: a session is started only when one of these
 * is true, and each one is shown once (for the state the issue is in), so an unchanged team costs nothing.
 *
 * - **new issue**: an issue opened since the last look (the company's rules say what a new issue answers and who
 *   decides whether the sprint needs it);
 * - **stuck**: an item in a stage with no change on the issue for `stuckMs`;
 * - **waiting long**: an item marked as waiting with no change for `waitingMs`;
 * - **waiting changed**: an item marked as waiting that no Contributor holds changed since the last look (someone
 *   answered on the issue: a Contributor's own wait is woken by its comments, a Team Manager's is not).
 *
 * The daily note is a clock, not a signal: once a day after the team's hour (`dailyNoteDue`).
 */
export type SignalKind = 'new-issue' | 'stuck' | 'waiting-long' | 'waiting-changed'

export interface SignalIssue {
  repo: string
  number: number
  title: string
  labels: string[]
  updatedAt?: string
}

export interface TeamSignal {
  kind: SignalKind
  /** owner/repo#n */
  key: string
  title: string
  /** Shown once: the same id never fires again. */
  id: string
  why: string
}

export interface TeamSignalState {
  /** Highest issue number seen per repository: anything above it is new. */
  seenMax?: Record<string, number>
  /** Ids of signals already shown, newest last. */
  noted?: string[]
  firedAt?: string
  day?: string
  fired?: number
  /** Local date (YYYY-MM-DD) of the last daily note asked for. */
  dailyNote?: string
  /** Waiting items nobody holds: the issue's update time when last looked at. */
  waitSeen?: Record<string, string>
}

export const STUCK_MS = 3 * 24 * 60 * 60 * 1000
export const WAITING_MS = 24 * 60 * 60 * 1000
/** A changed waiting item is shown once it has been quiet this long (an answer is often a few comments). */
export const SETTLE_MS = 10 * 60 * 1000
export const SIGNALS_MIN_GAP_MS = 60 * 60 * 1000
export const SIGNALS_DAILY_CAP = 6
const NOTED_LIMIT = 1000
/** At most this many in one session; the rest come in the next one. */
export const SIGNALS_PER_SESSION = 10

export interface FindSignalsInput {
  issues: SignalIssue[]
  /** Repositories looked at, also those with no open issue (so a first look records where they start). */
  repos: string[]
  stageLabels: Set<string>
  waitingLabels: Set<string>
  last?: TeamSignalState
  now: Date
  stuckMs?: number
  waitingMs?: number
  /** owner/repo#n held by a Contributor: their waits are woken by comments, not by these signals. */
  held?: Set<string>
  settleMs?: number
}

export function findSignals(input: FindSignalsInput): { signals: TeamSignal[]; seenMax: Record<string, number>; waitSeen: Record<string, string> } {
  const noted = new Set(input.last?.noted ?? [])
  const before = input.last?.seenMax ?? {}
  const seenMax: Record<string, number> = { ...before }
  const signals: TeamSignal[] = []
  const lastSeen = input.last?.waitSeen ?? {}
  const waitSeen: Record<string, string> = {}
  const age = (issue: SignalIssue): number => (issue.updatedAt ? input.now.getTime() - Date.parse(issue.updatedAt) : 0)
  const days = (ms: number): string => `${Math.floor(ms / 86_400_000)} day(s)`
  for (const repo of input.repos) seenMax[repo] = Math.max(seenMax[repo] ?? 0, ...input.issues.filter((issue) => issue.repo === repo).map((issue) => issue.number))
  for (const issue of [...input.issues].sort((a, b) => a.repo.localeCompare(b.repo) || a.number - b.number)) {
    const key = `${issue.repo}#${issue.number}`
    const push = (kind: SignalKind, id: string, why: string) => {
      if (!noted.has(id)) signals.push({ kind, key, title: issue.title, id, why })
    }
    // A repository seen for the first time only records where it starts: its existing issues are not new.
    if (before[issue.repo] !== undefined && issue.number > before[issue.repo]) push('new-issue', `new:${key}`, 'opened since the last look')
    const waiting = issue.labels.some((label) => input.waitingLabels.has(label))
    const staged = issue.labels.some((label) => input.stageLabels.has(label))
    if (waiting && !input.held?.has(key) && issue.updatedAt) {
      const before = lastSeen[key]
      // First seen: only where it starts. Changed and quiet: shown once; not quiet yet: looked at again next time.
      if (before === undefined) waitSeen[key] = issue.updatedAt
      else if (before !== issue.updatedAt && age(issue) >= (input.settleMs ?? SETTLE_MS)) {
        push('waiting-changed', `changed:${key}:${issue.updatedAt}`, 'waiting, and the issue changed since the last look: read the new comments and go on if it was answered')
        waitSeen[key] = before
      } else waitSeen[key] = before
    }
    if (waiting && age(issue) >= (input.waitingMs ?? WAITING_MS)) push('waiting-long', `waiting:${key}:${issue.updatedAt}`, `waiting with no change for ${days(age(issue))}`)
    else if (staged && !waiting && age(issue) >= (input.stuckMs ?? STUCK_MS)) push('stuck', `stuck:${key}:${issue.updatedAt}`, `in a stage with no change for ${days(age(issue))}`)
  }
  return { signals, seenMax, waitSeen }
}

/** Whether to start a session now for these signals: there are some, and the gap and the daily cap allow it. */
export function signalsDecision(signals: TeamSignal[], last: TeamSignalState | undefined, now: Date, minGapMs = SIGNALS_MIN_GAP_MS, dailyCap = SIGNALS_DAILY_CAP): 'fire' | 'none' | 'rest' {
  if (!signals.length) return 'none'
  if (last?.firedAt && now.getTime() - Date.parse(last.firedAt) < minGapMs) return 'rest'
  if (last?.day === dayOf(now) && (last.fired ?? 0) >= dailyCap) return 'rest'
  return 'fire'
}

export function afterFiring(last: TeamSignalState | undefined, shown: TeamSignal[], seenMax: Record<string, number>, now: Date, waitSeen?: Record<string, string>): TeamSignalState {
  const day = dayOf(now)
  const noted = [...(last?.noted ?? []), ...shown.map((signal) => signal.id)].slice(-NOTED_LIMIT)
  const seen = { ...(waitSeen ?? last?.waitSeen ?? {}) }
  for (const signal of shown) if (signal.kind === 'waiting-changed') seen[signal.key] = signal.id.slice(`changed:${signal.key}:`.length)
  return { ...last, seenMax, noted, waitSeen: seen, firedAt: now.toISOString(), day, fired: last?.day === day ? (last.fired ?? 0) + 1 : 1 }
}

/**
 * The signals one session takes, and how far "seen" may move: a new issue not shown yet stays new for the next look.
 * When the look is deferred (`rest`), only repositories seen for the first time record where they start.
 */
export function takeBatch(
  signals: TeamSignal[],
  seenMax: Record<string, number>,
  last: TeamSignalState | undefined,
  decision: 'fire' | 'none' | 'rest',
  limit = SIGNALS_PER_SESSION,
): { shown: TeamSignal[]; seenMax: Record<string, number> } {
  const before = last?.seenMax ?? {}
  if (decision === 'rest') {
    const firstSeen = Object.fromEntries(Object.entries(seenMax).filter(([repo]) => before[repo] === undefined))
    return { shown: [], seenMax: { ...before, ...firstSeen } }
  }
  const shown = signals.slice(0, limit)
  const kept = { ...seenMax }
  for (const signal of signals.slice(limit)) {
    if (signal.kind !== 'new-issue') continue
    const [repo, number] = signal.key.split('#')
    kept[repo] = Math.min(kept[repo], Number(number) - 1)
  }
  return { shown, seenMax: kept }
}

/** The text a session gets: one line per signal. */
export function signalLines(signals: TeamSignal[]): string {
  return signals.map((signal) => `- ${signal.key} "${signal.title}": ${signal.why}`).join('\n')
}

/**
 * Whether the daily note is due: after `at` (HH:MM, local time) on a day it was not asked for yet. `at` false or
 * empty turns it off.
 */
export function dailyNoteDue(at: string | false | undefined, last: TeamSignalState | undefined, now: Date): boolean {
  if (!at) return false
  const match = /^(\d{1,2}):(\d{2})$/.exec(at)
  if (!match) return false
  const minutes = now.getHours() * 60 + now.getMinutes()
  if (minutes < Number(match[1]) * 60 + Number(match[2])) return false
  return last?.dailyNote !== localDay(now)
}

export const DEFAULT_DAILY_NOTE_AT = '09:00'
/** The Project Manager's daily look at the sprints. */
export const DEFAULT_DAILY_LOOK_AT = '08:30'

export function localDay(now: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

const dayOf = (now: Date): string => now.toISOString().slice(0, 10)

const fileOf = (root: string): string => join(root, 'connectors', 'team-signals.json')

export async function readTeamSignals(root: string): Promise<Record<string, TeamSignalState>> {
  try {
    const parsed = JSON.parse(await readFile(fileOf(root), 'utf8')) as { teams?: Record<string, TeamSignalState> }
    return parsed.teams ?? {}
  } catch {
    return {}
  }
}

export async function writeTeamSignals(root: string, teams: Record<string, TeamSignalState>): Promise<void> {
  const file = fileOf(root)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(`${file}.${process.pid}.tmp`, JSON.stringify({ teams }))
  await rename(`${file}.${process.pid}.tmp`, file)
}
