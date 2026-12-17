import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { messageFromHistory, type SlackMessage } from './slack'
import { threadsIn } from './slackThreads'
import { readEscalations } from './people'

/**
 * Socket Mode delivers only what happens while the app is connected. On every connection the app reads back what was
 * posted in its channels since the last message it saw there (new messages, and replies in the threads it knows), at
 * most a day back, and hands them to the connector, which handles each message once whichever way it came.
 */
const fileOf = (root: string): string => join(root, 'connectors', 'slack-cursors.json')
const DAY_SECONDS = 24 * 60 * 60

export async function readCursors(root: string): Promise<Record<string, string>> {
  try {
    return (JSON.parse(await readFile(fileOf(root), 'utf8')) as { channels?: Record<string, string> }).channels ?? {}
  } catch {
    return {}
  }
}

async function writeCursors(root: string, channels: Record<string, string>): Promise<void> {
  const file = fileOf(root)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(`${file}.${process.pid}.tmp`, JSON.stringify({ channels }))
  await rename(`${file}.${process.pid}.tmp`, file)
}

/** Remembers the newest message seen in a channel. */
export async function noteSeen(root: string, channel: string, ts: string): Promise<void> {
  const cursors = await readCursors(root)
  if (cursors[channel] && Number(cursors[channel]) >= Number(ts)) return
  cursors[channel] = ts
  await writeCursors(root, cursors)
}

export type SlackApi = (method: string, params: Record<string, string>) => Promise<Record<string, unknown>>

export function slackApi(botToken: string, fetchImpl: typeof fetch = fetch): SlackApi {
  return async (method, params) => {
    const response = await fetchImpl(`https://slack.com/api/${method}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${botToken}`, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params).toString(),
    })
    return (await response.json()) as Record<string, unknown>
  }
}

/**
 * `lookbackSeconds`: also read this far back before the cursor. The live connection can miss a message while later ones
 * move the cursor past it; the connector skips what it already handled, so reading again is safe.
 */
export async function catchUp(root: string, channels: string[], api: SlackApi, deliver: (message: SlackMessage) => void, now = Date.now(), lookbackSeconds = 0): Promise<number> {
  const cursors = await readCursors(root)
  const nowSeconds = now / 1000
  let delivered = 0
  for (const channel of channels) {
    const since = cursors[channel]
    // The first connection starts from now: old history is not replayed.
    if (!since) {
      cursors[channel] = nowSeconds.toFixed(6)
      continue
    }
    const from = lookbackSeconds > 0 ? Math.min(Number(since), nowSeconds - lookbackSeconds) : Number(since)
    const oldest = Math.max(from, nowSeconds - DAY_SECONDS).toFixed(6)
    const found: SlackMessage[] = []
    // Every thread that got a reply in the window is read, known or not: a reply under a message the app never
    // recorded (or whose first message was deleted) is still a reply someone wrote.
    const replied: { ts: string }[] = []
    const history = await api('conversations.history', { channel, oldest: Math.min(Number(oldest), nowSeconds - 7 * DAY_SECONDS).toFixed(6), limit: '200' })
    if (history.ok === true) {
      for (const raw of (history.messages ?? []) as Record<string, unknown>[]) {
        const message = messageFromHistory(channel, raw)
        if (message && Number(message.ts) > Number(oldest)) found.push(message)
        if (typeof raw.ts === 'string' && typeof raw.latest_reply === 'string' && Number(raw.latest_reply) > Number(oldest)) replied.push({ ts: raw.ts })
      }
    }
    // Item threads, and the questions asked in the escalations channel: an answer there is a reply in its thread,
    // which the channel's history does not list.
    const asked = (await readEscalations(root).catch(() => [])).filter((entry) => entry.channel === channel && Date.parse(entry.at) > (nowSeconds - 7 * DAY_SECONDS) * 1000)
    const threads = [...new Map([...(await threadsIn(root, channel)), ...asked, ...replied].map((entry) => [entry.ts, { ts: entry.ts }])).values()]
    const askedTs = new Set(asked.filter((entry) => !entry.answeredAt).map((entry) => entry.ts))
    for (const thread of threads) {
      const replies = await api('conversations.replies', { channel, ts: thread.ts, oldest, limit: '200' })
      if (replies.ok !== true) continue
      for (const raw of (replies.messages ?? []) as Record<string, unknown>[]) {
        const message = messageFromHistory(channel, raw)
        if (message && message.threadTs && Number(message.ts) > Number(oldest)) found.push(message)
        // A person's reaction on a question asked in the escalations channel is an answer too; Slack's history keeps
        // reactions on the message only, so they are read here (each once: its id names the reaction and the person).
        if (raw.ts === thread.ts && askedTs.has(thread.ts) && Array.isArray(raw.reactions)) {
          for (const reaction of raw.reactions as { name?: string; users?: string[] }[]) {
            for (const user of reaction.users ?? []) {
              if (!reaction.name) continue
              const id = `${channel}:${thread.ts}:${reaction.name}:${user}`
              found.push({ id, channel, ts: thread.ts, threadTs: thread.ts, user, text: `:${reaction.name}:`, reaction: reaction.name })
            }
          }
        }
      }
    }
    found.sort((a, b) => Number(a.ts) - Number(b.ts))
    for (const message of found) {
      deliver(message)
      delivered += 1
    }
    cursors[channel] = found.length && Number(found[found.length - 1].ts) > Number(since) ? found[found.length - 1].ts : since
  }
  await writeCursors(root, cursors)
  return delivered
}
