import { access, appendFile, mkdir, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'

export interface AuditEvent {
  at: string
  actor: 'worker' | 'planner' | 'advisor' | 'user' | 'owner'
  type: string
  worker?: string
  issue?: string
  stage?: string
  runId?: string
  message?: string
  data?: Record<string, unknown>
}

export const AUDIT_FILE = 'events.jsonl'
const archivedAudit = /^events-.*\.jsonl$/

export const auditPath = (root: string): string => join(root, AUDIT_FILE)

/** An archive name sortable in time order, e.g. `events-20261118T101500Z.jsonl`. */
export function auditArchiveName(at: Date): string {
  return `events-${at.toISOString().slice(0, 19).replace(/[-:]/g, '')}Z.jsonl`
}

/** One JSON event per line; append-only so every controller and owner shares the same history. */
export async function appendAudit(root: string, event: Omit<AuditEvent, 'at'> & { at?: string }): Promise<void> {
  await mkdir(root, { recursive: true })
  await appendFile(auditPath(root), `${JSON.stringify({ at: event.at ?? new Date().toISOString(), ...event })}\n`)
}

async function parseAuditFile(path: string, worker?: string): Promise<AuditEvent[]> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch {
    return []
  }
  const events: AuditEvent[] = []
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === '') continue
    try {
      const event = JSON.parse(line) as AuditEvent
      if (worker === undefined || event.worker === worker) events.push(event)
    } catch {
      // a partial write is not fatal; the next event is still useful
    }
  }
  return events
}

/** Oldest first: archives by name, then the live file. */
async function auditFiles(root: string): Promise<string[]> {
  let names: string[]
  try {
    names = await readdir(root)
  } catch {
    return []
  }
  const files = names
    .filter((name) => archivedAudit.test(name))
    .sort()
    .map((name) => join(root, name))
  try {
    await access(auditPath(root))
    files.push(auditPath(root))
  } catch {
    // no live file yet
  }
  return files
}

export async function readAudit(
  root: string,
  options: { worker?: string; tail?: number } = {},
): Promise<AuditEvent[]> {
  const files = await auditFiles(root)
  const tail = options.tail === undefined ? undefined : Math.max(0, options.tail)
  if (tail === 0) return []
  if (tail === undefined) {
    const events: AuditEvent[] = []
    for (const file of files) events.push(...(await parseAuditFile(file, options.worker)))
    return events
  }
  // Newest first, so a tail costs the live file and only the archives it needs.
  let events: AuditEvent[] = []
  for (let index = files.length - 1; index >= 0 && events.length < tail; index -= 1) {
    const chunk = await parseAuditFile(files[index], options.worker)
    events = chunk.concat(events)
  }
  return events.slice(-tail)
}

export function formatAudit(events: AuditEvent[]): string {
  return events
    .map((event) => {
      const where = event.issue ?? event.worker ?? ''
      const message = event.message ? ` ${event.message}` : ''
      return `${event.at.replace('T', ' ').slice(0, 19)}  ${event.actor}  ${event.type}  ${where}${message}`
    })
    .join('\n')
}
