import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { MeetingMcp } from '../src/core/meetingMcp'
import {
  appendEntry,
  asksPeople,
  closeRoom,
  createMeeting,
  listMeetings,
  openRoom,
  purgeMeetings,
  readEntries,
  readMeeting,
  wakes,
  zipMeeting,
  type NewMeeting,
} from '../src/core/meetings'

const input: NewMeeting = {
  title: 'Sprint 2 preparation',
  chair: 'person:alex',
  participants: [
    { id: 'person:alex', name: 'Alex', kind: 'person', you: true },
    { id: 'acme-manager', name: 'TM - Paul', kind: 'ai', worker: 'acme-manager' },
    { id: 'acme', name: 'David', kind: 'ai', worker: 'acme' },
  ],
  agenda: '1. What the Software team can take on.',
  record: 'https://notion.so/x',
  timeboxMinutes: 30,
}

const room = () => mkdtempSync(join(tmpdir(), 'sdm-meet-'))

describe('meetings', () => {
  it('creates a folder with the meeting, a transcript in both forms and an artifacts folder', async () => {
    const root = room()
    const meeting = await createMeeting(root, input, new Date('2026-11-25T09:00:00Z'))
    expect(meeting.id).toBe('2026-11-25-sprint-2-preparation')
    expect((await createMeeting(root, input, new Date('2026-11-25T10:00:00Z'))).id).toBe('2026-11-25-sprint-2-preparation-2')
    await openRoom(root, meeting.id)
    await appendEntry(root, meeting.id, { from: 'person:alex', to: ['acme-manager'], text: 'What can the team take on?' })
    await appendEntry(root, meeting.id, { from: 'acme-manager', text: 'Five items.' })
    const entries = await readEntries(root, meeting.id)
    expect(entries.map((entry) => entry.n)).toEqual([1, 2, 3])
    expect((await readEntries(root, meeting.id, 2)).map((entry) => entry.text)).toEqual(['Five items.'])
    const md = readFileSync(join(root, 'meetings', meeting.id, 'transcript.md'), 'utf8')
    expect(md).toContain('# Sprint 2 preparation')
    expect(md).toContain('**Alex → TM - Paul**')
    await expect(appendEntry(root, meeting.id, { from: 'nobody', text: 'hi' })).rejects.toThrow(/not in the meeting/)
    await closeRoom(root, meeting.id, 'Alex')
    await expect(appendEntry(root, meeting.id, { from: 'acme', text: 'late' })).rejects.toThrow(/closed/)
  })

  it('wakes the AI participants an entry asks, and the chair when it asks nobody; people are told, not woken', async () => {
    const root = room()
    const meeting = await createMeeting(root, { ...input, chair: 'acme-manager' })
    const asked = { n: 1, at: '', from: 'acme-manager', to: ['acme', 'person:alex'], text: 'Your view?' }
    expect(wakes(meeting, asked)).toEqual(['acme'])
    expect(asksPeople(meeting, asked).map((person) => person.name)).toEqual(['Alex'])
    expect(wakes(meeting, { n: 2, at: '', from: 'acme', text: 'Mine is B.' })).toEqual(['acme-manager'])
    expect(wakes(meeting, { n: 3, at: '', from: 'acme-manager', text: 'Noted.' })).toEqual([])
  })

  it('refuses a meeting without a chair among the participants or with one participant', async () => {
    await expect(createMeeting(room(), { ...input, chair: 'someone' })).rejects.toThrow(/chair/)
    await expect(createMeeting(room(), { ...input, participants: [input.participants[0]] })).rejects.toThrow(/two participants/)
  })

  it('zips the folder and removes meetings older than the retention', async () => {
    const root = room()
    const meeting = await createMeeting(root, input, new Date('2026-10-01T09:00:00Z'))
    const zip = await zipMeeting(root, meeting.id)
    const file = join(root, 'm.zip')
    writeFileSync(file, zip)
    const names = execFileSync('python3', ['-c', 'import sys,zipfile;z=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None;print("\\n".join(z.namelist()))', file], { encoding: 'utf8' })
    expect(names).toContain(`${meeting.id}/meeting.json`)
    expect(names).toContain(`${meeting.id}/transcript.md`)
    await createMeeting(root, { ...input, title: 'Recent' }, new Date('2026-11-24T09:00:00Z'))
    expect(await purgeMeetings(root, new Date('2026-11-25T09:00:00Z'))).toEqual([meeting.id])
    expect((await listMeetings(root)).map((entry) => entry.title)).toEqual(['Recent'])
  })
})

describe('meeting tool', () => {
  const call = (mcp: MeetingMcp, name: string, args: Record<string, unknown> = {}) =>
    mcp.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) as Promise<{ result: { isError?: boolean; content: { text: string }[] } }>

  it('reads what is new, speaks addressed by name, attaches files, and only the chair closes', async () => {
    const root = room()
    const meeting = await createMeeting(root, { ...input, chair: 'acme-manager' })
    await openRoom(root, meeting.id)
    const tm = new MeetingMcp({ root, meeting: meeting.id, participant: 'acme-manager' })
    const dev = new MeetingMcp({ root, meeting: meeting.id, participant: 'acme' })
    const first = (await call(tm, 'meeting_read')).result.content[0].text
    expect(first).toContain('Agenda:')
    expect(first).toContain('The meeting is open.')
    expect((await call(tm, 'meeting_read')).result.content[0].text).toContain('Nothing new')
    await call(tm, 'meeting_say', { text: 'David, can you take two?', to: ['David'] })
    expect((await readEntries(root, meeting.id)).at(-1)).toMatchObject({ from: 'acme-manager', to: ['acme'] })
    expect((await call(tm, 'meeting_say', { text: 'x', to: ['Nobody'] })).result.isError).toBe(true)
    const draft = join(root, 'plan.md')
    writeFileSync(draft, '# plan')
    expect((await call(dev, 'meeting_attach', { path: draft, note: 'my plan' })).result.content[0].text).toContain('artifacts/plan.md')
    expect((await call(tm, 'meeting_file', { name: 'artifacts/plan.md' })).result.content[0].text).toBe('# plan')
    expect((await call(tm, 'meeting_file', { name: '../meeting.json' })).result.isError).toBe(true)
    expect((await call(dev, 'meeting_close')).result.isError).toBe(true)
    await call(tm, 'meeting_close', { summary: 'Agreed: five items.' })
    expect((await readMeeting(root, meeting.id)).state).toBe('closed')
  })
})

describe('meetings in the console', () => {
  it('creates a meeting with me and a worker, opens it, lets me speak, zips and refuses to delete it while running', async () => {
    const { handleConsoleRequest } = await import('../src/core/console')
    const { writeWorkerState } = await import('../src/core/worker')
    const root = room()
    const savedConfig = process.env.SOFTDEV_MANAGER_CONFIG
    process.env.SOFTDEV_MANAGER_CONFIG = join(root, 'cfg', 'config.json')
    await writeWorkerState(root, { name: 'acme-manager', displayName: 'TM - Paul', project: 'P', role: 'manager', status: 'running', pid: process.pid, active: [], parked: [], blocked: {}, updatedAt: new Date().toISOString() })
    const deps = { root, token: 'secret', entry: 'cli.js' }
    const call = (method: string, url: string, body?: unknown) =>
      handleConsoleRequest({ method, url, authorization: 'Bearer secret', ...(body ? { body: JSON.stringify(body) } : {}) }, deps)
    const made = await call('POST', '/api/meetings', { title: 'Plan', chair: 'Me', agenda: 'x', participants: [{ kind: 'person', name: 'Me', you: true }, { kind: 'ai', worker: 'acme-manager' }] })
    expect(made.status).toBe(200)
    const id = JSON.parse(made.body as string).meeting.id as string
    expect((await call('POST', `/api/meetings/${id}/say`, { text: 'hi' })).status).toBe(400)
    expect((await call('POST', `/api/meetings/${id}/open`)).status).toBe(200)
    expect((await call('POST', `/api/meetings/${id}/say`, { text: 'Paul, what can the team take?', to: ['acme-manager'] })).status).toBe(200)
    const shown = JSON.parse((await call('GET', `/api/meetings/${id}?since=1`)).body as string)
    expect(shown.entries.map((entry: { text: string }) => entry.text)).toEqual(['Paul, what can the team take?'])
    expect(shown.meeting.participants[1].name).toBe('TM - Paul')
    expect((await call('POST', `/api/meetings/${id}/attach`, { name: 'notes.md', data: Buffer.from('# notes').toString('base64') })).status).toBe(200)
    expect((await call('GET', `/api/meetings/${id}/artifact?name=notes.md`)).body.toString()).toBe('# notes')
    expect((await call('GET', `/api/meetings/${id}/zip`)).contentType).toBe('application/zip')
    expect((await call('POST', `/api/meetings/${id}/delete`)).status).toBe(400)
    expect((await call('POST', `/api/meetings/${id}/close`)).status).toBe(200)
    expect((await call('POST', `/api/meetings/${id}/delete`)).status).toBe(200)
    expect(JSON.parse((await call('GET', '/api/meetings')).body as string).meetings).toEqual([])
    if (savedConfig === undefined) delete process.env.SOFTDEV_MANAGER_CONFIG
    else process.env.SOFTDEV_MANAGER_CONFIG = savedConfig
  })
})

describe('relaying a participant a person holds', () => {
  it('copies what an Advisor needs and lets me speak as them, but not as an AI-driven participant', async () => {
    const { handleConsoleRequest } = await import('../src/core/console')
    const { writeWorkerState } = await import('../src/core/worker')
    const root = room()
    const savedConfig = process.env.SOFTDEV_MANAGER_CONFIG
    process.env.SOFTDEV_MANAGER_CONFIG = join(root, 'cfg', 'config.json')
    const state = (name: string, role: 'advisor' | 'manager', driver?: 'person') => ({ name, project: 'P', role, ...(driver ? { driver } : {}), status: 'running' as const, pid: process.pid, active: [], parked: [], blocked: {}, updatedAt: new Date().toISOString() })
    await writeWorkerState(root, state('p-advisor-mary', 'advisor', 'person'))
    await writeWorkerState(root, state('acme-manager', 'manager'))
    const deps = { root, token: 'secret', entry: 'cli.js' }
    const call = (method: string, url: string, body?: unknown) =>
      handleConsoleRequest({ method, url, authorization: 'Bearer secret', ...(body ? { body: JSON.stringify(body) } : {}) }, deps)
    const made = await call('POST', '/api/meetings', { title: 'Planning', chair: 'Me', agenda: '1. Release scope', participants: [{ kind: 'person', name: 'Me', you: true }, { kind: 'ai', worker: 'p-advisor-mary' }, { kind: 'ai', worker: 'acme-manager' }] })
    const id = JSON.parse(made.body as string).meeting.id as string
    await call('POST', `/api/meetings/${id}/open`)
    await call('POST', `/api/meetings/${id}/say`, { text: 'Mary, what would teams pay?', to: ['p-advisor-mary'] })
    await call('POST', `/api/meetings/${id}/attach`, { name: 'costs.md', data: Buffer.from('| item | cost |').toString('base64') })
    const relay = JSON.parse((await call('GET', `/api/meetings/${id}/relay?participant=p-advisor-mary`)).body as string).text as string
    expect(relay).toContain('1. Release scope')
    expect(relay).toContain('Mary, what would teams pay?')
    expect(relay).toContain('| item | cost |')
    expect(relay).toContain('Answer as p-advisor-mary')
    expect((await call('POST', `/api/meetings/${id}/say`, { text: 'About 20 euros a month.', as: 'p-advisor-mary' })).status).toBe(200)
    expect((await readEntries(root, id)).at(-1)).toMatchObject({ from: 'p-advisor-mary', text: 'About 20 euros a month.' })
    expect((await call('POST', `/api/meetings/${id}/say`, { text: 'ok', as: 'acme-manager' })).status).toBe(400)
    // closing as a relayed participant names them; an AI-driven one closes for itself
    expect((await call('POST', `/api/meetings/${id}/close`, { as: 'acme-manager' })).status).toBe(400)
    expect((await call('POST', `/api/meetings/${id}/close`, { as: 'p-advisor-mary' })).status).toBe(200)
    expect((await readEntries(root, id)).at(-1)?.text).toBe('The meeting was closed by p-advisor-mary.')
    if (savedConfig === undefined) delete process.env.SOFTDEV_MANAGER_CONFIG
    else process.env.SOFTDEV_MANAGER_CONFIG = savedConfig
  })
})

describe('scheduling a meeting', () => {
  const call = (mcp: MeetingMcp, name: string, args: Record<string, unknown> = {}) =>
    mcp.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) as Promise<{ result: { isError?: boolean; content: { text: string }[] } }>

  it('an organizer schedules by names: role holders become workers, the app user is "you", nobody is labelled AI or person to agents', async () => {
    const root = room()
    const { writeMe } = await import('../src/core/meetings')
    await writeMe(root, 'Alex')
    const workers = async () => [
      { name: 'acme-pm', names: ['acme-pm', 'Nova', 'elon'], display: 'Nova' },
      { name: 'acme-manager', names: ['acme-manager', 'Ray', 'ray'], display: 'Ray' },
    ]
    const pm = new MeetingMcp({ root, organizer: { worker: 'acme-pm', name: 'Nova', projectId: 'acme' }, workers })
    const tools = (await pm.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' })) as { result: { tools: { name: string }[] } }
    expect(tools.result.tools.map((tool) => tool.name)).toEqual(['meeting_schedule', 'meeting_list', 'meeting_cancel'])
    const done = (await call(pm, 'meeting_schedule', { title: 'Sprint 2 planning', participants: ['Nova', '@ray', 'Alex'], agenda: 'Plan', at: '2026-11-26T10:00:00+00:00', timebox_minutes: 60 })).result.content[0].text
    expect(done).toContain('chaired by Nova')
    const [meeting] = await listMeetings(root)
    expect(meeting.participants).toEqual([
      { id: 'acme-pm', name: 'Nova', kind: 'ai', worker: 'acme-pm' },
      { id: 'acme-manager', name: 'Ray', kind: 'ai', worker: 'acme-manager' },
      { id: 'person:alex', name: 'Alex', kind: 'person', you: true },
    ])
    expect(meeting.organizer).toBe('Nova')
    const ray = new MeetingMcp({ root, meeting: meeting.id, participant: 'acme-manager' })
    const read = (await call(ray, 'meeting_read')).result.content[0].text
    expect(read).not.toMatch(/\bAI\b|person/)
    await call(ray, 'meeting_ready')
    expect((await readMeeting(root, meeting.id)).ready).toEqual(['acme-manager'])
    expect((await call(pm, 'meeting_list')).result.content[0].text).toContain('ready: Ray')
    expect((await call(ray, 'meeting_open')).result.isError).toBe(true)
  })
})
