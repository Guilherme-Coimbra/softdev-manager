import { serveNoTools } from './mcpIdle'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { resolveJournalRoot } from './journal'
import { personaOf } from './persona'
import { listWorkerConfigs, loadWorkerConfig, readWorkerState, workerStates } from './worker'
import { addArtifact, appendEntry, artifactsOf, closeRoom, createMeeting, listMeetings, markReady, openRoom, readEntries, readMe, readMeeting, resolveParticipants, updateMeeting, type Meeting, type MeetingEntry } from './meetings'

/**
 * The meeting tool an AI participant's session uses (`softdev meeting-mcp`, with `SOFTDEV_MEETING` and
 * `SOFTDEV_PARTICIPANT`). The app writes the transcript; sessions never edit it directly, so turns cannot corrupt it.
 */
export interface MeetingMcpContext {
  root: string
  /** In a meeting session: the meeting and who speaks. */
  meeting?: string
  participant?: string
  /** In any other worker session: who schedules (organizer tools). */
  organizer?: { worker: string; name: string; projectId?: string }
  /** The project's workers and their names, for resolving the names an organizer gives. */
  workers?: () => Promise<{ name: string; names: string[]; display: string }[]>
}

interface Request {
  jsonrpc: '2.0'
  id?: number | string
  method: string
  params?: Record<string, unknown>
}

const TOOLS = [
  {
    name: 'meeting_read',
    description: 'What was said in the meeting since you last read (all of it the first time), with the agenda and who takes part. Read before you speak.',
    inputSchema: { type: 'object', properties: { all: { type: 'boolean', description: 'Everything from the start, not only what is new.' } } },
  },
  {
    name: 'meeting_say',
    description:
      'Say something in the meeting. Give `to` (participant names or ids) to ask someone: they are given the turn. Without `to`, it is said to everyone and the chair takes it from there. Keep it short, like speaking in a meeting.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string' },
        to: { type: 'array', items: { type: 'string' }, description: 'Who you ask (names or ids).' },
      },
      required: ['text'],
    },
  },
  {
    name: 'meeting_attach',
    description: 'Put a file in the meeting (a draft, a table, a diagram): it is copied into the meeting folder and announced.',
    inputSchema: { type: 'object', properties: { path: { type: 'string' }, note: { type: 'string' } }, required: ['path'] },
  },
  {
    name: 'meeting_file',
    description: 'Read a file attached to the meeting (its name as meeting_read shows it, artifacts/<name> or <name>). Text files only.',
    inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
  },
  {
    name: 'meeting_ready',
    description: 'Say you are ready for the meeting (you prepared your part). It opens when it is due and everyone is ready.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'meeting_open',
    description: 'Chair only: open the meeting now, once everyone said they are ready (it also opens by itself then).',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'meeting_close',
    description: 'Chair only: close the meeting when the agenda is done. Say the outcome in `summary`; the company record is written as its rules say.',
    inputSchema: { type: 'object', properties: { summary: { type: 'string' } } },
  },
]

const ORGANIZER_TOOLS = [
  {
    name: 'meeting_schedule',
    description:
      'Schedule a meeting. Participants are names (people and role holders, as the company records them); each is asked to prepare and say they are ready, and the meeting opens at its time once all are ready. Write the company record of the meeting where its rules say, and give its link in `record`.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        participants: { type: 'array', items: { type: 'string' }, description: 'Names of who takes part (include yourself if you take part).' },
        chair: { type: 'string', description: 'Who chairs it (a participant). Default: you if you take part, else the first participant.' },
        agenda: { type: 'string' },
        at: { type: 'string', description: 'When, as a date and time with its offset (2026-11-26T10:00:00+00:00).' },
        timebox_minutes: { type: 'number' },
        record: { type: 'string', description: 'Link to the meeting record (for example a Notion page).' },
      },
      required: ['title', 'participants', 'agenda', 'at'],
    },
  },
  {
    name: 'meeting_list',
    description: 'The meetings not yet closed: when, who, who said they are ready.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'meeting_cancel',
    description: 'Cancel a meeting you scheduled that has not opened yet.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' }, reason: { type: 'string' } }, required: ['id'] },
  },
]

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')

export class MeetingMcp {
  constructor(private readonly context: MeetingMcpContext) {}

  async handle(request: Request): Promise<Record<string, unknown> | undefined> {
    if (request.id === undefined) return undefined
    const reply = (result: unknown) => ({ jsonrpc: '2.0', id: request.id, result })
    switch (request.method) {
      case 'initialize':
        return reply({
          protocolVersion: typeof request.params?.protocolVersion === 'string' ? request.params.protocolVersion : '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'softdev-meeting', version: '1' },
        })
      case 'ping':
        return reply({})
      case 'tools/list':
        return reply({ tools: this.context.meeting ? TOOLS : ORGANIZER_TOOLS })
      case 'tools/call': {
        const args = (request.params?.arguments ?? {}) as Record<string, unknown>
        try {
          const name = request.params?.name
          const handlers: Record<string, (args: Record<string, unknown>) => Promise<unknown>> = this.context.meeting
            ? { meeting_read: (a) => this.read(a), meeting_say: (a) => this.say(a), meeting_attach: (a) => this.attach(a), meeting_file: (a) => this.file(a), meeting_ready: () => this.ready(), meeting_open: () => this.open(), meeting_close: (a) => this.close(a) }
            : { meeting_schedule: (a) => this.schedule(a), meeting_list: () => this.list(), meeting_cancel: (a) => this.cancel(a) }
          const out = typeof name === 'string' && handlers[name] ? await handlers[name](args) : undefined
          if (out === undefined) return reply({ isError: true, content: [{ type: 'text', text: `unknown tool ${String(name)}` }] })
          return reply({ content: [{ type: 'text', text: typeof out === 'string' ? out : JSON.stringify(out) }] })
        } catch (err) {
          return reply({ isError: true, content: [{ type: 'text', text: (err as Error).message }] })
        }
      }
      default:
        return { jsonrpc: '2.0', id: request.id, error: { code: -32601, message: `method not found: ${request.method}` } }
    }
  }

  private get participant(): string {
    return this.context.participant as string
  }

  private async meeting(): Promise<Meeting> {
    return readMeeting(this.context.root, this.context.meeting as string)
  }

  private nameOf(meeting: Meeting, id: string): string {
    return id === 'app' ? 'Room' : meeting.participants.find((participant) => participant.id === id)?.name ?? id
  }

  private async read(args: Record<string, unknown>): Promise<string> {
    const { root } = this.context
    const participant = this.participant
    const meeting = await this.meeting()
    const since = args.all === true ? 0 : meeting.cursors[participant] ?? 0
    const entries = await readEntries(root, meeting.id, since)
    const last = entries.at(-1)?.n ?? since
    if (last !== (meeting.cursors[participant] ?? 0)) await updateMeeting(root, meeting.id, (current) => ({ ...current, cursors: { ...current.cursors, [participant]: Math.max(current.cursors[participant] ?? 0, last) } }))
    const line = (entry: MeetingEntry) =>
      `[${entry.n}] ${this.nameOf(meeting, entry.from)}${entry.to?.length ? ` → ${entry.to.map((id) => this.nameOf(meeting, id)).join(', ')}` : ''}: ${entry.text}${entry.attachment ? ` (attached artifacts/${entry.attachment})` : ''}`
    return [
      `Meeting: ${meeting.title} (${meeting.state})`,
      `You: ${this.nameOf(meeting, participant)}${meeting.chair === participant ? ' (chair)' : ''}. Chair: ${this.nameOf(meeting, meeting.chair)}.`,
      `Participants: ${meeting.participants.map((entry) => `${entry.name}${(meeting.ready ?? []).includes(entry.id) && meeting.state === 'open' ? ' (ready)' : ''}`).join('; ')}`,
      ...(meeting.scheduledAt ? [`When: ${meeting.scheduledAt}${meeting.timeboxMinutes ? `, ${meeting.timeboxMinutes} minutes` : ''}`] : []),
      ...(meeting.record ? [`Record: ${meeting.record}`] : []),
      ...(since === 0 ? [`Agenda:\n${meeting.agenda || '(none)'}`] : []),
      entries.length ? `${since === 0 ? 'Transcript' : 'New since you last read'}:\n${entries.map(line).join('\n')}` : 'Nothing new since you last read.',
    ].join('\n')
  }

  private resolve(meeting: Meeting, wanted: unknown): string[] {
    if (!Array.isArray(wanted)) return []
    return wanted.map((raw) => {
      const value = text(raw).replace(/^@/, '').toLowerCase()
      const found = meeting.participants.find((participant) => participant.id.toLowerCase() === value || participant.name.toLowerCase() === value)
      if (!found) throw new Error(`${String(raw)} is not in the meeting (participants: ${meeting.participants.map((entry) => entry.name).join(', ')})`)
      return found.id
    })
  }

  private async say(args: Record<string, unknown>): Promise<string> {
    const said = text(args.text)
    if (!said) throw new Error('text is required')
    const meeting = await this.meeting()
    const to = this.resolve(meeting, args.to)
    const entry = await appendEntry(this.context.root, meeting.id, { from: this.participant, ...(to.length ? { to } : {}), text: said })
    return `said as [${entry.n}]. ${to.length ? 'They get the turn; ' : ''}End your turn when you have nothing more to say now: you are woken when someone asks you.`
  }

  private async attach(args: Record<string, unknown>): Promise<string> {
    const path = text(args.path)
    if (!path) throw new Error('path is required')
    const meeting = await this.meeting()
    const name = await addArtifact(this.context.root, meeting.id, path)
    const entry = await appendEntry(this.context.root, meeting.id, { from: this.participant, text: text(args.note) || `attached ${name}`, attachment: name })
    return `attached as artifacts/${name} [${entry.n}]`
  }

  private async file(args: Record<string, unknown>): Promise<string> {
    const name = text(args.name).replace(/^artifacts\//, '')
    if (!/^[A-Za-z0-9._-]+$/.test(name) || name.startsWith('.')) throw new Error('give the name of an attached file')
    const data = await readFile(join(artifactsOf(this.context.root, this.context.meeting as string), name))
    if (data.subarray(0, 8000).includes(0)) return `${name} is not a text file (${data.length} bytes)`
    const limit = 200_000
    return data.length > limit ? `${data.subarray(0, limit).toString('utf8')}\n[... cut at ${limit} of ${data.length} bytes]` : data.toString('utf8')
  }

  private async ready(): Promise<string> {
    const meeting = await markReady(this.context.root, this.context.meeting as string, this.participant)
    return meeting.state === 'open' ? 'noted: you are ready. You are woken when the meeting opens.' : 'noted.'
  }

  private async open(): Promise<string> {
    const meeting = await this.meeting()
    if (meeting.chair !== this.participant) throw new Error('only the chair opens the meeting')
    if (meeting.state !== 'open') return `the meeting is already ${meeting.state}`
    // People are never pulled into a meeting they have not said they can attend (a chair working around the clock
    // could open it at 3 a.m.): only the participants an AI holds count as ready on their own.
    const waiting = meeting.participants.filter((entry) => !(meeting.ready ?? []).includes(entry.id))
    if (waiting.length) throw new Error(`not everyone is ready (${waiting.map((entry) => entry.name).join(', ')}): the meeting opens by itself once they are`)
    await openRoom(this.context.root, meeting.id)
    return 'open. Run it with meeting_say.'
  }

  private async schedule(args: Record<string, unknown>): Promise<string> {
    const organizer = this.context.organizer
    if (!organizer) throw new Error('scheduling needs a worker session')
    const names = Array.isArray(args.participants) ? args.participants.map((entry) => text(entry)).filter(Boolean) : []
    const participants = resolveParticipants(names, (await this.context.workers?.()) ?? [], await readMe(this.context.root))
    const chairName = text(args.chair)
    const chair =
      (chairName && participants.find((entry) => entry.name.toLowerCase() === chairName.replace(/^@/, '').toLowerCase() || entry.id === chairName)) ||
      participants.find((entry) => entry.worker === organizer.worker) ||
      participants[0]
    const meeting = await createMeeting(this.context.root, {
      title: text(args.title),
      ...(organizer.projectId ? { project: organizer.projectId } : {}),
      chair: chair?.id ?? '',
      participants,
      agenda: text(args.agenda),
      ...(text(args.record) ? { record: text(args.record) } : {}),
      ...(typeof args.timebox_minutes === 'number' && args.timebox_minutes > 0 ? { timeboxMinutes: args.timebox_minutes } : {}),
      scheduledAt: text(args.at),
      organizer: organizer.name,
    })
    return `scheduled "${meeting.title}" (${meeting.id}) for ${meeting.scheduledAt}, chaired by ${chair?.name}. It opens at its time once everyone is ready. Invite the participants where the company's rules say (for example the project channel), with the agenda and the record.`
  }

  private async list(): Promise<string> {
    const open = (await listMeetings(this.context.root)).filter((meeting) => meeting.state !== 'closed')
    if (!open.length) return 'No meetings are scheduled or running.'
    return open
      .map((meeting) => {
        const ready = meeting.participants.filter((entry) => (meeting.ready ?? []).includes(entry.id)).map((entry) => entry.name)
        return `${meeting.id}: "${meeting.title}" ${meeting.state === 'running' ? 'running now' : `at ${meeting.scheduledAt ?? '(not scheduled)'}`}; chair ${meeting.participants.find((entry) => entry.id === meeting.chair)?.name}; participants ${meeting.participants.map((entry) => entry.name).join(', ')}; ready: ${ready.join(', ') || 'nobody yet'}`
      })
      .join('\n')
  }

  private async cancel(args: Record<string, unknown>): Promise<string> {
    const id = text(args.id)
    const meeting = await readMeeting(this.context.root, id)
    if (meeting.organizer !== this.context.organizer?.name) throw new Error('only who scheduled it cancels a meeting')
    if (meeting.state !== 'open') throw new Error(`the meeting is ${meeting.state}`)
    await closeRoom(this.context.root, id, `${this.context.organizer?.name} (cancelled${text(args.reason) ? `: ${text(args.reason)}` : ''})`)
    return `cancelled "${meeting.title}"`
  }

  private async close(args: Record<string, unknown>): Promise<string> {
    const meeting = await this.meeting()
    if (meeting.chair !== this.participant) throw new Error('only the chair closes the meeting')
    await appendEntry(this.context.root, meeting.id, { from: this.participant, text: text(args.summary) || 'The meeting is closed.' })
    await updateMeeting(this.context.root, meeting.id, (current) => ({ ...current, state: 'closed', closedAt: new Date().toISOString() }))
    return 'closed. Write the record as the company rules say, if you have not yet, then finish.'
  }
}

/** `softdev meeting-mcp`: newline-delimited JSON-RPC on stdin/stdout. In a meeting session (SOFTDEV_MEETING and
 * SOFTDEV_PARTICIPANT) it speaks in that meeting; in any other worker session (SOFTDEV_WORKER) it schedules. */
export async function runMeetingMcpServer(env: Record<string, string | undefined> = process.env): Promise<void> {
  const root = env.SOFTDEV_MEETING_ROOT || resolveJournalRoot()
  const meeting = env.SOFTDEV_MEETING
  const participant = env.SOFTDEV_PARTICIPANT
  const worker = env.SOFTDEV_WORKER
  // Nothing to serve (a person's own agy session) or a look, which schedules nothing: no tools.
  if ((!(meeting && participant) && !worker) || env.SOFTDEV_LOOK) return serveNoTools('softdev-meeting')
  let organizer: MeetingMcpContext['organizer']
  let projectId: string | undefined
  if (worker) {
    const config = await loadWorkerConfig(worker)
    const state = await readWorkerState(root, worker)
    projectId = config.projectId ?? config.project
    organizer = { worker, name: personaOf(worker, config, state?.displayName).name, projectId }
  }
  const workers = async () => {
    const states = await workerStates(root)
    const out: { name: string; names: string[]; display: string }[] = []
    for (const entry of await listWorkerConfigs()) {
      if (projectId && (entry.config.projectId ?? entry.config.project).toLowerCase() !== projectId.toLowerCase()) continue
      const state = states.find((candidate) => candidate.name === entry.name)
      const persona = personaOf(entry.name, entry.config, state?.displayName)
      out.push({ name: entry.name, display: persona.name, names: [entry.name, persona.name, persona.handle, ...(persona.aliases ?? []), ...(state?.displayName ? [state.displayName] : [])] })
    }
    return out
  }
  const mcp = new MeetingMcp({ root, ...(meeting && participant ? { meeting, participant } : {}), ...(organizer ? { organizer } : {}), workers })
  const lines = createInterface({ input: process.stdin })
  for await (const line of lines) {
    if (!line.trim()) continue
    let request
    try {
      request = JSON.parse(line)
    } catch {
      continue
    }
    const response = await mcp.handle(request)
    if (response) process.stdout.write(`${JSON.stringify(response)}\n`)
  }
}
