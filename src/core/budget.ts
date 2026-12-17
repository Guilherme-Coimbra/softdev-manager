import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { emptyUsageTotals, type UsageTotals } from './usage'

/** Machine-wide ceilings on headless stage usage. A blank value means no limit. */
export interface BudgetSettings {
  version: 1
  dailyUsd?: number
  monthlyUsd?: number
  dailyTokens?: number
  monthlyTokens?: number
}

export interface BudgetStatus {
  settings: BudgetSettings
  exceeded: boolean
  /** Which ceiling was reached, when one was. */
  limit?: 'dailyUsd' | 'monthlyUsd' | 'dailyTokens' | 'monthlyTokens'
  reason?: string
}

const KEYS = ['dailyUsd', 'monthlyUsd', 'dailyTokens', 'monthlyTokens'] as const
type BudgetKey = (typeof KEYS)[number]

export function budgetPath(root: string): string {
  return join(root, 'budget.json')
}

export function defaultBudgetSettings(): BudgetSettings {
  return { version: 1 }
}

function positive(raw: unknown, key: string): number | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
    throw new Error(`budget.${key} must be a positive number or null`)
  }
  return raw
}

/** Reads `budget.json`; a missing or malformed file means no limits. */
export async function readBudget(root: string): Promise<BudgetSettings> {
  let raw: Record<string, unknown>
  try {
    raw = JSON.parse(await readFile(budgetPath(root), 'utf8')) as Record<string, unknown>
  } catch {
    return defaultBudgetSettings()
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return defaultBudgetSettings()
  const settings = defaultBudgetSettings()
  for (const key of KEYS) {
    try {
      const value = positive(raw[key], key)
      if (value !== undefined) settings[key] = value
    } catch {
      // An unreadable ceiling does not block work; the console re-saves it.
    }
  }
  return settings
}

/** Saves ceilings; `null` clears one, an absent key leaves it unchanged. */
export async function writeBudget(root: string, patch: Record<string, unknown>): Promise<BudgetSettings> {
  const current = await readBudget(root)
  const next: BudgetSettings = { version: 1 }
  for (const key of KEYS) {
    const value = patch[key] === undefined ? current[key] : positive(patch[key], key)
    if (value !== undefined) next[key] = value
  }
  const file = budgetPath(root)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(`${file}.tmp`, JSON.stringify(next, null, 2))
  await rename(`${file}.tmp`, file)
  return next
}

export function hasBudgetLimit(settings: BudgetSettings): boolean {
  return KEYS.some((key) => settings[key] !== undefined)
}

export function formatTokenCount(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(tokens >= 10_000_000 ? 0 : 1)}M`
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(tokens >= 10_000 ? 0 : 1)}k`
  return String(tokens)
}

/** Checks the two periods after a summary has already been computed. */
export function evaluateBudget(
  settings: BudgetSettings,
  today: UsageTotals = emptyUsageTotals(),
  month: UsageTotals = emptyUsageTotals(),
): BudgetStatus {
  const checks: { key: BudgetKey; spent: number; limit: number; reason: string }[] = []
  if (settings.dailyUsd !== undefined) {
    checks.push({
      key: 'dailyUsd',
      spent: today.costUsd,
      limit: settings.dailyUsd,
      reason: `daily cost budget reached: $${today.costUsd.toFixed(2)} of $${settings.dailyUsd.toFixed(2)}`,
    })
  }
  if (settings.dailyTokens !== undefined) {
    checks.push({
      key: 'dailyTokens',
      spent: today.totalTokens,
      limit: settings.dailyTokens,
      reason: `daily token budget reached: ${formatTokenCount(today.totalTokens)} of ${formatTokenCount(settings.dailyTokens)} tokens`,
    })
  }
  if (settings.monthlyUsd !== undefined) {
    checks.push({
      key: 'monthlyUsd',
      spent: month.costUsd,
      limit: settings.monthlyUsd,
      reason: `monthly cost budget reached: $${month.costUsd.toFixed(2)} of $${settings.monthlyUsd.toFixed(2)}`,
    })
  }
  if (settings.monthlyTokens !== undefined) {
    checks.push({
      key: 'monthlyTokens',
      spent: month.totalTokens,
      limit: settings.monthlyTokens,
      reason: `monthly token budget reached: ${formatTokenCount(month.totalTokens)} of ${formatTokenCount(settings.monthlyTokens)} tokens`,
    })
  }
  const reached = checks.find((check) => check.spent >= check.limit)
  return {
    settings,
    exceeded: reached !== undefined,
    ...(reached ? { limit: reached.key, reason: reached.reason } : {}),
  }
}
