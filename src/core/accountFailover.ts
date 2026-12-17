import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { appendAudit } from './audit'
import { activeAccount, isOllamaCloudUrl, resolveConfigPath, setActiveAccount, type Profile } from './config'
import { accountToken, balanceScore, fetchOllamaBalance } from './configEditor'
import { classifyApiError } from './sessionUsage'

/** An account that failed is not chosen again for this long. */
export const ACCOUNT_LIMIT_MEMORY_MS = 60 * 60_000

/** Failures are remembered on disk so the owner, the workers and the advisor agree on them. */
function limitsPath(): string {
  return join(dirname(resolveConfigPath()), 'account-limits.json')
}

function readLimits(): Record<string, number> {
  try {
    const json = JSON.parse(readFileSync(limitsPath(), 'utf8')) as unknown
    return json && typeof json === 'object' && !Array.isArray(json) ? (json as Record<string, number>) : {}
  } catch {
    return {}
  }
}

export function markAccountFailed(profileName: string, account: string, now: number): void {
  const file = limitsPath()
  const next: Record<string, number> = {}
  for (const [key, at] of Object.entries(readLimits())) if (now - at < ACCOUNT_LIMIT_MEMORY_MS) next[key] = at
  next[`${profileName}/${account}`] = now
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(`${file}.tmp`, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 })
  renameSync(`${file}.tmp`, file)
}

export function accountRecentlyFailed(profileName: string, account: string, now: number): boolean {
  const at = readLimits()[`${profileName}/${account}`]
  return at !== undefined && now - at < ACCOUNT_LIMIT_MEMORY_MS
}

export interface FailoverInput {
  root: string
  profileName: string
  profile: Profile
  /** The account the failed session was started with (undefined: it predates accounts). */
  used: string | undefined
  /** Why, for the audit trail: "account x reached its limit". */
  why: string
  now: number
  issue?: string
  session?: string
  /** A person asked for this: ignore `autoSwitch: false`. */
  force?: boolean
}

/**
 * The account a failed session should continue on, or `undefined` when none has room.
 * The active account when it already differs from the one that failed; otherwise the
 * other account with the most left (by Ollama's balance when readable), which is made
 * active. The failed account is remembered for an hour.
 */
export async function failoverAccount(input: FailoverInput): Promise<string | undefined> {
  const { profileName, profile, used, now } = input
  if (used !== undefined) markAccountFailed(profileName, used, now)
  const active = activeAccount(profile)
  if (active !== undefined && active !== used && !accountRecentlyFailed(profileName, active, now)) return active
  if (profile.autoSwitch === false && input.force !== true) return undefined

  const scored: [string, number][] = []
  for (const name of Object.keys(profile.accounts ?? {})) {
    if (name === used || accountRecentlyFailed(profileName, name, now)) continue
    let score = 0.5 // unknown amount left: still worth trying
    if (isOllamaCloudUrl(profile.env.ANTHROPIC_BASE_URL)) {
      try {
        const { token } = accountToken(profile, name)
        if (token) score = balanceScore(await fetchOllamaBalance(token))
      } catch {
        // keep the unknown score
      }
    }
    if (score > 0) scored.push([name, score])
  }
  scored.sort((a, b) => b[1] - a[1])
  const target = scored[0]?.[0]
  const where = { ...(input.issue ? { issue: input.issue } : {}) }
  if (target === undefined) {
    await appendAudit(input.root, {
      actor: 'owner',
      type: 'account.failover-failed',
      ...where,
      message: `${profileName}: ${input.why}; no other account has room`,
    })
    return undefined
  }
  setActiveAccount(profile, target)
  await appendAudit(input.root, {
    actor: 'owner',
    type: 'account.failover',
    ...where,
    message: `${profileName}: ${input.why}; now using ${target}${input.session ? ` (restarting ${input.session})` : ''}`,
  })
  return target
}

/** When nothing says otherwise, a session stopped on a limit is looked at again this often. */
export const LIMIT_WAIT_MS = 20 * 60_000

/**
 * How long to wait before trying a session that stopped on a limit again. Ollama reports
 * when each account's exhausted window resets, so the answer is the earliest such reset
 * (plus a little slack), including the monthly credit period. An unknown reset gets
 * the default wait so the provider can be checked again. Session retries can
 * wake sooner to check for configuration changes.
 */
export async function limitWaitMs(
  profile: Profile | undefined,
  now: number,
  options: { fetchImpl?: typeof fetch; throughReset?: boolean } = {},
): Promise<number> {
  if (!profile) return LIMIT_WAIT_MS
  let earliest: number | undefined
  const accounts = Object.keys(profile.accounts ?? {})
  for (const name of accounts.length > 0 ? accounts : [undefined]) {
    try {
      const { token, baseUrl } = accountToken(profile, name)
      if (!token || !isOllamaCloudUrl(baseUrl)) continue
      const balance = await fetchOllamaBalance(token, { ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}), now })
      if (balanceScore(balance) > 0) continue
      const included = balance.included
      const resets = included.kind === 'credits'
        ? [included.until]
        : [included.session, included.weekly].flatMap((window) =>
          window && window.remainingPercent <= 0 ? [window.resetsAt] : [],
        )
      const exhausted = resets.map((reset) => Date.parse(reset ?? '')).filter((at) => at > now)
      // an account is usable again when its last exhausted window has reset
      if (exhausted.length > 0) earliest = Math.min(earliest ?? Infinity, Math.max(...exhausted))
    } catch {
      // an unreadable balance just means the default wait
    }
  }
  if (earliest === undefined || !Number.isFinite(earliest)) return LIMIT_WAIT_MS
  const wait = Math.max(2 * 60_000, earliest - now + 30_000)
  return options.throughReset ? wait : Math.min(60 * 60_000, wait)
}

/**
 * For one-shot Claude calls (the planner, the advisor): when the provider's answer says
 * the account hit a limit or rejected its key, move to another account so the next call
 * works. The call itself is not retried; the caller's next cycle does that.
 */
export async function failoverOnProviderError(input: {
  root: string
  profileName: string
  profile: Profile | undefined
  message: string
  who: string
  now?: number
}): Promise<string | undefined> {
  const { profile } = input
  if (!profile || Object.keys(profile.accounts ?? {}).length < 1) return undefined
  const kind = classifyApiError(input.message)
  // A lapsed access token is refreshed by the next call: no account to move off.
  if (kind === 'other' || kind === 'expired' || kind === 'network') return undefined
  return failoverAccount({
    root: input.root,
    profileName: input.profileName,
    profile,
    used: activeAccount(profile),
    why: `${input.who}: ${kind === 'auth' ? 'the key was rejected' : 'the account reached its limit'}`,
    now: input.now ?? Date.now(),
  })
}
