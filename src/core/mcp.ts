import { spawn } from 'node:child_process'

/**
 * `degraded` is the CLI's "Connected · tools fetch failed — Request timed out": the
 * server answered but its tool list did not, which is exactly when a reconnect helps.
 */
export type McpServerState = 'connected' | 'degraded' | 'failed' | 'needs-auth' | 'pending' | 'disabled' | 'unknown'

/** One configured MCP server as reported by `claude mcp list`. */
export interface McpServerHealth {
  name: string
  target: string
  transport?: string
  state: McpServerState
  /** The status text from the CLI, for example "✔ Connected". */
  detail: string
}

export interface McpHealth {
  at: string
  servers: McpServerHealth[]
  /** The "claude.ai connectors are disabled …" line, when present. */
  warning?: string
  error?: string
}

export interface McpHealthOptions {
  claudePath: string
  cwd: string
  env?: Record<string, string>
  timeoutMs?: number
}

const DEFAULT_TIMEOUT_MS = 30_000
const DEFAULT_TTL_MS = 60_000
const FAILURE_TTL_MS = 15_000

function stripAnsi(text: string): string {
  return text.replace(/\u001b\[[0-9;]*m/g, '')
}

function classify(detail: string): McpServerState {
  const lower = detail.toLowerCase()
  if (lower.includes('tools fetch failed') || lower.includes('timed out')) return 'degraded'
  if (lower.includes('connected')) return 'connected'
  if (lower.includes('failed') || lower.includes('error')) return 'failed'
  if (lower.includes('pending')) return 'pending'
  if (lower.includes('auth') || lower.includes('login')) return 'needs-auth'
  if (lower.includes('disabled')) return 'disabled'
  return 'unknown'
}

/**
 * Parses the human output of `claude mcp list`:
 *
 *   figma-local: https://mcp.figma.com/mcp (HTTP) - ✔ Connected
 *   notion-local: https://mcp.notion.com/mcp (HTTP) - ✔ Connected
 *
 * The first line may be a `⚠` warning about claude.ai connectors. A server target can
 * contain a colon, so the name is split at the first ": " and the status at the last
 * " - ". Unknown shapes are kept as servers with an `unknown` state rather than dropped.
 */
export function parseMcpList(text: string): { servers: McpServerHealth[]; warning?: string } {
  const servers: McpServerHealth[] = []
  let warning: string | undefined
  for (const rawLine of stripAnsi(text).split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    if (line.startsWith('⚠')) {
      warning = warning ? `${warning} ${line.replace(/^⚠\s*/, '')}` : line.replace(/^⚠\s*/, '')
      continue
    }
    if (/^checking mcp server health/i.test(line)) continue
    const colon = line.indexOf(': ')
    if (colon <= 0) continue
    const name = line.slice(0, colon).trim()
    const rest = line.slice(colon + 2).trim()
    if (!name || !rest) continue
    const statusAt = rest.lastIndexOf(' - ')
    const detail = statusAt >= 0 ? rest.slice(statusAt + 3).trim() : ''
    const targetPart = (statusAt >= 0 ? rest.slice(0, statusAt) : rest).trim()
    const transportMatch = /^(.*?)\s+\(([^()]+)\)$/.exec(targetPart)
    servers.push({
      name,
      target: (transportMatch ? transportMatch[1] : targetPart).trim(),
      ...(transportMatch ? { transport: transportMatch[2] } : {}),
      state: classify(detail),
      detail: detail || 'status not reported',
    })
  }
  return { servers, ...(warning ? { warning } : {}) }
}

/** Runs `claude mcp list` once. The CLI health-checks every configured server. */
export async function readMcpHealth(options: McpHealthOptions): Promise<McpHealth> {
  const at = new Date().toISOString()
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  return new Promise<McpHealth>((resolve) => {
    let stdout = ''
    let stderr = ''
    let settled = false
    let killTimer: NodeJS.Timeout | undefined
    const finish = (health: McpHealth): void => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      if (killTimer) clearTimeout(killTimer)
      resolve(health)
    }
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(options.claudePath, ['mcp', 'list'], {
        cwd: options.cwd,
        env: { ...process.env, ...(options.env ?? {}) },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (err) {
      resolve({ at, servers: [], error: (err as Error).message })
      return
    }
    child.stdout?.on('data', (chunk: Buffer) => void (stdout += chunk.toString()))
    child.stderr?.on('data', (chunk: Buffer) => void (stderr += chunk.toString()))
    child.on('error', (err) => finish({ at, servers: [], error: err.message }))
    child.on('close', (code) => {
      const parsed = parseMcpList(stdout)
      if (code === 0) {
        finish({ at, ...parsed })
        return
      }
      const detail = stripAnsi(stderr || stdout).trim()
      finish({
        at,
        ...parsed,
        error: detail || `claude mcp list exited ${code}`,
      })
    })
    const timer = setTimeout(() => {
      child.kill('SIGTERM')
      killTimer = setTimeout(() => child.kill('SIGKILL'), 2_000)
      finish({ at, servers: [], error: `MCP health check timed out after ${timeoutMs} ms` })
    }, timeoutMs)
  })
}

export interface McpHealthCheckerOptions extends McpHealthOptions {
  ttlMs?: number
}

/**
 * Caches the last health answer so opening Settings and the 3 s page refresh do not
 * start a new `claude mcp list` every time. A failed check is cached briefly only.
 */
export class McpHealthChecker {
  private cache?: { at: number; health: McpHealth }
  private inFlight?: Promise<McpHealth>

  constructor(private readonly options: McpHealthCheckerOptions) {}

  async get(input: { refresh?: boolean } = {}): Promise<McpHealth> {
    const now = Date.now()
    if (!input.refresh && this.cache) {
      const ttl = this.cache.health.error ? FAILURE_TTL_MS : (this.options.ttlMs ?? DEFAULT_TTL_MS)
      if (now - this.cache.at < ttl) return this.cache.health
    }
    if (this.inFlight) return this.inFlight
    this.inFlight = readMcpHealth(this.options)
      .then((health) => {
        this.cache = { at: Date.now(), health }
        return health
      })
      .finally(() => {
        this.inFlight = undefined
      })
    return this.inFlight
  }
}
