import { readFileSync } from 'node:fs'

/**
 * Whether this process runs under WSL. The WSL_* variables are missing in a systemd user service
 * (no shell sets them), so the kernel's own version string counts too.
 */
export function isWsl(env: NodeJS.ProcessEnv = process.env, version?: string): boolean {
  if (env.WSL_DISTRO_NAME || env.WSL_INTEROP) return true
  let text = version
  if (text === undefined) {
    try {
      text = readFileSync('/proc/version', 'utf8')
    } catch {
      text = ''
    }
  }
  return /microsoft/i.test(text)
}

/**
 * The WSL distribution this process runs in, among the registered ones. WSL_DISTRO_NAME says so
 * directly; a service does not have it, so the single non-Docker distribution, or the one that
 * matches /etc/os-release (ubuntu 24.04 → Ubuntu-24.04), is taken.
 */
export function guessWslDistro(names: string[], env: NodeJS.ProcessEnv, osRelease: string): string | undefined {
  if (env.WSL_DISTRO_NAME) return env.WSL_DISTRO_NAME
  const candidates = names.filter((name) => !/^docker-desktop/i.test(name))
  if (candidates.length === 1) return candidates[0]
  const field = (key: string): string => new RegExp(`^${key}="?([^"\\n]*)"?$`, 'm').exec(osRelease)?.[1]?.trim().toLowerCase() ?? ''
  const id = field('ID')
  const version = field('VERSION_ID')
  return (
    candidates.find((name) => name.toLowerCase() === `${id}-${version}`) ??
    candidates.find((name) => id !== '' && name.toLowerCase().startsWith(id))
  )
}
