import { open, readdir, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { EXPIRED_TOKEN, PROVIDER_REJECTED, type ModelUsage, type RunMeta } from './status'

export interface SessionCost {
  path: string
  reportedCostUsd?: number
  modelUsage?: Record<string, ModelUsage>
  hasUnknownModelCost: boolean
}

interface CachedCost {
  mtimeMs: number
  size: number
  value: SessionCost | null
}

const pathCache = new Map<string, string>()
const costCache = new Map<string, CachedCost>()
const TAIL_BYTES = 1_048_576

/** Last write to the session transcript, used to detect an idle PM waiting at the prompt. */
export async function sessionLastActivity(
  run: Pick<RunMeta, 'cwd' | 'sessionId'>,
  env: NodeJS.ProcessEnv = process.env,
): Promise<number | undefined> {
  const path = await transcriptPath(run.cwd, run.sessionId, env)
  if (!path) return undefined
  try {
    return (await stat(path)).mtimeMs
  } catch {
    return undefined
  }
}

export interface SessionApiError {
  /** `limit` = usage or rate limit, `auth` = rejected credentials, `expired` = a lapsed access token (a new start
   * refreshes it), `network` = the API could not be reached (DNS, connection; the same session carries on once the
   * network is back), `other` = anything else. */
  kind: 'limit' | 'auth' | 'expired' | 'network' | 'other'
  text: string
  /** When the error was written (ms since epoch). */
  at: number
  /** When Claude says the limit resets (ms since epoch). */
  resetsAt?: number
}

const RESET_TIME = /\bresets\s+(?:(?<month>[a-z]{3})\s+(?<day>\d{1,2})(?:\s+at|,)?\s+)?(?<hour>\d{1,2})(?::(?<minute>\d{2}))?\s*(?<period>am|pm)\b(?:\s*\((?<zone>[^)]+)\))?/i
/** Gemini/agy: "Resets in 57h39m6s", "resets in 2d 3h", "resets in 45m". */
const RESET_IN = /\bresets?\s+in\s+((?:\d+\s*[dhms]\s*)+)/i
const UNIT_MS: Record<string, number> = { d: 86_400_000, h: 3_600_000, m: 60_000, s: 1_000 }
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const DAY_MS = 86_400_000

/** Claude Code: "API Error: Can't reach the API server — check your internet or DNS (EAI_AGAIN)", "Connection error." */
const NETWORK_ERROR = /can't reach the api server|connection error|\b(?:EAI_AGAIN|ENOTFOUND|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENETUNREACH)\b|fetch failed|socket hang up/i

export function classifyApiError(text: string, code?: string): SessionApiError['kind'] {
  if (EXPIRED_TOKEN.test(text)) return 'expired'
  if (code === 'authentication_failed') return 'auth'
  if (code === 'rate_limit' || code === 'rate_limit_error' || code === 'billing_error') return 'limit'
  if (PROVIDER_REJECTED.test(text) || /authentication/i.test(text)) return 'auth'
  if (/\b429\b|\b(?:usage|rate|session|weekly|monthly spend|\d+-hour) limit\b|\bhit your limit\b|quota|credit balance|limit reached|limit exceeded/i.test(text) || RESET_TIME.test(text) || RESET_IN.test(text)) return 'limit'
  if (NETWORK_ERROR.test(text)) return 'network'
  return 'other'
}

/** Claude omits the date for nearby resets and the year for dated resets. Use the
 * transcript timestamp in Claude's time zone so a restart after the reset still
 * recovers the original deadline. */
export function parseResetTime(text: string, at: number): number | undefined {
  const relative = RESET_IN.exec(text)?.[1]
  if (relative) {
    let ms = 0
    for (const [, amount, unit] of relative.matchAll(/(\d+)\s*([dhms])/gi)) ms += Number(amount) * UNIT_MS[unit.toLowerCase()]
    return at + ms
  }
  const reset = RESET_TIME.exec(text)?.groups
  if (!reset) return undefined
  const hour = Number(reset.hour)
  const minute = Number(reset.minute ?? 0)
  if (hour < 1 || hour > 12 || minute > 59) return undefined
  const hour24 = hour % 12 + (reset.period?.toLowerCase() === 'pm' ? 12 : 0)

  let formatter: Intl.DateTimeFormat
  try {
    formatter = new Intl.DateTimeFormat('en-US', { timeZone: reset.zone, timeZoneName: 'longOffset' })
  } catch {
    return undefined
  }
  const offsetAt = (time: number): number => {
    const name = formatter.formatToParts(time).find((part) => part.type === 'timeZoneName')?.value
    const offset = /^GMT([+-])(\d{2}):(\d{2})$/.exec(name ?? '')
    return offset ? (offset[1] === '-' ? -1 : 1) * (Number(offset[2]) * 60 + Number(offset[3])) * 60_000 : 0
  }
  const local = new Date(at + offsetAt(at))
  const today = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate())
  let day = today
  if (reset.month) {
    const month = MONTHS.indexOf(reset.month.toLowerCase())
    const date = Number(reset.day)
    if (month < 0) return undefined
    const year = local.getUTCFullYear()
    day = Date.UTC(year, month, date)
    if (day < today) day = Date.UTC(year + 1, month, date)
    if (new Date(day).getUTCDate() !== date) return undefined
  }
  const wallTime = day + (hour24 * 60 + minute) * 60_000
  const atMinute = Math.floor(at / 60_000) * 60_000
  // Try both offsets around a DST change and keep only instants that match the displayed clock.
  const candidates = (time: number): number[] =>
    [...new Set([offsetAt(time - DAY_MS), offsetAt(time + DAY_MS)])]
      .map((offset) => time - offset)
      .filter((instant) => instant + offsetAt(instant) === time)
      .sort((a, b) => a - b)
  const sameDay = candidates(wallTime)
  if (sameDay.length === 0) return undefined
  const upcoming = sameDay.find((instant) => instant >= atMinute)
  if (upcoming !== undefined || reset.month) return upcoming ?? sameDay.at(-1)
  return candidates(wallTime + DAY_MS)[0]
}

/** Reads up to the last 256 KB of a session transcript as lines (the first may be partial). */
async function transcriptTail(run: Pick<RunMeta, 'cwd' | 'sessionId'>, env: NodeJS.ProcessEnv): Promise<string[] | undefined> {
  const path = await transcriptPath(run.cwd, run.sessionId, env)
  if (!path) return undefined
  try {
    const info = await stat(path)
    const size = Math.min(info.size, 262_144)
    const buffer = Buffer.alloc(size)
    const handle = await open(path, 'r')
    try {
      const { bytesRead } = await handle.read(buffer, 0, size, info.size - size)
      return buffer.subarray(0, bytesRead).toString('utf8').split(/\r?\n/)
    } finally {
      await handle.close()
    }
  } catch {
    return undefined
  }
}

export type TurnState = 'idle' | 'unfinished' | 'error'

/**
 * Whether the conversation's last turn finished. `unfinished`: the last message is the
 * user's (or a tool result) or the assistant's call to a tool that never got an answer,
 * so the process died or was killed mid-turn. `error`: the provider refused the request.
 * `idle`: the assistant answered; there is nothing to resume.
 */
function firstText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const part = content.find((entry) => entry && typeof entry === 'object' && (entry as { type?: unknown }).type === 'text') as { text?: unknown } | undefined
  return typeof part?.text === 'string' ? part.text : ''
}

export async function sessionTurnState(
  run: Pick<RunMeta, 'cwd' | 'sessionId'>,
  env: NodeJS.ProcessEnv = process.env,
): Promise<TurnState | undefined> {
  const lines = await transcriptTail(run, env)
  if (!lines) return undefined
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]
    if (!line || !(line.includes('"assistant"') || line.includes('"user"'))) continue
    let row: { type?: string; isApiErrorMessage?: boolean; message?: { content?: unknown } }
    try {
      row = JSON.parse(line)
    } catch {
      continue
    }
    // Someone pressed Escape: the turn was stopped on purpose, so it is over (closed when quiet, never auto-resumed).
    if (row.type === 'user' && /^\[Request interrupted by user/.test(firstText(row.message?.content))) return 'idle'
    if (row.type === 'user') return 'unfinished'
    if (row.type !== 'assistant') continue
    if (row.isApiErrorMessage === true) return 'error'
    const content = row.message?.content
    const callsTool = Array.isArray(content) && content.some((part) => part && typeof part === 'object' && (part as { type?: unknown }).type === 'tool_use')
    return callsTool ? 'unfinished' : 'idle'
  }
  return undefined
}

/**
 * Whether the session's latest assistant message is an API error (a usage limit, a
 * rejected key). Any normal assistant message after an error means it has recovered.
 */
export async function sessionApiError(
  run: Pick<RunMeta, 'cwd' | 'sessionId'>,
  env: NodeJS.ProcessEnv = process.env,
): Promise<SessionApiError | undefined> {
  const path = await transcriptPath(run.cwd, run.sessionId, env)
  if (!path) return undefined
  let text: string
  try {
    const info = await stat(path)
    const size = Math.min(info.size, 262_144)
    const buffer = Buffer.alloc(size)
    const handle = await open(path, 'r')
    try {
      const { bytesRead } = await handle.read(buffer, 0, size, info.size - size)
      text = buffer.subarray(0, bytesRead).toString('utf8')
    } finally {
      await handle.close()
    }
  } catch {
    return undefined
  }
  const lines = text.split(/\r?\n/)
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]
    if (!line || !line.includes('"assistant"')) continue
    let row: { type?: string; isApiErrorMessage?: boolean; error?: string; timestamp?: string; message?: { content?: unknown } }
    try {
      row = JSON.parse(line)
    } catch {
      continue // a partial line at the start of the window
    }
    if (row.type !== 'assistant') continue
    if (row.isApiErrorMessage !== true) return undefined
    const content = row.message?.content
    const message =
      typeof content === 'string'
        ? content
        : Array.isArray(content)
          ? content.map((part) => (part && typeof part === 'object' && 'text' in part ? String((part as { text: unknown }).text) : '')).join(' ')
          : ''
    const timestamp = Date.parse(row.timestamp ?? '')
    const at = Number.isFinite(timestamp) ? timestamp : Date.now()
    const kind = classifyApiError(message, row.error)
    const resetsAt = kind === 'limit' ? parseResetTime(message, at) : undefined
    return { kind, text: message.trim(), at, ...(resetsAt !== undefined ? { resetsAt } : {}) }
  }
  return undefined
}

export function claudeConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.CLAUDE_CONFIG_DIR?.trim() || join(homedir(), '.claude')
}

/** Claude Code names a project transcript directory after the working directory. */
export function encodeProjectDir(cwd: string): string {
  return cwd.replace(/[^A-Za-z0-9]/g, '-')
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

/**
 * Resolve `projects/<encoded-cwd>/<sessionId>.jsonl`. If the encoded name does not match
 * (a Claude Code version changed the encoding), look for the unique session file once.
 */
export async function transcriptPath(
  cwd: string,
  sessionId: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string | undefined> {
  if (!cwd || !sessionId) return undefined
  const root = join(claudeConfigDir(env), 'projects')
  const direct = join(root, encodeProjectDir(cwd), `${sessionId}.jsonl`)
  if (await exists(direct)) return direct
  const cacheKey = `${root}\u0000${sessionId}`
  const cached = pathCache.get(cacheKey)
  if (cached && (await exists(cached))) return cached
  try {
    for (const name of await readdir(root)) {
      const candidate = join(root, name, `${sessionId}.jsonl`)
      if (await exists(candidate)) {
        pathCache.set(cacheKey, candidate)
        return candidate
      }
    }
  } catch {
    // no Claude config directory
  }
  return undefined
}

function token(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

function costState(parsed: Record<string, unknown>): SessionCost | undefined {
  if (parsed.type !== 'cost-state') return undefined
  const rawModels = parsed.modelUsage
  const modelUsage: Record<string, ModelUsage> = Object.create(null) as Record<string, ModelUsage>
  if (rawModels && typeof rawModels === 'object' && !Array.isArray(rawModels)) {
    for (const [model, entry] of Object.entries(rawModels as Record<string, unknown>)) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
      const usage = entry as Record<string, unknown>
      modelUsage[model] = {
        inputTokens: token(usage.inputTokens),
        outputTokens: token(usage.outputTokens),
        cacheReadTokens: token(usage.cacheReadInputTokens),
        cacheCreationTokens: token(usage.cacheCreationInputTokens),
        costUsd: token(usage.costUSD),
      }
    }
  }
  const reported = parsed.totalCostUSD
  return {
    path: '',
    ...(typeof reported === 'number' && Number.isFinite(reported) && reported >= 0
      ? { reportedCostUsd: reported }
      : {}),
    ...(Object.keys(modelUsage).length > 0 ? { modelUsage } : {}),
    hasUnknownModelCost: parsed.hasUnknownModelCost === true,
  }
}

/** The last complete `cost-state` line, which is cumulative for the whole session. */
async function readCostState(path: string): Promise<SessionCost | null> {
  let text: string
  try {
    const info = await stat(path)
    if (info.size <= TAIL_BYTES) {
      text = await readFile(path, 'utf8')
    } else {
      const handle = await open(path, 'r')
      try {
        const start = info.size - TAIL_BYTES
        const buffer = Buffer.alloc(TAIL_BYTES)
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, start)
        text = buffer.subarray(0, bytesRead).toString('utf8')
        // Drop a partial first line unless this is the start of the file.
        if (start > 0) text = text.slice(text.indexOf('\n') + 1)
      } finally {
        await handle.close()
      }
    }
  } catch {
    return null
  }
  const lines = text.split(/\r?\n/)
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index].trim()
    if (!line) continue
    try {
      const parsed = JSON.parse(line) as Record<string, unknown>
      const state = costState(parsed)
      if (state) return { ...state, path }
    } catch {
      // partial trailing line or a non-JSON line
    }
  }
  return null
}

/**
 * Cost accounting for an interactive/generic session. The transcript is the only source;
 * a live session without a cost-state line returns undefined and is shown as pending.
 */
export async function sessionCost(
  run: Pick<RunMeta, 'cwd' | 'sessionId'>,
  env: NodeJS.ProcessEnv = process.env,
): Promise<SessionCost | undefined> {
  const path = await transcriptPath(run.cwd, run.sessionId, env)
  if (!path) return undefined
  let info
  try {
    info = await stat(path)
  } catch {
    return undefined
  }
  const cached = costCache.get(path)
  if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) {
    return cached.value ?? undefined
  }
  const value = await readCostState(path)
  costCache.set(path, { mtimeMs: info.mtimeMs, size: info.size, value })
  return value ?? undefined
}

/** Test hook: forget transcript paths and cached parses. */
export function clearSessionUsageCache(): void {
  pathCache.clear()
  costCache.clear()
}
