import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

/** The owner's last sign of life, written on every poll; read at start to tell how long the app was down. */
export const DOWN_ALERT_MS = 30 * 60_000

const fileOf = (root: string): string => join(root, 'connectors', 'heartbeat.json')

export async function writeHeartbeat(root: string, now: Date): Promise<void> {
  const file = fileOf(root)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(`${file}.${process.pid}.tmp`, JSON.stringify({ at: now.toISOString() }))
  await rename(`${file}.${process.pid}.tmp`, file)
}

export async function readHeartbeat(root: string): Promise<string | undefined> {
  try {
    const at = (JSON.parse(await readFile(fileOf(root), 'utf8')) as { at?: unknown }).at
    return typeof at === 'string' && !Number.isNaN(Date.parse(at)) ? at : undefined
  } catch {
    return undefined
  }
}
