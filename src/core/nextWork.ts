import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

/**
 * When to wake a team's Team Manager to choose more work. The issues are the signal, not idle sessions (a
 * Contributor between two issues looks idle): the Team Manager is asked when fewer items are marked as next work and
 * not yet picked than the team has Contributors on, and ahead of time when a Contributor's last item reaches the last
 * stage before ready for review while fewer than about `perContributor` items each are marked (a small queue, so
 * nobody waits for the next ask). It is not asked again while the work it could choose from is
 * unchanged (it answered that there is nothing more). An ask that gave work (an item was handed out after it) is never
 * limited; only asks that gave nothing count
 * toward the gap and the daily cap. An ask gave work when the Team Manager handed an item out after it, or a
 * Contributor started (through Slack or the app) an item marked after it.
 */
export interface NextWorkTeamState {
  firedAt?: string
  /** The pool of work the Team Manager could choose from when it was last asked. */
  fingerprint?: string
  day?: string
  /** Asks today that gave no work. */
  fired?: number
}

export interface NextWorkInput {
  unpicked: number
  contributorsOn: number
  fingerprint: string
  now: Date
  last?: NextWorkTeamState
  minGapMs?: number
  dailyCap?: number
  recheckMs?: number
  /** Whether an item was handed out after the last ask: that ask gave work. */
  gaveWork?: boolean
  /** Contributors whose last active item is at the last stage before ready for review. */
  finishing?: number
  /** Items to keep marked per Contributor when asking ahead (team setting `nextWorkPerContributor`). */
  perContributor?: number
}

export const NEXT_WORK_MIN_GAP_MS = 60 * 60 * 1000
export const NEXT_WORK_DAILY_CAP = 12
export const NEXT_WORK_RECHECK_MS = 24 * 60 * 60 * 1000
export const NEXT_WORK_PER_CONTRIBUTOR = 2

export function nextWorkDecision(input: NextWorkInput): 'fire' | 'enough' | 'rest' {
  if (input.contributorsOn === 0) return 'enough'
  const short = input.unpicked < input.contributorsOn
  const ahead = (input.finishing ?? 0) > 0 && input.unpicked < input.contributorsOn * (input.perContributor ?? NEXT_WORK_PER_CONTRIBUTOR)
  if (!short && !ahead) return 'enough'
  const last = input.last
  if (!last?.firedAt) return 'fire'
  // An unchanged pool rests, but at most a day: some changes are not in the pool (an issue added to a sprint).
  if (last.fingerprint === input.fingerprint && input.now.getTime() - Date.parse(last.firedAt) < (input.recheckMs ?? NEXT_WORK_RECHECK_MS)) return 'rest'
  if (input.gaveWork) return 'fire'
  if (input.now.getTime() - Date.parse(last.firedAt) < (input.minGapMs ?? NEXT_WORK_MIN_GAP_MS)) return 'rest'
  if (last.day === dayOf(input.now) && (last.fired ?? 0) >= (input.dailyCap ?? NEXT_WORK_DAILY_CAP)) return 'rest'
  return 'fire'
}

/** Why the Team Manager is not asked now although someone is idle, in words; undefined when it is asked or not needed. */
export function restReason(input: NextWorkInput): string | undefined {
  const last = input.last
  if (!last?.firedAt || input.gaveWork) return undefined
  if (last.fingerprint === input.fingerprint && input.now.getTime() - Date.parse(last.firedAt) < (input.recheckMs ?? NEXT_WORK_RECHECK_MS)) return 'the Team Manager found nothing more to choose and nothing changed since'
  if (last.day === dayOf(input.now) && (last.fired ?? 0) >= (input.dailyCap ?? NEXT_WORK_DAILY_CAP)) return `the Team Manager was asked ${last.fired} times today without giving work; it is asked again after 00:00 UTC`
  return undefined
}

/** After an ask: the previous ask counts toward the cap only if it gave no work. */
export function firedState(last: NextWorkTeamState | undefined, fingerprint: string, now: Date, previousGaveWork = false): NextWorkTeamState {
  const day = dayOf(now)
  const before = last?.day === day ? (last.fired ?? 0) : 0
  return { firedAt: now.toISOString(), fingerprint, day, fired: previousGaveWork ? before : before + 1 }
}

/**
 * The pool of work the Team Manager chooses from: the open issues no pipeline label marks yet, and how many issues
 * are open (an issue closing can unblock others). Items moving through the stages do not change it.
 */
export function poolFingerprint(open: { repo: string; number: number; labels: string[] }[], inPipeline: (label: string) => boolean): string {
  const pool = open
    .filter((issue) => !issue.labels.some(inPipeline))
    .map((issue) => `${issue.repo}#${issue.number}`)
    .sort()
  return `${open.length}|${pool.join(',')}`
}

/**
 * The last stage before an item is ready for review: the review that no other review covers and that covers the most
 * stages (Final review); without declared reviews, the pipeline's last stage.
 */
export function finalStageName(stages: { name: string; reviews?: string[] }[]): string | undefined {
  const reviewed = new Set(stages.flatMap((stage) => stage.reviews ?? []))
  const finals = stages.filter((stage) => stage.reviews?.length && !reviewed.has(stage.name)).sort((a, b) => (b.reviews?.length ?? 0) - (a.reviews?.length ?? 0))
  return finals[0]?.name ?? stages.at(-1)?.name
}

const dayOf = (now: Date): string => now.toISOString().slice(0, 10)

const fileOf = (root: string): string => join(root, 'connectors', 'next-work.json')

export async function readNextWork(root: string): Promise<Record<string, NextWorkTeamState>> {
  try {
    const parsed = JSON.parse(await readFile(fileOf(root), 'utf8')) as { teams?: Record<string, NextWorkTeamState> }
    return parsed.teams ?? {}
  } catch {
    return {}
  }
}

export async function writeNextWork(root: string, teams: Record<string, NextWorkTeamState>): Promise<void> {
  const file = fileOf(root)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(`${file}.${process.pid}.tmp`, JSON.stringify({ teams }))
  await rename(`${file}.${process.pid}.tmp`, file)
}
