import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

/**
 * A look is a session on the worker's small model (`light` in its config) that only decides whether there is work: the
 * Project Manager's daily look, the Team Manager's daily note and attention. It may read, but it posts nothing and
 * changes nothing. When it finds work it calls `hand_over` (the Slack tool, which in a look has only that and the
 * read tools): the app ends the look and starts the same step on the worker's normal model with what the look found.
 * So a small model never does the work, and an unchanged day costs only the look.
 */
export interface LookRecord {
  token: string
  worker: string
  projectId: string
  teamId: string
  /** The pipeline match (plain JSON) the look ran, run again on the normal model. */
  match: unknown
  key: string
  sessionName: string
  cwd: string
  context: Record<string, string>
  runId?: string
  at: string
}

export interface Handover {
  token: string
  what: string
  at: string
}

const dirOf = (root: string): string => join(root, 'connectors', 'looks')

async function writeJson(file: string, value: unknown): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  await writeFile(`${file}.${process.pid}.tmp`, JSON.stringify(value))
  await rename(`${file}.${process.pid}.tmp`, file)
}

export function newLookToken(now = new Date()): string {
  return `${now.getTime().toString(36)}${Math.random().toString(36).slice(2, 8)}`
}

export async function recordLook(root: string, record: LookRecord): Promise<void> {
  if (!/^[a-z0-9]+$/.test(record.token)) throw new Error('bad look token')
  await writeJson(join(dirOf(root), `${record.token}.json`), record)
}

export async function readLook(root: string, token: string): Promise<LookRecord | undefined> {
  if (!/^[a-z0-9]+$/.test(token)) return undefined
  try {
    return JSON.parse(await readFile(join(dirOf(root), `${token}.json`), 'utf8')) as LookRecord
  } catch {
    return undefined
  }
}

/** Written by the look's Slack tool; the owner picks it up on its next tick. Only the first hand-over counts. */
export async function writeHandover(root: string, token: string, what: string, now = new Date()): Promise<'written' | 'already' | 'unknown'> {
  if (!(await readLook(root, token))) return 'unknown'
  const file = join(dirOf(root), `${token}.handover.json`)
  try {
    await readFile(file)
    return 'already'
  } catch {
    // not handed over yet
  }
  await writeJson(file, { token, what: what.slice(0, 4000), at: now.toISOString() } satisfies Handover)
  return 'written'
}

export async function pendingHandovers(root: string): Promise<Handover[]> {
  let names: string[]
  try {
    names = await readdir(dirOf(root))
  } catch {
    return []
  }
  const out: Handover[] = []
  for (const name of names.filter((entry) => entry.endsWith('.handover.json')).sort()) {
    try {
      out.push(JSON.parse(await readFile(join(dirOf(root), name), 'utf8')) as Handover)
    } catch {
      // half written: next tick
    }
  }
  return out
}

/** The hand-over was acted on (or cannot be): the look's files go. */
export async function finishLook(root: string, token: string): Promise<void> {
  if (!/^[a-z0-9]+$/.test(token)) return
  await rm(join(dirOf(root), `${token}.handover.json`), { force: true })
  await rm(join(dirOf(root), `${token}.json`), { force: true })
}

/** Looks older than a week that never handed over: nothing will come of them. */
export async function pruneLooks(root: string, now = new Date(), maxAgeMs = 7 * 24 * 60 * 60 * 1000): Promise<void> {
  let names: string[]
  try {
    names = await readdir(dirOf(root))
  } catch {
    return
  }
  for (const name of names.filter((entry) => /^[a-z0-9]+\.json$/.test(entry))) {
    const token = name.slice(0, -5)
    const look = await readLook(root, token)
    if (look && now.getTime() - Date.parse(look.at) > maxAgeMs && !names.includes(`${token}.handover.json`)) await finishLook(root, token)
  }
}

/** What a look's prompt ends with. */
export const LOOK_RULES = [
  'This session is a quick look: it only decides whether the task above needs doing now; a full session does it.',
  'Read what you need (GitHub, Notion, Slack threads), but post nothing, write nothing and change nothing.',
  'If nothing needs doing, end with one line that says so.',
  'If something needs doing (a message to write, a record to update, a decision to prepare, an escalation), call the `hand_over` tool once with what is to be done, why, and the links you found, then stop: a full session does it.',
].join(' ')

/** What the session on the normal model is told about the look before it. */
export function handoverPrompt(what: string): string {
  return `A quick look before this session found this to do:\n\n${what}\n\nCheck it against what you read yourself before you act on it, then do it.`
}
