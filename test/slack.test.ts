import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { fileSlackStore, normalizeSlackEnvelope, parseAddressed, parseRequest, SlackConnector, type SlackMessage, type SocketLike } from '../src/core/slack'

const envelope = (event: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  type: 'events_api',
  envelope_id: `env-${Math.random()}`,
  payload: { event_id: 'Ev1', event: { type: 'message', channel: 'C1', ts: '100.1', text: 'hello', ...event }, ...extra },
})

describe('slack requests', () => {
  it('S2b reads "@name <content>" as a request about no issue, and "@name <issue> <content>" as one about an issue', () => {
    expect(parseRequest('@TM pls select more issues')).toEqual({ addressee: 'TM', content: 'pls select more issues' })
    expect(parseRequest('@TM o/r#42 should we split this?')).toEqual({ addressee: 'TM', id: 'o/r#42', content: 'should we split this?' })
    expect(normalizeSlackEnvelope({ type: 'events_api', payload: { event_id: 'Ev1', event: { type: 'reaction_added', user: 'U1', reaction: 'thumbsup', item: { type: 'message', channel: 'C1', ts: '1.1' }, event_ts: '1.2' } } })).toEqual({ id: 'Ev1', channel: 'C1', ts: '1.2', threadTs: '1.1', user: 'U1', text: ':thumbsup:', reaction: 'thumbsup' })
    expect(parseRequest('@ray api#239: is it clear?')).toEqual({ addressee: 'ray', id: 'api#239', content: 'is it clear?' })
    expect(parseRequest('@TM #7 look')).toEqual({ addressee: 'TM', id: '#7', content: 'look' })
    expect(parseRequest('@TM nowhere#9 test')).toEqual({ addressee: 'TM', id: 'nowhere#9', content: 'test' })
    expect(parseRequest('@TM')).toBeUndefined()
    expect(parseRequest('hello @TM there')).toBeUndefined()
  })
})

describe('slack events', () => {
  it('S1 turns a message event into a message and ignores everything else', () => {
    expect(normalizeSlackEnvelope(envelope({ user: 'U1' }))).toEqual({ id: 'Ev1', channel: 'C1', ts: '100.1', user: 'U1', text: 'hello' })
    // a bot's message is kept: the workers post through one bot, and that is how they talk to each other
    expect(normalizeSlackEnvelope(envelope({ bot_id: 'B1', subtype: 'bot_message' }))).toMatchObject({ botId: 'B1' })
    expect(normalizeSlackEnvelope(envelope({ bot_id: 'B1', username: 'David' }))).toMatchObject({ author: 'David' })
    expect(normalizeSlackEnvelope(envelope({ thread_ts: '90.0' }))).toMatchObject({ threadTs: '90.0' })
    // a root message that later got replies carries thread_ts == ts: it is not a reply
    expect(normalizeSlackEnvelope(envelope({ thread_ts: '100.1' }))?.threadTs).toBeUndefined()
    expect(normalizeSlackEnvelope(envelope({ subtype: 'message_changed' }))).toBeUndefined()
    expect(normalizeSlackEnvelope(envelope({ subtype: 'message_deleted' }))).toBeUndefined()
    expect(normalizeSlackEnvelope(envelope({ subtype: 'channel_join' }))).toBeUndefined()
    expect(normalizeSlackEnvelope(envelope({ type: 'reaction_added' }))).toBeUndefined()
    expect(normalizeSlackEnvelope({ type: 'hello' })).toBeUndefined()
    expect(normalizeSlackEnvelope(envelope({ text: '' }))).toBeUndefined()
  })

  it('S2 reads "@name id content" and nothing else', () => {
    expect(parseAddressed('@TM o/r#42 should we split this?')).toEqual({ addressee: 'TM', id: 'o/r#42', content: 'should we split this?' })
    expect(parseAddressed('  @acme-manager  r#7  line one\nline two ')).toEqual({ addressee: 'acme-manager', id: 'r#7', content: 'line one\nline two' })
    expect(parseAddressed('@TM o/r#42')).toBeUndefined()
    expect(parseAddressed('hello @TM o/r#42 text')).toBeUndefined()
    expect(parseAddressed('@TM')).toBeUndefined()
  })
})

class FakeSocket implements SocketLike {
  sent: string[] = []
  closed = false
  onopen?: () => void
  onmessage?: (event: { data: unknown }) => void
  onclose?: () => void
  onerror?: () => void
  send(data: string): void {
    this.sent.push(data)
  }
  close(): void {
    this.closed = true
    this.onclose?.()
  }
  push(message: unknown): void {
    this.onmessage?.({ data: JSON.stringify(message) })
  }
}

const tick = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms))

/** Waits for a condition instead of guessing how long the file store takes on a busy machine. */
async function until(condition: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms
  while (!condition() && Date.now() < end) await tick(5)
}

describe('slack connector', () => {
  function setup(options: { openConnection?: (token: string) => Promise<string>; seen?: string[] } = {}) {
    const root = mkdtempSync(join(tmpdir(), 'sdm-slack-'))
    const sockets: FakeSocket[] = []
    const messages: SlackMessage[] = []
    const opened: string[] = []
    const connector = new SlackConnector(
      {
        appToken: 'xapp-secret-token',
        store: fileSlackStore(root),
        openConnection:
          options.openConnection ??
          (async (token) => {
            opened.push(token)
            return `wss://slack.example/${opened.length}`
          }),
        socket: () => {
          const socket = new FakeSocket()
          sockets.push(socket)
          queueMicrotask(() => socket.onopen?.())
          return socket
        },
        backoffMs: [1],
      },
      (message) => void messages.push(message),
    )
    return { connector, sockets, messages, opened, root }
  }

  it('S3 acknowledges every envelope and hands a message over once, even when Slack retries it', async () => {
    const { connector, sockets, messages } = setup()
    connector.start()
    await tick()
    expect(connector.status().state).toBe('connected')
    const first = envelope({ user: 'U1' })
    sockets[0].push({ type: 'hello' })
    sockets[0].push(first)
    sockets[0].push({ ...first, retry_attempt: 1 })
    await until(() => messages.length >= 1)
    await tick(50)
    expect(messages).toHaveLength(1)
    expect(sockets[0].sent.filter((frame) => frame.includes(first.envelope_id))).toHaveLength(2)
    connector.stop()
  })

  it('S3b reports a message it could not handle instead of losing it quietly', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sdm-slack-'))
    const failed: string[] = []
    const sockets: FakeSocket[] = []
    const connector = new SlackConnector(
      {
        appToken: 'xapp-secret-token',
        store: fileSlackStore(root),
        openConnection: async () => 'wss://slack.example/1',
        socket: () => {
          const socket = new FakeSocket()
          sockets.push(socket)
          queueMicrotask(() => socket.onopen?.())
          return socket
        },
        backoffMs: [1],
        onError: (message, err) => void failed.push(`${message.ts}: ${err.message}`),
      },
      async () => {
        throw new Error('boom')
      },
    )
    connector.start()
    await tick()
    const event = envelope({ user: 'U1' })
    sockets[0].push(event)
    await until(() => failed.length === 1)
    expect(failed[0]).toContain('boom')
    connector.stop()
  })

  it('S4 remembers what it handled across restarts', async () => {
    const one = setup()
    one.connector.start()
    await tick()
    one.sockets[0].push(envelope({ user: 'U1' }))
    await until(() => one.messages.length >= 1)
    await tick(50)
    one.connector.stop()
    const messages: SlackMessage[] = []
    const sockets: FakeSocket[] = []
    const again = new SlackConnector(
      {
        appToken: 'xapp-secret-token',
        store: fileSlackStore(one.root),
        openConnection: async () => 'wss://slack.example/x',
        socket: () => {
          const socket = new FakeSocket()
          sockets.push(socket)
          queueMicrotask(() => socket.onopen?.())
          return socket
        },
        backoffMs: [1],
      },
      (message) => void messages.push(message),
    )
    again.start()
    await tick()
    sockets[0].push(envelope({ user: 'U1' }))
    await tick(100)
    expect(messages).toHaveLength(0)
    again.stop()
  })

  it('S5 reconnects after a drop or a disconnect request', async () => {
    const { connector, sockets, opened } = setup()
    connector.start()
    await tick()
    sockets[0].onclose?.()
    await tick(20)
    expect(opened.length).toBe(2)
    sockets[1].push({ type: 'disconnect', reason: 'refresh_requested' })
    await tick(20)
    expect(opened.length).toBe(3)
    connector.stop()
    const count = opened.length
    await tick(20)
    expect(opened.length).toBe(count)
  })

  it('S6 reports a failed connection without leaking the token, and keeps retrying', async () => {
    let calls = 0
    const { connector } = setup({
      openConnection: async () => {
        calls += 1
        throw new Error('slack answered invalid_auth')
      },
    })
    connector.start()
    await tick(30)
    const status = connector.status()
    expect(status.state).toBe('error')
    expect(status.error).toContain('invalid_auth')
    expect(JSON.stringify(status)).not.toContain('xapp-secret-token')
    expect(calls).toBeGreaterThan(1)
    connector.stop()
  })
})

describe('message footers', () => {
  it('drops the "Sent using …" footer Slack clients add', async () => {
    const { withoutFooter } = await import('../src/core/slack')
    expect(withoutFooter('@ray api#237 please check. *Sent using* Claude')).toBe('@ray api#237 please check.')
    expect(withoutFooter('hello\n\n_Sent using_ <@U123|Claude>')).toBe('hello')
    expect(withoutFooter('I was sent using the old path')).toBe('I was sent using the old path')
  })
})
