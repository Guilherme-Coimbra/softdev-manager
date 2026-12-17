import { appendFile, copyFile, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { deflateRawSync } from 'node:zlib'
import { withFileLock } from './fileLock'

/**
 * Meetings: a room where people and AI-driven workers talk in turns. The app keeps the room (who is in it, the
 * transcript, the artifacts, who is asked next); the meeting itself (agenda, decisions, the record) belongs to the
 * company and its chair. The company's mandatory record is written where its rules say; the
 * transcript here is working material, kept for 30 days.
 *
 * One folder per meeting in `<journal>/meetings/<id>/`: `meeting.json`, `transcript.jsonl` (the source),
 * `transcript.md` (the same, readable) and `artifacts/`.
 */
export interface MeetingParticipant {
  /** Unique in the meeting: the worker name for an AI participant, `person:<slug>` for a person. */
  id: string
  name: string
  kind: 'ai' | 'person'
  /** The worker that takes part (AI participants). */
  worker?: string
  /** The person using this app: the console shows them a composer. */
  you?: boolean
}

export type MeetingState = 'open' | 'running' | 'closed'

export interface Meeting {
  version: 1
  id: string
  title: string
  project?: string
  /** Participant id of the chair. */
  chair: string
  participants: MeetingParticipant[]
  agenda: string
  /** Where the company's record of the meeting is (a Notion page, …). */
  record?: string
  timeboxMinutes?: number
  /** When it is due; the room opens it then, once every participant has said they are ready. */
  scheduledAt?: string
  /** Who scheduled it (a worker or a person's name). */
  organizer?: string
  /** Participant ids that said they are ready. */
  ready?: string[]
  /** Set once the participants were invited (AI ones woken to prepare, people notified). */
  invited?: boolean
  /** Where each person was invited in Slack: a reply "ready" in that thread marks them ready. */
  invitations?: { participant: string; channel: string; ts: string; slackUserId?: string }[]
  /** Set once the room said the meeting is due but not everyone is ready. */
  dueNoted?: boolean
  state: MeetingState
  createdAt: string
  openedAt?: string
  closedAt?: string
  /** Per AI participant, the run of its meeting session. */
  sessions: Record<string, string>
  /** How many transcript entries the owner has already routed (woken whoever they asked). */
  routed: number
  /** Per participant, how many entries its meeting tool already gave it. */
  cursors: Record<string, number>
  /** Set once the owner has said the time box is over. */
  timeUp?: boolean
}

export interface MeetingEntry {
  n: number
  at: string
  /** Participant id, or `app` for what the room itself says. */
  from: string
  /** Participant ids it asks; empty or absent: said to everyone, the chair answers. */
  to?: string[]
  text: string
  /** File name in `artifacts/`, for an attachment. */
  attachment?: string
}

export const MEETING_RETENTION_DAYS = 30

export const meetingsDir = (root: string): string => join(root, 'meetings')
const dirOf = (root: string, id: string): string => join(meetingsDir(root), safeId(id))
/** A meeting's folder (meeting.json, the transcript, artifacts/). */
export const meetingFolder = dirOf
const metaOf = (root: string, id: string): string => join(dirOf(root, id), 'meeting.json')
const jsonlOf = (root: string, id: string): string => join(dirOf(root, id), 'transcript.jsonl')
const mdOf = (root: string, id: string): string => join(dirOf(root, id), 'transcript.md')
export const artifactsOf = (root: string, id: string): string => join(dirOf(root, id), 'artifacts')

function safeId(id: string): string {
  if (!/^[a-z0-9][a-z0-9-]{0,80}$/.test(id)) throw new Error(`not a meeting id: ${id}`)
  return id
}

const slug = (text: string): string =>
  text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'meeting'

export function personId(name: string): string {
  return `person:${slug(name)}`
}

export interface NewMeeting {
  title: string
  project?: string
  chair: string
  participants: MeetingParticipant[]
  agenda: string
  record?: string
  timeboxMinutes?: number
  scheduledAt?: string
  organizer?: string
}

export function validateMeeting(input: NewMeeting): void {
  if (!input.title.trim()) throw new Error('a meeting needs a title')
  if (input.participants.length < 2) throw new Error('a meeting needs at least two participants')
  const ids = new Set<string>()
  for (const participant of input.participants) {
    if (!participant.id || !participant.name.trim()) throw new Error('every participant needs a name')
    if (ids.has(participant.id)) throw new Error(`${participant.name} is in the meeting twice`)
    ids.add(participant.id)
    if (participant.kind === 'ai' && !participant.worker) throw new Error(`${participant.name}: an AI participant is a worker`)
  }
  if (!ids.has(input.chair)) throw new Error('the chair must be one of the participants')
  if (input.timeboxMinutes !== undefined && (!Number.isFinite(input.timeboxMinutes) || input.timeboxMinutes <= 0)) throw new Error('the time box is a number of minutes')
  if (input.scheduledAt !== undefined && !Number.isFinite(Date.parse(input.scheduledAt))) throw new Error('the meeting time is not a date and time')
}

export async function createMeeting(root: string, input: NewMeeting, now = new Date()): Promise<Meeting> {
  validateMeeting(input)
  const base = `${now.toISOString().slice(0, 10)}-${slug(input.title)}`
  let id = base
  for (let index = 2; await exists(dirOf(root, id)); index += 1) id = `${base}-${index}`
  const meeting: Meeting = {
    version: 1,
    id,
    title: input.title.trim(),
    ...(input.project ? { project: input.project } : {}),
    chair: input.chair,
    participants: input.participants,
    agenda: input.agenda.trim(),
    ...(input.record?.trim() ? { record: input.record.trim() } : {}),
    ...(input.timeboxMinutes ? { timeboxMinutes: input.timeboxMinutes } : {}),
    ...(input.scheduledAt ? { scheduledAt: new Date(input.scheduledAt).toISOString() } : {}),
    ...(input.organizer ? { organizer: input.organizer } : {}),
    ready: [],
    state: 'open',
    createdAt: now.toISOString(),
    sessions: {},
    routed: 0,
    cursors: {},
  }
  await mkdir(artifactsOf(root, id), { recursive: true })
  await writeMeeting(root, meeting)
  await writeFile(jsonlOf(root, id), '')
  await writeFile(mdOf(root, id), header(meeting))
  return meeting
}

function header(meeting: Meeting): string {
  const name = (id: string) => meeting.participants.find((entry) => entry.id === id)?.name ?? id
  return [
    `# ${meeting.title}`,
    '',
    `- Chair: ${name(meeting.chair)}`,
    `- Participants: ${meeting.participants.map((entry) => entry.name).join(', ')}`,
    ...(meeting.scheduledAt ? [`- When: ${meeting.scheduledAt}`] : []),
    ...(meeting.organizer ? [`- Organized by: ${meeting.organizer}`] : []),
    ...(meeting.record ? [`- Record: ${meeting.record}`] : []),
    ...(meeting.timeboxMinutes ? [`- Time box: ${meeting.timeboxMinutes} minutes`] : []),
    '',
    '## Agenda',
    '',
    meeting.agenda || '(none)',
    '',
    '## Transcript',
    '',
  ].join('\n')
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

async function writeMeeting(root: string, meeting: Meeting): Promise<void> {
  const file = metaOf(root, meeting.id)
  await writeFile(`${file}.${process.pid}.tmp`, JSON.stringify(meeting, null, 2))
  await rename(`${file}.${process.pid}.tmp`, file)
}

export async function readMeeting(root: string, id: string): Promise<Meeting> {
  return JSON.parse(await readFile(metaOf(root, id), 'utf8')) as Meeting
}

/** Read-change-write under the meeting's lock (the owner, the console and every participant's tool write it). */
export async function updateMeeting(root: string, id: string, change: (meeting: Meeting) => Meeting): Promise<Meeting> {
  return withFileLock(metaOf(root, id), async () => {
    const next = change(await readMeeting(root, id))
    await writeMeeting(root, next)
    return next
  }, 'meeting')
}

export async function listMeetings(root: string): Promise<Meeting[]> {
  let names: string[]
  try {
    names = await readdir(meetingsDir(root))
  } catch {
    return []
  }
  const out: Meeting[] = []
  for (const name of names) {
    try {
      out.push(await readMeeting(root, name))
    } catch {
      // a folder being created or deleted
    }
  }
  return out.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
}

export async function readEntries(root: string, id: string, since = 0): Promise<MeetingEntry[]> {
  let raw = ''
  try {
    raw = await readFile(jsonlOf(root, id), 'utf8')
  } catch {
    return []
  }
  return raw
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as MeetingEntry)
    .filter((entry) => entry.n > since)
}

/** Appends to the transcript (both files) under the meeting's lock; returns the entry with its number. */
export async function appendEntry(root: string, id: string, entry: Omit<MeetingEntry, 'n' | 'at'>, now = new Date()): Promise<MeetingEntry> {
  return withFileLock(jsonlOf(root, id), async () => {
    const meeting = await readMeeting(root, id)
    if (meeting.state === 'closed') throw new Error('the meeting is closed')
    const known = new Set(meeting.participants.map((participant) => participant.id))
    if (entry.from !== 'app' && !known.has(entry.from)) throw new Error(`${entry.from} is not in the meeting`)
    const to = (entry.to ?? []).filter((target) => target !== entry.from)
    for (const target of to) if (!known.has(target)) throw new Error(`${target} is not in the meeting`)
    const n = (await readEntries(root, id)).length + 1
    const full: MeetingEntry = { n, at: now.toISOString(), from: entry.from, ...(to.length ? { to } : {}), text: entry.text, ...(entry.attachment ? { attachment: entry.attachment } : {}) }
    await appendFile(jsonlOf(root, id), `${JSON.stringify(full)}\n`)
    await appendFile(mdOf(root, id), renderEntry(meeting, full))
    return full
  }, 'meeting transcript')
}

function renderEntry(meeting: Meeting, entry: MeetingEntry): string {
  const name = (who: string) => (who === 'app' ? 'Room' : meeting.participants.find((participant) => participant.id === who)?.name ?? who)
  const to = entry.to?.length ? ` → ${entry.to.map(name).join(', ')}` : ''
  const attached = entry.attachment ? `\n\n(attached: artifacts/${entry.attachment})` : ''
  return `**${name(entry.from)}${to}** · ${entry.at.slice(11, 16)}\n\n${entry.text}${attached}\n\n`
}

/** Copies a file into the meeting's artifacts under a name that does not overwrite another. */
export async function addArtifact(root: string, id: string, source: string, name?: string): Promise<string> {
  const wanted = (name?.trim() || basename(source)).replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^\.+/, '') || 'file'
  const dir = artifactsOf(root, id)
  await mkdir(dir, { recursive: true })
  let target = wanted
  for (let index = 2; await exists(join(dir, target)); index += 1) target = wanted.replace(/(\.[^.]*)?$/, `-${index}$1`)
  await copyFile(source, join(dir, target))
  return target
}

export async function writeArtifact(root: string, id: string, name: string, data: Buffer): Promise<string> {
  const dir = artifactsOf(root, id)
  await mkdir(dir, { recursive: true })
  const wanted = name.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^\.+/, '') || 'file'
  let target = wanted
  for (let index = 2; await exists(join(dir, target)); index += 1) target = wanted.replace(/(\.[^.]*)?$/, `-${index}$1`)
  await writeFile(join(dir, target), data)
  return target
}

export async function deleteMeeting(root: string, id: string): Promise<void> {
  await rm(dirOf(root, id), { recursive: true, force: true })
}

/** Removes meetings created more than the retention period ago. Returns the ids removed. */
export async function purgeMeetings(root: string, now = new Date(), days = MEETING_RETENTION_DAYS): Promise<string[]> {
  const removed: string[] = []
  for (const meeting of await listMeetings(root)) {
    if (now.getTime() - Date.parse(meeting.createdAt) > days * 24 * 60 * 60 * 1000) {
      await deleteMeeting(root, meeting.id)
      removed.push(meeting.id)
    }
  }
  return removed
}

/** Every file of the meeting folder (the lock files aside), as a zip archive. */
export async function zipMeeting(root: string, id: string): Promise<Buffer> {
  const base = dirOf(root, id)
  const files: { name: string; data: Buffer }[] = []
  const walk = async (dir: string, prefix: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.name.endsWith('.lock') || entry.name.endsWith('.tmp')) continue
      const path = join(dir, entry.name)
      if (entry.isDirectory()) await walk(path, `${prefix}${entry.name}/`)
      else files.push({ name: `${id}/${prefix}${entry.name}`, data: await readFile(path) })
    }
  }
  await walk(base, '')
  return zip(files)
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(data: Buffer): number {
  let crc = 0xffffffff
  for (const byte of data) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

/** A minimal zip writer (deflate, no zip64): enough for a meeting folder. */
export function zip(files: { name: string; data: Buffer }[]): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const file of files) {
    const name = Buffer.from(file.name, 'utf8')
    const packed = deflateRawSync(file.data)
    const crc = crc32(file.data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt16LE(8, 8)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(packed.length, 18)
    local.writeUInt32LE(file.data.length, 22)
    local.writeUInt16LE(name.length, 26)
    locals.push(local, name, packed)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(8, 10)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(packed.length, 20)
    central.writeUInt32LE(file.data.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, name)
    offset += local.length + name.length + packed.length
  }
  const centralSize = centrals.reduce((sum, part) => sum + part.length, 0)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(centralSize, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, ...centrals, end])
}

/**
 * Who an entry wakes: the AI participants it asks; an entry that asks nobody is for the chair. Nobody is woken by
 * their own words, and people are not woken (the console shows them what they are asked).
 */
export function wakes(meeting: Meeting, entry: MeetingEntry): string[] {
  const targets = entry.to?.length ? entry.to : entry.from === meeting.chair ? [] : [meeting.chair]
  return targets.filter((id) => id !== entry.from && meeting.participants.find((participant) => participant.id === id)?.kind === 'ai')
}

/** People an entry asks (shown in their notifications). */
export function asksPeople(meeting: Meeting, entry: MeetingEntry): MeetingParticipant[] {
  const targets = entry.to?.length ? entry.to : entry.from === meeting.chair ? [] : [meeting.chair]
  return meeting.participants.filter((participant) => participant.kind === 'person' && participant.id !== entry.from && targets.includes(participant.id))
}

/** Opens the meeting: the room says so to the chair, which wakes an AI chair (a person chairs from the console). */
export async function openRoom(root: string, id: string, now = new Date()): Promise<Meeting> {
  const meeting = await readMeeting(root, id)
  if (meeting.state !== 'open') throw new Error(`the meeting is ${meeting.state}`)
  const opened = await updateMeeting(root, id, (current) => ({ ...current, state: 'running', openedAt: now.toISOString() }))
  await appendEntry(root, id, { from: 'app', to: [meeting.chair], text: `The meeting is open.${meeting.timeboxMinutes ? ` Time box: ${meeting.timeboxMinutes} minutes.` : ''}` }, now)
  return opened
}

/** Closes the meeting; the owner ends the participants' sessions once they are quiet. */
export async function closeRoom(root: string, id: string, by: string, now = new Date()): Promise<Meeting> {
  const meeting = await readMeeting(root, id)
  if (meeting.state === 'closed') return meeting
  if (meeting.state === 'running') await appendEntry(root, id, { from: 'app', text: `The meeting was closed by ${by}.` }, now).catch(() => undefined)
  return updateMeeting(root, id, (current) => ({ ...current, state: 'closed', closedAt: now.toISOString() }))
}

/** A participant says they are ready (prepared) for the meeting. */
export async function markReady(root: string, id: string, participant: string): Promise<Meeting> {
  return updateMeeting(root, id, (current) => {
    if (!current.participants.some((entry) => entry.id === participant)) throw new Error(`${participant} is not in the meeting`)
    const ready = new Set(current.ready ?? [])
    ready.add(participant)
    return { ...current, ready: [...ready] }
  })
}

export const allReady = (meeting: Meeting): boolean => meeting.participants.every((entry) => (meeting.ready ?? []).includes(entry.id))

/** Who uses this app (a person's name), so meetings know which person participant is "you". */
export async function readMe(root: string): Promise<string | undefined> {
  try {
    const name = (JSON.parse(await readFile(join(root, 'me.json'), 'utf8')) as { name?: unknown }).name
    return typeof name === 'string' && name.trim() ? name.trim() : undefined
  } catch {
    return undefined
  }
}

export async function writeMe(root: string, name: string): Promise<void> {
  await mkdir(root, { recursive: true })
  await writeFile(join(root, 'me.json'), JSON.stringify({ name: name.trim() }))
}

/**
 * Turns the names an organizer gives into participants: a worker of the project when a name is one of its names
 * (persona name, handle, display name, id), otherwise a person (the app's user when it is their name).
 */
export function resolveParticipants(
  names: string[],
  workers: { name: string; names: string[]; display: string }[],
  me: string | undefined,
): MeetingParticipant[] {
  const out: MeetingParticipant[] = []
  for (const raw of names) {
    const wanted = raw.trim().replace(/^@/, '')
    if (!wanted) continue
    const worker = workers.find((entry) => entry.names.some((name) => name.toLowerCase() === wanted.toLowerCase()))
    const participant: MeetingParticipant = worker
      ? { id: worker.name, name: worker.display, kind: 'ai', worker: worker.name }
      : { id: personId(wanted), name: wanted, kind: 'person', ...(me && me.toLowerCase() === wanted.toLowerCase() ? { you: true } : {}) }
    if (!out.some((entry) => entry.id === participant.id)) out.push(participant)
  }
  return out
}

/**
 * The text a person relays to a participant they hold (an Advisor asked in a chat app): the meeting, the agenda, what
 * was said and the text of each attached file. `brief` is who the participant is.
 */
export async function relayMarkdown(root: string, meeting: Meeting, participant: MeetingParticipant, brief: string): Promise<string> {
  const name = (id: string): string => (id === 'app' ? 'Room' : meeting.participants.find((entry) => entry.id === id)?.name ?? id)
  const entries = await readEntries(root, meeting.id)
  const files: string[] = []
  for (const entry of entries.filter((item) => item.attachment)) {
    try {
      const data = await readFile(join(artifactsOf(root, meeting.id), entry.attachment as string))
      files.push(data.subarray(0, 8000).includes(0) ? `### ${entry.attachment}\n(not a text file)` : `### ${entry.attachment}\n\n${data.toString('utf8').slice(0, 60_000)}`)
    } catch {
      // removed since
    }
  }
  return [
    brief,
    '',
    `You take part in the meeting "${meeting.title}" with ${meeting.participants.filter((entry) => entry.id !== participant.id).map((entry) => entry.name).join(', ')}.`,
    '',
    '## Agenda',
    meeting.agenda || '(none)',
    '',
    '## What was said',
    entries.length ? entries.map((entry) => `**${name(entry.from)}${entry.to?.length ? ` → ${entry.to.map(name).join(', ')}` : ''}:** ${entry.text}`).join('\n\n') : '(nothing yet)',
    ...(files.length ? ['', '## Attached files', ...files] : []),
    '',
    `Answer as ${participant.name}, briefly, as you would speak in the meeting.`,
  ].join('\n')
}
