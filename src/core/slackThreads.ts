import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isPerson, type SlackMessage } from './slack'

/**
 * Who started a Slack thread and about which issue, so a plain reply in it reaches that session whoever writes the
 * reply (a person, the Team Manager, the PM). Operational routing only: it is learned from the messages the
 * connector sees and kept for two weeks; a thread it never saw is not routed and the app says so.
 */
export interface ThreadRecord {
  channel: string
  ts: string
  /** The name the root message was posted under (a worker's persona). */
  author: string
  issue?: string
  at: string
  /**
   * Who addressed someone last in the thread (`@name ...`). A plain reply goes to them: in an item's thread several
   * people talk, and the answer is for whoever asked last.
   */
  asker?: string
}

const MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000
const MAX_RECORDS = 500

const fileOf = (root: string): string => join(root, 'connectors', 'slack-threads.json')

async function readAll(root: string): Promise<ThreadRecord[]> {
  try {
    const parsed = JSON.parse(await readFile(fileOf(root), 'utf8')) as { threads?: ThreadRecord[] }
    return Array.isArray(parsed.threads) ? parsed.threads : []
  } catch {
    return []
  }
}

/** The name a bot message was posted under: Slack's `username`, else the `*Name:*` signature the Slack tool falls back to. */
export function authorOf(message: Pick<SlackMessage, 'author' | 'text' | 'botId' | 'user'>, people: readonly string[] = []): string | undefined {
  // A person who posted through the app's user token is no worker, whatever bot id Slack adds.
  if (message.botId && isPerson(message, people)) return undefined
  if (message.author) return message.author
  if (!message.botId) return undefined
  return /^\s*\*([^*:]+):\*/.exec(message.text)?.[1]?.trim() || undefined
}

/** The message without the `*Name:*` signature the Slack tool adds when it cannot post under a persona. */
export const bodyOf = (text: string): string => text.replace(/^\s*\*[^*:]+:\*\s*/, '')

export async function rememberThread(root: string, record: ThreadRecord, now = Date.now()): Promise<void> {
  const kept = (await readAll(root)).filter((entry) => now - Date.parse(entry.at) < MAX_AGE_MS && !(entry.channel === record.channel && entry.ts === record.ts))
  kept.push(record)
  const file = fileOf(root)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(`${file}.${process.pid}.tmp`, JSON.stringify({ threads: kept.slice(-MAX_RECORDS) }))
  await rename(`${file}.${process.pid}.tmp`, file)
}

export async function threadOf(root: string, channel: string, ts: string): Promise<ThreadRecord | undefined> {
  return (await readAll(root)).find((entry) => entry.channel === channel && entry.ts === ts)
}

/**
 * The work item's thread in a channel: the oldest remembered root message about the issue. One thread per item keeps
 * everything said about it in one place (the repositories' contributing rules), whichever session posts next.
 */
export async function itemThread(root: string, channel: string, issue: string): Promise<ThreadRecord | undefined> {
  const wanted = issue.toLowerCase()
  return (await readAll(root))
    .filter((entry) => entry.channel === channel && entry.issue?.toLowerCase() === wanted)
    .sort((a, b) => Number(a.ts) - Number(b.ts))[0]
}

/** Records who addressed someone last in a thread (see `ThreadRecord.asker`). Unknown threads are left alone. */
export async function noteAsker(root: string, channel: string, ts: string, asker: string): Promise<void> {
  const all = await readAll(root)
  const record = all.find((entry) => entry.channel === channel && entry.ts === ts)
  if (!record || record.asker === asker) return
  record.asker = asker
  const file = fileOf(root)
  await writeFile(`${file}.${process.pid}.tmp`, JSON.stringify({ threads: all }))
  await rename(`${file}.${process.pid}.tmp`, file)
}

/** The threads remembered in a channel (for catching up with replies posted while the app was not connected). */
export async function threadsIn(root: string, channel: string): Promise<ThreadRecord[]> {
  return (await readAll(root)).filter((entry) => entry.channel === channel)
}
