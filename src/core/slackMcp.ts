import type { ResolvedPersona } from './persona'
import { peopleNamed } from './people'

/**
 * The Slack tool the sessions use (docs/SLACK.md): a small MCP server, run as `softdev slack-mcp` with the
 * worker's id in `SOFTDEV_WORKER`. It posts as that worker's persona (name and icon), in the worker's team
 * channel or the project channel, and keeps the contributing format (`@handle issue text`, threads). Two
 * tools and small schemas, so it also suits models that struggle with a large generic Slack MCP.
 */
export interface SlackMcpContext {
  worker: string
  persona: ResolvedPersona
  /** The worker's role: only a Project Manager escalates in the escalations channel. */
  role?: string
  channels: { team?: string; project?: string; escalations?: string }
  botToken?: string
  /** People above the project roles (Founders, an Engineering lead): `to` with their name mentions them (`people.ts`). */
  people?: { name: string; slackUserId: string; role?: string }[]
  /** The work items' threads (`slackThreads.ts`); without it every post about an item starts a thread. */
  threads?: {
    find(channel: string, issue: string): Promise<string | undefined>
    remember(channel: string, ts: string, issue: string): Promise<void>
  }
  /** Registers a question posted at the top of the escalations channel, so an answer in its thread finds who asked. */
  escalated?: (channel: string, ts: string, text: string, issue?: string) => Promise<void>
  /** The ts of an unanswered question about `issue` in the escalations channel (asked in the last two days), if any. */
  openQuestion?: (issue: string) => Promise<string | undefined>
  /** The item's thread in the escalations channel (its newest top-level message there, answered or not). */
  itemEscalation?: (issue: string) => Promise<string | undefined>
  /** A new ask was posted in that thread: it waits for an answer again. */
  reasked?: (channel: string, ts: string, text: string) => Promise<void>
  /**
   * A look (`looks.ts`): the session only decides, so it gets the read tools and `hand_over` instead of `slack_post`.
   * `handOver` returns what the session is told.
   */
  look?: { handOver(what: string): Promise<string> }
}

interface Request {
  jsonrpc: '2.0'
  id?: number | string
  method: string
  params?: Record<string, unknown>
}

/** A commit hash: 7 to 40 hex characters with at least one digit and one letter. */
const COMMIT = /\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/i
const STEP = /^\s*\d+[.)]\s+(.*)$/
const ANSWER = /\b(reply|answer|respond|tell me|say)\b/i

/**
 * A new message in the escalations channel asks a person to act, so it has the form the company set for such asks:
 * numbered steps of at most 20 words, with no commit or ADR reference in them, and a line saying how to answer;
 * references go in a Details part below. A note that asks nothing starts with "FYI". Undefined when the message fits.
 */
/** Words that describe a holder by kind instead of naming a role. */
/** The founders' "Waiting for you" list: the app keeps it (from the items' waiting comments); a session never posts one. */
export const WAITING_LIST_POST = /^\W*(<@[A-Z0-9]+>\W*)?\*?Waiting for you\b/i
export const KIND_OF_HOLDER = /\b(person|people|human|humans|ai|agent|model|bot)[- ]only\b/i

export function escalationAskProblem(message: string): string | undefined {
  if (/^\s*(fyi|no action needed)\b/i.test(message)) return undefined
  const body = message.split(/^\s*\*?details\*?:?\s*$/im)[0]
  const steps = body.split('\n').map((line) => STEP.exec(line)?.[1]).filter((step): step is string => step !== undefined)
  const issues: string[] = []
  if (!steps.length) issues.push('it has no numbered steps')
  if (!body.split('\n').some((line) => !STEP.test(line) && ANSWER.test(line))) issues.push('it does not say how to answer (for example "Reply pass, or fail with a photo.")')
  const long = steps.filter((step) => step.split(/\s+/).filter(Boolean).length > 20)
  if (long.length) issues.push(`${long.length} step(s) have more than 20 words`)
  if (steps.some((step) => COMMIT.test(step) || /\bADR-?\d/i.test(step))) issues.push('a step names a commit or an ADR')
  if (!issues.length) return undefined
  return `not posted: ${issues.join('; ')}. An ask in the escalations channel has, in this order: a first line with what to do and how long it takes; numbered steps, one action each, at most 20 words, each with what they will see; a line saying how to answer; then "Details:" on its own line, with work-item and ADR numbers, commits and evidence. Do every step you can do yourself first. A note that asks nothing starts with "FYI".`
}

const TOOLS = [
  {
    name: 'slack_post',
    description:
      'Post a message in Slack as yourself. Give `issue` (org/repo#42) when the message is about a work item: it goes in that item\'s thread in the channel (started if there is none), where everything about the item is said. Give `to` (a handle, without @) to address someone: the message is written as "@to issue text", and their answer comes back to you. `to` may also name one of the people above the project roles (a Founder by name, or "Founders"): they are mentioned so Slack notifies them, and their answer in the thread comes back to you; for them `issue` is optional. Without `issue`, pass thread_ts to answer in a thread, or nothing to start one. A new message in the escalations channel asks a person to act: first line what to do and how long, numbered steps (one action, at most 20 words, what they will see), how to answer, then "Details:" with references; a note that asks nothing starts with "FYI". Returns thread_ts.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'The message.' },
        to: { type: 'string', description: 'Handle of who it is for (no @). Needs issue, except for a Founder or an Engineering lead.' },
        issue: { type: 'string', description: 'The work item it is about, like org/repo#42.' },
        channel: { type: 'string', description: '"team" (default), "project", or a channel\'s name or id.' },
        thread_ts: { type: 'string', description: 'Reply in this thread.' },
      },
      required: ['text'],
    },
  },
  {
    name: 'slack_read_channel',
    description:
      'Read the most recent messages of a channel, newest first, optionally only those containing some text (an issue id, a name). Use it to see whether someone already asked or answered something before you act.',
    inputSchema: {
      type: 'object',
      properties: {
        channel: { type: 'string', description: '"team" (default), "project" or a channel id.' },
        contains: { type: 'string', description: 'Only messages containing this text (case does not matter).' },
        limit: { type: 'number', description: 'At most this many messages (default 20).' },
      },
    },
  },
  {
    name: 'slack_read_thread',
    description: 'Read the messages of a Slack thread, oldest first.',
    inputSchema: {
      type: 'object',
      properties: {
        thread_ts: { type: 'string', description: 'The thread to read.' },
        channel: { type: 'string', description: '"team" (default), "project" or a channel id.' },
        limit: { type: 'number', description: 'At most this many messages (default 20).' },
      },
      required: ['thread_ts'],
    },
  },
]

const HAND_OVER = {
  name: 'hand_over',
  description:
    'You are in a look: you decide, you do not do the work. When there is something to do, call this once with what is to be done, why, and the links you found. A session on your normal model does it; you stop after calling it.',
  inputSchema: {
    type: 'object',
    properties: { what: { type: 'string', description: 'What is to be done and why, with links.' } },
    required: ['what'],
  },
}

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')

export class SlackMcp {
  constructor(
    private readonly context: SlackMcpContext,
    private readonly fetchImpl: typeof fetch,
  ) {}

  /** Handles one JSON-RPC message; notifications have no reply. */
  async handle(request: Request): Promise<Record<string, unknown> | undefined> {
    if (request.id === undefined) return undefined
    const reply = (result: unknown) => ({ jsonrpc: '2.0', id: request.id, result })
    switch (request.method) {
      case 'initialize':
        return reply({
          protocolVersion: typeof request.params?.protocolVersion === 'string' ? request.params.protocolVersion : '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'softdev-slack', version: '1' },
        })
      case 'ping':
        return reply({})
      case 'tools/list':
        return reply({ tools: this.context.look ? [...TOOLS.filter((tool) => tool.name !== 'slack_post'), HAND_OVER] : TOOLS })
      case 'tools/call': {
        const args = (request.params?.arguments ?? {}) as Record<string, unknown>
        try {
          const name = request.params?.name
          if (this.context.look && name === 'hand_over') {
            const what = text(args.what)
            if (!what) throw new Error('say what is to be done')
            return reply({ content: [{ type: 'text', text: await this.context.look.handOver(what) }] })
          }
          if (this.context.look && name === 'slack_post') throw new Error('a look posts nothing: call hand_over with what is to be said and to whom')
          const out = name === 'slack_post' ? await this.post(args) : request.params?.name === 'slack_read_thread' ? await this.read(args) : request.params?.name === 'slack_read_channel' ? await this.readChannel(args) : undefined
          if (out === undefined) return reply({ isError: true, content: [{ type: 'text', text: `unknown tool ${String(request.params?.name)}` }] })
          return reply({ content: [{ type: 'text', text: JSON.stringify(out) }] })
        } catch (err) {
          return reply({ isError: true, content: [{ type: 'text', text: (err as Error).message }] })
        }
      }
      default:
        return { jsonrpc: '2.0', id: request.id, error: { code: -32601, message: `method not found: ${request.method}` } }
    }
  }

  private token(): string {
    if (!this.context.botToken) throw new Error('Slack is not set up: no bot token is saved (Configuration → Slack)')
    return this.context.botToken
  }

  private names = new Map<string, string>()

  /** "team", "project", a channel id, or a channel's name (`escalations`, `#widgets-project`), as the repositories name them. */
  private async channelOf(wanted: unknown): Promise<string> {
    const value = text(wanted) || 'team'
    if (value === 'team' || value === 'project') {
      const id = this.context.channels[value]
      if (!id) throw new Error(`there is no ${value} channel for this worker: set it in Configuration`)
      return id
    }
    if (/^[CGD][A-Z0-9]{6,}$/.test(value)) return value
    const name = value.replace(/^#/, '').toLowerCase()
    // The escalations channel as the app knows it, whatever the company named it.
    if (name === 'escalations' && this.context.channels.escalations) return this.context.channels.escalations
    const known = this.names.get(name)
    if (known) return known
    let cursor = ''
    for (let page = 0; page < 20; page += 1) {
      const result = await this.api('conversations.list', { types: 'public_channel,private_channel', exclude_archived: true, limit: 200, ...(cursor ? { cursor } : {}) }, true)
      if (result.ok !== true) throw new Error(`Slack answered ${String(result.error ?? 'unknown error')} when looking for #${name}`)
      for (const channel of (result.channels ?? []) as { id?: string; name?: string }[]) if (channel.id && channel.name) this.names.set(channel.name.toLowerCase(), channel.id)
      const found = this.names.get(name)
      if (found) return found
      cursor = String((result.response_metadata as { next_cursor?: string } | undefined)?.next_cursor ?? '')
      if (!cursor) break
    }
    throw new Error(`there is no channel #${name} the app can see (invite the app there)`)
  }

  /** Reading methods take a form; Slack answers invalid_arguments to a JSON body there. */
  private async api(method: string, body: Record<string, unknown>, form = false): Promise<Record<string, unknown>> {
    const response = await this.fetchImpl(`https://slack.com/api/${method}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${this.token()}`, 'content-type': form ? 'application/x-www-form-urlencoded' : 'application/json; charset=utf-8' },
      body: form ? new URLSearchParams(Object.entries(body).map(([key, value]): [string, string] => [key, String(value)])).toString() : JSON.stringify(body),
    })
    return (await response.json()) as Record<string, unknown>
  }

  private async post(args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const message = text(args.text)
    if (!message) throw new Error('text is required')
    // Who must act is a role, never a kind of holder (privileges belong to roles).
    if (WAITING_LIST_POST.test(message.trim())) throw new Error('not posted: the app keeps the founders\' "Waiting for you" list in the escalations channel for you, from each item\'s latest waiting comment (`Waiting on: Founders`), and updates it within 5 minutes. Make sure the item\'s waiting comment is right, and ask about one item in its own thread if needed; do not post the list.')
    if (KIND_OF_HOLDER.test(message)) throw new Error('not posted: it describes who must act by the kind of holder they are. Name the role that must act (the Founders, the Engineering lead, the Team Manager) and say why that role, nothing about what kind of holder it is.')
    const to = text(args.to)
    const issue = text(args.issue)
    const people = to ? peopleNamed(this.context.people ?? [], to) : []
    if (to && !issue && !people.length) throw new Error('give issue together with to')
    const channel = await this.channelOf(args.channel)
    // Thread replies too: the founders hear from the Project Manager only (one level up), never from a team.
    if (this.context.role && this.context.role !== 'pm' && this.context.channels.escalations && channel === this.context.channels.escalations) {
      throw new Error('the escalations channel is one level above you: escalate to your Project Manager in the project channel (channel "project", to their handle), who takes it further if needed')
    }
    if (this.context.channels.escalations && channel === this.context.channels.escalations && !text(args.thread_ts)) {
      const problem = escalationAskProblem(message)
      if (problem) throw new Error(problem)
      // One open question per item: a follow-up goes into its thread, never as a second question at the top.
      const open = issue ? await this.context.openQuestion?.(issue).catch(() => undefined) : undefined
      if (open) throw new Error(`a question about ${issue} is already open in the escalations channel and not answered yet: do not ask it again. If you have something new, add it in its thread (thread_ts ${open}); otherwise wait for the answer.`)
    }
    // One item, one thread in the escalations channel: a new ask about an item that already has
    // a thread there goes into it, with the mention, so the channel does not fill with messages about one item.
    const escalationThread =
      issue && !text(args.thread_ts) && this.context.channels.escalations && channel === this.context.channels.escalations
        ? await this.context.itemEscalation?.(issue).catch(() => undefined)
        : undefined
    const mention = people.map((person) => `<@${person.slackUserId}>`).join(' ')
    const body = linkMentions(
      people.length
        ? `${mention} ${issue ? `${issue} ` : ''}${message}`
        : to ? `@${to.replace(/^@/, '')} ${issue} ${message}` : issue ? `${issue} ${message}` : message,
    )
    const itemThread = issue && !text(args.thread_ts) ? await this.context.threads?.find(channel, issue).catch(() => undefined) : undefined
    const thread = text(args.thread_ts) || escalationThread || itemThread || ''
    const { persona } = this.context
    const withPersona: Record<string, unknown> = {
      channel,
      text: body,
      ...(thread ? { thread_ts: thread } : {}),
      username: persona.name,
      ...(persona.icon ? (persona.icon.startsWith('https://') ? { icon_url: persona.icon } : { icon_emoji: persona.icon }) : {}),
    }
    let result = await this.api('chat.postMessage', withPersona)
    let note: string | undefined
    if (result.ok !== true && result.error === 'missing_scope') {
      // The app may not rename itself: still post, signed, and say what to fix.
      result = await this.api('chat.postMessage', { channel, text: `*${persona.name}:* ${body}`, ...(thread ? { thread_ts: thread } : {}) })
      note = 'posted under the bot name: add the chat:write.customize scope to the Slack app so messages show your persona'
    }
    if (result.ok !== true) throw new Error(`Slack answered ${String(result.error ?? 'unknown error')}`)
    // A new item thread is remembered at once, so the next post about the item finds it even before the app sees it.
    if (issue && !thread && typeof result.ts === 'string') await this.context.threads?.remember(String(result.channel ?? channel), result.ts, issue).catch(() => undefined)
    // A question to the founders is registered at once: the app may never receive its own post back from Slack.
    if (!thread && typeof result.ts === 'string' && channel === this.context.channels.escalations) await this.context.escalated?.(channel, result.ts, message, issue || undefined).catch(() => undefined)
    if (escalationThread && thread === escalationThread && result.ok === true) await this.context.reasked?.(channel, escalationThread, message).catch(() => undefined)
    return { ok: true, channel: String(result.channel ?? channel), ts: result.ts, thread_ts: thread || result.ts, ...(note ? { note } : {}) }
  }

  private async readChannel(args: Record<string, unknown>): Promise<unknown> {
    const limit = typeof args.limit === 'number' && args.limit > 0 ? Math.min(Math.floor(args.limit), 100) : 20
    const contains = text(args.contains).toLowerCase()
    // Without a filter Slack's own limit is enough; with one, look further back and keep the matches.
    const result = await this.api('conversations.history', { channel: await this.channelOf(args.channel), limit: contains ? 200 : limit }, true)
    if (result.ok !== true) throw new Error(`Slack answered ${String(result.error ?? 'unknown error')}`)
    return ((result.messages ?? []) as Record<string, unknown>[])
      .filter((entry) => !contains || String(entry.text ?? '').toLowerCase().includes(contains))
      .slice(0, limit)
      .map((entry) => ({ ts: entry.ts, thread_ts: entry.thread_ts, from: entry.username ?? entry.user ?? entry.bot_id ?? 'unknown', text: entry.text }))
  }

  private async read(args: Record<string, unknown>): Promise<unknown> {
    const ts = text(args.thread_ts)
    if (!ts) throw new Error('thread_ts is required')
    const limit = typeof args.limit === 'number' && args.limit > 0 ? Math.min(Math.floor(args.limit), 100) : 20
    const result = await this.api('conversations.replies', { channel: await this.channelOf(args.channel), ts, limit }, true)
    if (result.ok !== true) throw new Error(`Slack answered ${String(result.error ?? 'unknown error')}`)
    return ((result.messages ?? []) as Record<string, unknown>[]).map((entry) => ({
      ts: entry.ts,
      from: entry.username ?? entry.user ?? entry.bot_id ?? 'unknown',
      text: entry.text,
    }))
  }
}

/** A Slack member id written as `@U…` becomes a real mention (Slack shows the person's name), not the raw id. */
export function linkMentions(text: string): string {
  return text.replace(/(^|[^<\w])@(U[A-Z0-9]{8,})\b/g, '$1<@$2>')
}

