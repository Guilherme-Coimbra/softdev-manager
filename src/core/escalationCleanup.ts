import { appendFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { SlackApi } from './slackCatchUp'

/**
 * The escalations channel keeps only what still matters: a thread whose items are all
 * closed and where nothing was said for 48 hours is saved whole to an audit log in the journal, then deleted. The app
 * deletes its own messages with its bot token and the founders' with their user token (each account can delete only
 * its own). A message neither can delete stays, and the thread is kept in the log as partly deleted.
 */
export const CLEANUP_AFTER_MS = 48 * 60 * 60 * 1000

export interface CleanupDeps {
  bot: SlackApi
  /** The founders' user token, when one is set: deletes their own replies. */
  user?: SlackApi
  /** Slack ids of the people whose messages the user token may delete. */
  userIds: string[]
  /** Whether an issue (owner/repo#n) is closed; undefined when unknown (the thread is kept). */
  isClosed: (key: string) => Promise<boolean | undefined>
  /** The owner a bare `repo#n` belongs to. */
  defaultOwner: string
  /** Messages never deleted (the "Waiting for you" list). */
  keep: string[]
  /** The journal root (the log is `connectors/escalations-archive.jsonl`). */
  root: string
  now: number
}

export interface CleanupResult {
  deleted: number
  threads: number
  left: number
}

/** The issues a message names: GitHub links and `owner/repo#n` or `repo#n`. */
export function issuesNamed(text: string, defaultOwner: string): string[] {
  const keys = new Set<string>()
  for (const match of text.matchAll(/github\.com\/([\w.-]+)\/([\w.-]+)\/(?:issues|pull)\/(\d+)/g)) keys.add(`${match[1]}/${match[2]}#${match[3]}`)
  for (const match of text.matchAll(/(?<![\w/.-])(?:([\w.-]+)\/)?([A-Za-z][\w.-]*)#(\d+)\b/g)) keys.add(`${match[1] ?? defaultOwner}/${match[2]}#${match[3]}`)
  return [...keys]
}

interface RawMessage {
  ts?: string
  thread_ts?: string
  latest_reply?: string
  user?: string
  bot_id?: string
  text?: string
  subtype?: string
}

const seconds = (ts: string | undefined): number => Number(ts ?? 0) * 1000

export async function cleanEscalations(channel: string, deps: CleanupDeps): Promise<CleanupResult> {
  const result: CleanupResult = { deleted: 0, threads: 0, left: 0 }
  const oldest = String(Math.floor((deps.now - 30 * 24 * 60 * 60 * 1000) / 1000))
  const history = await deps.bot('conversations.history', { channel, oldest, limit: '200' })
  if (history.ok !== true) return result
  for (const message of (history.messages as RawMessage[] | undefined) ?? []) {
    if (!message.ts || message.subtype === 'tombstone' || deps.keep.includes(message.ts)) continue
    if (message.thread_ts && message.thread_ts !== message.ts) continue
    const last = Math.max(seconds(message.ts), seconds(message.latest_reply))
    if (deps.now - last < CLEANUP_AFTER_MS) continue
    const keys = issuesNamed(message.text ?? '', deps.defaultOwner)
    if (!keys.length) continue
    let closed = true
    for (const key of keys) if ((await deps.isClosed(key)) !== true) closed = false
    if (!closed) continue
    // The whole thread, saved before anything is deleted.
    const replies = message.latest_reply ? await deps.bot('conversations.replies', { channel, ts: message.ts, limit: '200' }) : { ok: true, messages: [message] }
    if (replies.ok !== true) continue
    const messages = ((replies.messages as RawMessage[] | undefined) ?? [message]).filter((entry) => entry.ts)
    await mkdir(join(deps.root, 'connectors'), { recursive: true })
    await appendFile(
      join(deps.root, 'connectors', 'escalations-archive.jsonl'),
      JSON.stringify({ at: new Date(deps.now).toISOString(), channel, ts: message.ts, issues: keys, messages: messages.map((entry) => ({ ts: entry.ts, user: entry.user, bot: Boolean(entry.bot_id), text: entry.text ?? '' })) }) + '\n',
    )
    result.threads += 1
    // Replies first, the first message last, so a failure leaves the thread findable.
    for (const entry of [...messages.filter((item) => item.ts !== message.ts), ...messages.filter((item) => item.ts === message.ts)]) {
      // A person's post through the user token carries the app's bot id too, but only their token can delete it.
      const api = entry.user && deps.userIds.includes(entry.user) ? deps.user : entry.bot_id ? deps.bot : undefined
      const done = api ? await api('chat.delete', { channel, ts: entry.ts as string }).catch(() => ({ ok: false })) : { ok: false }
      if (done.ok === true) result.deleted += 1
      else result.left += 1
    }
  }
  return result
}
