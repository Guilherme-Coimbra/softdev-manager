import { execFileSync } from 'node:child_process'
import { accessSync, constants, existsSync, statSync } from 'node:fs'
import { delimiter, isAbsolute, join } from 'node:path'

/**
 * Sessions must see the user's login environment, not whatever minimal PATH the
 * launcher happened to hand the owner. Capture it once from a login shell.
 * `SOFTDEV_LOGIN_ENV=off` disables the capture (tests and debugging).
 */
const MARKER = '__SOFTDEV_LOGIN_ENV__'

type Exec = (shell: string, args: string[]) => string

function runLoginShell(shell: string, args: string[]): string {
  return execFileSync(shell, args, {
    encoding: 'utf8',
    timeout: 15_000,
    maxBuffer: 4 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'ignore'],
  })
}

/** Parses NUL-separated `KEY=value` records. Invalid entries are ignored. */
export function parseEnvDump(text: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const entry of text.split('\0')) {
    if (!entry) continue
    const equals = entry.indexOf('=')
    if (equals <= 0) continue
    env[entry.slice(0, equals)] = entry.slice(equals + 1)
  }
  return env
}

/**
 * Runs the login shell without inheriting its stdout noise into the result: anything
 * a profile prints before the marker is discarded.
 */
export function captureLoginEnvironment(exec: Exec = runLoginShell): Record<string, string> {
  const configured = process.env.SHELL
  const shell = configured && existsSync(configured) ? configured : 'bash'
  try {
    const output = exec(shell, ['-lc', `printf '${MARKER}'; env -0`])
    const at = output.lastIndexOf(MARKER)
    return parseEnvDump(at >= 0 ? output.slice(at + MARKER.length) : output)
  } catch {
    return {}
  }
}

let cached: Record<string, string> | undefined

export function loginEnvironment(): Record<string, string> {
  if (process.env.SOFTDEV_LOGIN_ENV === 'off') return {}
  if (!cached) cached = captureLoginEnvironment()
  return cached
}

/**
 * The login environment is the base; explicit process variables still win, except
 * PATH, which must come from the login shell so the session can find its tools.
 */
export function mergeLoginEnv(
  base: Record<string, string | undefined>,
  login: Record<string, string>,
): Record<string, string | undefined> {
  if (Object.keys(login).length === 0) return base
  return {
    ...login,
    ...base,
    ...(login.PATH ? { PATH: login.PATH } : {}),
  }
}

/** Finds a bare command through the session PATH instead of the launcher's PATH. */
export function resolveExecutable(
  command: string,
  env: Record<string, string | undefined>,
): string {
  if (!command || isAbsolute(command) || command.includes('/') || command.includes('\\')) {
    return command
  }
  const path = env.PATH ?? ''
  for (const dir of path.split(delimiter)) {
    if (!dir) continue
    const candidate = join(dir, command)
    try {
      accessSync(candidate, constants.X_OK)
      if (statSync(candidate).isFile()) return candidate
    } catch {
      // keep looking
    }
  }
  return command
}
