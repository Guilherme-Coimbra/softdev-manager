import { randomUUID } from 'node:crypto'
import { appendFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { StatusKind } from './status'

/** A status that needs a person, plus the budget and a manual test. */
export type NotificationKind = StatusKind | 'budget' | 'test' | 'meeting' | 'escalation'

export interface NotificationItem {
  id: string
  at: string
  kind: NotificationKind
  issue?: string
  title?: string
  stage?: string
  waitingLabel?: string
  message: string
  url?: string
  read: boolean
}

/** Settings for the external channel. The in-app inbox is always recorded. */
export interface NotificationSettings {
  version: 1
  /** Send to Slack when a webhook is configured. */
  enabled: boolean
  slackWebhook?: string
  onHumanReview: boolean
  onBlocked: boolean
  onInterrupted: boolean
  onPaused: boolean
  onInvalid: boolean
  onBudget: boolean
  /**
   * The app's own Slack channel (`C…`): what is about the app and not the company goes there (it was down, a limit is
   * near, a model moved to its fallback), so the company channels stay the people's, and the channel can go with the
   * app.
   */
  appChannel?: string
  /** Percentages of a subscription limit that warn in the app channel, once per limit window (default 80 and 90). */
  limitAlerts?: number[]
}

export const DEFAULT_LIMIT_ALERTS = [80, 90]

export interface NotificationStore {
  items: NotificationItem[]
  unread: number
}

type StoredItem = Omit<NotificationItem, 'read'>

const SETTINGS_FILE = 'notifications.json'
const ITEMS_FILE = 'notifications.jsonl'
const READ_FILE = 'notifications-read.json'
const MAX_READ_IDS = 2000

export function notificationsSettingsPath(root: string): string {
  return join(root, SETTINGS_FILE)
}

export function notificationsItemsPath(root: string): string {
  return join(root, ITEMS_FILE)
}

export function defaultNotificationSettings(): NotificationSettings {
  return {
    version: 1,
    enabled: true,
    onHumanReview: true,
    onBlocked: true,
    onInterrupted: true,
    onPaused: true,
    onInvalid: true,
    onBudget: true,
  }
}

function webhook(raw: unknown): string | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined
  if (typeof raw !== 'string') throw new Error('slackWebhook must be a URL string')
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw new Error('slackWebhook must be a valid URL')
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('slackWebhook must use http or https')
  }
  return url.toString()
}

export async function readNotificationSettings(root: string): Promise<NotificationSettings> {
  let raw: Record<string, unknown>
  try {
    raw = JSON.parse(await readFile(notificationsSettingsPath(root), 'utf8')) as Record<string, unknown>
  } catch {
    return defaultNotificationSettings()
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return defaultNotificationSettings()
  const settings = defaultNotificationSettings()
  if (typeof raw.enabled === 'boolean') settings.enabled = raw.enabled
  try {
    const value = webhook(raw.slackWebhook)
    if (value !== undefined) settings.slackWebhook = value
  } catch {
    // An unreadable webhook disables external delivery until it is saved again.
  }
  for (const key of ['onHumanReview', 'onBlocked', 'onInterrupted', 'onPaused', 'onInvalid', 'onBudget'] as const) {
    if (typeof raw[key] === 'boolean') settings[key] = raw[key] as boolean
  }
  if (typeof raw.appChannel === 'string' && /^[CG][A-Z0-9]{6,}$/.test(raw.appChannel)) settings.appChannel = raw.appChannel
  const alerts = limitAlertsOf(raw.limitAlerts)
  if (alerts) settings.limitAlerts = alerts
  return settings
}

function limitAlertsOf(value: unknown): number[] | undefined {
  if (!Array.isArray(value)) return undefined
  const list = [...new Set(value.map(Number).filter((n) => Number.isFinite(n) && n > 0 && n <= 100))].sort((a, b) => a - b)
  return list.length ? list : undefined
}

export async function writeNotificationSettings(
  root: string,
  patch: Record<string, unknown>,
): Promise<NotificationSettings> {
  const current = await readNotificationSettings(root)
  const next: NotificationSettings = {
    ...current,
    ...(typeof patch.enabled === 'boolean' ? { enabled: patch.enabled } : {}),
    ...(patch.slackWebhook === undefined ? {} : { slackWebhook: webhook(patch.slackWebhook) }),
    ...(typeof patch.onHumanReview === 'boolean' ? { onHumanReview: patch.onHumanReview } : {}),
    ...(typeof patch.onBlocked === 'boolean' ? { onBlocked: patch.onBlocked } : {}),
    ...(typeof patch.onInterrupted === 'boolean' ? { onInterrupted: patch.onInterrupted } : {}),
    ...(typeof patch.onPaused === 'boolean' ? { onPaused: patch.onPaused } : {}),
    ...(typeof patch.onInvalid === 'boolean' ? { onInvalid: patch.onInvalid } : {}),
    ...(typeof patch.onBudget === 'boolean' ? { onBudget: patch.onBudget } : {}),
  }
  if (patch.appChannel !== undefined) {
    const channel = typeof patch.appChannel === 'string' ? patch.appChannel.trim() : ''
    if (channel && !/^[CG][A-Z0-9]{6,}$/.test(channel)) throw new Error('the app channel must be a Slack channel id (C…)')
    if (channel) next.appChannel = channel
    else delete next.appChannel
  }
  if (patch.limitAlerts !== undefined) {
    const alerts = limitAlertsOf(patch.limitAlerts)
    if (alerts) next.limitAlerts = alerts
    else delete next.limitAlerts
  }
  if (next.slackWebhook === undefined) delete next.slackWebhook
  await mkdir(dirname(notificationsSettingsPath(root)), { recursive: true })
  const file = notificationsSettingsPath(root)
  await writeFile(`${file}.tmp`, JSON.stringify(next, null, 2), { mode: 0o600 })
  await rename(`${file}.tmp`, file)
  return next
}

export function notifyForKind(settings: NotificationSettings, kind: NotificationKind): boolean {
  switch (kind) {
    case 'human-review':
      return settings.onHumanReview
    case 'blocked':
      return settings.onBlocked
    case 'interrupted':
      return settings.onInterrupted
    case 'paused':
      return settings.onPaused
    case 'invalid':
      return settings.onInvalid
    case 'budget':
      return settings.onBudget
    default:
      return true
  }
}

async function storedItems(root: string): Promise<StoredItem[]> {
  let text: string
  try {
    text = await readFile(notificationsItemsPath(root), 'utf8')
  } catch {
    return []
  }
  const out: StoredItem[] = []
  for (const raw of text.split(/\r?\n/)) {
    if (raw.trim() === '') continue
    try {
      const item = JSON.parse(raw) as Partial<StoredItem>
      if (typeof item.id !== 'string' || typeof item.at !== 'string' || typeof item.message !== 'string') continue
      if (typeof item.kind !== 'string') continue
      out.push(item as StoredItem)
    } catch {
      // A partial or foreign line is ignored.
    }
  }
  return out
}

async function readIds(root: string): Promise<Set<string>> {
  try {
    const raw = JSON.parse(await readFile(join(root, READ_FILE), 'utf8')) as { ids?: unknown }
    return new Set(Array.isArray(raw.ids) ? raw.ids.filter((id): id is string => typeof id === 'string') : [])
  } catch {
    return new Set()
  }
}

/** Newest first. `limit` applies to the tail of the append-only file. */
export async function readNotifications(root: string, limit = 100): Promise<NotificationStore> {
  const items = await storedItems(root)
  const read = await readIds(root)
  const tail = items.slice(Math.max(0, items.length - limit)).reverse()
  const withRead = tail.map((item) => ({ ...item, read: read.has(item.id) }))
  return { items: withRead, unread: withRead.filter((item) => !item.read).length }
}

export async function appendNotification(
  root: string,
  input: Omit<NotificationItem, 'id' | 'at' | 'read'>,
): Promise<NotificationItem> {
  const item: StoredItem = {
    id: randomUUID(),
    at: new Date().toISOString(),
    ...input,
  }
  await mkdir(dirname(notificationsItemsPath(root)), { recursive: true })
  await appendFile(notificationsItemsPath(root), `${JSON.stringify(item)}\n`)
  return { ...item, read: false }
}

async function writeReadIds(root: string, ids: Set<string>): Promise<void> {
  const kept = [...ids].slice(-MAX_READ_IDS)
  const file = join(root, READ_FILE)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(`${file}.tmp`, JSON.stringify({ version: 1, ids: kept }, null, 2))
  await rename(`${file}.tmp`, file)
}

/** Marks the given ids, or every current item when `ids` is omitted. */
export async function markNotificationsRead(root: string, ids?: string[]): Promise<number> {
  const items = await storedItems(root)
  const existing = new Set(items.map((item) => item.id))
  const current = await readIds(root)
  const selected = ids === undefined ? [...existing] : ids.filter((id) => existing.has(id))
  for (const id of selected) current.add(id)
  await writeReadIds(root, current)
  return selected.length
}

/** Clears the read flag for the given ids, or every current item when `ids` is omitted. */
export async function markNotificationsUnread(root: string, ids?: string[]): Promise<number> {
  const items = await storedItems(root)
  const existing = new Set(items.map((item) => item.id))
  const current = await readIds(root)
  const selected = ids === undefined ? [...existing] : ids.filter((id) => existing.has(id))
  for (const id of selected) current.delete(id)
  await writeReadIds(root, current)
  return selected.length
}

/** Deletes selected items, or every read item, from the inbox. Audit events remain. */
export async function deleteNotifications(
  root: string,
  options: { ids?: string[]; read?: boolean } = {},
): Promise<number> {
  const items = await storedItems(root)
  const read = await readIds(root)
  const remove = options.ids ? new Set(options.ids) : options.read ? read : new Set<string>()
  if (remove.size === 0) return 0
  const kept = items.filter((item) => !remove.has(item.id))
  const file = notificationsItemsPath(root)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(`${file}.tmp`, kept.map((item) => JSON.stringify(item)).join('\n') + (kept.length > 0 ? '\n' : ''))
  await rename(`${file}.tmp`, file)
  const remaining = [...read].filter((id) => !remove.has(id)).slice(-MAX_READ_IDS)
  await writeFile(join(root, READ_FILE), JSON.stringify({ version: 1, ids: remaining }, null, 2))
  return items.length - kept.length
}

export function formatNotification(item: NotificationItem): string {
  const subject = item.issue ? `${item.issue}${item.title ? ` — ${item.title}` : ''}` : 'SoftDevry'
  return `[SoftDevry] ${item.kind}: ${subject}\n${item.message}${item.url ? `\n${item.url}` : ''}`
}

export async function sendSlackNotification(webhookUrl: string, item: NotificationItem): Promise<void> {
  const response = await fetch(webhookUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: formatNotification(item) }),
    signal: AbortSignal.timeout(10_000),
  })
  if (!response.ok) throw new Error(`Slack returned HTTP ${response.status}`)
}
