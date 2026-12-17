import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * The Slack connector (docs/PIPELINES.md, phase 2). It only listens: it opens a Socket Mode connection with the
 * app-level token (no public URL needed), acknowledges every envelope and hands each message over once. Sending
 * is the sessions' own job, through a Slack MCP.
 */
export interface SlackMessage {
  /** The Slack event id; retries of the same event carry the same id. */
  id: string
  channel: string
  ts: string
  /** Set only for a reply: the timestamp of the thread's root message. */
  threadTs?: string
  user?: string
  botId?: string
  /** The name a bot post was shown under (a worker's persona), when Slack says. */
  author?: string
  text: string
  /** A reaction someone added to the message `threadTs` (Slack's reaction_added), not a message of its own. */
  reaction?: string
}

/**
 * Whether a person wrote a message. A message typed in Slack has a `user` and no `bot_id`. One a person posts through
 * the app's own user token has their `user` and also the app's `bot_id`: it is theirs when `user` is one of the known
 * people (`known`: their Slack ids). A worker's own post has a `bot_id` and no `user`, so it is never a person's and a
 * session's own messages do not come back to it.
 */
export function isPerson(message: { user?: string; botId?: string }, known: readonly string[]): boolean {
  if (!message.user) return false
  return !message.botId || known.includes(message.user)
}

/**
 * A message's text without the footer some Slack clients add ("Sent using Claude", "Sent using <@U…>"): it is not
 * part of what the person said.
 */
export function withoutFooter(text: string): string {
  return text.replace(/\s*(?:[*_]Sent using[*_]|(?:^|\n)[ \t]*Sent using)\s+[^\n]*\s*$/i, '').trimEnd()
}

const MESSAGE_SUBTYPES = new Set(['bot_message', 'thread_broadcast', 'file_share'])

export function normalizeSlackEnvelope(raw: unknown): SlackMessage | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const envelope = raw as { type?: unknown; payload?: { event_id?: unknown; event?: Record<string, unknown> } }
  if (envelope.type !== 'events_api') return undefined
  const event = envelope.payload?.event
  // A reaction (an answer to a meeting invitation).
  if (event?.type === 'reaction_added') {
    const item = event.item as { type?: unknown; channel?: unknown; ts?: unknown } | undefined
    if (!item || item.type !== 'message' || typeof item.channel !== 'string' || typeof item.ts !== 'string' || typeof event.user !== 'string' || typeof event.reaction !== 'string') return undefined
    const id = typeof envelope.payload?.event_id === 'string' ? envelope.payload.event_id : `${item.channel}:${item.ts}:${event.reaction}:${event.user}`
    return { id, channel: item.channel, ts: typeof event.event_ts === 'string' ? event.event_ts : item.ts, threadTs: item.ts, user: event.user, text: `:${event.reaction}:`, reaction: event.reaction }
  }
  if (!event || event.type !== 'message') return undefined
  // Edits, deletions, joins and the like are not messages anyone addressed to a worker.
  if (event.subtype !== undefined && !(typeof event.subtype === 'string' && MESSAGE_SUBTYPES.has(event.subtype))) return undefined
  if (typeof event.channel !== 'string' || typeof event.ts !== 'string' || typeof event.text !== 'string' || !event.text.trim()) return undefined
  const id = typeof envelope.payload?.event_id === 'string' ? envelope.payload.event_id : `${event.channel}:${event.ts}`
  const message: SlackMessage = { id, channel: event.channel, ts: event.ts, text: withoutFooter(event.text) }
  if (typeof event.thread_ts === 'string' && event.thread_ts !== event.ts) message.threadTs = event.thread_ts
  if (typeof event.user === 'string') message.user = event.user
  if (typeof event.bot_id === 'string') message.botId = event.bot_id
  if (typeof event.username === 'string' && event.username.trim()) message.author = event.username.trim()
  return message
}

export interface Addressed {
  addressee: string
  id: string
  content: string
}

/** The contributing format for starting a conversation: `@<name> <id> <content>`. */
export function parseAddressed(text: string): Addressed | undefined {
  const match = /^\s*@(\S+)\s+(\S+)\s+([\s\S]+?)\s*$/.exec(text)
  // "api#239: ..." or "api#239, ...": the punctuation after an issue is the sentence's, not the issue's.
  return match ? { addressee: match[1], id: match[2].replace(/[:,;.!?]+$/, ''), content: match[3] } : undefined
}

/** A message to someone: `@<name> [<issue>] <content>`; the issue is optional (a request that is about no issue in particular). */
export interface SlackRequest {
  addressee: string
  id?: string
  content: string
}

const ISSUE_REF = /^(?:[\w.-]+\/)?[\w.-]*#\d+$/

export function parseRequest(text: string): SlackRequest | undefined {
  const withIssue = parseAddressed(text)
  if (withIssue && ISSUE_REF.test(withIssue.id)) return withIssue
  const match = /^\s*@(\S+)\s+([\s\S]+?)\s*$/.exec(text)
  return match ? { addressee: match[1], content: match[2] } : undefined
}

/** What the connector needs from a WebSocket; the global `WebSocket` fits. */
export interface SocketLike {
  onopen?: (() => void) | null
  onmessage?: ((event: { data: unknown }) => void) | null
  onclose?: (() => void) | null
  onerror?: ((event?: unknown) => void) | null
  send(data: string): void
  close(): void
}

export interface SlackStore {
  has(id: string): Promise<boolean>
  add(id: string): Promise<void>
}

const SEEN_LIMIT = 5000

/** Remembers the event ids already handled, so a restart replays nothing. */
export function fileSlackStore(root: string): SlackStore {
  const file = join(root, 'connectors', 'slack.json')
  let seen: string[] | undefined
  const load = async (): Promise<string[]> => {
    if (seen) return seen
    try {
      const parsed = JSON.parse(await readFile(file, 'utf8')) as { seen?: unknown }
      seen = Array.isArray(parsed.seen) ? parsed.seen.filter((entry): entry is string => typeof entry === 'string') : []
    } catch {
      seen = []
    }
    return seen
  }
  return {
    async has(id) {
      return (await load()).includes(id)
    },
    async add(id) {
      const list = await load()
      list.push(id)
      if (list.length > SEEN_LIMIT) list.splice(0, list.length - SEEN_LIMIT)
      await mkdir(join(root, 'connectors'), { recursive: true })
      await writeFile(`${file}.tmp`, JSON.stringify({ seen: list }))
      await rename(`${file}.tmp`, file)
    },
  }
}

export interface SlackOptions {
  /** The app-level token (`xapp-…`) of a Slack app with Socket Mode on. */
  appToken: string
  store: SlackStore
  /** Asks Slack for a WebSocket URL. Overridable for tests. */
  openConnection?: (appToken: string) => Promise<string>
  /** Opens the WebSocket. Overridable for tests. */
  socket?: (url: string) => SocketLike
  /** Waits before each reconnect attempt, by attempt number; the last value repeats. */
  backoffMs?: number[]
  /**
   * Called on every (re)connection: what was posted while the app was not connected is read back and handed to
   * `deliver`, because Socket Mode does not replay it. Messages are de-duplicated by channel and timestamp.
   */
  catchUp?: (deliver: (message: SlackMessage) => void) => Promise<void>
  /** A message that could not be handled (it is marked handled): reported, so it is never lost quietly. */
  onError?: (message: SlackMessage, err: Error) => void
  /** Called when handling one message takes longer than `slowMs`: the queue goes on without it (it is not marked handled, so the sweep brings it back). */
  onSlow?: (message: SlackMessage) => void
  /** How long one message may hold the queue (default 5 minutes). */
  slowMs?: number
}

export interface SlackStatus {
  state: 'idle' | 'connecting' | 'connected' | 'error'
  error?: string
  lastEventAt?: string
}

async function openWithSlack(appToken: string): Promise<string> {
  const response = await fetch('https://slack.com/api/apps.connections.open', {
    method: 'POST',
    headers: { authorization: `Bearer ${appToken}`, 'content-type': 'application/x-www-form-urlencoded' },
  })
  const body = (await response.json()) as { ok?: boolean; url?: string; error?: string }
  if (!body.ok || !body.url) throw new Error(`slack answered ${body.error ?? `HTTP ${response.status}`}`)
  return body.url
}

export class SlackConnector {
  private running = false
  private socket: SocketLike | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private attempt = 0
  private chain: Promise<void> = Promise.resolve()
  private state: SlackStatus = { state: 'idle' }

  constructor(
    private readonly options: SlackOptions,
    private readonly onMessage: (message: SlackMessage) => void | Promise<void>,
  ) {}

  status(): SlackStatus {
    return { ...this.state }
  }

  start(): void {
    if (this.running) return
    this.running = true
    void this.connect()
  }

  stop(): void {
    this.running = false
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
    const socket = this.socket
    this.socket = undefined
    socket?.close()
    this.state = { state: 'idle' }
  }

  private async connect(): Promise<void> {
    if (!this.running) return
    if (this.state.state !== 'error') this.state = { ...this.state, state: 'connecting' }
    try {
      const url = await (this.options.openConnection ?? openWithSlack)(this.options.appToken)
      if (!this.running) return
      const socket = this.options.socket ? this.options.socket(url) : (new WebSocket(url) as unknown as SocketLike)
      this.socket = socket
      socket.onopen = () => {
        this.attempt = 0
        this.state = { state: 'connected', ...(this.state.lastEventAt ? { lastEventAt: this.state.lastEventAt } : {}) }
        void this.options.catchUp?.((message) => this.deliver(message)).catch((err) => {
          this.state = { ...this.state, error: `catching up with Slack failed: ${(err as Error).message}` }
        })
      }
      socket.onmessage = (event) => this.receive(socket, event.data)
      socket.onerror = () => {
        this.state = { ...this.state, state: 'error', error: 'the Slack connection failed' }
      }
      socket.onclose = () => {
        if (this.socket === socket) this.socket = undefined
        this.reconnect()
      }
    } catch (err) {
      this.state = { ...this.state, state: 'error', error: (err as Error).message }
      this.reconnect()
    }
  }

  private reconnect(): void {
    if (!this.running || this.timer) return
    const waits = this.options.backoffMs ?? [1000, 2000, 5000, 15_000, 30_000, 60_000]
    const wait = waits[Math.min(this.attempt, waits.length - 1)]
    this.attempt += 1
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.connect()
    }, wait)
  }

  private receive(socket: SocketLike, data: unknown): void {
    let frame: { type?: string; envelope_id?: string }
    try {
      frame = JSON.parse(String(data)) as typeof frame
    } catch {
      return
    }
    // Every envelope is acknowledged at once; Slack resends the ones it does not hear back on.
    if (typeof frame.envelope_id === 'string') socket.send(JSON.stringify({ envelope_id: frame.envelope_id }))
    if (frame.type === 'disconnect') {
      socket.close()
      return
    }
    const message = normalizeSlackEnvelope(frame)
    if (!message) return
    this.state = { ...this.state, lastEventAt: new Date().toISOString() }
    this.deliver(message)
  }

  /**
   * Handles a message once, whichever way it came (the live connection, a retry, the catch-up): it is known by its
   * event id and by its channel and timestamp.
   */
  /** Reads the channels again (`catchUp`): what the live connection missed is handled; what was handled is skipped. */
  sweep(): Promise<void> {
    return this.options.catchUp?.((message) => this.deliver(message)) ?? Promise.resolve()
  }

  private readonly inFlight = new Set<string>()

  deliver(message: SlackMessage): void {
    // A reaction sits on a message already handled: only its own id says whether it was seen.
    const byPlace = message.reaction ? message.id : `${message.channel}:${message.ts}`
    this.chain = this.chain.then(async () => {
      if ((await this.options.store.has(message.id)) || (await this.options.store.has(byPlace))) return
      // Still being handled after it was let go (slow): the sweep must not start it a second time.
      if (this.inFlight.has(byPlace)) return
      this.inFlight.add(byPlace)
      // Marked handled only once handled: a restart while it waits in this queue must not lose it (the sweep brings it back).
      const mark = async () => {
        await this.options.store.add(message.id)
        if (byPlace !== message.id) await this.options.store.add(byPlace)
      }
      // One message that never finishes must not hold every message after it (otherwise later
      // messages are never handled).
      let slow: ReturnType<typeof setTimeout> | undefined
      const handled = Promise.resolve()
        .then(() => this.onMessage(message))
        .then(mark, async (err: unknown) => {
          await mark()
          throw err
        })
        .finally(() => this.inFlight.delete(byPlace))
      const timedOut = new Promise<'slow'>((resolve) => {
        slow = setTimeout(() => resolve('slow'), this.options.slowMs ?? 5 * 60_000)
        slow.unref?.()
      })
      try {
        if ((await Promise.race([handled, timedOut])) === 'slow') {
          this.options.onSlow?.(message)
          // It finishes, or fails, on its own; an error then is reported like any other.
          handled.catch((err) => this.options.onError?.(message, err as Error))
        }
      } finally {
        if (slow) clearTimeout(slow)
      }
    }).catch((err) => {
      // The message is marked handled: say so instead of losing it quietly.
      this.state = { ...this.state, error: `a Slack message could not be handled: ${(err as Error).message}` }
      this.options.onError?.(message, err as Error)
    })
  }
}

/** A message from Slack's history API as the connector's message; undefined for joins, edits and other events. */
export function messageFromHistory(channel: string, raw: Record<string, unknown>): SlackMessage | undefined {
  const subtype = typeof raw.subtype === 'string' ? raw.subtype : undefined
  if (subtype && !MESSAGE_SUBTYPES.has(subtype)) return undefined
  const ts = typeof raw.ts === 'string' ? raw.ts : ''
  const text = typeof raw.text === 'string' ? withoutFooter(raw.text) : ''
  if (!ts) return undefined
  const thread = typeof raw.thread_ts === 'string' && raw.thread_ts !== ts ? raw.thread_ts : undefined
  return {
    id: `${channel}:${ts}`,
    channel,
    ts,
    ...(thread ? { threadTs: thread } : {}),
    ...(typeof raw.user === 'string' ? { user: raw.user } : {}),
    ...(typeof raw.bot_id === 'string' ? { botId: raw.bot_id } : {}),
    ...(typeof raw.username === 'string' ? { author: raw.username } : {}),
    text,
  }
}
