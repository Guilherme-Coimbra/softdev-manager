import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { TokenUsage } from './status'

/** USD per one million tokens for each class a session reports. */
export interface ModelPrice {
  inputUsdPerMillion: number
  outputUsdPerMillion: number
  cacheReadUsdPerMillion: number
  cacheWriteUsdPerMillion: number
}

/** A named time-of-day period for one provider, for example DeepSeek off-peak. */
export interface PriceWindow {
  name: string
  /** HH:MM in the window's timezone. `from > to` means an overnight window. */
  from: string
  to: string
  timezone: string
  /** Optional weekdays, 0 = Sunday … 6 = Saturday; absent means every day. */
  days?: number[]
}

export interface ModelPricing {
  /** Rates outside every matching window. */
  default: ModelPrice
  /** Optional rates for named provider windows; a missing entry inherits `default`. */
  windows?: Record<string, ModelPrice>
}

export interface ProviderPricing {
  /** Windows are defined once per provider and can be reused by every model. */
  windows?: PriceWindow[]
  models: Record<string, ModelPricing>
}

export interface PriceBook {
  version: 2
  /** Who supplied the rates, for the dashboard label. */
  source?: string
  updatedAt?: string
  /** Provider key = the run profile (claude, ollama, deepseek). `*` is the legacy fallback. */
  providers: Record<string, ProviderPricing>
}

export interface PriceResult {
  costUsd: number
  reportedCostUsd?: number
  source: 'priced' | 'reported' | 'none'
}

export interface PriceOptions {
  /** The run/profile that used the model. Omitted records use the `*` provider. */
  provider?: string
  /** When the usage happened; selects a provider window. Defaults to the default rates. */
  at?: string | Date
}

const RATE_FIELDS = [
  'inputUsdPerMillion',
  'outputUsdPerMillion',
  'cacheReadUsdPerMillion',
  'cacheWriteUsdPerMillion',
] as const

const WINDOW_FIELDS = ['name', 'from', 'to', 'timezone', 'days'] as const
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/

export function pricingPath(root: string): string {
  return join(root, 'pricing.json')
}

export function defaultPriceBook(): PriceBook {
  return { version: 2, providers: {} }
}

function rate(raw: unknown, field: string): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) {
    throw new Error(`pricing.${field} must be a non-negative number`)
  }
  return raw
}

function parseRateSet(raw: unknown, path: string): ModelPrice {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`pricing.${path} must be an object`)
  }
  const record = raw as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (!(RATE_FIELDS as readonly string[]).includes(key)) {
      throw new Error(`pricing.${path} has unknown field ${key}`)
    }
  }
  return {
    inputUsdPerMillion: rate(record.inputUsdPerMillion, `${path}.inputUsdPerMillion`),
    outputUsdPerMillion: rate(record.outputUsdPerMillion, `${path}.outputUsdPerMillion`),
    cacheReadUsdPerMillion: rate(record.cacheReadUsdPerMillion, `${path}.cacheReadUsdPerMillion`),
    cacheWriteUsdPerMillion: rate(record.cacheWriteUsdPerMillion, `${path}.cacheWriteUsdPerMillion`),
  }
}

function minutesOf(hhmm: string): number {
  const [hour, minute] = hhmm.split(':').map(Number)
  return hour * 60 + minute
}

function assertTimeZone(timezone: string, path: string): void {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: timezone })
  } catch {
    throw new Error(`pricing.${path}.timezone is not a valid IANA time zone`)
  }
}

function parseWindow(raw: unknown, path: string): PriceWindow {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`pricing.${path} must be an object`)
  }
  const record = raw as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (!(WINDOW_FIELDS as readonly string[]).includes(key)) {
      throw new Error(`pricing.${path} has unknown field ${key}`)
    }
  }
  if (typeof record.name !== 'string' || !record.name.trim()) {
    throw new Error(`pricing.${path}.name must be a non-empty string`)
  }
  if (typeof record.from !== 'string' || !HHMM.test(record.from)) {
    throw new Error(`pricing.${path}.from must be HH:MM`)
  }
  if (typeof record.to !== 'string' || !HHMM.test(record.to)) {
    throw new Error(`pricing.${path}.to must be HH:MM`)
  }
  if (record.from === record.to) {
    throw new Error(`pricing.${path}.from and pricing.${path}.to must differ`)
  }
  if (typeof record.timezone !== 'string' || !record.timezone.trim()) {
    throw new Error(`pricing.${path}.timezone must be a non-empty string`)
  }
  assertTimeZone(record.timezone, path)
  let days: number[] | undefined
  if (record.days !== undefined) {
    if (!Array.isArray(record.days) || record.days.length === 0) {
      throw new Error(`pricing.${path}.days must be a non-empty array`)
    }
    for (const day of record.days) {
      if (!Number.isInteger(day) || (day as number) < 0 || (day as number) > 6) {
        throw new Error(`pricing.${path}.days must contain 0-6`)
      }
    }
    days = [...new Set(record.days as number[])].sort((a, b) => a - b)
  }
  return {
    name: record.name.trim(),
    from: record.from,
    to: record.to,
    timezone: record.timezone.trim(),
    ...(days ? { days } : {}),
  }
}

function parseWindows(raw: unknown, path: string): PriceWindow[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) throw new Error(`pricing.${path} must be an array`)
  const windows = raw.map((entry, index) => parseWindow(entry, `${path}[${index}]`))
  const names = new Set<string>()
  for (const window of windows) {
    if (UNSAFE_KEYS.has(window.name)) throw new Error(`pricing window ${window.name} is not allowed`)
    if (names.has(window.name)) throw new Error(`pricing.${path} has duplicate window ${window.name}`)
    names.add(window.name)
  }
  return windows
}

function parseModelPricing(raw: unknown, path: string, windowNames: Set<string>, tolerant = false): ModelPricing {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`pricing.${path} must be an object`)
  }
  const record = raw as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (key !== 'default' && key !== 'windows') throw new Error(`pricing.${path} has unknown field ${key}`)
  }
  const price = parseRateSet(record.default, `${path}.default`)
  const windows: Record<string, ModelPrice> = {}
  if (record.windows !== undefined) {
    if (record.windows === null || typeof record.windows !== 'object' || Array.isArray(record.windows)) {
      throw new Error(`pricing.${path}.windows must be an object`)
    }
    for (const [name, rates] of Object.entries(record.windows as Record<string, unknown>)) {
      if (UNSAFE_KEYS.has(name)) {
        if (tolerant) continue
        throw new Error(`pricing window ${name} is not allowed`)
      }
      if (!windowNames.has(name)) {
        if (tolerant) continue
        throw new Error(`pricing.${path}.windows.${name} is not a provider window`)
      }
      try {
        windows[name] = parseRateSet(rates, `${path}.windows.${name}`)
      } catch (err) {
        if (!tolerant) throw err
      }
    }
  }
  return { default: price, ...(Object.keys(windows).length > 0 ? { windows } : {}) }
}

function parseProvider(raw: unknown, path: string, tolerant = false): ProviderPricing {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`pricing.${path} must be an object`)
  }
  const record = raw as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (key !== 'windows' && key !== 'models') throw new Error(`pricing.${path} has unknown field ${key}`)
  }
  const windows = parseWindows(record.windows, `${path}.windows`)
  const windowNames = new Set(windows.map((window) => window.name))
  if (record.models === undefined || record.models === null || typeof record.models !== 'object' || Array.isArray(record.models)) {
    throw new Error(`pricing.${path}.models must be an object`)
  }
  const rawModels = record.models as Record<string, unknown>
  const models: Record<string, ModelPricing> = {}
  for (const [model, pricing] of Object.entries(rawModels)) {
    if (UNSAFE_KEYS.has(model)) {
      if (tolerant) continue
      throw new Error(`pricing model ${model} is not allowed`)
    }
    if (!model.trim()) {
      if (tolerant) continue
      throw new Error('pricing model ids cannot be empty')
    }
    try {
      models[model] = parseModelPricing(pricing, `${path}.models.${model}`, windowNames, tolerant)
    } catch (err) {
      if (!tolerant) throw err
    }
  }
  // A provider whose every model was malformed is corrupt, not an intentional
  // empty provider; skip it rather than showing a blank section.
  if (tolerant && Object.keys(rawModels).length > 0 && Object.keys(models).length === 0) {
    throw new Error(`pricing.${path}.models has no valid entries`)
  }
  return { ...(windows.length > 0 ? { windows } : {}), models }
}

function parseProviders(raw: unknown, tolerant = false): Record<string, ProviderPricing> {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    if (tolerant) return {}
    throw new Error('pricing.providers must be an object')
  }
  const providers: Record<string, ProviderPricing> = {}
  for (const [name, provider] of Object.entries(raw as Record<string, unknown>)) {
    if (UNSAFE_KEYS.has(name)) {
      if (tolerant) continue
      throw new Error(`pricing provider ${name} is not allowed`)
    }
    if (!name.trim()) {
      if (tolerant) continue
      throw new Error('pricing provider names cannot be empty')
    }
    try {
      providers[name] = parseProvider(provider, `providers.${name}`, tolerant)
    } catch (err) {
      if (!tolerant) throw err
    }
  }
  return providers
}

/** v1 stored a single model table; it becomes the wildcard provider. */
function legacyProviders(raw: Record<string, unknown>, tolerant: boolean): Record<string, ProviderPricing> {
  const models: Record<string, ModelPricing> = {}
  if (raw.models === undefined) return {}
  if (raw.models === null || typeof raw.models !== 'object' || Array.isArray(raw.models)) {
    if (tolerant) return {}
    throw new Error('pricing.models must be an object')
  }
  for (const [model, rates] of Object.entries(raw.models as Record<string, unknown>)) {
    if (UNSAFE_KEYS.has(model) || !model.trim()) {
      if (tolerant) continue
      throw new Error(`pricing model ${model} is not allowed`)
    }
    try {
      models[model] = { default: parseRateSet(rates, `models.${model}`) }
    } catch (err) {
      if (!tolerant) throw err
    }
  }
  return Object.keys(models).length > 0 ? { '*': { models } } : {}
}

/** Reads `pricing.json`; a missing or malformed file means no configured prices. */
export async function readPriceBook(root: string): Promise<PriceBook> {
  try {
    const raw = JSON.parse(await readFile(pricingPath(root), 'utf8')) as Record<string, unknown>
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return defaultPriceBook()
    const legacy = raw.version === 1 || (raw.providers === undefined && raw.models !== undefined)
    return {
      version: 2,
      ...(typeof raw.source === 'string' && raw.source.trim() ? { source: raw.source } : {}),
      ...(typeof raw.updatedAt === 'string' && raw.updatedAt.trim() ? { updatedAt: raw.updatedAt } : {}),
      providers: legacy ? legacyProviders(raw, true) : parseProviders(raw.providers, true),
    }
  } catch {
    return defaultPriceBook()
  }
}

/**
 * Replaces the whole book. `{ providers }` is the v2 shape; `{ models }` remains
 * accepted and is stored under the wildcard provider, so old callers keep working.
 */
export async function writePriceBook(root: string, patch: Record<string, unknown>): Promise<PriceBook> {
  let providers: Record<string, ProviderPricing>
  if (patch.providers !== undefined) {
    providers = parseProviders(patch.providers)
  } else if (patch.models !== undefined) {
    providers = legacyProviders(patch, false)
  } else {
    throw new Error('pricing.providers must be an object')
  }
  const next: PriceBook = {
    version: 2,
    source: typeof patch.source === 'string' && patch.source.trim() ? patch.source.trim() : 'manual',
    updatedAt: new Date().toISOString(),
    providers,
  }
  const file = pricingPath(root)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(`${file}.tmp`, JSON.stringify(next, null, 2))
  await rename(`${file}.tmp`, file)
  return next
}

/** Strips a context size suffix and a provider suffix for a fallback lookup only. */
export function normalizeModelId(model: string): string {
  return model
    .trim()
    .toLowerCase()
    .replace(/\[[^\]]*\]\s*$/, '')
    // Strip a provider tag such as `:cloud`, but not a model suffix such as
    // `:120b`/`:20b`; those start with a digit and are distinct models.
    .replace(/:[a-z][a-z0-9._-]*\s*$/i, '')
    .trim()
}

function findModel(pricing: ProviderPricing | undefined, model: string): ModelPricing | undefined {
  if (!pricing) return undefined
  if (Object.prototype.hasOwnProperty.call(pricing.models, model)) return pricing.models[model]
  const normalized = normalizeModelId(model)
  for (const [key, value] of Object.entries(pricing.models)) {
    if (normalizeModelId(key) === normalized) return value
  }
  return undefined
}

const formatters = new Map<string, Intl.DateTimeFormat>()
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

interface LocalParts {
  minutes: number
  /** 0 = Sunday … 6 = Saturday in the window's timezone. */
  day: number
}

function localParts(at: string | Date, timezone: string): LocalParts | undefined {
  const date = typeof at === 'string' ? new Date(at) : at
  if (Number.isNaN(date.getTime())) return undefined
  try {
    let formatter = formatters.get(timezone)
    if (!formatter) {
      formatter = new Intl.DateTimeFormat('en-GB', {
        timeZone: timezone,
        weekday: 'short',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      })
      formatters.set(timezone, formatter)
    }
    const parts = formatter.formatToParts(date)
    const hour = Number(parts.find((part) => part.type === 'hour')?.value)
    const minute = Number(parts.find((part) => part.type === 'minute')?.value)
    const day = WEEKDAYS.indexOf(parts.find((part) => part.type === 'weekday')?.value ?? '')
    if (!Number.isInteger(hour) || !Number.isInteger(minute) || day < 0) return undefined
    return { minutes: hour * 60 + minute, day }
  } catch {
    return undefined
  }
}

function windowMatches(window: PriceWindow, parts: LocalParts): boolean {
  if (window.days && window.days.length > 0 && !window.days.includes(parts.day)) return false
  const from = minutesOf(window.from)
  const to = minutesOf(window.to)
  return from < to ? parts.minutes >= from && parts.minutes < to : parts.minutes >= from || parts.minutes < to
}

/**
 * Finds the rate set for a model. Provider is tried first, then the wildcard legacy
 * provider; another named provider's rates are never used. A matching provider
 * window picks the model's window rates, or its default when that model has none.
 */
export function findPrice(book: PriceBook, model: string, options: PriceOptions = {}): ModelPrice | undefined {
  const candidates = options.provider
    ? [book.providers[options.provider], book.providers['*']]
    : [book.providers['*']]
  for (const provider of candidates) {
    if (!provider) continue
    const pricing = findModel(provider, model)
    if (!pricing) continue
    if (options.at && provider.windows && provider.windows.length > 0) {
      for (const window of provider.windows) {
        const parts = localParts(options.at, window.timezone)
        if (parts === undefined || !windowMatches(window, parts)) continue
        if (pricing.windows?.[window.name]) return pricing.windows[window.name]
        break
      }
    }
    return pricing.default
  }
  return undefined
}

export function hasAnyPrice(book: PriceBook): boolean {
  return Object.values(book.providers).some((provider) => Object.keys(provider.models).length > 0)
}

function reported(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

/** Prices one model's four token classes, falling back to the reported cost. */
export function priceUsage(
  book: PriceBook,
  model: string | undefined,
  usage: TokenUsage | undefined,
  reportedCost: number | undefined,
  options: PriceOptions = {},
): PriceResult {
  const price = model ? findPrice(book, model, options) : undefined
  const fallback = reported(reportedCost)
  if (price && usage) {
    return {
      costUsd:
        (usage.inputTokens * price.inputUsdPerMillion +
          usage.outputTokens * price.outputUsdPerMillion +
          usage.cacheReadTokens * price.cacheReadUsdPerMillion +
          usage.cacheCreationTokens * price.cacheWriteUsdPerMillion) /
        1_000_000,
      ...(fallback !== undefined ? { reportedCostUsd: fallback } : {}),
      source: 'priced',
    }
  }
  return {
    costUsd: fallback ?? 0,
    ...(fallback !== undefined ? { reportedCostUsd: fallback } : {}),
    source: fallback !== undefined ? 'reported' : 'none',
  }
}
