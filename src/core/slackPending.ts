import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { SlackMessage } from './slack'

/**
 * A Slack request that waits for the issue to show the state it talks about (a review request that arrives before
 * the label does). Kept in a small file so a restart of the app does not lose it; it is deleted when handled.
 */
export interface PendingSlack {
  message: SlackMessage
  /** What the issue should show (a status such as `human-review`). */
  waitFor: string
  /** Start anyway after this many seconds, saying the state was not seen. */
  waitSeconds: number
  since: string
}

const fileOf = (root: string): string => join(root, 'connectors', 'slack-pending.json')

export async function readPending(root: string): Promise<PendingSlack[]> {
  try {
    const parsed = JSON.parse(await readFile(fileOf(root), 'utf8')) as { pending?: PendingSlack[] }
    return Array.isArray(parsed.pending) ? parsed.pending : []
  } catch {
    return []
  }
}

async function writePending(root: string, pending: PendingSlack[]): Promise<void> {
  const file = fileOf(root)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(`${file}.tmp`, JSON.stringify({ pending }))
  await rename(`${file}.tmp`, file)
}

export async function addPending(root: string, entry: PendingSlack): Promise<void> {
  const current = await readPending(root)
  if (current.some((item) => item.message.id === entry.message.id)) return
  await writePending(root, [...current, entry])
}

export async function removePending(root: string, id: string): Promise<void> {
  const current = await readPending(root)
  await writePending(root, current.filter((item) => item.message.id !== id))
}
