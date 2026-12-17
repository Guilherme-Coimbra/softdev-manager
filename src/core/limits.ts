import { execFile } from 'node:child_process'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { open, readdir, readFile, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { accountToken, fetchOllamaBalance } from './configEditor'
import { isOllamaCloudUrl, type Profile } from './config'

/**
 * How much of each subscription's limits is used, read from where the provider shows it (no tokens spent):
 * - a Claude login: the `rate_limit_info` Claude Code writes into every session record (five-hour and weekly use);
 * - agy (Google): its `/usage` screen, read in a hidden terminal (a weekly and a five-hour limit per model group);
 * - Ollama Cloud: its usage API, per account (the included credits, or the session and weekly limits).
 * A pay-as-you-go provider (DeepSeek, a custom URL) has no limit of its own: the app's budget is its limit.
 */
export interface LimitWindowUse {
  /** What the window covers, e.g. `Five-hour`, `Weekly`, `Gemini models · Weekly`, `Included credits`. */
  label: string
  usedPercent: number
  resetsAt?: string
  /** Why the number may differ from what the provider shows now (e.g. it was reset since it was read). */
  note?: string
}

export interface SubscriptionLimits {
  profile: string
  account?: string
  kind: 'claude' | 'agy' | 'ollama' | 'payg'
  windows: LimitWindowUse[]
  /** When the numbers were read (Claude: the newest session record that had them). */
  asOf?: string
  /** Money left on a pay-as-you-go account, where the provider tells it (DeepSeek). */
  balance?: { amount: number; currency: string }
  error?: string
}

export type Billing = 'subscription' | 'payg'

/** A subscription (fixed price, provider limits) or pay-as-you-go (paid per token: the app's budget applies). */
export function billingOf(profile: Profile): Billing {
  if (profile.billing) return profile.billing
  if (profile.harness === 'agy') return 'subscription'
  const url = profile.env.ANTHROPIC_BASE_URL
  if (!url) return 'subscription'
  return isOllamaCloudUrl(url) || /localhost|127\.0\.0\.1/.test(url) ? 'subscription' : 'payg'
}

export function limitsKind(profile: Profile): SubscriptionLimits['kind'] {
  if (profile.harness === 'agy') return 'agy'
  const url = profile.env.ANTHROPIC_BASE_URL
  if (!url) return 'claude'
  return isOllamaCloudUrl(url) ? 'ollama' : 'payg'
}

// ---------- Claude ----------

interface RateLimitInfo {
  unifiedWindows?: Record<string, { utilization?: number; resetsAt?: number }>
}

const CLAUDE_WINDOWS: Record<string, string> = { five_hour: 'Five-hour', seven_day: 'Weekly', seven_day_opus: 'Weekly · Opus', seven_day_sonnet: 'Weekly · Sonnet' }

/** The newest `rate_limit_info` in a text (a session record), with its windows. */
export function parseRateLimit(text: string): LimitWindowUse[] | undefined {
  const at = text.lastIndexOf('"rate_limit_info":')
  if (at < 0) return undefined
  const start = text.indexOf('{', at)
  let depth = 0
  let end = start
  for (; end < text.length; end += 1) {
    if (text[end] === '{') depth += 1
    else if (text[end] === '}') {
      depth -= 1
      if (depth === 0) break
    }
  }
  try {
    const info = JSON.parse(text.slice(start, end + 1)) as RateLimitInfo
    const now = Date.now()
    // A window whose reset time has passed since it was read starts again from nothing.
    const windows = Object.entries(info.unifiedWindows ?? {}).map(([key, window]) => {
      const reset = window.resetsAt ? window.resetsAt * 1000 : undefined
      const past = reset !== undefined && reset < now
      return {
        label: CLAUDE_WINDOWS[key] ?? key,
        usedPercent: past ? 0 : Math.round((window.utilization ?? 0) * 1000) / 10,
        ...(reset !== undefined && !past ? { resetsAt: new Date(reset).toISOString() } : {}),
        ...(past ? { note: 'reset since it was read' } : {}),
      }
    })
    return windows.length ? windows : undefined
  } catch {
    return undefined
  }
}

async function tail(file: string, bytes = 262_144): Promise<string> {
  const handle = await open(file, 'r')
  try {
    const size = (await handle.stat()).size
    const length = Math.min(size, bytes)
    const buffer = Buffer.alloc(length)
    await handle.read(buffer, 0, length, size - length)
    return buffer.toString('utf8')
  } finally {
    await handle.close()
  }
}

/** Session records changed in the last week, newest first (Claude Code's transcripts and the app's stage streams). */
async function recentRecords(dirs: string[], maxAgeMs = 7 * 86_400_000): Promise<{ file: string; mtime: number }[]> {
  const out: { file: string; mtime: number }[] = []
  const now = Date.now()
  const walk = async (dir: string, depth: number): Promise<void> => {
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const path = join(dir, entry.name)
      if (entry.isDirectory() && depth > 0) await walk(path, depth - 1)
      else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        const info = await stat(path).catch(() => undefined)
        if (info && now - info.mtimeMs < maxAgeMs) out.push({ file: path, mtime: info.mtimeMs })
      }
    }
  }
  for (const dir of dirs) await walk(dir, 6)
  return out.sort((a, b) => b.mtime - a.mtime)
}

export async function claudeLimits(journalRoot: string, env: NodeJS.ProcessEnv = process.env): Promise<Omit<SubscriptionLimits, 'profile' | 'kind'>> {
  const claudeDir = env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude')
  const records = await recentRecords([join(claudeDir, 'projects'), join(journalRoot, 'issues'), join(journalRoot, 'claude-probe')])
  for (const record of records.slice(0, 40)) {
    const windows = parseRateLimit(await tail(record.file).catch(() => ''))
    if (windows) return { windows, asOf: new Date(record.mtime).toISOString() }
  }
  return { windows: [], error: 'no Claude session in the last week reported its limits yet' }
}

/**
 * Asks Claude for its limits now: the smallest unattended turn (Haiku, "ok", no tools, no MCP), whose record carries
 * them. A few thousand tokens; only when a person asks (Subscriptions → Refresh) and the last reading is old.
 */
export async function probeClaude(claudePath: string, env: Record<string, string>, journalRoot: string): Promise<void> {
  const dir = join(journalRoot, 'claude-probe')
  mkdirSync(dir, { recursive: true })
  const { writeFile } = await import('node:fs/promises')
  const out = await new Promise<string>((resolve) =>
    execFile(claudePath, ['-p', 'Reply ok.', '--model', 'haiku', '--output-format', 'stream-json', '--verbose', '--tools', '', '--strict-mcp-config', '--max-turns', '1'], { cwd: dir, env, timeout: 90_000, maxBuffer: 4_000_000 }, (_err, stdout) => resolve(String(stdout ?? ''))),
  )
  if (out.includes('rate_limit_info')) await writeFile(join(dir, 'probe.jsonl'), out)
}

// ---------- agy ----------

/** The groups and windows of agy's `/usage` screen ("Weekly Limit Remaining … 87.50%"). */
export function parseAgyUsage(screen: string): LimitWindowUse[] {
  const out: LimitWindowUse[] = []
  let group = ''
  let window = ''
  for (const raw of screen.split('\n')) {
    const line = raw.trim()
    if (/^[A-Z][A-Z &]+MODELS$/.test(line)) group = line.charAt(0) + line.slice(1).toLowerCase()
    const named = /^(Weekly|Five Hour) Limit Remaining/i.exec(line)
    if (named) window = /five/i.test(named[1]) ? 'Five-hour' : 'Weekly'
    const percent = /\]\s*([\d.]+)%/.exec(line)
    if (percent && window) {
      out.push({ label: `${group || 'Models'} · ${window}`, usedPercent: Math.round((100 - Number(percent[1])) * 10) / 10 })
      window = ''
    }
  }
  return out
}

let agyCache: { at: number; value: Omit<SubscriptionLimits, 'profile' | 'kind'> } | undefined

/** Opens agy in a hidden terminal, asks `/usage`, reads the screen and closes it (no prompt: no tokens). Cached. */
export async function agyLimits(command = 'agy', maxAgeMs = 10 * 60_000, dir = join(tmpdir(), 'softdev-agy-usage')): Promise<Omit<SubscriptionLimits, 'profile' | 'kind'>> {
  if (agyCache && Date.now() - agyCache.at < maxAgeMs) return agyCache.value
  const socket = `softdev-agy-usage-${process.pid}`
  mkdirSync(dir, { recursive: true })
  // A folder agy has not seen asks "Do you trust it?" first: the app's own empty folder is trusted once.
  trustAgyFolder(dir)
  const tmux = (args: string[]) =>
    new Promise<string>((resolve, reject) => execFile('tmux', ['-L', socket, ...args], { timeout: 10_000 }, (err, stdout) => (err ? reject(err) : resolve(stdout))))
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
  let value: Omit<SubscriptionLimits, 'profile' | 'kind'>
  try {
    await tmux(['new-session', '-d', '-x', '120', '-y', '60', '-s', 'q', '-c', dir, command])
    let ready = false
    for (let i = 0; i < 30 && !ready; i += 1) {
      await sleep(1000)
      ready = /for shortcuts|auto ·/.test(await tmux(['capture-pane', '-p', '-t', 'q']).catch(() => ''))
    }
    await tmux(['send-keys', '-t', 'q', 'Escape'])
    await sleep(500)
    await tmux(['send-keys', '-t', 'q', '-l', '/usage'])
    await sleep(1500)
    await tmux(['send-keys', '-t', 'q', 'Enter'])
    let windows: LimitWindowUse[] = []
    for (let i = 0; i < 15 && windows.length < 2; i += 1) {
      await sleep(1000)
      windows = parseAgyUsage(await tmux(['capture-pane', '-p', '-t', 'q', '-S', '-120']).catch(() => ''))
    }
    value = windows.length ? { windows, asOf: new Date().toISOString() } : { windows: [], error: 'agy did not show its usage (is it signed in?)' }
  } catch (err) {
    value = { windows: [], error: `agy could not be asked: ${(err as Error).message}` }
  } finally {
    await tmux(['kill-server']).catch(() => undefined)
  }
  agyCache = { at: Date.now(), value }
  return value
}

/** Adds a folder the app owns to agy's trusted workspaces (what answering "Yes, I trust this folder" writes). */
export function trustAgyFolder(dir: string, home = homedir()): void {
  const file = join(home, '.gemini', 'antigravity-cli', 'settings.json')
  let settings: { trustedWorkspaces?: unknown } & Record<string, unknown> = {}
  try {
    settings = JSON.parse(readFileSync(file, 'utf8')) as typeof settings
  } catch {
    return // agy not set up here: nothing to trust
  }
  const list = Array.isArray(settings.trustedWorkspaces) ? (settings.trustedWorkspaces as string[]) : []
  if (list.includes(dir)) return
  writeFileSync(`${file}.softdev.tmp`, `${JSON.stringify({ ...settings, trustedWorkspaces: [...list, dir] }, null, 2)}\n`)
  renameSync(`${file}.softdev.tmp`, file)
}

// ---------- Ollama ----------

export async function ollamaLimits(profile: Profile, account: string | undefined): Promise<Omit<SubscriptionLimits, 'profile' | 'kind'>> {
  let token: string | undefined
  try {
    token = accountToken(profile, account).token
  } catch (err) {
    return { windows: [], error: (err as Error).message }
  }
  if (!token) return { windows: [], error: 'no API key for this account' }
  try {
    const balance = await fetchOllamaBalance(token)
    const included = balance.included
    const windows: LimitWindowUse[] =
      included.kind === 'limits'
        ? [
            ...(included.session ? [{ label: 'Session', usedPercent: Math.round((100 - included.session.remainingPercent) * 10) / 10, ...(included.session.resetsAt ? { resetsAt: included.session.resetsAt } : {}) }] : []),
            ...(included.weekly ? [{ label: 'Weekly', usedPercent: Math.round((100 - included.weekly.remainingPercent) * 10) / 10, ...(included.weekly.resetsAt ? { resetsAt: included.weekly.resetsAt } : {}) }] : []),
          ]
        : included.allowanceUsd > 0
          ? [{ label: `Included credits ($${included.allowanceUsd.toFixed(0)})`, usedPercent: Math.round((1 - included.balanceUsd / included.allowanceUsd) * 1000) / 10, ...(included.until ? { resetsAt: included.until } : {}) }]
          : []
    return { windows, asOf: new Date().toISOString() }
  } catch (err) {
    return { windows: [], error: (err as Error).message }
  }
}

/**
 * The money left on a pay-as-you-go account, where the provider has a way to ask (DeepSeek's `/user/balance`, with the
 * key the profile already uses). Others: nothing to show but what the work used.
 */
export async function paygBalance(profile: Profile, fetchImpl: typeof fetch = fetch): Promise<Omit<SubscriptionLimits, 'profile' | 'kind'>> {
  const url = profile.env.ANTHROPIC_BASE_URL ?? ''
  if (!/api\.deepseek\.com/.test(url)) return { windows: [] }
  let token: string | undefined
  try {
    token = accountToken(profile, undefined).token
  } catch (err) {
    return { windows: [], error: (err as Error).message }
  }
  if (!token) return { windows: [], error: 'no API key to ask the balance with' }
  try {
    const response = await fetchImpl('https://api.deepseek.com/user/balance', { headers: { authorization: `Bearer ${token}`, accept: 'application/json' }, signal: AbortSignal.timeout(10_000) })
    const body = (await response.json()) as { balance_infos?: { currency?: string; total_balance?: string }[] }
    const info = body.balance_infos?.find((entry) => entry.currency === 'USD') ?? body.balance_infos?.[0]
    if (!info) return { windows: [], error: `DeepSeek answered HTTP ${response.status} without a balance` }
    return { windows: [], balance: { amount: Number(info.total_balance ?? 0), currency: info.currency ?? 'USD' }, asOf: new Date().toISOString() }
  } catch (err) {
    return { windows: [], error: `DeepSeek balance: ${(err as Error).message}` }
  }
}

/** Every subscription's limits, one entry per provider (per account for Ollama). */
export async function readAllLimits(profiles: Record<string, Profile>, journalRoot: string): Promise<SubscriptionLimits[]> {
  const out: SubscriptionLimits[] = []
  let claude: Omit<SubscriptionLimits, 'profile' | 'kind'> | undefined
  for (const [name, profile] of Object.entries(profiles)) {
    const kind = limitsKind(profile)
    if (kind === 'claude') out.push({ profile: name, kind, ...(claude ??= await claudeLimits(journalRoot)) })
    else if (kind === 'agy') out.push({ profile: name, kind, ...(await agyLimits(profile.command ?? 'agy', undefined, join(journalRoot, 'agy-usage'))) })
    else if (kind === 'ollama') {
      const accounts = Object.keys(profile.accounts ?? {})
      for (const account of accounts.length ? accounts : [undefined]) out.push({ profile: name, ...(account ? { account } : {}), kind, ...(await ollamaLimits(profile, account)) })
    } else out.push({ profile: name, kind, ...(await paygBalance(profile)) })
  }
  return out
}

/** Read only for tests: forget the cached agy reading. */
export function clearAgyLimitsCache(): void {
  agyCache = undefined
}

export async function readFileSafe(path: string): Promise<string> {
  return readFile(path, 'utf8').catch(() => '')
}

const alertsFile = (root: string): string => join(root, 'connectors', 'limit-alerts.json')

/** Which limit warnings were already given (one per subscription, window, reset and threshold). */
export async function readLimitAlerts(root: string): Promise<string[]> {
  try {
    const parsed = JSON.parse(await readFile(alertsFile(root), 'utf8')) as { told?: unknown }
    return Array.isArray(parsed.told) ? parsed.told.filter((entry): entry is string => typeof entry === 'string') : []
  } catch {
    return []
  }
}

export async function writeLimitAlerts(root: string, told: string[]): Promise<void> {
  const { mkdir, rename, writeFile } = await import('node:fs/promises')
  const file = alertsFile(root)
  await mkdir(join(root, 'connectors'), { recursive: true })
  await writeFile(`${file}.${process.pid}.tmp`, JSON.stringify({ told: told.slice(-300) }))
  await rename(`${file}.${process.pid}.tmp`, file)
}

const readingFile = (root: string): string => join(root, 'connectors', 'limits.json')

/** The last reading of every subscription's limits (written by the owner's periodic check and by a refresh). */
export async function saveLimitsReading(root: string, limits: SubscriptionLimits[]): Promise<void> {
  const { mkdir, rename, writeFile } = await import('node:fs/promises')
  await mkdir(join(root, 'connectors'), { recursive: true })
  const file = readingFile(root)
  await writeFile(`${file}.${process.pid}.tmp`, JSON.stringify({ at: new Date().toISOString(), limits }))
  await rename(`${file}.${process.pid}.tmp`, file)
}

export async function lastLimitsReading(root: string): Promise<{ at: string; limits: SubscriptionLimits[] } | undefined> {
  try {
    return JSON.parse(await readFile(readingFile(root), 'utf8')) as { at: string; limits: SubscriptionLimits[] }
  } catch {
    return undefined
  }
}
