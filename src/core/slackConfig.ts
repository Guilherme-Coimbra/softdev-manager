import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { resolveConfigPath } from './config'
import type { SlackStatus } from './slack'

/**
 * Where the Slack app-level token lives: its own private file next to the user config (mode 0600), or the
 * `SOFTDEV_SLACK_APP_TOKEN` environment variable. It is never written to `factory.json`, the journal or an audit line.
 */
export function slackTokenPath(): string {
  return join(dirname(resolveConfigPath()), 'slack.env')
}

function readSecret(name: string, envName: string, env: Record<string, string | undefined>): string | undefined {
  const fromEnv = env[envName]?.trim()
  if (fromEnv) return fromEnv
  try {
    const pattern = new RegExp(`^\\s*(export\\s+)?${name}\\s*=`)
    const line = readFileSync(slackTokenPath(), 'utf8')
      .split('\n')
      .find((entry) => pattern.test(entry))
    const value = line?.replace(pattern, '').trim().replace(/^'(.*)'$/, '$1')
    return value || undefined
  } catch {
    return undefined
  }
}

/** Sets or, with `undefined`, removes one secret in the private file, leaving the others as they are. */
function writeSecret(name: string, value: string | undefined): void {
  const file = slackTokenPath()
  const pattern = new RegExp(`^\\s*(export\\s+)?${name}\\s*=`)
  const kept = (existsSync(file) ? readFileSync(file, 'utf8').split('\n') : []).filter((line) => line.trim() && !pattern.test(line))
  if (value !== undefined) kept.push(`export ${name}='${value}'`)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, kept.length ? `${kept.join('\n')}\n` : '', { mode: 0o600 })
  chmodSync(file, 0o600)
}

function checked(value: string, prefix: string, where: string): string {
  if (!value.startsWith(prefix)) throw new Error(where)
  if (/[\r\n'"\s]/.test(value)) throw new Error('the token must be one line without quotes or spaces')
  return value
}

export function readSlackToken(env: Record<string, string | undefined> = process.env): string | undefined {
  return readSecret('SLACK_APP_TOKEN', 'SOFTDEV_SLACK_APP_TOKEN', env)
}

/** Sets the app-level token, or removes it with `undefined`. */
export function writeSlackToken(token: string | undefined): void {
  writeSecret('SLACK_APP_TOKEN', token === undefined ? undefined : checked(token, 'xapp-', 'the Slack app-level token starts with xapp- (Basic Information → App-Level Tokens)'))
}

/** The bot token (`xoxb-…`): what the app uses to create and archive channels. */
export function readSlackBotToken(env: Record<string, string | undefined> = process.env): string | undefined {
  return readSecret('SLACK_BOT_TOKEN', 'SOFTDEV_SLACK_BOT_TOKEN', env)
}

/**
 * The founders' Slack user token (`xoxp-`, scope chat:write): only to delete their own replies when an old escalation
 * thread is cleaned up. In `slack.env` or the app's `secrets.env`, never in the journal.
 */
export function readSlackUserToken(env: Record<string, string | undefined> = process.env): string | undefined {
  const fromSlack = readSecret('SLACK_USER_TOKEN', 'SOFTDEV_SLACK_USER_TOKEN', env)
  if (fromSlack) return fromSlack
  try {
    const line = readFileSync(join(dirname(resolveConfigPath()), 'secrets.env'), 'utf8')
      .split('\n')
      .find((entry) => /^\s*(export\s+)?SLACK_USER_TOKEN\s*=/.test(entry))
    return line?.replace(/^\s*(export\s+)?SLACK_USER_TOKEN\s*=/, '').trim().replace(/^['"](.*)['"]$/, '$1') || undefined
  } catch {
    return undefined
  }
}

export function writeSlackBotToken(token: string | undefined): void {
  writeSecret('SLACK_BOT_TOKEN', token === undefined ? undefined : checked(token, 'xoxb-', 'the Slack bot token starts with xoxb- (OAuth & Permissions → Bot User OAuth Token)'))
}

const statusPath = (root: string): string => join(root, 'connectors', 'slack-status.json')

/** The owner writes the connection state; the console, a separate process, reads it. */
export function writeSlackStatus(root: string, status: SlackStatus): void {
  const file = statusPath(root)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(`${file}.tmp`, JSON.stringify(status))
  renameSync(`${file}.tmp`, file)
}

export function readSlackStatus(root: string): SlackStatus {
  const file = statusPath(root)
  if (!existsSync(file)) return { state: 'idle' }
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as SlackStatus
  } catch {
    return { state: 'idle' }
  }
}

/** Non-secret Slack settings, in `slack.json` next to the user config. */
export interface SlackSettings {
  /** Your Slack member id (`U…`): invited to every channel the app creates. */
  inviteUserId?: string
}

const settingsPath = (): string => join(dirname(resolveConfigPath()), 'slack.json')

export function readSlackSettings(): SlackSettings {
  try {
    const parsed = JSON.parse(readFileSync(settingsPath(), 'utf8')) as SlackSettings
    return typeof parsed.inviteUserId === 'string' && parsed.inviteUserId ? { inviteUserId: parsed.inviteUserId } : {}
  } catch {
    return {}
  }
}

export function writeSlackSettings(settings: SlackSettings): void {
  const id = settings.inviteUserId?.trim()
  if (id && !/^[UW][A-Z0-9]{8,}$/.test(id)) throw new Error('a Slack member id looks like U0123ABCDEF (profile → ⋮ → Copy member ID)')
  mkdirSync(dirname(settingsPath()), { recursive: true })
  writeFileSync(settingsPath(), JSON.stringify(id ? { inviteUserId: id } : {}, null, 2))
}
