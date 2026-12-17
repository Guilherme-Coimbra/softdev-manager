import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/**
 * Whether each harness can run the workers' sessions: found, signed in, and (agy) which MCP servers it loads and
 * whether those that need a sign-in have one. Only names and states are read, never a token.
 */
export interface HarnessStatus {
  harness: 'claude' | 'agy'
  found: boolean
  version?: string
  signedIn?: boolean
  account?: string
  servers?: { name: string; kind: 'stdio' | 'http'; target: string; state: 'ready' | 'needs sign-in' | 'missing command' | 'app'; detail?: string }[]
  error?: string
}

const run = (command: string, args: string[]): Promise<{ ok: boolean; out: string }> =>
  new Promise((resolve) =>
    execFile(command, args, { timeout: 20_000, maxBuffer: 1_000_000 }, (err, stdout, stderr) => resolve({ ok: !err, out: `${stdout ?? ''}${stderr ?? ''}`.trim() })),
  )

export async function claudeStatus(claudePath = 'claude'): Promise<HarnessStatus> {
  const version = await run(claudePath, ['--version'])
  if (!version.ok) return { harness: 'claude', found: false, error: version.out.slice(0, 200) || 'not found' }
  const auth = await run(claudePath, ['auth', 'status'])
  let signedIn: boolean | undefined
  let account: string | undefined
  try {
    const parsed = JSON.parse(auth.out) as { loggedIn?: boolean; authMethod?: string; subscriptionType?: string }
    signedIn = parsed.loggedIn === true
    account = [parsed.authMethod, parsed.subscriptionType].filter(Boolean).join(' · ') || undefined
  } catch {
    // an older Claude Code without `auth status`
  }
  return { harness: 'claude', found: true, version: version.out.split('\n')[0], ...(signedIn !== undefined ? { signedIn } : {}), ...(account ? { account } : {}) }
}

export async function agyStatus(command = 'agy', home = homedir()): Promise<HarnessStatus> {
  const version = await run(command, ['--version'])
  if (!version.ok) return { harness: 'agy', found: false, error: version.out.slice(0, 200) || 'not found' }
  const cli = join(home, '.gemini', 'antigravity-cli')
  const signedIn = existsSync(join(cli, 'antigravity-oauth-token'))
  let config: { mcpServers?: Record<string, { command?: string; args?: string[]; url?: string; serverUrl?: string }> } = {}
  try {
    config = JSON.parse(readFileSync(join(home, '.gemini', 'config', 'mcp_config.json'), 'utf8')) as typeof config
  } catch {
    config = {}
  }
  let authed: string[] = []
  try {
    authed = Object.keys(JSON.parse(readFileSync(join(cli, 'mcp_oauth_tokens.json'), 'utf8')) as Record<string, unknown>)
  } catch {
    authed = []
  }
  const servers: NonNullable<HarnessStatus['servers']> = Object.entries(config.mcpServers ?? {}).map(([name, server]) => {
    const url = server.url ?? server.serverUrl
    if (url) return { name, kind: 'http' as const, target: url, state: authed.includes(url) ? ('ready' as const) : ('needs sign-in' as const), ...(authed.includes(url) ? {} : { detail: 'run agy, then /mcp, and sign in' }) }
    const target = [server.command, ...(server.args ?? [])].join(' ')
    if (name.startsWith('softdev-')) return { name, kind: 'stdio' as const, target, state: existsSync(server.args?.[0] ?? '') ? ('app' as const) : ('missing command' as const), detail: "the app's own: it knows the worker from the session" }
    return { name, kind: 'stdio' as const, target, state: server.command && (server.command.includes('/') ? existsSync(server.command) : true) ? ('ready' as const) : ('missing command' as const) }
  })
  return { harness: 'agy', found: true, version: version.out.split('\n')[0], signedIn, servers }
}
