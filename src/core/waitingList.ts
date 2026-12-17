import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Person } from './people'
import type { IssueComment } from './status'

/**
 * The founders' one place to see what waits for them: one pinned message in the escalations channel,
 * kept by code, never by a model. An item is on it when its latest waiting comment says `Waiting on: <role>` and the
 * role is one the founders hold (or, for a waiting comment written before that line was required, when the comment
 * names such a role), and when a founders' approval of a rule change is asked and not answered.
 */
export interface WaitingItem {
  /** owner/repo#n */
  key: string
  title: string
  url?: string
  /** Who it waits on, as the comment says. */
  role: string
}

export interface WaitingListState {
  channel?: string
  ts?: string
  text?: string
  pinned?: boolean
  /** The founders' items now (the list's lines), and who each waiting issue waits on (owner/repo#n → role). */
  items?: WaitingItem[]
  roles?: Record<string, string>
  /** The last note in the app's channel about Contributors full of waiting items (empty: none). */
  capNote?: string
  /** That note's message in the app channel, and when it was posted (edited in place for a day). */
  capTs?: string
  capAt?: string
}

const LINE = /^[\s>*_-]*waiting on\s*[:：]\s*\**\s*(.+?)\s*\**\s*$/im

/** The role a comment names in its `Waiting on:` line. */
export function waitingOnLine(body: string): string | undefined {
  const match = LINE.exec(body)
  return match ? match[1].replace(/[.*_`]+$/g, '').trim() : undefined
}

/** The words that name the founders' roles: their roles, their names, and "founder". */
export function founderWords(people: Person[]): string[] {
  return [...new Set(['founder', ...people.flatMap((person) => [person.role, person.name]).filter((word): word is string => Boolean(word)).map((word) => word.toLowerCase())])]
}

/** Whether a role text names a founder's role ("Engineering lead" names the Engineering lead role). */
export function namesFounder(role: string, people: Person[]): boolean {
  const text = role.toLowerCase()
  return founderWords(people).some((word) => text.includes(word)) || /\bengineering lead\b/.test(text)
}

/**
 * Who an issue waits on, from its newest comment: its `Waiting on:` line; failing that, when it is a waiting hand-off
 * ("## <Stage>: waiting") that names a founder's role, that role.
 */
export function waitsOn(comments: IssueComment[], people: Person[]): string | undefined {
  // The newest comment decides: an older one is out of date once something newer was said about the item.
  const newest = [...comments].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]
  if (!newest) return undefined
  const line = waitingOnLine(newest.body)
  if (line) return line
  const heading = newest.body.trimStart().split('\n')[0] ?? ''
  if (!/^##\s+.+:\s*(still\s+)?waiting\s*$/i.test(heading)) return undefined
  const text = newest.body.toLowerCase()
  if (/\bengineering lead\b/.test(text)) return 'Engineering lead'
  if (/\bfounder/.test(text) || people.some((person) => text.includes(person.name.toLowerCase()))) return 'Founder'
  if (/\bproject manager\b/.test(text)) return 'Project Manager'
  if (/\bteam manager\b/.test(text)) return 'Team Manager'
  return undefined
}

/** The message: what to do first, one line per item, how to answer. */
export function waitingListText(items: WaitingItem[], mentions: string, now: Date): string {
  const time = now.toISOString().slice(0, 16).replace('T', ' ')
  if (!items.length) return `*Waiting for you* (updated ${time} UTC)\nNothing waits for you now.`
  const lines = items.map((item, index) => `${index + 1}. ${item.url ? `<${item.url}|${item.key}>` : item.key} ${item.title} (waiting on: ${item.role})`)
  return [
    `${mentions} *Waiting for you* (updated ${time} UTC): ${items.length} item${items.length === 1 ? '' : 's'}. Do them when you have time.`.trim(),
    ...lines,
    'Each issue has the steps in its latest waiting comment. Answer on the issue, or in the item\'s thread here.',
  ].join('\n')
}

const fileOf = (root: string): string => join(root, 'connectors', 'waiting-list.json')

export async function readWaitingList(root: string): Promise<WaitingListState> {
  try {
    return JSON.parse(await readFile(fileOf(root), 'utf8')) as WaitingListState
  } catch {
    return {}
  }
}

export async function writeWaitingList(root: string, state: WaitingListState): Promise<void> {
  const file = fileOf(root)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(`${file}.tmp`, JSON.stringify(state, null, 2))
  await rename(`${file}.tmp`, file)
}
