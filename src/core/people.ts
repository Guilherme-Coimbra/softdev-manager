import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

/**
 * The people above the project roles (the company's Founders, an Engineering lead): who the Project Manager asks in the
 * escalations channel. Workers address them by name; the app turns the name into a Slack mention so their phone
 * rings, and brings their answer back to whoever asked (docs/SLACK.md, Escalations). Who they are is the company's
 * record; this file only says how to reach them in Slack.
 */
export interface Person {
  name: string
  /** Their Slack member id (`U…`), from their Slack profile → ⋮ → Copy member ID. */
  slackUserId: string
  /** As the company names it (Founder, Engineering lead). */
  role?: string
}

export interface PeopleFile {
  /** The escalations channel id (`C…`). */
  escalationsChannel?: string
  people: Person[]
  /**
   * Files only the founders decide on (globs): a pull request that changes one is held before the Team Manager's
   * review until a founder answers. Absent: `DEFAULT_GATE`.
   */
  gate?: string[]
}

/**
 * What the company's decision table gives to roles above the team: the way
 * of working and settings and permissions. A team's
 * own technical decisions (its ADRs, its dependencies) are the Team Manager's and are not held.
 */
export const DEFAULT_GATE = ['CONTRIBUTING.md', 'AGENTS.md', 'CLAUDE.md', 'docs/agents/**', '.github/**']

/** A glob (`**` any folders, `*` within a name) as a test on a repository path. */
export function globMatches(glob: string, path: string): boolean {
  const pattern = glob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*\//g, '\u0000')
    .replace(/\*\*/g, '\u0001')
    .replace(/\*/g, '[^/]*')
    .replace(/\u0000/g, '(?:.*/)?')
    .replace(/\u0001/g, '.*')
  return new RegExp(`^${pattern}$`).test(path)
}

export function gatedFiles(files: string[], gate: string[] = DEFAULT_GATE): string[] {
  return files.filter((file) => gate.some((glob) => globMatches(glob, file)))
}

const fileOf = (root: string): string => join(root, 'people.json')

export async function readPeople(root: string): Promise<PeopleFile> {
  try {
    return parsePeople(JSON.parse(await readFile(fileOf(root), 'utf8')))
  } catch {
    return { people: [] }
  }
}

export function parsePeople(raw: unknown): PeopleFile {
  const value = (raw ?? {}) as Record<string, unknown>
  const channel = typeof value.escalationsChannel === 'string' && value.escalationsChannel.trim() ? value.escalationsChannel.trim() : undefined
  if (channel && !/^[CG][A-Z0-9]{6,}$/.test(channel)) throw new Error('the escalations channel must be a Slack channel id (C…)')
  const people: Person[] = []
  for (const entry of Array.isArray(value.people) ? value.people : []) {
    const person = entry as Record<string, unknown>
    const name = typeof person.name === 'string' ? person.name.trim() : ''
    const id = typeof person.slackUserId === 'string' ? person.slackUserId.trim() : ''
    if (!name && !id) continue
    if (!name) throw new Error('every person needs a name')
    if (!/^[UW][A-Z0-9]{6,}$/.test(id)) throw new Error(`${name}: the Slack member id must look like U…`)
    people.push({ name, slackUserId: id, ...(typeof person.role === 'string' && person.role.trim() ? { role: person.role.trim() } : {}) })
  }
  const gate = Array.isArray(value.gate) ? value.gate.filter((entry): entry is string => typeof entry === 'string' && entry.trim() !== '').map((entry) => entry.trim()) : undefined
  return { ...(channel ? { escalationsChannel: channel } : {}), people, ...(gate ? { gate } : {}) }
}

export async function savePeople(root: string, raw: unknown): Promise<PeopleFile> {
  const parsed = parsePeople(raw)
  const file = fileOf(root)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(`${file}.tmp`, JSON.stringify(parsed, null, 2))
  await rename(`${file}.tmp`, file)
  return parsed
}

/** The person a name addresses (their full name, first name, or role such as "Founders" for all of them). */
export function peopleNamed(people: Person[], wanted: string): Person[] {
  const word = wanted.replace(/^@/, '').trim().toLowerCase()
  if (!word) return []
  const byName = people.filter((person) => person.name.toLowerCase() === word || person.name.toLowerCase().split(/\s+/)[0] === word)
  if (byName.length) return byName
  return people.filter((person) => person.role && (person.role.toLowerCase() === word || `${person.role.toLowerCase()}s` === word))
}

/** A question a worker asked in the escalations channel, and whether someone answered it. */
export interface Escalation {
  channel: string
  ts: string
  worker: string
  text: string
  issue?: string
  at: string
  answeredAt?: string
  answeredBy?: string
  /** What they answered (the first answer). */
  answer?: string
  /** `gate`: the app asked, holding a pull request that changes founder-level files (`gateKey` says which). */
  kind?: 'gate'
  gateKey?: string
}

const escalationsOf = (root: string): string => join(root, 'connectors', 'escalations.json')

export async function readEscalations(root: string): Promise<Escalation[]> {
  try {
    const parsed = JSON.parse(await readFile(escalationsOf(root), 'utf8')) as { escalations?: Escalation[] }
    return parsed.escalations ?? []
  } catch {
    return []
  }
}

async function writeEscalations(root: string, list: Escalation[]): Promise<void> {
  const file = escalationsOf(root)
  await mkdir(dirname(file), { recursive: true })
  // The last 500 are enough: older ones are answered or forgotten.
  await writeFile(`${file}.${process.pid}.tmp`, JSON.stringify({ escalations: list.slice(-500) }))
  await rename(`${file}.${process.pid}.tmp`, file)
}

export async function recordEscalation(root: string, entry: Escalation): Promise<void> {
  const list = await readEscalations(root)
  if (list.some((item) => item.channel === entry.channel && item.ts === entry.ts)) return
  await writeEscalations(root, [...list, entry])
}

/** A new ask in an item's existing thread: the thread's escalation waits for an answer again, with the new text. */
export async function reopenEscalation(root: string, channel: string, ts: string, worker: string, text: string, at: string): Promise<void> {
  const list = await readEscalations(root)
  const found = list.find((item) => item.channel === channel && item.ts === ts)
  if (!found) return
  delete found.answeredAt
  delete found.answeredBy
  delete found.answer
  found.worker = worker
  found.text = text.slice(0, 800)
  found.at = at
  await writeEscalations(root, list)
}

export async function answerEscalation(root: string, channel: string, ts: string, by: string, at: string, answer?: string): Promise<Escalation | undefined> {
  const list = await readEscalations(root)
  const found = list.find((item) => item.channel === channel && item.ts === ts)
  if (!found) return undefined
  if (!found.answeredAt) {
    found.answeredAt = at
    found.answeredBy = by
    if (answer) found.answer = answer.slice(0, 1000)
    await writeEscalations(root, list)
  }
  return found
}

/** The link that opens a message in Slack. */
export function slackLink(channel: string, ts: string): string {
  return `https://slack.com/archives/${channel}/p${ts.replace('.', '')}`
}
