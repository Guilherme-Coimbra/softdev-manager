import type { RunMeta, TokenUsage } from './status'

export type UsageKind = 'stage' | 'planner' | 'session'
export type CostSource = 'priced' | 'reported' | 'mixed' | 'none'

/** One model's share, with both the computed and the provider-reported cost. */
export interface UsageModel extends TokenUsage {
  costUsd: number
  reportedCostUsd?: number
  /** True when `costUsd` came from the price book rather than the provider. */
  priced?: boolean
}

/** The usage fields the dashboard and the budget need from one record. */
export interface UsageRun {
  issue?: string
  stage?: string
  model?: string
  /** The profile that ran the model (claude, ollama, deepseek). */
  provider?: string
  kind?: UsageKind
  startedAt: string
  /** Time used to select a price window; defaults to `startedAt`. */
  pricedAt?: string
  usage?: TokenUsage
  /** Primary cost: computed from the price book, or the reported cost as a fallback. */
  costUsd?: number
  /** Claude Code's or the transcript's reported cost, kept for comparison. */
  reportedCostUsd?: number
  modelUsage?: Record<string, UsageModel>
  costSource?: CostSource
  /** For the audit: which run, which worker, which subscription (profile account) and harness. */
  runId?: string
  name?: string
  worker?: string
  account?: string
  harness?: 'claude' | 'agy'
}

export interface UsageTotals extends TokenUsage {
  runs: number
  totalTokens: number
  costUsd: number
  reportedCostUsd: number
  pricedRuns: number
  unpricedRuns: number
}

export interface UsageSummary {
  totals: UsageTotals
  today: UsageTotals
  month: UsageTotals
  byDay: (UsageTotals & { day: string })[]
  byModel: (UsageTotals & { model: string; provider?: string })[]
  /** Per day and model: what the stacked daily charts are drawn from. */
  byDayModel: (UsageTotals & { day: string; model: string; provider?: string })[]
  byIssue: (UsageTotals & { issue: string })[]
  byStage: (UsageTotals & { stage: string })[]
  /** Per worker (the role holder the session worked for); `not recorded` for older runs that did not say. */
  byWorker: (UsageTotals & { worker: string })[]
  /** Per subscription: the provider profile and, when it has several, the account. */
  bySubscription: (UsageTotals & { subscription: string })[]
  costBasis: CostSource
}

/** A completed headless run's usage. Interactive sessions are handled by usageSources. */
export function usageRunOf(meta: RunMeta, issue?: string): UsageRun | undefined {
  if (!meta.result) return undefined
  return {
    ...(issue ? { issue } : {}),
    ...(meta.stage ? { stage: meta.stage } : {}),
    ...(meta.model ? { model: meta.model } : {}),
    ...(meta.profile ? { provider: meta.profile } : {}),
    ...(meta.account ? { account: meta.account } : {}),
    ...(meta.harness ? { harness: meta.harness } : {}),
    ...(meta.worker ? { worker: meta.worker } : {}),
    runId: meta.runId,
    name: meta.name,
    kind: 'stage',
    startedAt: meta.startedAt,
    pricedAt: meta.startedAt,
    ...(meta.result.usage ? { usage: meta.result.usage } : {}),
    costUsd: meta.result.costUsd,
    reportedCostUsd: meta.result.costUsd,
    ...(meta.result.modelUsage ? { modelUsage: meta.result.modelUsage } : {}),
    costSource: 'reported',
  }
}

export function emptyUsageTotals(): UsageTotals {
  return {
    runs: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    totalTokens: 0,
    costUsd: 0,
    reportedCostUsd: 0,
    pricedRuns: 0,
    unpricedRuns: 0,
  }
}

function sumModels(models: Record<string, TokenUsage> | undefined): TokenUsage | undefined {
  if (!models) return undefined
  const total = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 }
  for (const model of Object.values(models)) {
    total.inputTokens += model.inputTokens
    total.outputTokens += model.outputTokens
    total.cacheReadTokens += model.cacheReadTokens
    total.cacheCreationTokens += model.cacheCreationTokens
  }
  return Object.values(total).some((value) => value > 0) ? total : undefined
}

function addTokens(target: TokenUsage, usage: TokenUsage | undefined): void {
  if (!usage) return
  target.inputTokens += usage.inputTokens
  target.outputTokens += usage.outputTokens
  target.cacheReadTokens += usage.cacheReadTokens
  target.cacheCreationTokens += usage.cacheCreationTokens
}

function addRun(target: UsageTotals, run: UsageRun): void {
  target.runs += 1
  // The per-model breakdown includes subagent work; the top-level usage is the
  // main session in some Claude Code versions. Prefer the complete breakdown.
  addTokens(target, sumModels(run.modelUsage) ?? run.usage)
  target.costUsd += run.costUsd ?? 0
  target.reportedCostUsd += run.reportedCostUsd ?? 0
  if (run.costSource === 'priced' || run.costSource === 'mixed') target.pricedRuns += 1
  if (run.costSource !== 'priced') target.unpricedRuns += 1
}

function finishTotals(target: UsageTotals): UsageTotals {
  target.totalTokens =
    target.inputTokens + target.outputTokens + target.cacheReadTokens + target.cacheCreationTokens
  return target
}

function bucket<T extends UsageTotals>(map: Map<string, T>, key: string, create: (key: string) => T): T {
  let value = map.get(key)
  if (!value) {
    value = create(key)
    map.set(key, value)
  }
  return value
}

function byCost(a: UsageTotals, b: UsageTotals): number {
  return b.costUsd - a.costUsd || b.totalTokens - a.totalTokens
}

/**
 * Usage over the journal's recorded runs. Buckets are UTC so a budget day does
 * not move with the viewer's timezone.
 */
/** The subscription a record used: its provider profile, and the account when the profile has several. */
export function subscriptionOf(run: Pick<UsageRun, 'provider' | 'account'>): string {
  return `${run.provider ?? 'unknown'}${run.account ? ` · ${run.account}` : ''}`
}

export function summarizeUsage(runs: UsageRun[], now: Date = new Date()): UsageSummary {
  const totals = emptyUsageTotals()
  const today = emptyUsageTotals()
  const month = emptyUsageTotals()
  const days = new Map<string, UsageTotals & { day: string }>()
  const models = new Map<string, UsageTotals & { model: string; provider?: string }>()
  const dayModels = new Map<string, UsageTotals & { day: string; model: string; provider?: string }>()
  const issues = new Map<string, UsageTotals & { issue: string }>()
  const stages = new Map<string, UsageTotals & { stage: string }>()
  const workers = new Map<string, UsageTotals & { worker: string }>()
  const subscriptions = new Map<string, UsageTotals & { subscription: string }>()
  const todayKey = now.toISOString().slice(0, 10)
  const monthKey = now.toISOString().slice(0, 7)

  for (const run of runs) {
    addRun(totals, run)
    const dayKey = run.startedAt.slice(0, 10)
    const day = bucket(days, dayKey, (key) => ({ ...emptyUsageTotals(), day: key }))
    addRun(day, run)
    if (dayKey === todayKey) addRun(today, run)
    if (dayKey.slice(0, 7) === monthKey) addRun(month, run)

    const issue = bucket(issues, run.issue ?? '—', (key) => ({ ...emptyUsageTotals(), issue: key }))
    addRun(issue, run)
    const stage = bucket(stages, run.stage ?? 'generic', (key) => ({ ...emptyUsageTotals(), stage: key }))
    addRun(stage, run)
    addRun(bucket(workers, run.worker ?? 'not recorded', (key) => ({ ...emptyUsageTotals(), worker: key })), run)
    addRun(bucket(subscriptions, subscriptionOf(run), (key) => ({ ...emptyUsageTotals(), subscription: key })), run)

    // The same model can be served by different providers at different rates, so the
    // by-model bucket is keyed by provider + model; another provider is a separate row.
    const provider = run.provider
    const modelKey = (name: string): string => `${provider ?? ''}\u0000${name}`
    if (run.modelUsage && Object.keys(run.modelUsage).length > 0) {
      for (const [name, entry] of Object.entries(run.modelUsage)) {
        const create = () => ({
          ...emptyUsageTotals(),
          model: name,
          ...(provider ? { provider } : {}),
        })
        const model = bucket(models, modelKey(name), create)
        model.runs += 1
        addTokens(model, entry)
        model.costUsd += entry.costUsd
        model.reportedCostUsd += entry.reportedCostUsd ?? entry.costUsd
        if (entry.priced) model.pricedRuns += 1
        else model.unpricedRuns += 1

        const dayModel = bucket(dayModels, `${dayKey}\u0000${modelKey(name)}`, () => ({ ...create(), day: dayKey }))
        dayModel.runs += 1
        addTokens(dayModel, entry)
        dayModel.costUsd += entry.costUsd
        dayModel.reportedCostUsd += entry.reportedCostUsd ?? entry.costUsd
        if (entry.priced) dayModel.pricedRuns += 1
        else dayModel.unpricedRuns += 1
      }
    } else {
      const name = run.model ?? 'unknown'
      const model = bucket(models, modelKey(name), () => ({
        ...emptyUsageTotals(),
        model: name,
        ...(provider ? { provider } : {}),
      }))
      addRun(model, run)
      addRun(bucket(dayModels, `${dayKey}\u0000${modelKey(name)}`, () => ({
        ...emptyUsageTotals(),
        day: dayKey,
        model: name,
        ...(provider ? { provider } : {}),
      })), run)
    }
  }

  for (const value of [...days.values(), ...models.values(), ...dayModels.values(), ...issues.values(), ...stages.values(), ...workers.values(), ...subscriptions.values(), totals, today, month]) {
    finishTotals(value)
  }

  const costBasis: CostSource =
    totals.runs === 0
      ? 'none'
      : totals.pricedRuns > 0 && totals.unpricedRuns > 0
        ? 'mixed'
        : totals.pricedRuns > 0
          ? 'priced'
          : 'reported'
  return {
    totals: { ...totals },
    today: { ...today },
    month: { ...month },
    byDay: [...days.values()].map((value) => ({ ...value })).sort((a, b) => b.day.localeCompare(a.day)),
    byModel: [...models.values()].map((value) => ({ ...value })).sort(byCost),
    byDayModel: [...dayModels.values()].map((value) => ({ ...value })).sort((a, b) => a.day.localeCompare(b.day) || byCost(a, b)),
    byIssue: [...issues.values()].map((value) => ({ ...value })).sort(byCost),
    byStage: [...stages.values()].map((value) => ({ ...value })).sort(byCost),
    byWorker: [...workers.values()].map((value) => ({ ...value })).sort(byCost),
    bySubscription: [...subscriptions.values()].map((value) => ({ ...value })).sort(byCost),
    costBasis,
  }
}

function tokensText(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(tokens >= 10_000_000 ? 0 : 1)}M`
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(tokens >= 10_000 ? 0 : 1)}k`
  return String(tokens)
}

export function formatUsage(total: UsageTotals): string {
  const reported =
    Math.abs(total.reportedCostUsd - total.costUsd) >= 0.005
      ? ` (reported $${total.reportedCostUsd.toFixed(2)})`
      : ''
  return `${tokensText(total.totalTokens)} tokens · $${total.costUsd.toFixed(2)}${reported} · ${total.runs} record${total.runs === 1 ? '' : 's'}`
}
