import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Journal, IssueRef } from './journal'
import { agyUsage } from './agy'
import { holderNameFor } from './teamLaunch'
import { priceUsage, type PriceBook } from './pricing'
import { sessionCost, type SessionCost } from './sessionUsage'
import type { RunMeta, TokenUsage } from './status'
import {
  usageRunOf,
  type CostSource,
  type UsageModel,
  type UsageRun,
} from './usage'

const keyOf = (ref: IssueRef): string => `${ref.owner}/${ref.repo}#${ref.number}`

function emptyTokens(): TokenUsage {
  return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 }
}

function addTokens(target: TokenUsage, usage: TokenUsage | undefined): void {
  if (!usage) return
  target.inputTokens += usage.inputTokens
  target.outputTokens += usage.outputTokens
  target.cacheReadTokens += usage.cacheReadTokens
  target.cacheCreationTokens += usage.cacheCreationTokens
}

function sumModels(models: Record<string, TokenUsage> | undefined): TokenUsage | undefined {
  if (!models) return undefined
  const total = emptyTokens()
  for (const entry of Object.values(models)) addTokens(total, entry)
  return Object.values(total).some((value) => value > 0) ? total : undefined
}

function sourceOf(priced: boolean, unpriced: boolean): CostSource {
  return priced && unpriced ? 'mixed' : priced ? 'priced' : unpriced ? 'reported' : 'none'
}

/** Applies the price book to one record, keeping the reported total beside it. */
export function priceRun(run: UsageRun, book: PriceBook): UsageRun {
  const hasModelTokens = Boolean(
    run.modelUsage &&
      Object.values(run.modelUsage).some(
        (entry) =>
          entry.inputTokens + entry.outputTokens + entry.cacheReadTokens + entry.cacheCreationTokens > 0,
      ),
  )
  if (run.modelUsage && Object.keys(run.modelUsage).length > 0 && hasModelTokens) {
    const modelUsage: Record<string, UsageModel> = Object.create(null) as Record<string, UsageModel>
    let costUsd = 0
    let reportedCostUsd = 0
    let priced = false
    let unpriced = false
    for (const [model, entry] of Object.entries(run.modelUsage)) {
      const result = priceUsage(book, model, entry, entry.reportedCostUsd ?? entry.costUsd, {
        provider: run.provider,
        at: run.pricedAt ?? run.startedAt,
      })
      modelUsage[model] = {
        inputTokens: entry.inputTokens,
        outputTokens: entry.outputTokens,
        cacheReadTokens: entry.cacheReadTokens,
        cacheCreationTokens: entry.cacheCreationTokens,
        costUsd: result.costUsd,
        ...(result.reportedCostUsd !== undefined ? { reportedCostUsd: result.reportedCostUsd } : {}),
        priced: result.source === 'priced',
      }
      costUsd += result.costUsd
      reportedCostUsd += result.reportedCostUsd ?? 0
      if (result.source === 'priced') priced = true
      else unpriced = true
    }
    return {
      ...run,
      modelUsage,
      costUsd,
      reportedCostUsd,
      costSource: sourceOf(priced, unpriced),
    }
  }
  const result = priceUsage(book, run.model, run.usage, run.reportedCostUsd ?? run.costUsd, {
    provider: run.provider,
    at: run.pricedAt ?? run.startedAt,
  })
  return {
    ...run,
    costUsd: result.costUsd,
    ...(result.reportedCostUsd !== undefined ? { reportedCostUsd: result.reportedCostUsd } : {}),
    costSource: result.source,
  }
}

function sessionRun(
  run: RunMeta,
  issue: string,
  cost: SessionCost,
  book: PriceBook,
  pricedAt: string,
): UsageRun {
  const modelUsage = cost.modelUsage
  const usage = sumModels(modelUsage)
  return priceRun(
    {
      issue,
      stage: run.stage ?? (run.kind === 'generic' ? 'PM' : 'session'),
      ...(run.model ? { model: run.model } : {}),
      ...(run.profile ? { provider: run.profile } : {}),
      ...(run.account ? { account: run.account } : {}),
      ...(run.launch?.worker ? { worker: run.launch.worker } : {}),
      runId: run.runId,
      name: run.name,
      kind: 'session',
      startedAt: run.startedAt,
      pricedAt,
      ...(usage ? { usage } : {}),
      ...(modelUsage ? { modelUsage } : {}),
      costUsd: cost.reportedCostUsd ?? 0,
      ...(cost.reportedCostUsd !== undefined ? { reportedCostUsd: cost.reportedCostUsd } : {}),
      costSource: 'reported',
    },
    book,
  )
}

interface PlannerLedgerEntry {
  at?: string
  worker?: string
  profile?: string
  model?: string
  status?: string
  issue?: string | null
  startedAt?: string
  durationMs?: number
  usage?: {
    costUsd?: number
    inputTokens?: number
    outputTokens?: number
    cacheReadTokens?: number
    cacheCreationTokens?: number
  }
}

function plannerRun(entry: PlannerLedgerEntry, worker: string, book: PriceBook): UsageRun | undefined {
  const usage = entry.usage
  if (!usage) return undefined
  const tokens: TokenUsage = {
    inputTokens: usage.inputTokens ?? 0,
    outputTokens: usage.outputTokens ?? 0,
    cacheReadTokens: usage.cacheReadTokens ?? 0,
    cacheCreationTokens: usage.cacheCreationTokens ?? 0,
  }
  const hasTokens = Object.values(tokens).some((value) => value > 0)
  if (!hasTokens && usage.costUsd === undefined) return undefined
  return priceRun(
    {
      issue: entry.issue ?? `worker:${entry.worker ?? worker}`,
      stage: 'planner',
      worker: entry.worker ?? worker,
      ...(entry.model ? { model: entry.model } : {}),
      ...(entry.profile ? { provider: entry.profile } : {}),
      kind: 'planner',
      startedAt: entry.startedAt ?? entry.at ?? new Date(0).toISOString(),
      pricedAt: entry.startedAt ?? entry.at ?? new Date(0).toISOString(),
      ...(hasTokens ? { usage: tokens } : {}),
      costUsd: usage.costUsd ?? 0,
      ...(usage.costUsd !== undefined ? { reportedCostUsd: usage.costUsd } : {}),
      costSource: 'reported',
    },
    book,
  )
}

async function plannerRuns(root: string, book: PriceBook): Promise<UsageRun[]> {
  const runs: UsageRun[] = []
  let workers: string[]
  try {
    workers = await readdir(join(root, 'workers'))
  } catch {
    return runs
  }
  for (const worker of workers) {
    let text: string
    try {
      text = await readFile(join(root, 'workers', worker, 'planner-ledger.jsonl'), 'utf8')
    } catch {
      continue
    }
    for (const line of text.split(/\r?\n/)) {
      const raw = line.trim()
      if (!raw) continue
      try {
        const entry = JSON.parse(raw) as PlannerLedgerEntry
        if (entry === null || typeof entry !== 'object') continue
        const run = plannerRun(entry, worker, book)
        if (run) runs.push(run)
      } catch {
        // a torn final line is ignored
      }
    }
  }
  return runs
}

/**
 * All local usage records: headless result lines, ended interactive/generic transcripts,
 * and planner ledger rounds. Session records are deduplicated by transcript path because
 * a resumed session keeps appending to the same cumulative cost-state file.
 */
export async function collectUsageRuns(journal: Journal, book: PriceBook): Promise<UsageRun[]> {
  const runs: UsageRun[] = []
  interface SessionCandidate {
    run: RunMeta
    issue: string
    path: string
    cost: SessionCost
  }
  const sessions: SessionCandidate[] = []

  for (const ref of await journal.listIssueRefs()) {
    const { runs: issueRuns } = await journal.listRuns(ref)
    for (const run of issueRuns) {
      if (run.kind === 'headless') {
        const base = usageRunOf(run, keyOf(ref))
        // Older runs did not record their worker: the issue's holder is the best guess.
        if (base && !base.worker) {
          const holder = holderNameFor(journal.root, ref)
          if (holder) base.worker = holder
        }
        if (base) runs.push(priceRun(base, book))
        continue
      }
      if (run.kind !== 'interactive' || run.endedAt === undefined) continue
      const cost = await sessionCost(run)
      if (!cost) continue
      sessions.push({ run, issue: keyOf(ref), path: cost.path, cost })
    }
  }

  for (const run of (await journal.listGenericRuns()).runs) {
    if (run.harness === 'agy') {
      // Each agy turn is its own run with its own stream (`agy.ts`): counted as soon as it has a result.
      const stream = await readFile(join(journal.genericDir(run.runId), 'stream.jsonl'), 'utf8').catch(() => '')
      const used = agyUsage(stream)
      if (!used.turns) continue
      const model = run.model ?? used.model ?? 'unknown'
      runs.push(
        priceRun(
          {
            issue: run.name,
            stage: 'session',
            model,
            ...(run.profile ? { provider: run.profile } : {}),
            ...(run.account ? { account: run.account } : {}),
            ...(run.launch?.worker ? { worker: run.launch.worker } : {}),
            runId: run.runId,
            name: run.name,
            harness: 'agy',
            kind: 'session',
            startedAt: run.startedAt,
            usage: used.usage,
            modelUsage: { [model]: { ...used.usage, costUsd: 0 } },
            costUsd: 0,
            costSource: 'reported',
          },
          book,
        ),
      )
      continue
    }
    if (run.endedAt === undefined) continue
    const cost = await sessionCost(run)
    if (!cost) continue
    sessions.push({ run, issue: run.name, path: cost.path, cost })
  }

  // A resumed session and its original share one cumulative cost-state file. Keep
  // the newest record (for the day bucket) but price it at the earliest known start,
  // so a window boundary does not move the whole session to a later tariff.
  const byPath = new Map<string, SessionCandidate[]>()
  for (const candidate of sessions) {
    const list = byPath.get(candidate.path) ?? []
    list.push(candidate)
    byPath.set(candidate.path, list)
  }
  for (const list of byPath.values()) {
    const newest = [...list].sort(
      (a, b) => Date.parse(b.run.startedAt) - Date.parse(a.run.startedAt),
    )[0]
    const earliest = list.reduce(
      (min, candidate) =>
        Date.parse(candidate.run.startedAt) < Date.parse(min) ? candidate.run.startedAt : min,
      newest.run.startedAt,
    )
    runs.push(sessionRun(newest.run, newest.issue, newest.cost, book, earliest))
  }

  runs.push(...(await plannerRuns(journal.root, book)))
  return runs
}
