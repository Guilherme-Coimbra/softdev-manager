import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { buildEnv, loadUserConfig, parseEnvFile, type Profile } from './config'

/** Shown in place of a literal credential; sending it back keeps the stored value. */
export const MASK = '••••••••'

const SECRET_KEY = /(TOKEN|KEY|SECRET|PASSWORD)/i
const VAR_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/
const REF = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g

type Json = Record<string, unknown>

function obj(value: unknown): Json {
  return isObject(value) ? value : {}
}

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function expandHome(path: string, home = homedir()): string {
  return path === '~' ? home : path.startsWith('~/') ? join(home, path.slice(2)) : path
}

function literalSecret(key: string, value: unknown): boolean {
  return typeof value === 'string' && SECRET_KEY.test(key) && !value.includes('${') && value !== ''
}

/** Applies `fn` to every env object of the config: profile env and account env. */
function eachEnv(config: Json, fn: (env: Json) => void): void {
  if (!isObject(config.profiles)) return
  for (const profile of Object.values(config.profiles)) {
    if (!isObject(profile)) continue
    if (isObject(profile.env)) fn(profile.env)
    if (isObject(profile.accounts)) {
      for (const account of Object.values(profile.accounts)) {
        if (isObject(account) && isObject(account.env)) fn(account.env)
      }
    }
  }
}

export interface EditableConfig {
  path: string
  config: Json
  /** Per env file: variable names only (never values). */
  envFiles: Record<string, string[]>
  /** `${VAR}` references that resolve nowhere. */
  missing: string[]
}

function readRaw(file: string): Json {
  const json = JSON.parse(readFileSync(file, 'utf8')) as unknown
  if (!isObject(json)) throw new Error(`${file}: must be a JSON object`)
  return json
}

function envFileNames(path: string): string[] {
  try {
    return Object.keys(parseEnvFile(readFileSync(expandHome(path), 'utf8'), path))
  } catch {
    return []
  }
}

/** The config as the editor shows it: literal credentials masked, env-file variable names listed. */
export function readEditableConfig(file: string): EditableConfig {
  const config = readRaw(file)
  const clone = JSON.parse(JSON.stringify(config)) as Json
  eachEnv(clone, (env) => {
    for (const [key, value] of Object.entries(env)) if (literalSecret(key, value)) env[key] = MASK
  })
  const envFiles: Record<string, string[]> = {}
  const referenced = new Set<string>()
  if (isObject(config.profiles)) {
    for (const profile of Object.values(config.profiles)) {
      if (isObject(profile) && typeof profile.envFile === 'string') envFiles[profile.envFile] = envFileNames(profile.envFile)
    }
  }
  eachEnv(config, (env) => {
    for (const value of Object.values(env)) {
      if (typeof value === 'string') for (const match of value.matchAll(REF)) referenced.add(match[1]!)
    }
  })
  const known = new Set(Object.values(envFiles).flat())
  const missing = [...referenced].filter((name) => !known.has(name) && process.env[name] === undefined).sort()
  return { path: file, config: clone, envFiles, missing }
}

/**
 * Validates and writes a config. Masked credentials keep their stored value; the
 * previous file is kept as `<file>.bak`. Invalid input changes nothing.
 */
export function saveEditableConfig(file: string, incoming: unknown, home = homedir()): void {
  if (!isObject(incoming)) throw new Error('config must be an object')
  const current = existsSync(file) ? readRaw(file) : {}
  const next = JSON.parse(JSON.stringify(incoming)) as Json
  restoreMasked(next, current)
  const dir = mkdtempSync(join(tmpdir(), 'sdm-config-check-'))
  try {
    const probe = join(dir, 'config.json')
    writeFileSync(probe, JSON.stringify(next))
    try {
      loadUserConfig(probe, { home })
    } catch (err) {
      throw new Error((err as Error).message.replace(`${probe}: `, ''))
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  mkdirSync(dirname(file), { recursive: true })
  if (existsSync(file)) copyFileSync(file, `${file}.bak`)
  writeFileSync(`${file}.tmp`, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 })
  renameSync(`${file}.tmp`, file)
}

function restoreMasked(next: Json, current: Json): void {
  if (!isObject(next.profiles)) return
  for (const [name, profile] of Object.entries(next.profiles)) {
    if (!isObject(profile)) continue
    const old = isObject(current.profiles) && isObject(current.profiles[name]) ? (current.profiles[name] as Json) : {}
    const restore = (env: unknown, oldEnv: unknown, where: string): void => {
      if (!isObject(env)) return
      for (const [key, value] of Object.entries(env)) {
        if (value !== MASK) continue
        const stored = isObject(oldEnv) ? oldEnv[key] : undefined
        if (typeof stored !== 'string') throw new Error(`${where}.${key}: type the value again; the stored one is gone`)
        env[key] = stored
      }
    }
    restore(profile.env, old.env, `profiles.${name}.env`)
    if (isObject(profile.accounts)) {
      for (const [accountName, account] of Object.entries(profile.accounts)) {
        if (!isObject(account)) continue
        const oldAccount = isObject(old.accounts) ? (old.accounts as Json)[accountName] : undefined
        restore(account.env, isObject(oldAccount) ? oldAccount.env : undefined, `profiles.${name}.accounts.${accountName}.env`)
      }
    }
  }
}

/** The env files the config names; secrets may only be written to one of these. */
function allowedEnvFiles(configFile: string, home: string): string[] {
  const raw = readRaw(configFile)
  if (!isObject(raw.profiles)) return []
  return Object.values(raw.profiles).flatMap((profile) =>
    isObject(profile) && typeof profile.envFile === 'string' ? [expandHome(profile.envFile, home)] : [],
  )
}

/** Sets (or, with `value` undefined, removes) one `export NAME=value` line in a profile's env file. */
export function writeSecret(
  configFile: string,
  envFile: string,
  name: string,
  value: string | undefined,
  home = homedir(),
): void {
  if (!VAR_NAME.test(name)) throw new Error('variable names use letters, digits and underscores')
  const target = expandHome(envFile, home)
  if (!allowedEnvFiles(configFile, home).includes(target)) {
    throw new Error('that file is not the env file of any profile; save the profile first')
  }
  if (value !== undefined && /[\r\n'"]/.test(value)) throw new Error('the key must be one line without quotes')
  const lines = existsSync(target) ? readFileSync(target, 'utf8').split('\n') : []
  const pattern = new RegExp(`^\\s*(export\\s+)?${name}\\s*=`)
  const kept = lines.filter((line) => !pattern.test(line))
  while (kept.length > 0 && kept[kept.length - 1] === '') kept.pop()
  if (value !== undefined) kept.push(`export ${name}='${value}'`)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, `${kept.join('\n')}\n`, { mode: 0o600 })
  chmodSync(target, 0o600)
}

/** The bearer token an account (or the profile itself) would run with, resolved from the env file. */
export function accountToken(profile: Profile, account: string | undefined): { token?: string; baseUrl?: string } {
  const overlay = account !== undefined ? profile.accounts?.[account]?.env : undefined
  const merged: Profile = { ...profile, env: { ...profile.env, ...(overlay ?? {}) } }
  const fileValues = profile.envFile ? parseEnvFile(readFileSync(profile.envFile, 'utf8'), profile.envFile) : {}
  const env = buildEnv(merged, process.env, fileValues)
  return { token: env.ANTHROPIC_AUTH_TOKEN, baseUrl: env.ANTHROPIC_BASE_URL }
}

export interface OllamaUsage {
  range: string
  totals: { requests: number; usd: number; inputTokens: number; cachedInputTokens: number; outputTokens: number }
  buckets: { from: string; requests: number; usd: number; tokens: number }[]
  fetchedAt: string
}

const cloudCache = new Map<string, { at: number; value: unknown }>()

interface CloudOptions {
  baseUrl?: string
  fetchImpl?: typeof fetch
  now?: number
}

/** One authenticated GET to Ollama Cloud (10 requests/min per user, so answers are cached for a minute). */
async function ollamaGet<T>(path: string, token: string, options: CloudOptions, parse: (data: Json, now: number) => T): Promise<T> {
  const base = options.baseUrl ?? process.env.SOFTDEV_OLLAMA_URL ?? 'https://ollama.com'
  const now = options.now ?? Date.now()
  const key = `${base}${path}|${token}`
  const hit = cloudCache.get(key)
  if (hit && now - hit.at < 60_000) return hit.value as T
  const response = await (options.fetchImpl ?? fetch)(`${base}${path}`, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(10_000),
  })
  if (response.status === 401) throw new Error('Ollama rejected this key (401). Check that it is a valid API key.')
  if (response.status === 429) throw new Error('Ollama rate limit reached (10 requests a minute); try again shortly.')
  if (!response.ok) throw new Error(`Ollama request failed (HTTP ${response.status})`)
  const value = parse(obj(await response.json()), now)
  cloudCache.set(key, { at: now, value })
  return value
}

/** `GET /api/usage`: spend, requests and tokens over a range. */
export function fetchOllamaUsage(token: string, range: '24h' | '7d' | '30d', options: CloudOptions = {}): Promise<OllamaUsage> {
  return ollamaGet(`/api/usage?range=${range}`, token, options, (data, now) => {
    const t = obj(data.totals)
    return {
      range,
      totals: {
        requests: Number(t.request_count ?? 0),
        usd: Number(t.usage_usd ?? 0),
        inputTokens: Number(t.input_tokens ?? 0),
        cachedInputTokens: Number(t.cached_input_tokens ?? 0),
        outputTokens: Number(t.output_tokens ?? 0),
      },
      buckets: (Array.isArray(data.buckets) ? data.buckets : []).map((entry) => {
        const bucket = obj(entry)
        return {
          from: String(bucket.from ?? ''),
          requests: Number(bucket.request_count ?? 0),
          usd: Number(bucket.usage_usd ?? 0),
          tokens: Number(bucket.input_tokens ?? 0) + Number(bucket.output_tokens ?? 0),
        }
      }),
      fetchedAt: new Date(now).toISOString(),
    }
  })
}

export interface LimitWindow {
  remainingPercent: number
  resetsAt?: string
}

export interface OllamaBalance {
  /** Credit plans report included USD; legacy plans report session and weekly limits. */
  included:
    | { kind: 'credits'; balanceUsd: number; allowanceUsd: number; from?: string; until?: string }
    | { kind: 'limits'; session?: LimitWindow; weekly?: LimitWindow }
  purchasedUsd: number
}

/** 0 means nothing is left; otherwise roughly how much remains (0..1), used to pick the next account. */
export function balanceScore(balance: OllamaBalance): number {
  const included = balance.included
  const left =
    included.kind === 'limits'
      ? Math.min(1, ...[included.session, included.weekly].flatMap((w) => (w ? [w.remainingPercent / 100] : [])))
      : included.allowanceUsd > 0
        ? included.balanceUsd / included.allowanceUsd
        : 0
  if (left > 0) return left
  return balance.purchasedUsd > 0 ? 0.5 : 0
}

function limitWindow(value: unknown): LimitWindow | undefined {
  const raw = obj(value)
  if (typeof raw.remaining_percent !== 'number') return undefined
  return { remainingPercent: raw.remaining_percent, ...(typeof raw.resets_at === 'string' ? { resetsAt: raw.resets_at } : {}) }
}

/** `GET /api/balance`: remaining included and purchased credits, or the legacy session/weekly limits. */
export function fetchOllamaBalance(token: string, options: CloudOptions = {}): Promise<OllamaBalance> {
  return ollamaGet('/api/balance', token, options, (data) => {
    const inc = obj(data.included)
    const period = obj(inc.period)
    const included: OllamaBalance['included'] =
      inc.session || inc.weekly
        ? { kind: 'limits', session: limitWindow(inc.session), weekly: limitWindow(inc.weekly) }
        : {
            kind: 'credits',
            balanceUsd: Number(inc.balance_usd ?? 0),
            allowanceUsd: Number(inc.allowance_usd ?? 0),
            ...(typeof period.from === 'string' ? { from: period.from } : {}),
            ...(typeof period.until === 'string' ? { until: period.until } : {}),
          }
    return { included, purchasedUsd: Number(obj(data.purchased).balance_usd ?? 0) }
  })
}
