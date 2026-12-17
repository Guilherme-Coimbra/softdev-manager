import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isInfraText } from './workerSafe'

/**
 * Whether a team's work is getting worse, measured by code from what already happened (no model): items sent back
 * from review, reverts, stage sessions that broke, and how big the merged changes are. When a limit is crossed the
 * line stops: the Team Manager hands out no new work and the team is not woken for more, until a founder looks and
 * resumes it from the console (the weekly page). Large changes only show on that page: they are hard to review well.
 */
export interface MergedPull {
  repo: string
  number: number
  title: string
  url: string
  additions: number
  deletions: number
  mergedAt: string
}

export interface QualityInput {
  /** Each review session an item got (issue key and when), from the Team Manager's review instances. */
  reviews: { issue: string; at: string }[]
  /** Stage sessions that ended failed or without handing off. */
  broken: { issue: string; stage: string; at: string; outcome: string }[]
  merged: MergedPull[]
  since: string
}

export interface QualityReport {
  since: string
  returns: { issue: string; reviews: number }[]
  reverts: MergedPull[]
  broken: QualityInput['broken']
  big: MergedPull[]
  merged: MergedPull[]
  /** Why the line should stop, when it should. */
  stop?: string
}

export const LIMITS = {
  /** An item reviewed this many times (sent back twice). */
  reviewsOfOneItem: 3,
  /** Returns in the team in the window. */
  returns: 3,
  reverts: 1,
  broken: 3,
  /** Lines changed above which a pull request counts as large. */
  bigPull: 600,
}

export function assessQuality(input: QualityInput): QualityReport {
  const after = (at: string) => Date.parse(at) >= Date.parse(input.since)
  const counts = new Map<string, number>()
  for (const review of input.reviews.filter((entry) => after(entry.at))) counts.set(review.issue, (counts.get(review.issue) ?? 0) + 1)
  const returns = [...counts.entries()].filter(([, reviews]) => reviews > 1).map(([issue, reviews]) => ({ issue, reviews })).sort((a, b) => b.reviews - a.reviews)
  const merged = input.merged.filter((pull) => after(pull.mergedAt)).sort((a, b) => b.mergedAt.localeCompare(a.mergedAt))
  const reverts = merged.filter((pull) => /^revert\b/i.test(pull.title))
  const broken = input.broken.filter((entry) => after(entry.at))
  const big = merged.filter((pull) => pull.additions + pull.deletions > LIMITS.bigPull)
  const totalReturns = returns.reduce((sum, entry) => sum + entry.reviews - 1, 0)
  const worst = returns[0]
  const stop =
    worst && worst.reviews >= LIMITS.reviewsOfOneItem
      ? `${worst.issue} was reviewed ${worst.reviews} times`
      : totalReturns >= LIMITS.returns
        ? `${totalReturns} items came back from review`
        : reverts.length >= LIMITS.reverts
          ? `${reverts.length} merged change${reverts.length > 1 ? 's were' : ' was'} reverted (${reverts.map((pull) => `${pull.repo}#${pull.number}`).join(', ')})`
          : broken.length >= LIMITS.broken
            ? `${broken.length} stage sessions broke (failed or ended without handing off)`
            : undefined
  return { since: input.since, returns, reverts, broken, big, merged, ...(stop ? { stop } : {}) }
}

/**
 * The stage sessions of one issue that broke: failed, or ended without handing off, while the machine and the
 * session's own service worked. A run that failed on an infrastructure error (a limit, a refused or lapsed login, the
 * network), one a shutdown cut off (`interrupted`), and a decline are the app's problem, not the team's: they do not count. A session that resumed one which
 * had already handed off (a Slack reply woke a stage the issue had left) had nothing to hand off, and does not count.
 * Dismissed ones (`brokenId`) do not count either.
 */
export function brokenRuns(
  issue: string,
  runs: { runId: string; kind: string; stage?: string; outcome?: string; startedAt: string; resumeOf?: string; result?: { text?: string } }[],
  dismissed: Set<string> = new Set(),
): QualityInput['broken'] {
  const byId = new Map(runs.map((run) => [run.runId, run]))
  const out: QualityInput['broken'] = []
  for (const run of runs) {
    if (run.kind !== 'headless' || (run.outcome !== 'failed' && run.outcome !== 'no-handoff')) continue
    if (isInfraText(run.result?.text)) continue
    if (run.outcome === 'no-handoff' && run.resumeOf && byId.get(run.resumeOf)?.outcome === 'handed-off') continue
    const entry = { issue, stage: run.stage ?? '', at: run.startedAt, outcome: run.outcome }
    if (!dismissed.has(brokenId(entry))) out.push(entry)
  }
  return out
}

/** What the Team Manager is told when the quality check stopped on something. */
export const qualityMessage = (stop: string): string =>
  `The quality check found: ${stop}. Find out why (unclear criteria, a wrong approach, a review that asks for more each round) ` +
  `and decide with the holder how the item finishes. If the team can't settle it, ask the Project Manager. The rest of the team's work goes on.`

export const brokenId = (entry: { issue: string; stage: string; at: string }): string => `${entry.issue}|${entry.stage}|${entry.at}`

/** A founder looked at a broken session and dismissed it: it no longer counts towards stopping the line. */
export async function dismissBroken(root: string, teamKey: string, id: string): Promise<void> {
  const file = await readQuality(root)
  const team = file.teams[teamKey] ?? { line: {} }
  team.dismissed = [...new Set([...(team.dismissed ?? []), id])].slice(-500)
  if (team.report) team.report = { ...team.report, broken: team.report.broken.filter((entry) => brokenId(entry) !== id) }
  file.teams[teamKey] = team
  await writeQuality(root, file)
}

/** The line of each team: stopped (and why), or resumed by a founder (the window then starts again). */
export interface LineState {
  stoppedAt?: string
  reason?: string
  resumedAt?: string
  resumedBy?: string
}

export interface QualityFile {
  teams: Record<string, { line: LineState; report?: QualityReport; checkedAt?: string; dismissed?: string[]; flagged?: { reason: string; at: string } }>
}

const fileOf = (root: string): string => join(root, 'connectors', 'quality.json')

export async function readQuality(root: string): Promise<QualityFile> {
  try {
    const parsed = JSON.parse(await readFile(fileOf(root), 'utf8')) as Partial<QualityFile>
    return { teams: parsed.teams ?? {} }
  } catch {
    return { teams: {} }
  }
}

export async function writeQuality(root: string, file: QualityFile): Promise<void> {
  const path = fileOf(root)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(`${path}.${process.pid}.tmp`, JSON.stringify(file))
  await rename(`${path}.${process.pid}.tmp`, path)
}

/** Whether the team's line is stopped now (read by the workers before handing out work). */
export async function lineStopped(root: string, teamKey: string): Promise<LineState | undefined> {
  const line = (await readQuality(root)).teams[teamKey]?.line
  return line?.stoppedAt && !(line.resumedAt && line.resumedAt > line.stoppedAt) ? line : undefined
}

/** A founder resumes the line: the window of what counts starts again from now. */
export async function resumeLine(root: string, teamKey: string, by: string, now = new Date()): Promise<void> {
  const file = await readQuality(root)
  const team = file.teams[teamKey] ?? { line: {} }
  team.line = { ...team.line, resumedAt: now.toISOString(), resumedBy: by }
  file.teams[teamKey] = team
  await writeQuality(root, file)
}
