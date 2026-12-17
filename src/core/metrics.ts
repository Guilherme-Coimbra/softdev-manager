import { readAudit } from './audit'
import { Journal } from './journal'
import { readOwnerView } from './ownerView'

export interface DayCount {
  day: string
  total: number
  byRepo: Record<string, number>
}

export interface StageDuration {
  stage: string
  count: number
  meanMinutes: number
  medianMinutes: number
}

export interface RepoMetric {
  repo: string
  sessions: number
  completed: number
  medianStageMinutes: number
  failureRate: number
}

/** One day of the delivery numbers, for the history a KPI tile draws under its value. */
export interface DayMetrics {
  day: string
  sessions: number
  completed: number
  ended: number
  failures: number
  handedOff: number
  failureRate: number
  medianCycleHours: number
  medianStageMinutes: number
  medianQueueMinutes: number
  medianHandoffSeconds: number
}

/** One stage's sessions on one provider and model: how the work that ran there ended. */
export interface StageModelScore {
  stage: string
  profile: string
  model: string
  runs: number
  handedOff: number
  needsHuman: number
  failed: number
  medianMinutes: number
}

export interface Metrics {
  at: string
  days: number
  repo?: string
  sessions: { total: number; live: number; perDay: DayCount[] }
  completions: { total: number; perDay: DayCount[] }
  cycle: { count: number; meanHours: number; medianHours: number }
  stage: { count: number; meanMinutes: number; medianMinutes: number }
  durations: StageDuration[]
  quality: {
    total: number
    handedOff: number
    needsHuman: number
    failed: number
    interrupted: number
    declined: number
    stopped: number
    noHandoff: number
    failureRate: number
  }
  queue: { count: number; meanMinutes: number; medianMinutes: number }
  handoff: { count: number; meanSeconds: number; medianSeconds: number }
  repos: RepoMetric[]
  /** The same numbers per day, oldest first: what the KPI sparklines show. */
  history: DayMetrics[]
  /** Which provider and model ran each stage, and how those sessions ended. */
  scorecard: StageModelScore[]
}

const DAY_MS = 86_400_000

function dayKey(value: Date | number): string {
  return new Date(value).toISOString().slice(0, 10)
}

function mean(values: number[]): number {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0
}

function median(values: number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

function round(value: number, digits = 1): number {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

function matchesRepo(repoKey: string, filter: string | undefined): boolean {
  if (!filter) return true
  return filter === repoKey || filter === repoKey.split('/')[1]
}

function issueMatchesRepo(issue: string, filter: string | undefined): boolean {
  if (!filter) return true
  return issue.startsWith(`${filter}#`) || issue.includes(`/${filter}#`)
}

function emptyDays(days: number, now: Date): Map<string, DayCount> {
  const rows = new Map<string, DayCount>()
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const day = dayKey(now.getTime() - offset * DAY_MS)
    rows.set(day, { day, total: 0, byRepo: {} })
  }
  return rows
}

function addDay(rows: Map<string, DayCount>, day: string, repo: string): void {
  const row = rows.get(day)
  if (!row) return
  row.total += 1
  row.byRepo[repo] = (row.byRepo[repo] ?? 0) + 1
}

interface RepoAggregate {
  sessions: number
  completed: number
  durations: number[]
  ended: number
  failures: number
}

/**
 * Delivery and quality metrics from the journal. This is a read of existing records:
 * stage runs carry start/end/outcome, the owner view says which issues are done, and
 * the audit pairs `issue.queued`/`issue.queue-released` for queue wait.
 */
export async function readMetrics(
  root: string,
  options: { days?: number; repo?: string; now?: Date } = {},
): Promise<Metrics> {
  const now = options.now ?? new Date()
  const days = Math.max(1, Math.min(365, Math.round(options.days ?? 14)))
  const cutoff = now.getTime() - days * DAY_MS
  const filter = options.repo?.trim() || undefined
  const journal = new Journal(root)
  const view = await readOwnerView(root)
  const statusOf = new Map((view?.issues ?? []).map((issue) => [issue.issue, issue.status]))

  const sessionDays = emptyDays(days, now)
  const completionDays = emptyDays(days, now)
  const durationsByStage = new Map<string, number[]>()
  const allDurations: number[] = []
  const cycleHours: number[] = []
  const handoffLags: number[] = []
  const cycleByDay = new Map<string, number[]>()
  const stageByDay = new Map<string, number[]>()
  const queueByDay = new Map<string, number[]>()
  const handoffByDay = new Map<string, number[]>()
  const endedByDay = new Map<string, { total: number; failures: number; handedOff: number }>()
  const scored = new Map<string, { stage: string; profile: string; model: string; runs: number; handedOff: number; needsHuman: number; failed: number; durations: number[] }>()
  const pushDay = (map: Map<string, number[]>, day: string, value: number): void => {
    map.set(day, [...(map.get(day) ?? []), value])
  }
  const repoAggregates = new Map<string, RepoAggregate>()
  const quality = {
    total: 0,
    handedOff: 0,
    needsHuman: 0,
    failed: 0,
    interrupted: 0,
    declined: 0,
    stopped: 0,
    noHandoff: 0,
  }
  let sessionsTotal = 0
  let completionsTotal = 0
  let live = 0

  const aggregate = (repo: string): RepoAggregate => {
    let entry = repoAggregates.get(repo)
    if (!entry) {
      entry = { sessions: 0, completed: 0, durations: [], ended: 0, failures: 0 }
      repoAggregates.set(repo, entry)
    }
    return entry
  }

  for (const ref of await journal.listIssueRefs()) {
    const repoKey = `${ref.owner}/${ref.repo}`
    if (!matchesRepo(repoKey, filter)) continue
    const entry = await journal.readIssue(ref.owner, ref.repo, ref.number)
    const { runs } = await journal.listRuns(ref)
    const issueKey = `${repoKey}#${ref.number}`
    const repo = aggregate(repoKey)
    if (statusOf.get(issueKey) === 'running') live += 1

    let firstStart: number | undefined
    let lastEnd: number | undefined
    for (const run of runs) {
      if (run.stage === undefined) continue
      const started = Date.parse(run.startedAt)
      if (Number.isFinite(started)) firstStart = firstStart === undefined ? started : Math.min(firstStart, started)
      if (run.endedAt === undefined) continue
      const ended = Date.parse(run.endedAt)
      if (!Number.isFinite(ended)) continue
      lastEnd = lastEnd === undefined ? ended : Math.max(lastEnd, ended)

      if (started >= cutoff) {
        sessionsTotal += 1
        repo.sessions += 1
        addDay(sessionDays, dayKey(started), repoKey)
      }
      if (ended < cutoff) continue

      quality.total += 1
      repo.ended += 1
      const failure = run.outcome === 'failed' || run.outcome === 'interrupted' || run.outcome === 'declined'
        || run.outcome === 'stopped' || run.outcome === 'no-handoff'
      const endedDay = dayKey(ended)
      const dayRow = endedByDay.get(endedDay) ?? { total: 0, failures: 0, handedOff: 0 }
      dayRow.total += 1
      if (failure) dayRow.failures += 1
      if (run.outcome === 'handed-off') dayRow.handedOff += 1
      endedByDay.set(endedDay, dayRow)
      const scoreKey = `${run.stage}\u0000${run.profile ?? ''}\u0000${run.model ?? ''}`
      const score = scored.get(scoreKey) ?? {
        stage: run.stage,
        profile: run.profile ?? '',
        model: run.model ?? '',
        runs: 0,
        handedOff: 0,
        needsHuman: 0,
        failed: 0,
        durations: [],
      }
      score.runs += 1
      if (run.outcome === 'handed-off') score.handedOff += 1
      if (run.outcome === 'needs-human') score.needsHuman += 1
      if (failure) score.failed += 1
      const minutes = (ended - started) / 60_000
      if (minutes > 0) score.durations.push(minutes)
      scored.set(scoreKey, score)
      switch (run.outcome) {
        case 'handed-off':
          quality.handedOff += 1
          break
        case 'needs-human':
          quality.needsHuman += 1
          break
        case 'declined':
          quality.declined += 1
          repo.failures += 1
          break
        case 'stopped':
          quality.stopped += 1
          repo.failures += 1
          break
        case 'interrupted':
          quality.interrupted += 1
          repo.failures += 1
          break
        case 'no-handoff':
          quality.noHandoff += 1
          repo.failures += 1
          break
        case 'failed':
          quality.failed += 1
          repo.failures += 1
          break
        default:
          break
      }

      if (run.outcome === 'handed-off' && started >= cutoff) {
        const minutes = (ended - started) / 60_000
        if (minutes > 0) {
          const stage = run.stage
          durationsByStage.set(stage, [...(durationsByStage.get(stage) ?? []), minutes])
          allDurations.push(minutes)
          repo.durations.push(minutes)
          pushDay(stageByDay, dayKey(ended), minutes)
        }
      }
      if (run.handoffAt) {
        const lag = (ended - Date.parse(run.handoffAt)) / 1000
        if (Number.isFinite(lag) && lag >= 0) {
          handoffLags.push(lag)
          pushDay(handoffByDay, dayKey(ended), lag)
        }
      }
    }

    const done = statusOf.get(issueKey) === 'human-review' || statusOf.get(issueKey) === 'closed'
    if ((done || entry?.state === 'CLOSED') && lastEnd !== undefined && firstStart !== undefined) {
      if (lastEnd >= cutoff) {
        completionsTotal += 1
        repo.completed += 1
        addDay(completionDays, dayKey(lastEnd), repoKey)
        const cycle = (lastEnd - firstStart) / 3_600_000
        cycleHours.push(cycle)
        pushDay(cycleByDay, dayKey(lastEnd), cycle)
      }
    }
  }

  const queueWaits: number[] = []
  const queuedAt = new Map<string, number>()
  for (const event of await readAudit(root)) {
    if (!event.issue || !issueMatchesRepo(event.issue, filter)) continue
    const at = Date.parse(event.at)
    if (!Number.isFinite(at)) continue
    if (event.type === 'issue.queued') queuedAt.set(event.issue, at)
    else if (event.type === 'issue.queue-released') {
      const start = queuedAt.get(event.issue)
      if (start !== undefined && at >= cutoff) {
        queueWaits.push((at - start) / 60_000)
        pushDay(queueByDay, dayKey(at), (at - start) / 60_000)
      }
      queuedAt.delete(event.issue)
    }
  }

  const failures = quality.failed + quality.interrupted + quality.declined + quality.stopped + quality.noHandoff
  const durations = [...durationsByStage.entries()]
    .map(([stage, values]) => ({
      stage,
      count: values.length,
      meanMinutes: round(mean(values)),
      medianMinutes: round(median(values)),
    }))
    .sort((a, b) => b.medianMinutes - a.medianMinutes)
  const repos = [...repoAggregates.entries()]
    .map(([repo, values]) => ({
      repo,
      sessions: values.sessions,
      completed: values.completed,
      medianStageMinutes: round(median(values.durations)),
      failureRate: round(values.ended ? values.failures / values.ended : 0, 2),
    }))
    .sort((a, b) => b.sessions - a.sessions || a.repo.localeCompare(b.repo))

  const history: DayMetrics[] = [...sessionDays.keys()].map((day) => {
    const ended = endedByDay.get(day) ?? { total: 0, failures: 0, handedOff: 0 }
    return {
      day,
      sessions: sessionDays.get(day)?.total ?? 0,
      completed: completionDays.get(day)?.total ?? 0,
      ended: ended.total,
      failures: ended.failures,
      handedOff: ended.handedOff,
      failureRate: ended.total ? round(ended.failures / ended.total, 2) : 0,
      medianCycleHours: round(median(cycleByDay.get(day) ?? []), 2),
      medianStageMinutes: round(median(stageByDay.get(day) ?? [])),
      medianQueueMinutes: round(median(queueByDay.get(day) ?? [])),
      medianHandoffSeconds: round(median(handoffByDay.get(day) ?? []), 0),
    }
  })

  const scorecard = [...scored.values()]
    .map((row) => ({
      stage: row.stage,
      profile: row.profile,
      model: row.model,
      runs: row.runs,
      handedOff: row.handedOff,
      needsHuman: row.needsHuman,
      failed: row.failed,
      medianMinutes: round(median(row.durations)),
    }))
    .sort((a, b) => a.stage.localeCompare(b.stage) || b.runs - a.runs)

  return {
    at: now.toISOString(),
    days,
    ...(filter ? { repo: filter } : {}),
    sessions: { total: sessionsTotal, live, perDay: [...sessionDays.values()] },
    completions: { total: completionsTotal, perDay: [...completionDays.values()] },
    cycle: {
      count: cycleHours.length,
      meanHours: round(mean(cycleHours)),
      medianHours: round(median(cycleHours)),
    },
    stage: {
      count: allDurations.length,
      meanMinutes: round(mean(allDurations)),
      medianMinutes: round(median(allDurations)),
    },
    durations,
    quality: {
      ...quality,
      failureRate: round(quality.total ? failures / quality.total : 0, 2),
    },
    queue: { count: queueWaits.length, meanMinutes: round(mean(queueWaits)), medianMinutes: round(median(queueWaits)) },
    handoff: {
      count: handoffLags.length,
      meanSeconds: round(mean(handoffLags), 0),
      medianSeconds: round(median(handoffLags), 0),
    },
    repos,
    history,
    scorecard,
  }
}
